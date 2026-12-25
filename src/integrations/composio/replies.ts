import { decodeHTML } from "entities";

export const messageLimit = 64_000;
const attribution = /^(?:On .+ wrote|Am .+ schrieb .+|Le .+ a écrit|El .+ escribió)\s*:$/i;
const outlook = /^(?:-{2,}\s*Original Message\s*-{2,}|(?:From|Sent|To|Cc|Subject):.*)$/i;

export function replyText(raw: string) {
  const lines = decodeHTML(raw.slice(0, messageLimit)).split(/\r?\n/);
  const result: string[] = [];
  let headerEnd = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.startsWith(">")) continue;
    if (line.length <= 500 && /\d/.test(line) && attribution.test(line) && /^\s*(?:>|$)/.test(lines[i + 1] ?? "")) continue;
    if (i >= headerEnd && /^(?:-{2,}\s*Original Message|From:)/i.test(line)) {
      headerEnd = i;
      while (headerEnd < lines.length && outlook.test(lines[headerEnd]!.trim())) headerEnd++;
      if (headerEnd > i + 1 && /^\s*(?:>|$)/.test(lines[headerEnd] ?? "")) {
        i = headerEnd - 1;
        continue;
      }
    }
    result.push(lines[i]!);
  }
  return result.join("\n").trim();
}

const refusals = [
  /^(?:no(?: thanks?| thank you| gracias)?|nope|stop|opt[- ]?out|unsubscribe)$/,
  /^(?:nein(?: danke)?|stopp|abmelden|abbestellen|non(?: merci)?|désabonnez-moi|désinscription)$/,
  /^(?:keine (?:weiteren )?e-mails?(?: mehr)?|nicht mehr kontaktieren|ne (?:me|nous) contactez plus)$/,
  /^(?:no (?:me|nos) contact(?:e|en|es) más|älä ota yhteyttä|ei enää sähköpostia|ikke kontakt (?:meg|oss))$/,
  /^(?:dar de baja|dame de baja|baja|ei(?: kiitos)?|lopeta|peruuta|nei(?: takk)?|meld meg av)$/,
];

const requests = [
  /^(?:unsubscribe (?:me|us)|remove (?:me|us))\b/,
  /\b(?:please )?remove (?:me|us)(?: from (?:your|the|this) (?:mailing )?list)?[.!]*$/,
  /\b(?:do not|don't|never) (?:contact|email|message|reach out to) (?:me|us)(?: again| anymore)?(?: please)?[.!]*$/,
  /^(?:stop (?:emailing|contacting|messaging|sending)|no more (?:emails?|messages?)|leave (?:me|us) alone)\b/,
];

function asksToStop(value: string) {
  const line = value.trim().replace(/[’‘]/g, "'").replace(/[“”"]/g, "")
    .replace(/^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[:,!]\s*/iu, "")
    .replace(/^(?:please|bitte)\s+/i, "").replace(/\s+/g, " ");
  const lower = line.toLowerCase();
  const short = lower.replace(/[,!.?]+/g, "").replace(/^'|'$/g, "").trim();
  if (refusals.some(rule => rule.test(short)) || requests.some(rule => rule.test(lower))) return true;
  // Allow a sign-off without treating "No problem" or "Stop by" as a refusal.
  const signed = /^(?:no|nope|stop)(?:\s*[,/–—-]\s*|\s+)(.+)$/i.exec(line);
  return !!signed && /^(?:\p{Lu}[\p{L}-]*(?: \p{Lu}[\p{L}-]*)?|Sent from my iPhone)[.!]*$/u.test(signed[1]!);
}

export function optedOut(subject: string, text: string) {
  if (asksToStop(subject.replace(/^(?:(?:re|aw|sv):\s*)+/i, ""))) return true;
  const body = text.replace(/^(?:hi|hello|hey|dear)(?: [\p{L}-]+){0,3}[,!:]?\s*\n/iu, "").trim();
  const [first = "", ...rest] = body.split("\n");
  if (asksToStop(first)) return true;
  // A standalone unsubscribe link below the message is often a mailing-list footer.
  return rest.some(line => !/^\s*unsubscribe[.!]?\s*$/i.test(line) && asksToStop(line.trim()));
}
