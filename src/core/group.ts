import type { Store } from "../storage/store.ts";
import { contains } from "./match.ts";
import { dailySends, type Conversation, type Outreach, type Settings } from "./model.ts";
import { clean } from "./opening-key.ts";
import { SourceError, type GroupChat, type GroupMessage } from "./ports.ts";
import { fingerprint } from "./review.ts";

// A request waits this long for the user. An older message is never picked up.
export const requestLife = 86_400_000;
// Somebody for the work, or money for it. A wrong card costs the user a glance, a missed request costs the work.
const wanted = /\b(?:hir(?:e|ing)|freelanc\w*|contract\w*|devs?|developers?|engineers?|experts?|person|people|folks|some(?:one|body)|clients?|customers?|budget|fees?|pay(?:ing)?|paid|gigs?|projects?)\b|[$€£₹]\s?\d|\d\s?(?:[$€£₹]|(?:usd|eur|euros?|gbp|inr|dollars?)\b)/i;
// Somebody offers work, tells about the past, does not pay or wants no answer here.
const other = /\b(?:for hire|hire me|(?:anyone|who(?:['’]s| is)|was|were|not|\w+n['’]t|no longer) hiring|open to work|(?:^|i(?:['’]m| am) )available|i offer|looking for (?:\S+ ){0,2}(?:work|jobs?|roles?|gigs?|clients|opportunit\w+)|unpaid|volunteer\w*|intern(?:s|ships?)?|for free|free help|(?<!(?:not|n['’]t) )(?:hired|found (?:some(?:one|body)|(?:an?|our) (?:\S+ ){0,2}(?:dev\w*|engineer|freelancer|expert|person)))|(?:do not|don['’]?t) (?:reply|answer|respond|contact|write|message)|no bots)\b/i;

function requestedSkill(text: string, skills: string[]) {
  if (!wanted.test(text) || other.test(text)) return;
  const words = " " + clean(text) + " ";
  return skills.find(skill => contains(words, skill));
}

// What Kite knows about the group it may watch now, with the account it was allowed for
function conversations(db: Store) {
  const { group } = db.outreach();
  return db.list("conversations").filter(c => c.group === group?.id && (!c.request || c.request.account === group.account));
}

// The cards on Today. Earlier versions had more states, and nothing waits for the user in those.
export function waiting(db: Store) {
  return conversations(db).filter(c => ["open", "unknown", "handoff"].includes(c.status));
}

// One reply per person, ever, in whichever group. Conversations of earlier versions count too.
function written(db: Store, sender: string) {
  return db.list("conversations").some(c => c.status !== "open" && c.status !== "dismissed" && c.author === fingerprint([c.group, sender]));
}

// Puts a message that the person wrote after their request on its card. Returns whether the user has not seen it yet.
function addLater(db: Store, card: Conversation, { id, at, text }: GroupMessage) {
  const { request } = card;
  if (!request || !text || id === request.id || request.later?.some(m => m.id === id && m.text === text)) return false;
  request.later = [...(request.later ?? []).filter(m => m.id !== id), { id, at, text }].sort((a, b) => a.at - b.at);
  request.fingerprint = fingerprint([request.fingerprint, id, text]);
  db.put("conversations", card);
  return true;
}

// The account can change while Kite reads, so it is checked on both sides. Another one turns the group off.
async function read(chat: GroupChat, group: NonNullable<Outreach["group"]>, db: Store, signal: AbortSignal,
  since?: Pick<GroupMessage, "id" | "author" | "at">) {
  async function check() {
    if (fingerprint(await chat.account(signal)) === group.account) return;
    const consent = db.outreach();
    if (consent.group?.account === group.account) db.allow({ ...consent, group: undefined });
    throw new SourceError("Another WhatsApp account is linked now, so Kite turned the group off. Nothing was sent.");
  }
  await check();
  const messages = await chat.read(group.id, signal, since);
  await check();
  return messages;
}

// Finds requests and answers for the user. It never writes to the group.
export async function watchGroup(chat: GroupChat, db: Store, { name, skills }: Settings["profile"], now: () => number,
  signal: AbortSignal, report: (title: string, detail: string) => void) {
  const { group, accounts = [] } = db.outreach();
  if (!group) return;
  const messages = await read(chat, group, db, signal);
  if (signal.aborted || db.outreach().group?.since !== group.since) return;
  if (group.warned) db.allow({ ...db.outreach(), group: { ...group, warned: undefined } });
  const known = conversations(db);
  for (const m of messages) {
    const id = fingerprint([group.id, m.id]);
    const answered = m.quoted && known.find(c => c.lastReply === m.quoted);
    if (answered) {
      if (answered.heard?.includes(id)) continue;
      answered.status = "handoff";
      answered.heard = [...answered.heard ?? [], id];
      db.put("conversations", answered);
      report("WhatsApp answer needs you", answered.skill + " · " + (m.text ? "Someone answered Kite’s reply. Read it in the group."
        : "Someone answered Kite’s reply with something Kite can’t read. Open WhatsApp."));
      continue;
    }
    const card = known.find(c => c.request?.author === m.author && m.at >= c.at);
    if (card) { addLater(db, card, m); continue; }
    const author = fingerprint([group.id, m.author]);
    const skill = m.at > Math.max(group.since, now() - requestLife) && m.at <= now() && requestedSkill(m.text, skills);
    // Earlier versions kept a receipt by message and a request for no replies by account.
    if (!skill || known.some(c => c.id === id || (c.author === author && m.at <= c.at)) ||
        written(db, m.author) || db.hasDelivery("outreach-group-" + id) ||
        accounts.some(account => db.repliesStopped(fingerprint([group.id, account, m.author])))) continue;
    const reply = "Hi, I’m Kite, an automated assistant for " + name + ". This looks relevant to their " + skill +
      " work. What would you like the first version to do?";
    const conversation: Conversation = { id, group: group.id, author, skill, at: m.at, status: "open", request: { id: m.id, author: m.author,
      account: group.account, chat: m.chat, text: m.text, reply, fingerprint: fingerprint([m.id, m.author, m.text, reply]) } };
    db.put("conversations", conversation);
    known.push(conversation);
    report("WhatsApp request needs you", skill + " · Read it on Today and decide whether Kite replies.");
  }
}

// Sends the reply of the card on screen, if it shows everything the person wrote since. Returns whether WhatsApp confirmed it.
export async function sendReply(chat: GroupChat, id: string, shown: string, db: Store, now: () => number, signal: AbortSignal) {
  function open() {
    signal.throwIfAborted();
    const { group, paused } = db.outreach();
    const item = conversations(db).find(c => c.id === id);
    if (paused) throw new Error("Kite is paused. Nothing was sent.");
    if (!group || !item?.request || item.at <= now() - requestLife || item.at > now()) throw new Error("This request is no longer open.");
    if (item.request.fingerprint !== shown) throw new Error("This request changed. Read it again. Nothing was sent.");
    return { group, item, request: item.request };
  }
  const first = open();
  const messages = await read(chat, first.group, db, signal, { ...first.request, at: first.item.at }).catch(error => {
    throw error instanceof SourceError ? error : new Error("Kite couldn’t read the group, so nothing was sent. Check wacli and try again.");
  });
  const { group, item, request } = open();
  if (messages.find(m => m.id === request.id)?.text !== request.text) {
    db.put("conversations", { ...item, request: undefined, status: "dismissed" });
    throw new Error("This message was changed or deleted in the group. Kite closed the request and sent nothing.");
  }
  if (messages.filter(m => addLater(db, item, m)).length) throw new Error("They wrote something new, so nothing was sent. Read it on the card and decide again.");
  if (written(db, request.author)) throw new Error("Kite has already written to this person. Nothing was sent.");
  // The claim comes first, so a crash or a lost receipt never leads to a second reply.
  const key = "group-" + fingerprint(request.author);
  db.atomic(() => {
    if (!db.claimOutreach(key, "WhatsApp · " + item.skill, now(), dailySends)) throw new Error(`Kite has used its ${dailySends} sends in 24 hours. Send this one later.`);
    db.put("conversations", { ...item, request: undefined, status: "unknown" });
  });
  try {
    const receipt = await chat.reply(group.id, request.id, request.reply);
    db.atomic(() => {
      db.recordDelivery("outreach-" + key, "confirmed", receipt);
      db.put("conversations", { ...item, request: undefined, status: "answered", lastReply: receipt });
    });
    return true;
  } catch {
    db.recordDelivery("outreach-" + key, "unknown");
    return false;
  }
}
