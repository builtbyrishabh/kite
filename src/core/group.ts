import type { Store } from "../storage/store.ts";
import type { Conversation, Outreach } from "./model.ts";
import type { GroupChat } from "./ports.ts";
import { fingerprint } from "./review.ts";

// Ends the current request. "Sorted, thanks" says nothing about the next one.
const stop = /\b(stop|unsubscribe|no thanks|do not|don['’]?t|no longer|not interested|closed|filled|sorted|found someone|no bots)\b/i;
// Asks for silence from now on. "Stop by the office" doesn't.
const optOut = /(?:^|[.!?\n])\W*(?:please\W+)?(?:stop(?! by\b)|unsubscribe)\b|\bno bots\b|\b(?:unsubscribe|stop (?:contacting|messaging|replying to)|(?:do not|don['’]?t) (?:contact|message|reply to)) me\b/i;
const privateRequest = /\b(dms?|pm|inbox|privately|in private|private message|direct message|email me|message me|ping me)\b/i;
const request = /\b(need|looking for|seeking|hiring|can someone|anyone (?:here|available|able))\b/i;
const commercial = /\b(paid|budget|contract|freelancer?|hiring|hire)\b|[$₹€£]\s*\d/i;
const needsDecision = /[?]|\b(price|rate|cost|quote|call|meeting|sign|terms|payment|deadline|budget)\b/i;
const seekingWork = /\b(?:anyone (?:here )?hiring|open to work|hire me)\b|\b(?:need|looking for|seeking)\b[^\n!?]{0,55}\b(?:jobs?|roles?|work(?!\s+on)|gigs?|openings?|opportunit(?:y|ies)|clients?|referrals?)\b/i;

export async function qualifyGroup(chat: GroupChat, group: NonNullable<Outreach["group"]>, db: Store,
  skills: string[], now: number, signal: AbortSignal, report: (title: string, detail: string) => void) {
  if (fingerprint(await chat.account(signal)) !== group.account) throw new Error("Account changed");
  const messages = await chat.read(group.id, signal);
  const threads = db.list("conversations").filter(c => c.group === group.id);
  const fresh = messages.filter(m => m.at > Math.max(group.since, now - 3_600_000) && m.at <= now)
    .sort((a, b) => a.at - b.at);
  // An opt-out outlives the hour a request stays open. Record it before any reply.
  const stopKey = (author: string) => fingerprint([group.id, group.account, author]);
  for (const m of messages) {
    if (m.at > group.since && optOut.test(m.text)) db.stopReplies(stopKey(m.author));
  }
  // Respect a separate stop or “DM me” message on either side of a request.
  const blocked = new Set(fresh.filter(m => stop.test(m.text)).map(m => m.author));
  const privateOnly = new Set(fresh.filter(m => privateRequest.test(m.text)).map(m => m.author));
  for (const m of fresh) {
    signal.throwIfAborted();
    const author = fingerprint([group.id, m.author]);
    const previous = threads.find(c => c.author === author && c.status !== "finished");
    const id = fingerprint([group.id, m.id]);
    if (threads.some(c => c.id === id)) continue;
    if (previous?.status === "stopped") continue;
    const silenced = db.repliesStopped(stopKey(m.author));
    if (silenced || blocked.has(m.author)) {
      if (previous) {
        previous.status = silenced ? "stopped" : "finished";
        db.put("conversations", previous);
      }
      continue;
    }
    if (previous?.status === "handoff" || previous?.status === "unknown") continue;
    const privateContact = privateOnly.has(m.author);
    let conversation: Conversation;
    let body: string;
    if (previous) {
      if (previous.at >= m.at || (!privateContact && (!m.quoted || previous.lastReply !== m.quoted))) continue;
      conversation = previous;
      body = "Thanks. Is there a target date for the first working version?";
    } else {
      if (m.quoted || !request.test(m.text) || !commercial.test(m.text) || seekingWork.test(m.text) ||
          /\b(unpaid|free|volunteer|internship|for hire|available for|not hiring)\b/i.test(m.text)) continue;
      const skill = skills.find(s => s.length >= 2 && /^[\w.+# -]+$/.test(s) &&
        (" " + m.text.toLowerCase().replace(/\.(?!\w)|[^\w.+#-]+/g, " ") + " ").includes(" " + s.toLowerCase() + " "));
      if (!skill) continue;
      conversation = { id, group: group.id, author, skill, at: m.at, status: "unknown" };
      body = "Hi, I’m Kite, an automated assistant for " + db.settings()!.profile.name +
        ". This looks relevant to their " + skill + " work. What would you like the first version to do?";
    }
    if (privateContact || (previous && (previous.status === "timing" || needsDecision.test(m.text)))) {
      conversation.status = "handoff";
      conversation.at = m.at;
      db.put("conversations", conversation);
      if (!previous) threads.push(conversation);
      report("WhatsApp reply needs you", conversation.skill + (privateContact
        ? " · Private contact requested. Check the group before responding."
        : " · Check the group for scope or commercial terms."));
      continue;
    }
    const key = "group-" + id;
    if (!db.claimOutreach(key, "WhatsApp · " + conversation.skill, now, 5)) continue;
    conversation.status = "unknown";
    conversation.at = m.at;
    db.put("conversations", conversation);
    if (!previous) threads.push(conversation);
    try {
      const receipt = await chat.reply(group.id, m.id, body, signal);
      conversation.lastReply = receipt;
      conversation.status = previous ? "timing" : "scope";
      db.recordDelivery("outreach-" + key, "confirmed", receipt);
      report("WhatsApp reply sent", conversation.skill + (previous ? " · Asked about timing" : " · Asked about scope"));
    } catch {
      db.recordDelivery("outreach-" + key, "unknown");
      report("WhatsApp delivery unconfirmed", "Check the group. Kite will not retry.");
    }
    db.put("conversations", conversation);
  }
}
