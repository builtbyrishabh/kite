import { decodeHTML } from "entities";
import { plainText } from "../sources/normalize.ts";

export const messageLimit = 64_000;
const attribution = /^(?:On .+ wrote|Am .+ schrieb .+|Le .+ a écrit|El .+ escribió)\s*:$/i;
const original = /^-{2,}\s*Original Message\s*-{2,}$/i;
const from = /^\*?(?:From|Von|De) *:/i;
const sent = /^\*?(?:Sent|Date|Gesendet|Envoyé) *:/i;
const markup = /<(?:html|body|div|p|br|blockquote|span|table)\b/i;
const quote = /^<blockquote\b|\b(?:gmail_quote|yahoo_quoted)\b/i;

function htmlText(html: string) {
  // Drop closed quote blocks only. A bottom-posted answer can follow them.
  let depth = 0;
  const parts = html.split(/(<\/?(?:div|blockquote)\b[^<>]*>)/i);
  const visible = parts.filter((part, i) => {
    if (i % 2 === 0) return !depth;
    if (depth) depth += part.startsWith("</") ? -1 : 1;
    else if (!part.startsWith("</") && quote.test(part)) depth++;
    else return true;
    return false;
  });
  return plainText(depth ? html : visible.join(""));
}

export function replyText(raw: string) {
  const body = raw.slice(0, messageLimit);
  const text = markup.test(body) ? htmlText(body) : decodeHTML(body);
  const lines = text.split(/\r?\n/);
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith(">") || (!line && !result.length)) continue;
    const next = lines[i + 1]?.trim() ?? "";
    if ((original.test(line) || /^_{5,}$/.test(line)) && from.test(next)) continue;
    const cc = /^\*?Cc *:/i.test(lines[i + 3]?.trim() ?? "") ? 1 : 0;
    // Without a subject, these can be the person's own words: "From: Oslo", "Date: 3 May", "To: Paris".
    if (from.test(line) && sent.test(next) && /^\*?(?:To|An|À) *:/i.test(lines[i + 2]?.trim() ?? "") &&
        /^\*?(?:Subject|Betreff|Objet) *:/i.test(lines[i + 3 + cc]?.trim() ?? "")) {
      i += 3 + cc;
    } else if (!(line.length <= 500 && /\d/.test(line) && attribution.test(line))) {
      result.push(lines[i]!);
      continue;
    }
    while (lines[i + 1]?.trim() === "") i++;
    if (!lines[i + 1]?.trim().startsWith(">") && result.length && (from.test(line) || /<[^<>]+@[^<>]+>/.test(line))) break;
  }
  return result.join("\n").trim();
}

const greeting = /^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[,!]\s*/iu;
const question = /^(?:can|could|would) you,? (.*?)\??$/i;
const polite = /^(?:please|kindly),? |,? (?:please|thanks|thank you)(?=[.!]*$)/gi;
const optOutWord = /^(?:unsubscribe|opt[- ]?out)[.!]*$/i;
const requests = [
  /^(?:remove|unsubscribe) (?:me|us)[.!]*$/i,
  // "Take our company off your mailing list". A request about an address can be a correction: "Use the new one."
  /^(?:delete|remove|take) (?:me|us|(?:my|our) company) (?:from|off) (?:your|this) (?:(?:contact|e-?mail|mailing) )?(?:database|list|records)[.!]*$/i,
  // "Stop emailing me", "Stop sending us messages any more"
  /^stop (?:contacting|e-?mailing|messaging|sending|writing to) (?:me|us)(?: e-?mails| messages)?(?: again| any ?more)?[.!]*$/i,
  // Without "again" it can go on with "We will contact you".
  /^(?:do not|don't|never) (?:contact|e-?mail|message|write to) (?:me|us) (?:again|any ?more)[.!]*$/i,
];

// An opt-out blocks the company for good, so it takes a clear request in the first line of the message. Quotes stay in here,
// because a quoted request can also stand above an answer. Writer reads every other answer.
export function optedOut(message: string) {
  const body = message.slice(0, messageLimit);
  const text = markup.test(body)
    ? plainText(body.replace(/<(?:div|blockquote)\b[^<>]*>/gi, tag => quote.test(tag) ? "<br>&gt;" : tag)) : decodeHTML(body);
  const answer = text.trim().replaceAll("’", "'").replace(greeting, "");
  const [line = "", next = ""] = answer.split("\n", 2).map(part => part.trim());
  // "Stop" can go on with anything, so it counts only if they wrote nothing else.
  const stop = (part: string) => /^stop[.!]*$/i.test(part.replace(polite, ""));
  if (stop(line) && stop(replyText(message).replace(greeting, ""))) return true;
  // "Do not contact us again" can go on with "before January" on the next line.
  if (/^[^>]/.test(next) && !/[.!?]$/.test(line)) return false;
  const sentences = line.replace(/\s+/g, " ").split(/(?<=[.!?]) /).map(sentence => sentence.replace(question, "$1").replace(polite, ""));
  return optOutWord.test(sentences[0]!) || sentences.some(sentence => requests.some(request => request.test(sentence)));
}
