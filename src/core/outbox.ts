import { z } from "zod";
import type { Store } from "../storage/store.ts";
import { companyKey } from "./opening-key.ts";
import type { Settings } from "./model.ts";
import { AttachmentError, type AgentProvider, type Mail, type MailAdapter, type MailReceipt } from "./ports.ts";
import { required } from "./specialists.ts";
import { fingerprint, reviewWork, type Review } from "./review.ts";

export interface Outgoing {
  id: string;
  kind: "pitch" | "application" | "reply";
  owner: { type: "prospect" | "opening"; id: string };
  label: string;
  to: string;
  source: string;
  version: string;
  messages: { subject: string; body: string; after: number }[];
  attachments: boolean;
  resumeId?: string;
  proof: string;
  review?: Review;
  state: "waiting" | "approved" | "active" | "done" | "stopped";
  approval?: { fingerprint: string; at: number; sendAt: number };
  sent: { at: number; id: string }[];
  thread?: string;
  stopped?: string;
  createdAt: number;
  pending?: string;
  unreadable?: boolean;
  waitUntil?: number;
}

export interface OutboxEvent {
  item: Outgoing; // As stored after the change
  type: "sent" | "reply" | "optout" | "bounced" | "declined" | "stopped" | "outdated" | "finished";
  at: number;
  text?: string; // Latest inbound message, plain text
}

export function outgoingFingerprint(item: Outgoing & { warning?: string }, binding: string | undefined) {
  const key = fingerprint([
    item.kind, item.owner, item.proof, item.source, item.to,
    item.messages.map(({ subject, body, after }) => [subject, body, after]),
    item.attachments, item.resumeId, binding, item.thread, item.version,
  ]);
  return item.warning ? fingerprint([key, item.warning]) : key;
}

function warningFor(item: Outgoing, history: ReturnType<Store["mailHistory"]>) {
  if (item.sent.length || !["waiting", "approved"].includes(item.state)) return;
  const company = companyKey(item.label);
  const keys = [item.to.toLowerCase(), recipientKeys(item.to)[0]].map(to => "outreach-email-" + fingerprint(to));
  const prior = history.find(row => keys.includes(row.key) ||
    (company && companyKey(row.label.replace(/^Application · /, "")) === company));
  if (!prior) return;
  const date = new Date(prior.at).toLocaleDateString("en-GB", { dateStyle: "long" });
  const verb = prior.status === "unknown" ? "may already have emailed" : "already emailed";
  const target = keys.includes(prior.key) ? "this address" : "this company";
  return `Kite ${verb} ${target} on ${date}. Check your Sent folder before you approve.`;
}

export function selectExample(examples: string[], need: string) {
  const terms = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}+#]+/gu));
  const wanted = terms(need);
  const score = (text: string) => [...terms(text)].filter(term => wanted.has(term)).length;
  if (!examples.length) throw new Error("Confirm a work example first.");
  return examples.reduce((best, next) => score(next) > score(best) ? next : best);
}

export function safeOutgoingText(text: string, proof: string, signature = "") {
  const contacts = (value: string) => {
    const plain = value.normalize("NFKC").replace(/。/g, ".").replace(/\p{Cf}/gu, "");
    const tokens = plain.match(/(?:[a-z][\w+.-]*:\/\/|(?:mailto|tel|sms|data|javascript):|\/\/)[^\s<>]+|[^\s<>@]+@[^\s<>@]+|(?:[\p{L}\p{N}-]+\.)+(?:\p{L}{2,}|xn--[\w-]+|\d{1,3})(?:[\/:?#][^\s<>]*)?|\+?\p{Nd}(?:[\s().\p{Pd}]*\p{Nd}){6,}/giu) ?? [];
    return tokens.map(token => token.replace(/[.,!?;)]+$/, ""));
  };
  const allowed = new Set([...contacts(proof), ...contacts(signature)]);
  return contacts(text).every(token => allowed.has(token));
}

export function recipientKeys(to: string) {
  const address = to.toLowerCase().replace(/\+[^@]*(?=@)/, "");
  return [address, address.slice(address.lastIndexOf("@") + 1)] as const;
}

type Options = {
  store: Store;
  now: () => number;
  hold: number;
  agents: AgentProvider[];
  mailbox: () => { mail?: MailAdapter; binding?: string };
  valid: (item: Outgoing) => boolean;
  attachments: (item: Outgoing, signal: AbortSignal) => Promise<Mail["attachments"]>;
  reviewContext: (item: Outgoing) => { task: string; evidence: string[] };
  event: (event: OutboxEvent) => void;
  changed: () => void;
};

const unknown = "Gmail didn't confirm this one. Check your Sent folder.";
const day = 86_400_000;

function due(item: Outgoing, now: number) {
  if (item.pending || !item.approval || (item.waitUntil !== undefined && now < item.waitUntil)) return false;
  if (item.state === "approved") return now >= item.approval.sendAt;
  const last = item.sent.at(-1);
  const next = item.messages[item.sent.length];
  return item.state === "active" && last && next && now >= last.at + next.after * day;
}

function safe(item: Outgoing, settings: Settings) {
  const { name, headline } = settings.profile;
  const signature = item.kind === "application" ? name : [name, headline, settings.clients.address].join("\n");
  return z.email().safeParse(item.to).success && !!item.proof &&
    (item.kind === "application") === item.attachments && (!item.attachments || !!item.resumeId) &&
    (!item.sent.length ? (item.kind === "reply") === !!item.thread : !!item.thread) &&
    item.messages.length >= 1 && item.messages.length <= 3 &&
    item.messages.every((message, index) => index ? message.after > 0 : message.after === 0) &&
    (item.kind === "pitch" ? !!settings.clients.address.trim() : item.messages.length === 1) &&
    item.messages.every(({ subject, body }) => !!subject.trim() && !!body.trim() &&
      !/[\p{Cc}\u2028\u2029]/u.test(subject) && safeOutgoingText(subject, item.proof) &&
      safeOutgoingText(body, item.proof, signature));
}

export class Outbox {
  #options: Options;
  #db: Store;
  #controller?: AbortController;

  constructor(options: Options) {
    this.#db = options.store;
    this.#options = options;
    this.#db.atomic(() => {
      for (const item of this.#db.list("outbox")) {
        if (item.pending) this.#stop(item, unknown);
      }
    });
  }

  get busy() { return !!this.#controller; }
  cancel() { this.#controller?.abort(); }

  #get(id: string) {
    const item = this.#db.get("outbox", id);
    if (!item) throw new Error("This message is no longer available.");
    return item;
  }

  #save(item: Outgoing, type?: OutboxEvent["type"], text?: string) {
    this.#db.put("outbox", item);
    if (type) this.#options.event({ item, type, at: this.#options.now(), text });
  }

  #stop(item: Outgoing, stopped: string, type: OutboxEvent["type"] = "stopped", text?: string) {
    this.#save({ ...item, state: "stopped", pending: undefined, stopped }, type, text);
  }

  blocked(item: Pick<Outgoing, "to" | "kind" | "sent">) {
    const [address, domain] = recipientKeys(item.to);
    return this.#db.suppressed([address, domain]) || (!item.sent.length && item.kind !== "reply" &&
      (this.#db.suppressed(["first:" + domain]) || this.#db.hasDelivery("outreach-email-" + fingerprint(address))));
  }

  snapshot(item: Outgoing, settings?: Settings, history = this.#db.mailHistory()) {
    const { binding, mail } = this.#options.mailbox();
    const warning = warningFor(item, history);
    const fingerprint = outgoingFingerprint({ ...item, warning }, binding);
    const canApprove = !!binding && !!(item.kind === "reply" ? mail?.reply : mail?.sendOutreach) &&
      item.state === "waiting" && item.review?.verdict === "pass" && item.review.fingerprint === outgoingFingerprint(item, binding) &&
      !!settings && safe(item, settings) && !this.blocked(item) && this.#options.valid(item);
    return { ...item, warning, fingerprint, canApprove };
  }

  approve(items: { id: string; fingerprint: string }[]) {
    this.#db.atomic(() => {
      const at = this.#options.now();
      const settings = this.#db.settings();
      const history = this.#db.mailHistory();
      for (const { id, fingerprint } of items) {
        const item = this.#get(id);
        const current = this.snapshot(item, settings, history);
        if (!current.canApprove || current.fingerprint !== fingerprint) throw new Error("Check the latest message and mailbox before approving.");
        this.#save({ ...item, state: "approved", approval: { fingerprint, at, sendAt: at + this.#options.hold } });
      }
    });
  }

  undo(id: string) {
    this.#db.atomic(() => {
      const item = this.#get(id);
      if (item.state !== "approved" || item.pending) throw new Error("This message can no longer be undone.");
      this.#save({ ...item, state: "waiting", waitUntil: undefined, approval: undefined });
    });
  }

  invalidate(matches: (item: Outgoing) => boolean, reason: string) {
    for (const item of this.#db.list("outbox")) {
      if (!matches(item) || item.state === "stopped" || item.state === "done") continue;
      if (item.pending) this.cancel();
      else this.#stop(item, reason, "outdated");
    }
  }

  stop(id: string) {
    this.#db.atomic(() => {
      const item = this.#get(id);
      if (item.pending || item.state === "stopped" || item.state === "done") throw new Error("This message can no longer be stopped.");
      this.#stop(item, "You stopped this message.");
    });
  }

  edit(id: string, version: string, messages: Outgoing["messages"]) {
    this.#db.atomic(() => {
      const item = this.#get(id);
      if (item.version !== version || item.pending || !["waiting", "approved"].includes(item.state) ||
          (item.kind !== "pitch" && messages.length !== 1)) throw new Error("Reopen the latest message.");
      this.#save({ ...item, messages, version: crypto.randomUUID(), state: "waiting", waitUntil: undefined, review: undefined, approval: undefined });
    });
  }

  async review(id: string, version: string, signal: AbortSignal) {
    const item = this.#get(id);
    const settings = this.#db.settings();
    const { binding } = this.#options.mailbox();
    if (!settings || item.version !== version || item.state !== "waiting") throw new Error("Reopen the latest message.");
    if (!safe(item, settings)) throw new Error("Check the address and remove unconfirmed links and contact details.");
    const { provider, agent } = required(settings, "reviewer", this.#options.agents);
    if (!agent.access.includes("evidence") || !agent.access.includes("listing") ||
        !settings.profile.evidence.includes(item.proof)) throw new Error("Check the confirmed example and Reviewer access.");
    const key = outgoingFingerprint(item, binding);
    this.#db.update("outbox", id, current => ({ ...current, review: undefined }));
    const context = this.#options.reviewContext(item);
    const review = await reviewWork({
      task: "Check the " + item.kind + " for unsupported claims, invented promises and inappropriate contact details. " + context.task,
      work: JSON.stringify({ ...item.messages[0], followUps: item.messages.slice(1) }),
      evidence: [item.label, item.proof, ...context.evidence],
    }, provider, signal, agent);
    this.#db.update("outbox", id, current => {
      if (current.state !== "waiting" || outgoingFingerprint(current, this.#options.mailbox().binding) !== key) {
        throw new Error("The message changed during review.");
      }
      return { ...current, review: { ...review, fingerprint: key } };
    });
  }

  async sendDue() {
    if (this.busy || this.#db.outreach().paused) return;
    const { mail, binding } = this.#options.mailbox();
    if (!mail || !binding) return;
    const controller = this.#controller = new AbortController();
    try {
      const items = this.#db.list("outbox").reverse();
      for (const item of items) {
        if (controller.signal.aborted || this.#db.outreach().paused) break;
        const watching = item.kind === "pitch" && ["active", "done"].includes(item.state);
        if (watching || (item.kind === "reply" && due(item, this.#options.now()))) {
          if (!await this.#read(item, mail, binding, controller.signal)) continue;
        }
        if (due(item, this.#options.now())) await this.#send(item, mail, binding, controller.signal);
      }
    } finally {
      this.#controller = undefined;
    }
  }

  async #read(item: Outgoing, mail: MailAdapter, binding: string, signal: AbortSignal) {
    if (!item.thread || (item.sent.length && item.approval?.fingerprint !== outgoingFingerprint(item, binding))) return false;
    let result;
    try {
      if (!mail.readThread) throw new Error();
      result = await mail.readThread(item.thread, signal);
    } catch {
      if (!signal.aborted && !item.unreadable) this.#db.atomic(() => {
        const current = this.#get(item.id);
        if (current.state !== item.state) return;
        this.#save({ ...current, unreadable: true });
        this.#db.put("activity", { at: this.#options.now(), error: true, title: "Reply check unavailable",
          detail: item.label + " · Mail will wait until Kite can read the thread." });
      });
      if (!signal.aborted && !item.unreadable) this.#options.changed();
      return false;
    }
    if (signal.aborted) return false;
    const { status, latest } = result;
    if (status === "none" || status === "acknowledged") return true;
    // An answer may address the original reply, never a newer message or an opt-out.
    if (item.kind === "reply" && (status === "reply" || status === "screening") &&
        latest && latest.at <= item.createdAt) return true;
    this.#db.atomic(() => {
      const current = this.#get(item.id);
      const [address, domain] = recipientKeys(current.to);
      const at = this.#options.now();
      if (status === "optout") this.#db.suppress(domain, status, at);
      if (status === "optout" || status === "bounced") this.#db.suppress(address, status, at);
      if (current.state !== item.state) return;
      this.#stop(current, "Received " + status + ".", status === "screening" ? "reply" : status, latest?.text);
    });
    this.#options.changed();
    return false;
  }

  async #send(item: Outgoing, mail: MailAdapter, binding: string, signal: AbortSignal) {
    let attachments: Mail["attachments"];
    if (item.attachments) {
      try {
        attachments = await this.#options.attachments(item, signal);
        if (attachments?.length !== 2) throw new Error();
      } catch {
        if (!signal.aborted) this.#db.atomic(() => {
          const current = this.#get(item.id);
          if (current.version === item.version && due(current, this.#options.now())) this.#stop(current, "Check the opening, résumé and cover letter.");
        });
        this.#options.changed();
        return;
      }
    }
    const claim = this.#db.atomic(() => {
      const current = this.#get(item.id);
      const at = this.#options.now();
      if (signal.aborted || this.#db.outreach().paused || !due(current, at) || current.version !== item.version) return;
      const settings = this.#db.settings();
      const key = outgoingFingerprint(current, binding);
      if (binding !== this.#options.mailbox().binding ||
          outgoingFingerprint(item, binding) !== key || current.review?.fingerprint !== key || current.review.verdict !== "pass" ||
          !settings || !safe(current, settings) || !this.#options.valid(current)) {
        this.#stop(current, "The message, permissions or recipient changed.");
        return;
      }
      const warning = current.sent.length ? undefined : warningFor(current, this.#db.mailHistory());
      if (current.approval?.fingerprint !== outgoingFingerprint({ ...current, warning }, binding)) {
        this.#save({ ...current, state: "waiting", approval: undefined, waitUntil: undefined });
        return;
      }
      if (this.blocked(current)) {
        this.#stop(current, "This address or company is already contacted or suppressed.");
        return;
      }
      const first = !current.sent.length && current.kind !== "reply";
      if (first ? !mail.sendOutreach : !current.thread || !mail.reply) {
        this.#stop(current, "Check the mailbox and thread.");
        return;
      }
      const [address, domain] = recipientKeys(current.to);
      const delivery = first ? "email-" + fingerprint(address) : "reply-" + current.id + "-" + current.sent.length;
      const limit = 5;
      if (!this.#db.claimOutreach(delivery, current.label, at, limit)) {
        const waitUntil = this.#db.nextOutreachSlot(limit);
        if (waitUntil && waitUntil > at) {
          this.#save({ ...current, waitUntil });
          this.#db.put("activity", { at, error: false, title: "Daily outreach limit reached",
            detail: current.label + " · The next slot opens at " + new Date(waitUntil).toLocaleString() + "." });
        } else this.#stop(current, "This delivery has already been attempted.");
        return;
      }
      if (first) this.#db.suppress("first:" + domain, "First contact", at);
      const pending = "outreach-" + delivery;
      this.#save({ ...current, pending, waitUntil: undefined });
      return { first, pending, domain, current };
    });
    if (!claim) { this.#options.changed(); return; }
    const { current, first, pending, domain } = claim;
    const { subject, body } = current.messages[current.sent.length]!;
    const message = { subject, body, to: current.to, attachments };
    let receipt: MailReceipt;
    try {
      receipt = first ? await mail.sendOutreach!(message, signal) : await mail.reply!(current.thread!, message, signal);
    } catch (error) {
      this.#db.atomic(() => {
        const failed = error instanceof AttachmentError;
        this.#db.recordDelivery(pending, failed ? "failed" : "unknown");
        if (failed && first) {
          this.#db.releaseContact(domain);
        }
        this.#stop(this.#get(item.id), failed ? error.message : unknown);
      });
      this.#options.changed();
      return;
    }
    this.#db.atomic(() => {
      this.#db.recordDelivery(pending, mail.mode === "live" ? "confirmed" : "simulated", receipt.id);
      const saved = this.#get(item.id);
      const sent = [...saved.sent, { at: this.#options.now(), id: receipt.id }];
      const done = sent.length === saved.messages.length;
      const next: Outgoing = { ...saved, pending: undefined, sent, thread: saved.thread ?? receipt.threadId,
        state: done ? "done" : "active", unreadable: undefined };
      // The first receipt supplies the thread. Bind subsequent sends to exactly that thread.
      const key = outgoingFingerprint({ ...current, thread: next.thread }, binding);
      next.approval = { ...saved.approval!, fingerprint: key };
      next.review = { ...saved.review!, fingerprint: key };
      this.#save(next, "sent");
      if (!done && !next.thread) this.#stop(next, "Gmail did not return a thread for follow-ups.");
      else if (done) this.#options.event({ item: next, type: "finished", at: this.#options.now() });
    });
    this.#options.changed();
  }
}
