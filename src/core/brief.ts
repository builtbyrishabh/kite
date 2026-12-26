import { z } from "zod";
import { cvSchema, profileSchema, settingsSchema } from "./model.ts";
import { publicOpeningUrl } from "./opening-key.ts";
import type { Listing } from "./ports.ts";

const field = z.string().trim().min(1).max(200).regex(/^[^\p{Cc}]+$/u);
const postingSchema = z.strictObject({
  company: field,
  title: field,
  url: z.string().trim().max(2000).refine(publicOpeningUrl),
  description: z.string().trim().min(12).max(16_000),
});
export const manualOpeningSchema = postingSchema.extend({ type: z.literal("addOpening"), project: z.boolean().optional() });

const question = z.strictObject({
  text: z.string().trim().min(1).max(1000),
  limit: z.int().min(1).max(5000),
});
export const requestSchema = z.strictObject({
  letter: z.boolean(),
  cv: z.boolean(),
  brief: z.string().trim().max(2000),
  fact: z.string().trim().min(1).max(1200).optional(),
  questions: z.array(question.extend({ fromForm: z.literal(true).optional() })).max(6),
}).refine(r => r.letter || r.cv || r.questions.length, "Choose a document or add a question.");

export type MaterialRequest = z.infer<typeof requestSchema>;

// A saved request may outlive the form that supplied a question.
export function formQuestionIssue(form: Listing["form"], q: MaterialRequest["questions"][number]) {
  if (personalDeclaration(q.text)) return "Remove this question and answer the personal declaration yourself on the employer’s form.";
  const current = form?.questions.find(item => item.text === q.text.trim());
  if (q.fromForm && !current) return "This question is no longer on the last confirmed form. Check the original and remove or replace it.";
  if (current?.limit && q.limit > current.limit) return "The employer allows up to " + current.limit + " characters. Lower the limit before writing.";
}

export function writingQuestions(request: MaterialRequest) {
  return request.questions.map(({ text, limit }) => ({ text, limit }));
}

// The preview and stdin command share an allowlist. A whole profile, source
// record, provider configuration or attachment is never a valid handoff.
const model = settingsSchema.shape.agents.valueType.shape.model.optional();
export const agentBriefSchema = z.strictObject({
  job: postingSchema,
  candidate: profileSchema.pick({ headline: true, country: true, years: true, skills: true, evidence: true }).extend({
    experience: cvSchema.shape.experience.default([]),
    education: cvSchema.shape.education.default([]),
  }),
  request: requestSchema.safeExtend({ questions: z.array(question).max(6) }),
  models: z.strictObject({ writer: model, cv: model, reviewer: model }).optional(),
});

// Stop even if a writer and reader would both approve an answer.
export function personalDeclaration(text: string) {
  const question = text.replace(/\s+/g, " ");
  const consent = /\b(?:(?:do you|i|please) (?:consent|agree|certify|acknowledge|authori[sz]e|attest|confirm that)|(?:give|provide|your) consent|consent to|electronic signature)\b/i;
  const eligibility = /\b(?:(?:visa|immigration) (?:status|sponsorship)|work (?:authori[sz]ation|permit|visa|eligibility)|(?:authori[sz]ed|eligible|entitled|right) to work|(?:need|require) (?:\w+ ){0,3}sponsorship|sponsor (?:you|your|my) (?:for|visa)|(?:citizen|permanent resident)(?:ship)?)\b/i;
  const disclosure = /\b(?:your (?:age|race|ethnicity|nationality|religion|gender|date of birth)|(?:veteran|disability|marital) status|(?:are you|i am) (?:at least |over )?\d{1,2} years old|(?:been |were you )convicted of|criminal (?:record|history))\b/i;
  return consent.test(question) || eligibility.test(question) || disclosure.test(question);
}
