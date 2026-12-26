import { isDeepStrictEqual } from "node:util";
import { checks, elsewhere, joinDomains, readConversation, recipientKeys, watched } from "./mail-threads.ts";
import { textProblem } from "./outgoing-text.ts";
import type { Store } from "../storage/store.ts";
import { companyKey } from "./opening-key.ts";
import { dailySends, type Settings } from "./model.ts";
import { MailNotSent, type ThreadState, type AgentProvider, type MailAdapter, type MailFile, type MailPdfs, type MailReceipt } from "./ports.ts";
import { required, withoutPrivate } from "./specialists.ts";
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
  title?: string;
  listing?: string;
  mailbox?: string;
  sender?: string; // The address it goes out from. An approval covers no other.
  answering?: string;
  originalTo?: string;
  inbound?: string;
  checkedAt?: number;
  problem?: string;
  retryAt?: number;
  unreadableSince?: number;
  unconfirmedAt?: number;
  invalidated?: string;
}

export interface OutboxEvent {
  item: Outgoing; // As stored after the change
  type: "sent" | "reply" | "optout" | "bounced" | "declined" | "stopped" | "outdated" | "finished" | "screening" | "unclear" | "acknowledged";
  at: number;
  latest?: ThreadState["latest"];
}

export function outgoingFingerprint(item: Outgoing & { warning?: string }, binding: string | undefined) {
  const key = fingerprint([
    item.kind, item.owner, item.proof, item.source, item.to,
    item.messages.map(({ subject, body, after }) => [subject, body, after]),
    item.attachments, item.resumeId, binding, item.thread, item.version, item.answering, item.originalTo, item.listing, item.title, item.label,
  ]);
  return item.warning ? fingerprint([key, item.warning]) : key;
}

function warningFor(item: Outgoing, history: ReturnType<Store["mailHistory"]>) {
  if (item.sent.length || !["waiting", "approved"].includes(item.state)) return;
  if (item.kind === "reply") {
    const first = item.originalTo;
    if (!first || first.toLowerCase() === item.to.toLowerCase()) return;
    const domain = recipientKeys(first)[1];
    if (domain && domain === recipientKeys(item.to)[1]) return;
    return `This reply came from ${item.to} instead of ${first}. Check that you know the sender.`;
  }
  const company = companyKey(item.label);
  const keys = [item.to.toLowerCase(), recipientKeys(item.to)[0]].map(to => "outreach-email-" + fingerprint(to));
  const prior = history.find(row => keys.includes(row.key) ||
    (company && companyKey(row.label.replace(/^Application · /, "")) === company));
  if (!prior) return;
  const date = new Date(prior.at).toLocaleDateString("en-US", { dateStyle: "long" });
  const verb = prior.status === "unknown" ? "may already have emailed" : "already emailed";
  const target = keys.includes(prior.key) ? "this address" : "this company";
  return `Kite ${verb} ${target} on ${date}. Check your Sent folder before you approve.`;
}

type Options = {
  store: Store;
  now: () => number;
  hold: number;
  agents: AgentProvider[];
  mailbox: () => { mail?: MailAdapter; binding?: string };
  valid: (item: Outgoing) => boolean;
  attachments: (item: Outgoing, signal: AbortSignal) => Promise<MailPdfs | undefined>;
  reviewContext: (item: Outgoing) => { task: string; evidence: string[] };
  event: (event: OutboxEvent) => void;
  changed: () => void;
};

const unknown = "Gmail didn't confirm this one. Check your Sent folder.";
const unnamed = "Kite couldn’t check which Gmail address this goes out from. It asks Gmail again every 15 minutes.";
const day = 86_400_000;

// When the daily limit leaves room again. Sends: newest first.
function nextSlot(sends: number[]) {
  const oldest = sends[dailySends - 1];
  return oldest === undefined ? 0 : oldest + day;
}

// Some days after the last message, or never if there is none left to send.
function follows({ messages, sent }: Outgoing) {
  const last = sent.at(-1);
  const next = messages[sent.length];
  return !next ? Infinity : last ? last.at + next.after * day : 0;
}

// The next message also waits for the time to undo and for any delay.
function planned(item: Outgoing) {
  const { approval, retryAt = 0, state } = item;
  return approval && (state === "approved" || state === "active") ? Math.max(retryAt, approval.sendAt, follows(item)) : Infinity;
}

export function due(item: Outgoing, now: number) {
  return !item.pending && now >= planned(item);
}

// Conversations go first, then the message that waits longest. Items: oldest first.
function inOrder(items: Outgoing[]) {
  return items.toSorted((a, b) => Number(!!b.thread) - Number(!!a.thread));
}

export class Outbox {
  #options: Options;
  #db: Store;
  #controller?: AbortController;
  #limitNotice?: number;
  #resumeAt = 0;
  #lookup?: AbortController;
  #askAt = 0;
  account?: string | null; // The address Gmail named last. Undefined: not asked yet. Null: no answer.

  constructor(options: Options) {
    this.#db = options.store;
    this.#options = options;
    this.#db.atomic(() => {
      joinDomains(this.#db);
      for (const item of this.#db.list("outbox")) {
        if (item.unconfirmedAt !== undefined) this.#resumeAt = Math.max(this.#resumeAt, item.unconfirmedAt + 3_600_000);
      }
      this.#settle();
    });
  }

  get busy() { return !!this.#controller; }
  cancel() { this.#controller?.abort(); this.#lookup?.abort(); this.#askAt = 0; }

  // Only Gmail knows whose mailbox it is. The latest question counts.
  async findAccount() {
    const { mail, binding } = this.#options.mailbox();
    if (!mail || !binding) return;
    this.#lookup?.abort();
    const { signal } = this.#lookup = new AbortController();
    const account = await mail.account(signal).catch(() => null);
    if (signal.aborted) return;
    this.account = account;
    this.#askAt = this.#options.now() + 900_000;
    this.#options.changed();
    return account;
  }

  // Nothing is under way when Kite starts or a check begins. A message still being sent then has lost its receipt.
  #settle() {
    const lost = this.#db.list("outbox").filter(item => item.pending);
    for (const item of lost) this.#stop(item, unknown);
    return lost.length > 0;
  }

  #get(id: string) {
    const item = this.#db.get("outbox", id);
    if (!item) throw new Error("This message is no longer available.");
    return item;
  }

  #save(item: Outgoing, type?: OutboxEvent["type"]) {
    this.#db.put("outbox", item);
    if (type) this.#options.event({ item, type, at: this.#options.now() });
  }

  #log(item: Outgoing, title: string, reason: string, error = false) {
    this.#db.put("activity", { at: this.#options.now(), title, detail: item.label + " · " + reason, error });
  }

  #stop(item: Outgoing, stopped: string, type: OutboxEvent["type"] = "stopped") {
    if (stopped === unknown) {
      this.#db.recordDelivery(item.pending!, "unknown");
      item.unconfirmedAt = this.#options.now();
      this.#resumeAt = item.unconfirmedAt + 3_600_000;
    }
    this.#save({ ...item, state: "stopped", pending: undefined, problem: undefined, retryAt: undefined, unreadableSince: undefined, stopped,
      invalidated: type === "outdated" ? stopped : undefined }, type);
    this.#log(item, stopped === unknown ? "Delivery unconfirmed" : "Email stopped", stopped, stopped === unknown);
  }

  #withdraw(item: Outgoing, problem?: string) {
    this.#save({ ...item, state: "waiting", retryAt: undefined, unreadableSince: undefined, approval: undefined, problem });
    if (item.approval) this.#log(item, "Approval withdrawn", problem ?? "Check the message before approving again.");
  }

  blocked(item: Pick<Outgoing, "to" | "kind" | "sent">) {
    const [address, domain] = recipientKeys(item.to);
    return this.#db.suppressed([address, domain].filter(Boolean)) || (!item.sent.length && item.kind !== "reply" &&
      ((!!domain && this.#db.suppressed(["first:" + domain])) || this.#db.hasDelivery("outreach-email-" + fingerprint(address))));
  }

  // Ends only when Gmail answers or the user connects the other account.
  #wrongAccount(item: Outgoing) {
    if (item.mailbox && item.mailbox !== this.#options.mailbox().binding) return "Reconnect the original Gmail account to use this conversation.";
    if (this.account === null) return unnamed;
    if (elsewhere(item, this.account)) return `This conversation is in ${item.sender}, but Gmail is now connected as ${this.account}.`;
  }

  #problem(item: Outgoing, settings?: Settings, valid = this.#options.valid) {
    const { binding, mail } = this.#options.mailbox();
    if (!binding || !mail) return "Connect Gmail before approving this message.";
    const wrong = this.#wrongAccount(item);
    if (wrong) return wrong;
    if (this.blocked(item)) return "This address or company was already contacted or asked to stop, so skip this message.";
    if (!settings || !valid(item)) return item.kind === "application"
      ? "The opening or application is no longer eligible, so check its current status."
      : "Check your client settings and the company’s status before writing again.";
    if (item.state === "waiting") {
      const problem = textProblem(item, settings);
      if (problem) return problem;
    }
    if (item.review?.fingerprint !== outgoingFingerprint(item, binding)) return "Check it again before you approve it.";
    if (item.review.verdict !== "pass") return "The text needs an edit before you can approve it.";
  }

  // When each approved or due message leaves if nobody answers. Follow-ups take their place in the daily limit too.
  slots(items: Outgoing[]) {
    const now = this.#options.now();
    const sends = this.#db.latestOutreach(dailySends);
    const slots = new Map<string, number>();
    let queue = items.filter(item => !item.pending && planned(item) < Infinity).reverse();
    const open = new Set(queue.filter(item => item.state === "approved" || due(item, now)).map(item => item.id));
    while (open.size) {
      const at = Math.max(now, this.#resumeAt, nextSlot(sends), Math.min(...queue.map(planned)));
      const [next] = inOrder(queue.filter(item => planned(item) <= at));
      if (!next) break;
      if (open.delete(next.id)) slots.set(next.id, at);
      sends.push(at);
      sends.sort((a, b) => b - a);
      const sent: Outgoing = { ...next, state: "active", sent: [...next.sent, { at, id: "" }], thread: next.thread ?? next.id, retryAt: undefined };
      queue = queue.map(item => item === next ? sent : item).filter(item => planned(item) < Infinity);
    }
    return slots;
  }

  snapshot(item: Outgoing, settings?: Settings, history = this.#db.mailHistory(), valid = this.#options.valid, slot = 0) {
    const warning = warningFor(item, history);
    const fingerprint = outgoingFingerprint({ ...item, warning }, this.#options.mailbox().binding);
    const waiting = item.state === "waiting";
    let problem = waiting ? this.#problem(item, settings, valid) : undefined;
    let retryAt = item.retryAt;
    if (!item.pending && (item.state === "approved" || item.state === "active")) {
      const now = this.#options.now();
      const start = Math.max(now, planned(item));
      const held = !this.#options.mailbox().binding ? "Gmail isn’t connected, so Kite can’t send this message."
        : this.#db.outreach().paused ? "Resume Kite to send this message." : this.#wrongAccount(item);
      if (held) problem = held;
      else if (slot > Math.max(start, this.#resumeAt)) problem = "Held back by the daily outreach limit.";
      else if (this.#resumeAt > start) problem = "Kite waits an hour after an unconfirmed delivery.";
      else if (!item.problem && due(item, now)) problem = "Kite will try to send this message on the next check.";
      const later = Math.max(slot, this.#resumeAt);
      if (held) retryAt = undefined; // Nobody knows when that ends.
      else if (later > start) retryAt = later;
    }
    return { ...item, warning, fingerprint, retryAt, problem: problem ?? item.problem ?? item.stopped, canApprove: waiting && !problem };
  }

  // Sender: the address on the screen.
  approve(items: { id: string; fingerprint: string }[], sender?: string) {
    this.#db.atomic(() => {
      const at = this.#options.now();
      const settings = this.#db.settings();
      const history = this.#db.mailHistory();
      const { binding } = this.#options.mailbox();
      for (const { id, fingerprint } of items) {
        const item = this.#get(id);
        const current = this.snapshot(item, settings, history);
        if (!current.canApprove || current.fingerprint !== fingerprint || (this.account && this.account !== sender)) {
          throw new Error("Check the latest message and mailbox before approving.");
        }
        if (!this.account) throw new Error("Kite is still asking Gmail which address this goes out from. Try again in a moment.");
        this.#save({ ...item, state: "approved", mailbox: binding, sender, problem: undefined,
          approval: { fingerprint, at, sendAt: Math.max(at + this.#options.hold, follows(item)) } });
      }
    });
  }

  undo(id: string) {
    this.#db.atomic(() => {
      const item = this.#get(id);
      if (item.state !== "approved" || item.pending) throw new Error("This message can no longer be undone.");
      this.#withdraw(item, `You took this ${item.kind === "reply" ? "answer" : "email"} back. Tick it on Today to send it.`);
    });
  }

  invalidate(matches: (item: Outgoing) => boolean, reason: string) {
    for (const item of this.#db.list("outbox")) {
      if (!matches(item) || item.state === "stopped" || item.state === "done") continue;
      if (item.pending) this.#save({ ...item, invalidated: reason });
      else this.#stop(item, reason, "outdated");
      this.#controller?.abort(); // Its files may be on their way.
    }
  }

  stop(id: string, reason = "You stopped this message.") {
    this.#db.atomic(() => {
      const item = this.#get(id);
      if (item.pending || item.state === "stopped" || item.state === "done") throw new Error("This message can no longer be stopped.");
      this.#stop(item, reason);
    });
  }

  edit(id: string, version: string, messages: Outgoing["messages"]) {
    this.#db.atomic(() => {
      const item = this.#get(id);
      if (item.version !== version || item.pending || !["waiting", "approved"].includes(item.state) ||
          (item.kind !== "pitch" && messages.length !== 1)) throw new Error("Reopen the latest message.");
      const gone = item.sent.length;
      if (!isDeepStrictEqual(messages.slice(0, gone), item.messages.slice(0, gone))) throw new Error("What is already sent can’t change.");
      if (messages.length === gone) throw new Error("Keep one message to send, or skip this email.");
      this.#withdraw({ ...item, messages, version: crypto.randomUUID(), review: undefined }, item.problem);
    });
  }

  async review(id: string, version: string, signal: AbortSignal) {
    const item = this.#get(id);
    const settings = this.#db.settings();
    const { binding } = this.#options.mailbox();
    if (!settings || item.version !== version || item.state !== "waiting") throw new Error("Reopen the latest message.");
    const problem = textProblem(item, settings);
    if (problem) throw new Error(problem);
    const { provider, agent } = required(settings, "reviewer", this.#options.agents);
    if (!agent.access.includes("evidence") || !agent.access.includes("listing") ||
        !settings.profile.evidence.includes(item.proof)) throw new Error("Check the confirmed example and Reviewer access.");
    const key = outgoingFingerprint(item, binding);
    this.#db.update("outbox", id, current => ({ ...current, review: undefined }));
    const context = this.#options.reviewContext(item);
    const [first, ...followUps] = item.messages.map(message => ({ ...message, body: withoutPrivate(message.body, settings.clients.address) }));
    const review = await reviewWork({
      task: "Check the " + item.kind + " for unsupported claims, invented promises and inappropriate contact details. " +
        (item.sent.length ? `The first ${item.sent.length} of its messages are sent and can’t change, so judge only the others. ` : "") + context.task,
      work: JSON.stringify({ ...first, followUps }),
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
    if (this.busy) return;
    const { now, changed, event } = this.#options;
    if (this.#db.atomic(() => this.#settle())) changed();
    const { mail, binding } = this.#options.mailbox();
    if (!mail || !binding) return;
    const { signal } = this.#controller = new AbortController();
    const stopped = () => signal.aborted || this.#db.outreach().paused;
    try {
      // Gmail may answer again, or name the account of a blocked conversation.
      if (now() >= this.#askAt && (!this.account || this.#db.list("outbox").some(item => elsewhere(item, this.account) &&
        (["waiting", "approved", "active"].includes(item.state) || watched(item, now(), binding))))) await this.findAccount();
      const items = this.#db.list("outbox").reverse();
      const ready = inOrder(items.filter(item => due(item, now())));
      const checked = new Set<string>();
      for (const item of ready) {
        if (stopped()) return;
        if (!this.account) break;
        const waits = item.sender === this.account; // Approved for another sender, it needs no place: the claim withdraws it.
        if (waits && now() < this.#resumeAt) break;
        const slot = waits ? nextSlot(this.#db.latestOutreach(dailySends)) : 0;
        if (slot > now()) {
          if (this.#limitNotice !== slot) {
            this.#limitNotice = slot;
            this.#log(item, "Daily outreach limit reached", "The next slot opens at " + new Date(slot).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + ".");
            changed();
          }
          break;
        }
        if (item.thread) checked.add(item.id);
        const clear = !item.thread || (!this.#wrongAccount(item) && await readConversation(this.#db, item, mail, signal, now, event));
        const proceed = await this.#send(item, clear, mail, binding, signal);
        changed();
        if (!proceed) return;
      }
      const { account } = this;
      for (const item of checks(items.filter(i => !checked.has(i.id)), now(), binding, account)) {
        if (stopped() || this.account !== account) return;
        checked.add(item.id);
        await readConversation(this.#db, item, mail, signal, now, event);
      }
      if (checked.size) changed();
    } finally {
      this.#controller = undefined;
    }
  }

  // The one place that decides whether a message may leave. Clear: its conversation allows it.
  #claim(item: Outgoing, account: string, clear: boolean, signal: AbortSignal) {
    const current = this.#get(item.id);
    const at = this.#options.now();
    const { binding } = this.#options.mailbox();
    if (signal.aborted || this.#db.outreach().paused || current.version !== item.version || current.state !== item.state) return;
    // An approval covers one connection and the address behind it. Another mailbox can't read the conversation, so this comes first.
    if (current.mailbox && current.mailbox !== binding) return this.#stop(current, "Your mailbox changed.", "outdated");
    if (current.sender !== account) return this.#withdraw(current, current.sender
      ? `You approved this to go out from ${current.sender}, but Gmail was connected as ${account}. Check the sender and approve it again.`
      : "Kite now ties each approval to the address it goes out from. Check the sender and approve this again.");
    if (!clear || !due(current, at) || at < this.#resumeAt) return;
    const settings = this.#db.settings();
    const problem = this.#problem(current, settings);
    if (problem) return this.#stop(current, problem);
    const text = settings && textProblem(current, settings);
    if (text) return current.sent.length ? this.#stop(current, text) : this.#withdraw(current, text);
    const warning = warningFor(current, this.#db.mailHistory());
    if (current.approval?.fingerprint !== outgoingFingerprint({ ...current, warning }, binding)) {
      return this.#withdraw(current, "Check the earlier delivery in your Sent folder before approving again.");
    }
    const [address, domain] = recipientKeys(current.to);
    const first = !current.thread;
    // An incoming message gets one answer, however often it is drafted.
    const key = first ? "email-" + fingerprint(address) : "reply-" + (current.answering
      ? fingerprint([account, current.thread, current.answering]) : current.id + "-" + current.sent.length);
    this.#db.releaseFailed("outreach-" + key);
    if (!this.#db.claimOutreach(key, current.label, at, dailySends)) {
      if (this.#db.hasDelivery("outreach-" + key)) this.#stop(current, "This delivery has already been attempted.");
      return;
    }
    if (first && domain) this.#db.suppress("first:" + domain, "First contact", at);
    this.#save({ ...current, pending: "outreach-" + key, problem: undefined, retryAt: undefined });
    return current;
  }

  #failed(item: Outgoing, error: unknown) {
    const current = this.#get(item.id);
    if (current.pending) {
      if (!(error instanceof MailNotSent)) return this.#stop(current, unknown);
      this.#db.releaseDelivery(current.pending, current.thread ? undefined : recipientKeys(current.to)[1]);
    } else if (current.version !== item.version || !due(current, this.#options.now())) return;
    const released = { ...current, pending: undefined };
    if (current.invalidated) return this.#stop(released, current.invalidated, "outdated");
    if (error instanceof MailNotSent && error.retryAfter) {
      this.#save({ ...released, retryAt: this.#options.now() + error.retryAfter, problem: error.message });
      if (item.problem !== error.message) this.#log(item, "Email delayed", error.message);
    } else {
      this.#withdraw(released, error instanceof MailNotSent ? error.message : "Check both PDF files and approve again.");
    }
  }

  #receipt(id: string, mail: MailAdapter, mailbox: string, receipt: MailReceipt) {
    const saved = this.#get(id);
    this.#db.recordDelivery(saved.pending!, mail.mode === "live" ? "confirmed" : "simulated", receipt.id);
    const sent = [...saved.sent, { at: this.#options.now(), id: receipt.id }];
    const done = sent.length === saved.messages.length;
    const next: Outgoing = { ...saved, pending: undefined, sent, thread: saved.thread ?? receipt.threadId,
      state: done ? "done" : "active", mailbox, checkedAt: undefined };
    const key = outgoingFingerprint(next, mailbox);
    next.approval = { ...saved.approval!, fingerprint: key };
    next.review = { ...saved.review!, fingerprint: key };
    this.#save(next, "sent");
    if (done) this.#options.event({ item: next, type: "finished", at: this.#options.now() });
    else if (saved.invalidated) this.#stop(next, saved.invalidated, "outdated");
    else if (!next.thread) this.#stop(next, "Gmail did not return a thread for follow-ups.");
  }

  async #send(item: Outgoing, clear: boolean, mail: MailAdapter, binding: string, signal: AbortSignal) {
    let files: MailFile[] | undefined;
    if (item.attachments) {
      try {
        const pdfs = await this.#options.attachments(item, signal);
        files = pdfs && await mail.upload(pdfs, signal);
      } catch (error) {
        if (!signal.aborted) this.#db.atomic(() => this.#failed(item, error));
        return false;
      }
      if (!files) {
        if (!signal.aborted) this.#db.atomic(() => {
          const current = this.#get(item.id);
          if (current.version === item.version && due(current, this.#options.now())) this.#stop(current, "The opening changed or closed, so check the listing.");
        });
        return false;
      }
    }
    // Asked right before each send, after everything that takes time.
    const account = signal.aborted ? undefined : await this.findAccount();
    const current = account && this.#db.atomic(() => this.#claim(item, account, clear, signal));
    if (!current) return true;
    this.#options.changed(); // From here on, Undo is too late.
    const { subject, body } = current.messages[current.sent.length]!;
    const message = { subject, body, to: current.to };
    let receipt: MailReceipt;
    try {
      receipt = await (current.thread ? mail.reply(current.thread, message) : mail.sendOutreach(message, files));
    } catch (error) {
      this.#db.atomic(() => this.#failed(item, error));
      return false;
    }
    this.#db.atomic(() => this.#receipt(item.id, mail, binding, receipt));
    return true;
  }
}
