import type { Store } from "../storage/store.ts";
import type { Conversation, Settings } from "./model.ts";
import type { GroupChat, GroupMessage } from "./ports.ts";
import { fingerprint } from "./review.ts";

// A request waits this long for the user. An older message is never picked up.
export const requestLife = 86_400_000;
const states: Conversation["status"][] = ["open", "dismissed", "unknown", "answered", "handoff"];
const request = /\b(need|looking for|seeking|hiring|can someone|anyone (?:here|available|able))\b/i;
const commercial = /\b(paid|budget|contract|freelancer?|hiring|hire)\b|[$₹€£]\s*\d/i;
const seekingWork = /\b(?:anyone (?:here )?hiring|open to work|hire me)\b|\b(?:need|looking for|seeking)\b[^\n!?]{0,55}\b(?:jobs?|roles?|work(?!\s+on)|gigs?|openings?|opportunit(?:y|ies)|clients?|referrals?)\b/i;
const unpaid = /\b(unpaid|free|volunteer|internship|for hire|available for|not hiring)\b/i;

function requestedSkill({ text, quoted }: GroupMessage, skills: string[]) {
  if (quoted || !request.test(text) || !commercial.test(text) || seekingWork.test(text) || unpaid.test(text)) return;
  const words = " " + text.toLowerCase().replace(/\.(?!\w)|[^\w.+#-]+/g, " ") + " ";
  return skills.find(s => s.length >= 2 && /^[\w.+# -]+$/.test(s) && words.includes(" " + s.toLowerCase() + " "));
}

// What Kite knows about the group it may watch now, with the account it was allowed for.
export function conversations(db: Store): Conversation[] {
  const group = db.outreach().group;
  return db.list("conversations")
    .filter(c => c.group === group?.id && (!c.request || c.request.account === group.account))
    // Earlier versions wrote by themselves and had more states. Those people count as answered.
    .map(c => states.includes(c.status) ? c : { ...c, status: "answered" });
}

// Finds requests and answers for the user. It never writes to the group.
export async function watchGroup(chat: GroupChat, db: Store, { name, skills }: Settings["profile"], now: number,
  signal: AbortSignal, report: (title: string, detail: string) => void) {
  const { group } = db.outreach();
  if (!group) return;
  const messages = await chat.read(group.id, signal);
  if (signal.aborted || db.outreach().group?.since !== group.since) return;
  const known = conversations(db);
  for (const m of messages) {
    const id = fingerprint([group.id, m.id]);
    const answered = m.quoted && known.find(c => c.lastReply === m.quoted);
    if (answered) {
      if (answered.heard?.includes(id)) continue;
      answered.status = "handoff";
      answered.heard = [...answered.heard ?? [], id];
      db.put("conversations", answered);
      report("WhatsApp answer needs you", answered.skill + " · Someone answered Kite’s reply. Read it in the group.");
      continue;
    }
    const author = fingerprint([group.id, m.author]);
    const skill = m.at > Math.max(group.since, now - requestLife) && requestedSkill(m, skills);
    if (!skill || known.some(c => c.id === id || (c.author === author && c.status !== "dismissed")) ||
        db.repliesStopped(fingerprint([group.id, group.account, m.author]))) continue;
    const conversation: Conversation = { id, group: group.id, author, skill, at: m.at, status: "open", request: {
      id: m.id, account: group.account, chat: m.chat, text: m.text, reply: "Hi, I’m Kite, an automated assistant for " + name +
        ". This looks relevant to their " + skill + " work. What would you like the first version to do?" } };
    db.put("conversations", conversation);
    known.push(conversation);
    report("WhatsApp request needs you", skill + " · Read it on Today and decide whether Kite replies.");
  }
}

// The user read this exact reply and chose to send it. Returns whether WhatsApp confirmed it.
export async function sendReply(chat: GroupChat, id: string, db: Store, now: () => number, signal: AbortSignal) {
  const key = "group-" + id;
  const account = fingerprint(await chat.account(signal));
  const { request, ...conversation } = db.atomic(() => {
    signal.throwIfAborted();
    const at = now();
    const item = conversations(db).find(c => c.id === id);
    if (db.outreach().paused) throw new Error("Kite is paused. Nothing was sent.");
    if (!item?.request || item.at <= at - requestLife || db.hasDelivery("outreach-" + key)) throw new Error("This request is no longer open.");
    if (item.request.account !== account) throw new Error("The linked WhatsApp account changed. Nothing was sent.");
    if (!db.claimOutreach(key, "WhatsApp · " + item.skill, at, 5)) throw new Error("Kite has used its five sends in 24 hours. Send this one later.");
    // The claim comes first. A crash or a lost receipt must never lead to a second message.
    db.put("conversations", { ...item, request: undefined, status: "unknown" });
    return { ...item, request: item.request };
  });
  try {
    const receipt = await chat.reply(conversation.group, request.id, request.reply, signal);
    db.atomic(() => {
      db.recordDelivery("outreach-" + key, "confirmed", receipt);
      db.put("conversations", { ...conversation, status: "answered", lastReply: receipt });
    });
    return true;
  } catch {
    db.recordDelivery("outreach-" + key, "unknown");
    return false;
  }
}
