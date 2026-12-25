import { decodeHTML } from "entities";
import { z } from "zod";
import { applicationLimit } from "../../core/approach.ts";
import type { Listing } from "../../core/ports.ts";

export const field = z.string().trim().min(1).max(500);
export const description = z.string().max(100_000);
export const link = z.url({ protocol: /^https$/, hostname: z.regexes.domain })
  .max(2048).refine(value => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password && !url.port && !/[\s\\]/.test(value);
  });

// One malformed listing shouldn't erase all its neighbours. Fail visibly on schema drift.
export function readJobs<T>(
  payload: unknown,
  schema: z.ZodType<T>,
  toListing: (job: T) => Listing | undefined,
): Listing[] {
  const body = z.object({ jobs: z.array(z.unknown()), success: z.literal(true).optional() }).safeParse(payload);
  if (!body.success) throw new Error("Missing jobs array or unsuccessful feed response.");
  const jobs = new Map<string, Listing>();
  let valid = 0;
  for (const row of body.data.jobs) {
    const job = schema.safeParse(row);
    if (!job.success) continue;
    valid++;
    const listing = toListing(job.data);
    if (listing?.description) jobs.set(listing.externalId, listing);
  }
  if (!valid && body.data.jobs.length) throw new Error("No jobs matched the feed format.");
  return [...jobs.values()];
}

export function tidy(text: string) {
  return text.replace(/[^\S\n]+/g, " ").replace(/ *\n\s*/g, "\n").trim();
}

// Render only the returned text as text. Never evaluate a feed's markup or embedded links.
export function plainText(html: string) {
  let skip = false;
  const text = html.split(/(<[^<>]*>)/).map((part, i) => {
    if (i % 2 === 0) return skip ? "" : part;
    if (/^<(script|style)\b/i.test(part)) skip = true;
    if (/^<\/(script|style)>/i.test(part)) skip = false;
    return /^<\/?(p|li|br|h[1-6]|div|tr)\b/i.test(part) ? "\n" : "";
  }).join("");
  return tidy(decodeHTML(text));
}

export function isoDate(value?: string | number | null): string | undefined {
  if (!value) return undefined;
  // Public timestamps use seconds, while some older responses use milliseconds.
  const date = new Date(typeof value === "number" && value < 10_000_000_000 ? value * 1000 : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

export function salary(
  currency?: string | null,
  interval?: string | null,
  lower?: number | null,
  upper?: number | null,
): Listing["salary"] {
  if (!currency || !/^[A-Z]{3}$/.test(currency)) return;
  const min = lower && Number.isFinite(lower) && lower > 0 ? lower : undefined;
  const max = upper && Number.isFinite(upper) && upper > 0 ? upper : undefined;
  if ((!min && !max) || (min && max && min > max)) return;
  switch (interval) {
    case "annual": case "yearly": case "1 YEAR": return { currency, min, max, period: "year" };
    case "monthly": case "1 MONTH": return { currency, min, max, period: "month" };
    case "hourly": case "1 HOUR": return { currency, min, max, period: "hour" };
  }
}

// Automatic mail always carries two PDFs. Leave a post that refuses files or asks for text to the applicant.
// A singular noun can describe the work, as in "no PDF experience" or "no file-size limits". It must end the
// thought or name something people send.
const sendable = String.raw`(?:files?|uploads?|submissions?|attachments?|applications?|cvs?|r[eé]sum[eé]s?)(?!\w)`;
const files = String.raw`\.?(?:(?:pdf|file|document|doc)s\b|(?:pdf|file|document|docx?)(?=$|\n|\s?[^\w\s-]|\s-\s|\s(?:please|needed|required|necessary|or|and)\b|\s${sendable}))`;
const refusals = [
  // "No links, images or PDFs"
  String.raw`\bno\s(?:need\s(?:for|to\s\w+)\s(?:an?\s)?)?(?:[\w.]+(?:\s[\w.]+)?(?:/|,\s(?:or\s)?|\s(?:or|and)\s)){0,3}(?:word\s)?${files}`,
  // "We can't open PDFs"
  String.raw`\b(?:cannot|can['’]t|won['’]t|not|never|no\slonger|avoid|skip|ignore|delete|reject|without|instead\sof)\s(?:(?:(?:open|accept|read|send)(?:ing)?|review|consider|download|want|be|as|an?|any|the)\s){0,3}${files}`,
  // "PDF submissions will be ignored"
  String.raw`\b(?:pdf|file|document)s?(?:\s${sendable})?\s(?:(?:(?:(?:are|will)\s)?(?:not|never)|(?:are|wo)n['’]t|cannot|can['’]t)\s(?:be\s)?(?:accepted|opened|read|reviewed|considered|allowed)|(?:are|get|will\sbe)\s(?:ignored|rejected|deleted|discarded|blocked))\b`,
  String.raw`\b(?:text|txt|word|docx?)(?:\s\w+)?\sonly\b`,
  String.raw`\bin(?:to)?\s(?:the\s|your\s|an?\s)?(?:e-?mail\sbody|body\sof\s(?:the|your|an?)\se-?mail)\b`,
].map(rule => new RegExp(rule, "i"));

// "We store logs in plain text" describes the work. An instruction also mentions the application or starts with a request.
const plain = /\bplain[-\s]?text\b/i;
const instruction = /(?:^|[,:;]\s)(?:use|write|send|submit|keep|paste)\b|^plain|\b(?:please|only|prefer(?:red)?|stick|apply|reply|applications?|cvs?|e-?mail)\b|\br[eé]sum[eé]/i;

function refusesFiles(text: string) {
  const lines = text.replace(/\s+/g, gap => gap.includes("\n") ? "\n" : " ");
  // A line break before a capitalized word also ends a sentence. Any other can be a wrapped line.
  const sentences = lines.split(/(?<=[.!?])\s|\n(?=\p{Lu}[\p{Ll}\s])/u);
  return refusals.some(rule => rule.test(lines)) || sentences.some(s => plain.test(s) && instruction.test(s));
}

// Only the standard document pair can be supplied without more instructions.
export function applicationAddress(text: string) {
  if (applicationLimit(text) || refusesFiles(text)) return;
  const extra = /\b(?:include|provide|submit|send|share)\b[^.!?\n]{0,80}\b(?:portfolio|links?|samples?|examples?|references?|github|videos?|rates?)\b/i;
  if (/\b(?:no (?:emails?|agencies|bots|automated|attachments?|cover letters?|cvs?)|do not|don['’]t|unsubscribe|attach\w*|subject|referral|only via|apply (?:here|online)|form|without (?:a |your )?(?:cv|cover letter|resume))\b/i.test(text)) return;
  if (/\b(?:no-reply|noreply|abuse|privacy|support)@/i.test(text)) return;
  const hits = text.match(/@/g);
  if (hits?.length !== 1) return;
  if (/résumé|\b(?:resume|cv|cover letter)\b/i.test(text)) {
    const line = /(?:^|[.!?\n|]\s*)(?:to apply[, :]*)?(?:please )?(?:send|email) (?:your |a )?(?:cv|résumé|resume)(?: (?:and|&) (?:a |your )?cover letter)? to[: ]+([^\s,;<>]+?)[.!]?\s*$/i.exec(text);
    if (!line) return;
    const before = text.slice(0, line.index);
    if (extra.test(before) || /(?:résumé|\b(?:resume|cv|cover letter|include|provide|submit|video|sample work)\b)/i.test(before)) return;
    return z.email().safeParse(line[1]).data;
  }
  // Match the complete instruction. "Email ... for questions" is not an invitation.
  const line = /(?:^|[.!?\n|]\s*)(?:(to apply)[, :]+)?(?:please )?(?:(email(?: (?:me|us) at)?)|apply (?:by email |via email )?(?:at|to)|send (?:a |your )?(?:short )?(?:intro|note|introduction|application) to)[: ]+([^\s,;<>]+?)(?:[.!](?=\s|$)|\s*$)/i.exec(text);
  if (!line) return;
  const [, apply, email, address] = line;
  const before = text.slice(0, line.index);
  const after = text.slice(line.index + line[0].length);
  if (extra.test(before) || extra.test(after)) return;
  if (!apply && email) {
    // A generic "email me" needs an explicitly hiring-related mailbox.
    if (!address || !/^(?:apply|applications?|jobs?|careers?|hiring|recruiting|recruitment)@/i.test(address)) return;
    const otherPurpose = /\b(?:questions?|[ei]nquir(?:y|ies)|accessibility|accommodations?|more info(?:rmation)?)\b/i;
    if (otherPurpose.test(before.slice(-160)) || otherPurpose.test(after.slice(0, 160))) return;
  }
  return z.email().safeParse(address).data;
}
