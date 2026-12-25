import type { Store } from "../storage/store.ts";
import { contains } from "./match.ts";
import type { Conversation, Outreach, Settings } from "./model.ts";
import { clean } from "./opening-key.ts";
import type { GroupChat, GroupMessage } from "./ports.ts";
import { fingerprint } from "./review.ts";

// A request waits this long for the user. An older message is never picked up.
export const requestLife = 86_400_000;
const states: Conversation["status"][] = ["open", "dismissed", "unknown", "answered", "handoff"];
// Somebody for the work, or money for it. A wrong card costs the user a glance, a missed request costs the work.
const wanted = /\b(?:hir(?:e|ing)|freelanc\w*|contract\w*|devs?|developers?|engineers?|experts?|person|people|folks|some(?:one|body)|clients?|customers?|budget|pay(?:ing)?|paid|gigs?|projects?)\b/i;
const offered = /\b(?:for hire|hire me|(?:anyone|who(?:['’]s| is)) hiring|open to work|(?:^|i(?:['’]m| am) )available|i offer|looking for (?:\S+ ){0,2}(?:work|jobs?|roles?|gigs?|clients|opportunit\w+))\b/i;
// What the same person can write after a request
const taken = /\b(?:filled|closed|taken|sorted|hired|found (?:some(?:one|body)|(?:an?|our) (?:\S+ ){0,2}(?:dev\w*|engineer|freelancer|expert|person))|no longer|not needed|never ?mind)\b/i;
const refused = /\b(?:stop|unsubscribe|no (?:bots?|thanks)|not interested|leave me alone|(?:do not|don['’]?t) (?:reply|answer|contact|message|write|dm))\b/i;

function requestedSkill(text: string, skills: string[]) {
  if (!wanted.test(text) || offered.test(text)) return;
  const words = " " + clean(text) + " ";
  return skills.find(skill => contains(words, skill));
}

// What Kite knows about the group it may watch now, with the account it was allowed for.
export function conversations(db: Store): Conversation[] {
  const group = db.outreach().group;
  return db.list("conversations")
    .filter(c => c.group === group?.id && (!c.request || c.request.account === group.account))
    // Earlier versions wrote by themselves and had more states. Those people count as answered.
    .map(c => states.includes(c.status) ? c : { ...c, status: "answered" });
}

// Nothing when another account is linked. Its messages say nothing about this group.
async function read(chat: GroupChat, group: NonNullable<Outreach["group"]>, signal: AbortSignal, after?: number) {
  if (fingerprint(await chat.account(signal)) === group.account) return chat.read(group.id, signal, after);
}

// One reply per person, ever. Earlier versions also kept the receipt by message, sometimes without a conversation.
function written(db: Store, { id, author }: Pick<Conversation, "id" | "author">) {
  return [author, id].some(key => db.hasDelivery("outreach-group-" + key));
}

// Finds requests and answers for the user. It never writes to the group.
export async function watchGroup(chat: GroupChat, db: Store, { name, skills }: Settings["profile"], now: number,
  signal: AbortSignal, report: (title: string, detail: string) => void) {
  const { group, accounts = [] } = db.outreach();
  if (!group) return;
  const messages = await read(chat, group, signal);
  if (signal.aborted || db.outreach().group?.since !== group.since) return;
  if (!messages || group.warned) db.allow({ ...db.outreach(), group: messages && { ...group, warned: undefined } });
  if (!messages) return report("WhatsApp group turned off", "Another account is linked now. Turn the group on again to use it.");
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
    const skill = m.at > Math.max(group.since, now - requestLife) && m.at <= now && requestedSkill(m.text, skills);
    if (!skill || known.some(c => c.id === id || (c.author === author && c.status !== "dismissed")) || written(db, { id, author }) ||
        accounts.some(account => db.repliesStopped(fingerprint([group.id, account, m.author])))) continue;
    const reply = "Hi, I’m Kite, an automated assistant for " + name + ". This looks relevant to their " + skill +
      " work. What would you like the first version to do?";
    const conversation: Conversation = { id, group: group.id, author, skill, at: m.at, status: "open", request: {
      id: m.id, account: group.account, chat: m.chat, text: m.text, reply, fingerprint: fingerprint([m.id, m.author, m.text, reply]) } };
    db.put("conversations", conversation);
    known.push(conversation);
    report("WhatsApp request needs you", skill + " · Read it on Today and decide whether Kite replies.");
  }
}

// What changed in the group since the user got the request
function news(messages: GroupMessage[], { group, author, at, request }: Conversation) {
  const original = messages.find(m => m.id === request?.id);
  if (!original || original.text !== request?.text || fingerprint([group, original.author]) !== author) return "gone";
  const later = messages.filter(m => m !== original && m.author === original.author && m.at >= at);
  return later.some(m => refused.test(m.text)) ? "refused" : later.some(m => taken.test(m.text)) ? "taken" : undefined;
}
const closed = {
  gone: "This message was changed or deleted in the group.",
  taken: "They wrote again, and it sounds like they no longer need someone.",
  refused: "They wrote again, and it sounds like they want no answer.",
};

// The user read this exact card and chose to send its reply. Returns whether WhatsApp confirmed it.
export async function sendReply(chat: GroupChat, id: string, shown: string, db: Store, now: () => number, signal: AbortSignal) {
  function open() {
    const { group, paused } = db.outreach();
    const item = conversations(db).find(c => c.id === id);
    if (paused) throw new Error("Kite is paused. Nothing was sent.");
    if (!group || !item?.request || item.at <= now() - requestLife || item.at > now() || written(db, item)) {
      throw new Error("This request is no longer open.");
    }
    if (item.request.fingerprint !== shown) throw new Error("This request changed. Read it again. Nothing was sent.");
    return { group, item, request: item.request };
  }
  const { group, item: { at } } = open();
  const messages = await read(chat, group, signal, at - 1000).catch(() => {
    throw new Error("Kite couldn’t read the group, so nothing was sent. Check wacli and try again.");
  });
  if (!messages) throw new Error("Another WhatsApp account is linked now. Nothing was sent.");
  const { item: { request: _, ...conversation }, item, request } = open();
  const reason = news(messages, item);
  if (reason) {
    db.put("conversations", { ...conversation, status: reason === "refused" ? "answered" : "dismissed" });
    throw new Error(closed[reason] + " Kite closed the request and sent nothing.");
  }
  // The claim comes first. A crash or a lost receipt must never lead to a second message.
  const key = "group-" + item.author;
  db.atomic(() => {
    if (!db.claimOutreach(key, "WhatsApp · " + item.skill, now(), 5)) throw new Error("Kite has used its five sends in 24 hours. Send this one later.");
    db.put("conversations", { ...conversation, status: "unknown" });
  });
  try {
    const receipt = await chat.reply(group.id, request.id, request.reply, signal);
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
