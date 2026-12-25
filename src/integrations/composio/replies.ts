import { decodeHTML } from "entities";
import { plainText } from "../sources/normalize.ts";

export const messageLimit = 64_000;
const attribution = /^(?:On .+ wrote|Am .+ schrieb .+|Le .+ a écrit|El .+ escribió)\s*:$/i;
const original = /^-{2,}\s*Original Message\s*-{2,}$/i;
const from = /^\*?(?:From|Von|De) *:/i;
const sent = /^\*?(?:Sent|Date|Gesendet|Envoyé) *:/i;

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
  const result: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith(">") || (!line && !result.length)) continue;
    const next = lines[i + 1]?.trim() ?? "";
    if (original.test(line) && from.test(next)) continue;
    if (from.test(line) && sent.test(next) && /^\*?(?:To|An|À) *:/i.test(lines[i + 2]?.trim() ?? "")) {
      i += 2;
      if (/^\*?Cc *:/i.test(lines[i + 1]?.trim() ?? "")) i++;
      if (/^\*?(?:Subject|Betreff|Objet) *:/i.test(lines[i + 1]?.trim() ?? "")) i++;
    } else if (!(line.length <= 500 && /\d/.test(line) && attribution.test(line))) {
      result.push(lines[i]!);
      continue;
    }
    while (lines[i + 1]?.trim() === "") i++;
    if (!lines[i + 1]?.trim().startsWith(">") && result.length && (from.test(line) || /<[^<>]+@[^<>]+>/.test(line))) break;
  }
  return result.join("\n").trim();
}

const refusal = /^(?:please )?(?:no(?: thanks?| thank you)?|nope|stop|opt[- ]?out|unsubscribe|nein danke|non merci|no gracias)$/;
const removal = /^(?:please )?(?:unsubscribe (?:me|us)|remove (?:me|us)|stop (?:emailing|contacting|messaging) (?:me|us)|(?:do not|don't|never) (?:contact|email|write to) (?:me|us)(?: again)?|(?:bitte )?keine (?:werbung|e-mails) mehr(?: an uns)?)$/;

export function optedOut(text: string) {
  const answer = text.toLowerCase().replaceAll("’", "'").split(/\n(?:-- *\n|sent from my |(?:best regards|regards|sincerely),? *\n)/, 1)[0]!
    .replace(/^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[,!]\s*/u, "").replace(/[,“”"]/g, "").trim();
  if (refusal.test(answer.replace(/[.!]+$/, ""))) return true;
  return answer.split(/(?:[.!]|\n)+/).some(part => removal.test(part.trim()) ||
    /^(?:please )?(?:remove|take) (?:me|us|(?:my|this) address) (?:from|off) (?:your|the|this) (?:mailing )?(?:list|records)\b/.test(part.trim()));
}
