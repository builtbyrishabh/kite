import type { Store } from "../storage/store.ts";
import type { Conversation, Outreach } from "./model.ts";
import type { GroupChat, GroupMessage } from "./ports.ts";
import { fingerprint } from "./review.ts";

const hour = 3_600_000;
const stop = /\b(stop|unsubscribe|no thanks|do not|don['’]?t|no longer|not interested|closed|filled|sorted|found someone|no bots)\b/i;
const privateRequest = /\b(dms?|pm|inbox|privately|in private|private message|direct message|email me|message me|ping me)\b/i;
const request = /\b(need|looking for|seeking|hiring|can someone|anyone (?:here|available|able))\b/i;
const commercial = /\b(paid|budget|contract|freelancer?|hiring|hire)\b|[$₹€£]\s*\d/i;
const seekingWork = /\b(?:anyone (?:here )?hiring|open to work|hire me)\b|\b(?:need|looking for|seeking)\b[^\n!?]{0,55}\b(?:jobs?|roles?|work(?!\s+on)|gigs?|openings?|opportunit(?:y|ies)|clients?|referrals?)\b/i;
const unpaid = /\b(unpaid|free|volunteer|internship|for hire|available for|not hiring)\b/i;

function requestedSkill({ text, quoted }: GroupMessage, skills: string[]) {
  if (quoted || !request.test(text) || !commercial.test(text) || seekingWork.test(text) || unpaid.test(text)) return;
  const words = " " + text.toLowerCase().replace(/\.(?!\w)|[^\w.+#-]+/g, " ") + " ";
  return skills.find(s => s.length >= 2 && /^[\w.+# -]+$/.test(s) && words.includes(" " + s.toLowerCase() + " "));
}

// Kite writes to each person in a group once, ever. Everything they say next is the user's to answer.
export async function qualifyGroup(chat: GroupChat, group: NonNullable<Outreach["group"]>, db: Store,
  skills: string[], now: number, signal: AbortSignal, report: (title: string, detail: string) => void) {
  if (fingerprint(await chat.account(signal)) !== group.account) throw new Error("Account changed");
  const messages = (await chat.read(group.id, signal)).filter(m => m.at <= now).sort((a, b) => a.at - b.at);
  const conversations = db.list("conversations").filter(c => c.group === group.id);
  const handOver = (conversation: Conversation, news: GroupMessage[],
    reason = news.length === 1 ? "New message" : news.length + " new messages") => {
    const latest = news.at(-1);
    if (!latest) return;
    db.put("conversations", { ...conversation, at: latest.at, status: "handoff" });
    report("WhatsApp reply needs you", conversation.skill + " · " + reason + ". Check the group before responding.");
  };
  for (const [person, said] of Map.groupBy(messages, m => m.author)) {
    signal.throwIfAborted();
    // The user can turn replies off while one is on its way.
    if (db.outreach().group?.since !== group.since) return;
    const author = fingerprint([group.id, person]);
    // The same message can come back under a new sender ID.
    const ids = said.map(m => fingerprint([group.id, m.id]));
    const previous = conversations.find(c => c.author === author || ids.includes(c.id));
    if (previous) {
      handOver({ ...previous, author }, said.filter(m => m.at > previous.at));
      continue;
    }
    const recent = said.filter(m => m.at > group.since);
    const ask = recent.find(m => m.at > now - hour && requestedSkill(m, skills));
    const skill = ask && requestedSkill(ask, skills);
    if (!ask || !skill || db.repliesStopped(fingerprint([group.id, group.account, person]))) continue;
    // Respect a separate stop or “DM me” message on either side of the request.
    const around = recent.filter(m => m.at > ask.at - hour);
    if (around.some(m => stop.test(m.text))) continue;
    const conversation: Conversation = { id: fingerprint([group.id, ask.id]), group: group.id, author, skill, at: ask.at, status: "unknown" };
    if (around.some(m => privateRequest.test(m.text))) {
      handOver(conversation, said, "Private contact requested");
      continue;
    }
    const key = "group-" + author;
    const claimed = db.atomic(() => {
      if (!db.claimOutreach(key, "WhatsApp · " + skill, now, 5)) return false;
      db.put("conversations", conversation);
      return true;
    });
    if (!claimed) continue;
    try {
      const receipt = await chat.reply(group.id, ask.id, "Hi, I’m Kite, an automated assistant for " + db.settings()!.profile.name +
        ". This looks relevant to their " + skill + " work. What would you like the first version to do?", signal);
      db.recordDelivery("outreach-" + key, "confirmed", receipt);
      conversation.status = "scope";
      db.put("conversations", conversation);
      report("WhatsApp reply sent", skill + " · Asked about scope");
    } catch {
      db.recordDelivery("outreach-" + key, "unknown");
      report("WhatsApp delivery unconfirmed", "Check the group. Kite will not retry.");
    }
    handOver(conversation, said.filter(m => m !== ask && m.at >= ask.at));
  }
}
