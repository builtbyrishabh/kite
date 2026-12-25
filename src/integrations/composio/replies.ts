import { decodeHTML } from "entities";
import { plainText } from "../sources/normalize.ts";

export const messageLimit = 64_000;
const attribution = /^(?:On .+ wrote|Am .+ schrieb .+|Le .+ a écrit|El .+ escribió)\s*:$/i;
const original = /^(?:-{2,}\s*(?:(?:Original|Forwarded) message|Ursprüngliche Nachricht|Weitergeleitete Nachricht|Message (?:d['’]origine|transféré))\s*-{2,}|Begin forwarded message:)$/i;
const from = /^\*?(?:From|Von|De) *:/i;
const sent = /^\*?(?:Sent|Gesendet|Envoyé) *:/i;
const dateOrSubject = /^\*?(?:Date|Subject|Betreff|Objet) *:/i;
const header = /^\*?(?:From|Von|De|Sent|Gesendet|Envoyé|Date|To|An|À|Cc|Subject|Betreff|Objet) *:/i;

function htmlText(html: string) {
  // Drop closed quote blocks only. A bottom-posted answer can follow them.
  let depth = 0;
  const parts = html.split(/(<\/?(?:div|blockquote)\b[^<>]*>)/i);
  const visible = parts.filter((part, i) => {
    if (i % 2 === 0) return !depth;
    if (depth) depth += part.startsWith("</") ? -1 : 1;
    else if (!part.startsWith("</") && /^(?:<blockquote\b)|\b(?:gmail_quote|yahoo_quoted)\b/i.test(part)) depth++;
    else return true;
    return false;
  });
  return plainText(depth ? html : visible.join(""));
}

export function replyText(raw: string) {
  const body = raw.slice(0, messageLimit);
  const text = /<(?:html|body|div|p|br|blockquote|span|table)\b/i.test(body) ? htmlText(body) : decodeHTML(body);
  const lines = text.split(/\r?\n/);
  const at = (i: number) => lines[i]?.trim() ?? "";
  const filled = (i: number) => { while (i < lines.length && !at(i)) i++; return i; };
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = at(i);
    if (line.startsWith(">") || (!line && !result.length)) continue;
    const marked = original.test(line);
    const attributed = line.length <= 500 && /\d/.test(line) && attribution.test(line);
    let next = marked || attributed || /^_{5,}$/.test(line) ? filled(i + 1) : i;
    // An answer can have a line with "From:" too. A header goes on with "Sent:", or with a date or subject and one more field.
    const headed = from.test(at(next)) && (sent.test(at(next + 1)) || (dateOrSubject.test(at(next + 1)) && header.test(at(next + 2))));
    if (!marked && !attributed && !headed) {
      result.push(lines[i]!);
      continue;
    }
    while (headed && header.test(at(next))) next++;
    next = filled(next);
    // Their answer can go on below lines with ">". Without them, all the rest is the quoted message.
    if (result.length && !at(next).startsWith(">") && (marked || headed || /<[^<>]+@[^<>]+>/.test(line))) break;
    i = next - 1;
  }
  return result.join("\n").trim();
}

const refusal = /^(?:(?:please )?stop(?: please| thanks| thank you)?|no(?: thanks?| thank you| cheers)?|nope|nein danke|non merci|no gracias)[.!]*$/i;
const signature = /^(?:--|(?:Sent (?:from|with)|Get Outlook for) [^!?]+|(?:Regards|Cheers|Best|(?:Best|Kind) regards)|[\p{Lu}][\p{L}'-]*(?: [\p{Lu}][\p{L}'-]*){0,2})$/u;

// An opt-out blocks the company for good, so these patterns know only clear requests. Writer reads every other answer.
const polite = /^(?:(?:please|kindly|(?:can|could|would) you),? )+|,? (?:please|thanks|thank you)(?=[.!?]*$)/gi;
// The answer starts with "Unsubscribe" or "Opt out, we have a team".
const opening = /^(?:unsubscribe|opt[- ]?out)(?: me| us)?(?:[,.!]| [–—-] |$)/i;
const requests = [
  // "Remove this address", "Can you unsubscribe us?"
  /^(?:remove|unsubscribe) (?:me|us|this address)[.!?]*$/i,
  // "Take our company off your mailing list", but not "Remove me from the list of speakers"
  /^(?:delete|remove|take) (?:me|us|(?:my|our|this) (?:address|company|e-?mail)) (?:from|off) (?:your|the|this) (?:(?:contact|e-?mail|mailing) )?(?:database|list|records)(?:[,.!?]|$)/i,
  // "Stop emailing me", "Stop sending us messages any more"
  /^stop (?:contacting|e-?mailing|messaging|sending|writing to) (?:me|us)(?: e-?mails| messages)?(?: again| any ?more)?[.!?]*$/i,
  // "Do not contact me", "Never write to us again". "Don't email me" alone can go on with "Call me".
  /^(?:do not|don't|never) (?:contact (?:me|us)|(?:contact|e-?mail|message|write to) (?:me|us) (?:again|any ?more))[.!]*$/i,
];

export function optedOut(text: string, raw: string) {
  const answer = text.replaceAll("’", "'").replace(/^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[,!]\s*/iu, "").replace(/[“”"]/g, "");
  if (text.length <= 200) {
    const short = answer.replaceAll(",", "");
    // A bare "no" under a quoted question can be an answer to that question.
    if (/^no[.!]*$/i.test(short) && /^>[^\n]*\?\s+no[.!]*[ \t]*$/im.test(raw.slice(0, messageLimit))) return false;
    const [first = "", ...rest] = short.split("\n").map(line => line.trim()).filter(Boolean);
    if (refusal.test(first) && rest.length <= 3 && rest.every(line => line.length <= 60 && signature.test(line))) return true;
  }
  // A line that goes on in lower case belongs to the same sentence, such as "Do not contact us\n  until January."
  const sentences = answer.split(/(?<=[.!?])\s+|\n(?![^\S\n]*\p{Ll})/u).map(part => part.trim().replace(/\s+/g, " ").replace(polite, ""));
  return opening.test(sentences[0]!) || sentences.some(sentence => requests.some(request => request.test(sentence)));
}
