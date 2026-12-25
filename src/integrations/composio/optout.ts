import { messageLimit } from "./replies.ts";

const refusal = /^(?:please )?(?:no(?: thanks?| thank you| cheers)?|nope|remove|stop|nein danke|non merci|no gracias)[.!]*$/i;
const signature = /^(?:--|(?:Sent (?:from|with)|Get Outlook for) [^!?]+|(?:Regards|Cheers|Best|(?:Best|Kind) regards)|[\p{Lu}][\p{L}'-]*(?: [\p{Lu}][\p{L}'-]*){0,2})$/u;

// Newsletters end with these words too, so alone they count only where the answer starts.
const opening = /^(?:(?:no|nope|not interested|sorry|thanks?|thank you)[\s,.!]+)*(?:please )?(?:unsubscribe|opt[- ]?out)(?: please| thanks| thank you)*(?=[,.!\n]| [–—-] |$)/i;

// A request starts a sentence or a part of it. "Customers don't contact us any more" is not one.
const polite = String.raw`(?:(?:also|if possible|just|kindly|now|please|(?:can|could|will|would) you(?: mind)?|you (?:have to|must|need to|should)),? ){0,4}`;
const asked = String.raw`(?:(?:i|it|we)\b[^,]{0,30}? |would )?(?:(?:ask|asked|asking|like|need|request|told|want)(?: that)? you(?: (?:\w+ ){0,2}to)?|(?:appreciate|grateful|great|prefer)(?: it)? if you(?: could| would)?|if you (?:can|could|would)) `;
const lead = String.raw`(?:^|[,:] ?| [–—-] |\b(?:and|but|or|please|so|then) )${polite}(?:${asked}${polite})?`;

const us = String.raw`(?:me|us|(?:my|our) (?:colleagues|company|office|staff|team))\b`;
const mine = String.raw`(?:all )?(?:me|us|(?:my|our|this)(?: [\w-]+){1,3}|[^\s@]+@[^\s@]+)`;
const list = String.raw`(?:all|any|every|further|the|these|this|whatever|your)(?: (?:contact|distribution|e-?mail|further|mailing|marketing|outreach|sales|these|your)){0,3} (?:contacts|crm|database|e-?mails|lists?|mailings?|messages?|newsletters?|records|system)\b(?! (?:chain|of|thread)\b)`;
const end = String.raw`(?=\W*$|,| [–—-] | (?:immediately|now|please|thanks|thank you)\b)`;
const removal = new RegExp([
  lead + String.raw`(?:delete|erase|remove|take|unsubscribe) ${mine}(?: and ${mine})? (?:from|in|off|out of) ${list}`,
  lead + String.raw`(?:(?:remove|unsubscribe) (?:me|us|[^\s@]+@[^\s@]+)|opt (?:me|us) out|take (?:me|us) off)${end}`,
  lead + String.raw`(?:delete|erase) (?:all )?(?:my|our) (?:(?:contact|e-?mail|personal) )?(?:address|data|details|information)${end}`,
  String.raw`\bplease (?:unsubscribe(?: from ${list})?|opt out)${end}`,
  String.raw`\b(?:i|we)(?:'d)?(?: hereby)?(?: (?:want|wish|(?:would )?like) to)? (?:be (?:removed|taken off)|opt out|unsubscribe)(?:${end}| (?:from|of|off) (?:${list}|this${end}))`,
].join("|"), "i");

const stop = String.raw`(?<stop>cease(?: and desist)?(?: from)?|quit|refrain from|stop(?:ped)?)`;
const never = String.raw`(?:(?:did not|didn't|do not|don'?t|never|(?<=\b(?:mind|must|should|to|you) )not(?: to)?|would not|wouldn't)(?: ever)?|${stop})`;
const write = String.raw`(?:(?:approach|bother|contact|e-?mail|mail|messag|spam|writ)\w*|reach\w* out|get(?:ting)? in touch|follow\w* up)`;
const mail = String.raw`(?:(?:all|any|cold|further|marketing|more|other|sales|such|the|these|this|unsolicited|your) ){0,4}(?:anything(?: else)?|communications?|contact|correspondence|e-?mails?|mails?|messages?|newsletters?|offers)\b(?: from you(?:r \w+)?| like (?:that|these|this)| of this (?:kind|sort|type)| to ${us}){0,2}`;
const silence = new RegExp([
  lead + String.raw`${never} (?:(?:\w+ (?:and|or) )?${write}(?: (?:and|or) \w+)?(?: to| with)? ${us}|send(?:ing)? (?:(?:me|us) )?(?:${mail}|spam)` +
    String.raw`|(?!spam)${write}(?=\W*$| (?:again|any ?more|further|(?:to )?this (?:address|inbox|mailbox))\b))`,
  lead + String.raw`(?:(?:cease|discontinue|quit|stop) (?=all|any|the|these|this|your)|no (?=cold|further|marketing|more|sales|unsolicited))${mail}`,
  lead + String.raw`(?:leave ${us} alone|go away|(?<=\b(?:please|to) )stop(?: (?:it|now|that|this))?(?=\W*$))`,
  String.raw`\b(?:i|we) (?:really )?(?:do not|don't|no longer)(?: really)? (?:consent|want|wish)(?: to)? (?:be contacted|hear from you|(?:(?:get|receive) )?${mail})`,
  String.raw`\b(?:i|we)(?:'d|'m|'re| am| are| would)? (?:(?:(?:prefer|rather) )?not|(?:want|wish|like) to stop(?= \w+ (?:such|these|this|your)\b)|not interested in)(?: to)? (?:(?:be )?contacted|(?:get|getting|receive|receiving) ${mail})`,
].join("|"), "i");

// What follows in the sentence decides if the request is final or only about how, when or what they want to receive.
const forGood = /^(?:\W*$|,? (?:please|thank you|thanks)\b)|^[^,]*\b(?:again|any ?longer|any ?more|at all|ever|from now on|further|immediately|in (?:the )?future)\b(?! (?:before|by|if|on|unless|until|via)\b)|^,.*\b(?:(?:asked|told) you|no interest|not interested)\b/i;
const limited = /^ (?:an?|at \S+@|before|by|directly|during|every|in|on|over|the|through|till|today|tomorrow|until|via|while|yet)\b/i;

// "unsure" if the request may have a limit that these rules don't know.
export function optedOut(text: string, raw: string): "optout" | "unsure" | undefined {
  const plain = text.replaceAll("’", "'").replace(/^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[,!]\s*/iu, "").replace(/[“”"]/g, "");
  if (opening.test(plain)) return "optout";
  if (text.length <= 200) {
    const answer = plain.replaceAll(",", "");
    // A bare "no" under a quoted question can be an answer to that question.
    if (/^no[.!]*$/i.test(answer) && /^>[^\n]*\?\s+no[.!]*[ \t]*$/im.test(raw.slice(0, messageLimit))) return;
    const [first = "", ...rest] = answer.split("\n").map(line => line.trim()).filter(Boolean);
    if (refusal.test(first) && rest.length <= 3 && rest.every(line => line.length <= 60 && signature.test(line))) return "optout";
  }
  let result: "unsure" | undefined;
  // Mail programs break long lines, so a sentence can go on in the next one.
  for (const part of plain.replace(/\n(?<=[^\n]{50}\n)(?=\p{Ll})/gu, " ").split(/[.!?;](?=\s|$)|\n/)) {
    const sentence = part.trim();
    const conditional = /^(?:if|when)\b(?! (?:possible|you (?:can|could|would))\b)/i.test(sentence);
    if (!conditional && removal.test(sentence)) return "optout";
    let rest = sentence;
    for (let found = silence.exec(rest); found; found = silence.exec(rest)) {
      rest = rest.slice(found.index + found[0].length);
      const next = rest.slice(0, 200);
      const clear = forGood.test(next) || (found.groups?.stop && /^(?:,| (?:about|regarding|with)\b)/.test(next));
      if (clear && !conditional && !/@|\b(?:call|instead|phone)\b/.test(next)) return "optout";
      if (!limited.test(next)) result = "unsure";
    }
  }
  return result;
}
