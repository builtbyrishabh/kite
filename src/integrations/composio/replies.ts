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
    if ((original.test(line) || /^_{5,}$/.test(line)) && from.test(next)) continue;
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

const refusal = /^(?:please )?(?:no(?: thanks?| thank you| cheers)?|nope|stop|opt[- ]?out|unsubscribe|nein danke|non merci|no gracias)[.!]*$/i;
const signature = /^(?:--|(?:Sent (?:from|with)|Get Outlook for) [^!?]+|(?:Regards|Cheers|Best|(?:Best|Kind) regards)|[\p{Lu}][\p{L}'-]*(?: [\p{Lu}][\p{L}'-]*){0,2})$/u;
const removal = /^(?:please )?(?:unsubscribe (?:me|us)|remove (?:me|us)|stop (?:emailing|contacting|messaging) (?:me|us)|(?:do not|don't|never) (?:contact|email|write to) (?:me|us)(?: again)?)(?: please)?$/i;

export function optedOut(text: string, raw: string) {
  const answer = text.replaceAll("’", "'").replace(/^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[,!]\s*/iu, "").replace(/[,“”"]/g, "");
  if (text.length <= 200) {
    // A bare "no" under a quoted question can be an answer to that question.
    if (/^no[.!]*$/i.test(answer) && /^>[^\n]*\?\s+no[.!]*[ \t]*$/im.test(raw.slice(0, messageLimit))) return false;
    const [first = "", ...rest] = answer.split("\n").map(line => line.trim()).filter(Boolean);
    if (refusal.test(first) && rest.length <= 3 && rest.every(line => line.length <= 60 && signature.test(line))) return true;
  }
  return answer.split(/[.!\n]+/).some(part => removal.test(part.trim()) ||
    /^(?:please )?(?:remove|take) (?:me|us|(?:my|this) address) (?:from|off) (?:your|the|this) (?:mailing )?(?:list|records)\b/i.test(part.trim()));
}
