import { z } from "zod";
import { contains } from "./match.ts";
import { clean } from "./opening-key.ts";
import type { Settings } from "./model.ts";
import type { Outgoing } from "./outbox.ts";

export const optOutLine = "This is a sales email. Reply “no” and I won't write again.";

export function selectExample(examples: string[], need: string) {
  if (!examples.length) throw new Error("Confirm a work example first.");
  const wanted = " " + clean(need) + " ";
  const common = /^(?:with|from|this|that|have|were|they|their|will|work|worked|team|best|people|things|years|your|about|into|when|what|which|there|more|than|also|other|would|could)$/;
  const score = (text: string) => [...new Set(clean(text).split(" "))]
    .filter(term => (term.length >= 4 || /^(ai|sql|aws|api|js|ts|go)$/.test(term)) && !common.test(term) && contains(wanted, term)).length;
  return examples.reduce((best, next) => score(next) > score(best) ? next : best);
}

const link = /(?:(?<![\w+.-])[a-z][\w+.-]*:\/\/|(?:mailto|tel|sms|data|javascript):|\/\/|\bwww\.)[^\s<>]+/;
const emailOrHandle = /(?<![\w.+-])[\w.+-]*@[\p{L}\p{N}_.+-]+/u;
const domain = /(?<![\p{L}\p{N}.-])(?:[*`]{0,2}[\p{L}\p{N}-]+[*`]{0,2}\s*\.){1,12}(?:\p{L}{2,}|xn--[\w-]+)(?:[\/:?#][^\s<>]*)?/u;
const webEnding = /\.(?:com|net|org|io|co|ai|app|dev|me|info|xyz|link|site|shop|ly|gg|us|uk|ca|au|in|de|fr|it|es|nl|br|mx|cn|jp|kr|ru|pl|se|ch|nz|sg|za|ie|eu)$/;
const codeReference = /^[^\/:?#]+\.(?:[cm]?[jt]sx?\/\w+|(?:[cm]?[jt]sx?|py|rs|sh|java|cpp|css|html):\d*)[.!?]?$/i;
const ipv4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/;
const phone = /(?:\+\d|\(\d|(?<!\d\.)\b0(?!\.\d))(?:[ ().\/\p{Pd}]*\d){6,}|\b\d{3}[ .\/\p{Pd}]\d{3}[ .\/\p{Pd}]\d{4}\b/u;
const contact = new RegExp([link.source, emailOrHandle.source, ipv4.source, phone.source,
  "(?<domain>" + domain.source + ")"].join("|"), "giu");
const dateOrThousands = /^(?:\d{4}[-–/]\d{4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{4}|[1-9]\d{0,2}(?:[ .]\d{3})+)$/;

function contacts(text: string) {
  const plain = text.normalize("NFKC").replace(/。/g, ".").replace(/\p{DI}/gu, "");
  const tokens: string[] = [];
  for (const match of plain.matchAll(contact)) {
    const token = match[0].replace(/[.,!?;)]+$/, "");
    if (match.groups?.domain && (codeReference.test(token) || (!/[\/:?#]/.test(token) && !webEnding.test(token)))) continue;
    if (ipv4.test(token) || !dateOrThousands.test(token.replace(/^\(/, ""))) tokens.push(token);
  }
  return tokens;
}

function unexpected(text: string, allowed: string[]) {
  const known = new Set(allowed.flatMap(contacts));
  return contacts(text).find(token => !known.has(token));
}

export function safeOutgoingText(text: string, ...allowed: string[]) {
  return !unexpected(text, allowed);
}

export function textProblem(item: Outgoing, { profile, clients }: Settings) {
  const pitch = item.kind === "pitch";
  if (!z.email().safeParse(item.to).success || !item.proof || !profile.evidence.includes(item.proof) ||
      (item.kind === "application") !== item.attachments || (item.attachments && !item.resumeId) ||
      !!item.thread !== (!!item.sent.length || item.kind === "reply") || (item.kind === "reply" && (!item.answering || !item.originalTo)) ||
      item.messages.length <= item.sent.length || item.messages.length > (pitch ? 3 : 1)) return "Prepare this message again with the current address and example.";
  const allowed = [item.proof, item.label, item.title ?? "", profile.name, profile.headline, ...profile.skills];
  if (pitch) allowed.push(clients.address);
  for (const [index, { subject, body, after }] of item.messages.entries()) {
    if (index < item.sent.length) continue; // Nobody can change it any more.
    if (!subject.trim() || !body.trim() || /[\p{Cc}\u2028\u2029]/u.test(subject) || (index ? !(after > 0) : after !== 0)) {
      return "Check each subject, message and follow-up delay.";
    }
    const token = unexpected(subject, allowed) ?? unexpected(body, allowed);
    if (token) return `Remove “${token}” from the message before review.`;
    if (pitch && (!clients.address.trim() || !body.includes(clients.address) || !body.includes(optOutLine))) {
      return "Include your postal address and the opt-out line in every email.";
    }
  }
}
