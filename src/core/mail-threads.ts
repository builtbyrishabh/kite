import type { Store } from "../storage/store.ts";
import { companyHost } from "./clients/qualify.ts";
import type { MailAdapter, ThreadState } from "./ports.ts";
import type { Outgoing, OutboxEvent } from "./outbox.ts";

const publicMail = /^(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|gmx|aol|fastmail|mail|yandex|tutanota|tuta|hey)\.(?:[a-z]{2,4}|co\.[a-z]{2}|com\.[a-z]{2})$/;
const regionalMail = new Set([
  "orange.fr", "free.fr", "laposte.net", "wanadoo.fr", "sfr.fr", "web.de", "t-online.de", "freenet.de",
  "comcast.net", "att.net", "verizon.net", "sbcglobal.net", "bellsouth.net", "cox.net", "earthlink.net",
  "btinternet.com", "sky.com", "virginmedia.com", "rediffmail.com", "zoho.com", "pm.me", "qq.com", "163.com",
]);

// The address and the company behind it. At a public mail provider, there is no company.
export function recipientKeys(to: string) {
  const address = to.toLowerCase().replace(/\+[^@]*(?=@)/, "");
  const domain = companyHost(address.slice(address.lastIndexOf("@") + 1));
  return [address, publicMail.test(domain) || regionalMail.has(domain) ? "" : domain] as const;
}

// Earlier versions blocked each part of a company's domain on its own.
export function joinDomains(store: Store) {
  for (const { key, reason, at } of store.suppressions()) {
    const [, first = "", host = ""] = /^(first:)?([^@]+)$/.exec(key) ?? [];
    if (host) store.suppress(first + companyHost(host), reason, at);
  }
}

const hour = 3_600_000;
const unavailable = "Kite can’t read this conversation and will check Gmail again later.";
const reasons = {
  acknowledged: "They sent an automatic reply, so Kite stopped follow-ups and will keep watching for an answer.",
  optout: "They asked not to be contacted again.",
  bounced: "Gmail could not deliver this email.",
  declined: "They declined this message.",
  reply: "They replied, so check the conversation before writing again.",
  screening: "They sent a screening request.",
  unclear: "Something arrived that doesn't look like a person's answer, so Kite stopped the follow-ups. Check it in Gmail, including Spam.",
};

// The conversation is in a mailbox that isn't connected now.
export function elsewhere({ sender, thread }: Outgoing, account?: string | null) {
  return !!thread && !!sender && !!account && sender !== account;
}

// Kite looks for answers until 30 days after the last email, also once everything is sent or stopped.
export function watched({ mailbox, sent, thread }: Outgoing, now: number, binding: string) {
  const last = sent.at(-1);
  return !!last && !!thread && (!mailbox || mailbox === binding) && now >= last.at && now - last.at <= 720 * hour;
}

// An account that Gmail didn’t name is no match.
export function checks(items: Outgoing[], now: number, binding: string, account?: string | null) {
  return items.filter(item => {
    if (!account || elsewhere(item, account) || !watched(item, now, binding)) return false;
    return item.checkedAt === undefined ||
      now - item.checkedAt >= (item.unreadableSince === undefined ? Math.max(hour, (item.checkedAt - item.sent.at(-1)!.at) / 12) : hour);
  }).sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0)).slice(0, 10);
}

export function suppress(store: Store, to: string, status: "optout" | "bounced", at: number) {
  const [address, domain] = recipientKeys(to);
  store.suppress(address, status, at);
  if (domain && status === "optout") store.suppress(domain, status, at);
}

const byHand = "Written by the user";

// A company that the user wrote to gets no first email from Kite.
export function recordContact(store: Store, domain: string, at: number) {
  store.suppress("first:" + domain, byHand, at);
}

// An earlier contact by email stays.
export function undoContact(store: Store, domain: string) {
  store.release("first:" + domain, byHand);
}

export function contacted(store: Store, domain: string) {
  return store.suppressed([domain, "first:" + domain]);
}

export async function readConversation(store: Store, item: Outgoing, mail: MailAdapter, signal: AbortSignal,
  now: () => number, event: (event: OutboxEvent) => void) {
  let result: ThreadState | undefined;
  try { result = await mail.readThread(item.thread!, signal); } catch { /* Keep the next message on hold. */ }
  if (signal.aborted) return false;
  return store.atomic(() => {
    const at = now();
    const current = store.get("outbox", item.id)!;
    if (current.version !== item.version || current.state !== item.state) return false;
    const checked = { ...current, checkedAt: at };
    if (!result) {
      if (item.problem !== unavailable) store.put("activity", { at, error: true, title: "Reply check unavailable", detail: item.label + " · " + unavailable });
      const unreadableSince = item.unreadableSince ?? at;
      if (at - unreadableSince >= 720 * hour && current.state !== "stopped") {
        const stopped = "Kite could not read this conversation for 30 days. Check it in Gmail.";
        const next: Outgoing = { ...checked, state: "stopped", stopped, problem: undefined, retryAt: undefined, unreadableSince: undefined };
        store.put("outbox", next);
        store.put("activity", { at, error: true, title: "Email stopped", detail: item.label + " · " + stopped });
        event({ item: next, type: "stopped", at });
      } else if (current.state === "stopped") store.put("outbox", { ...checked, problem: unavailable });
      else store.put("outbox", { ...checked, problem: unavailable, unreadableSince, retryAt: at + hour });
      return false;
    }
    const { status, latest, optouts = [] } = result;
    if (checked.problem === unavailable) {
      delete checked.problem;
      delete checked.unreadableSince;
      delete checked.retryAt;
    }
    const answering = item.kind === "reply" && !item.sent.length;
    const same = latest && latest.id === item.answering && latest.from === item.to.toLowerCase();
    const inbound = status + ":" + (latest?.id ?? "");
    const nobody = status === "acknowledged" || status === "unclear";
    // Gmail's latest excludes automatic messages. Only a matching human message can authorize an answer.
    const sameReply = same && (status === "reply" || status === "screening" || nobody);
    if (!answering && nobody && item.state !== "active") {
      const next = status === "unclear" ? { ...checked, inbound } : checked;
      store.put("outbox", next);
      if (item.kind === "application" || next.inbound !== current.inbound) event({ item: next, type: status, at });
      return false;
    }
    if ((!answering && status === "none") || (item.kind === "reply" && sameReply)) {
      store.put("outbox", checked);
      return true;
    }
    if (status === "bounced" || status === "optout") {
      suppress(store, item.to, status, at);
      if (item.originalTo && status === "optout") suppress(store, item.originalTo, status, at);
      for (const address of optouts) suppress(store, address, status, at);
    }
    const type = status === "none" || (answering && nobody) ? "stopped" : status;
    const stopped = type === "stopped" ? "The conversation changed, so check Gmail before answering." : reasons[type];
    const next: Outgoing = { ...checked, state: "stopped", stopped, retryAt: undefined, inbound };
    store.put("outbox", next);
    if (inbound !== current.inbound) {
      if (current.state !== "stopped" && type !== "unclear") store.put("activity", { at, error: false, title: "Email stopped", detail: item.label + " · " + stopped });
      event({ item: next, type, at, latest });
    }
    return false;
  });
}
