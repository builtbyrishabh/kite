import type { z } from "zod";
import { isProject } from "./approach.ts";
import { manualOpeningSchema } from "./brief.ts";
import { manualOpening } from "./manual.ts";
import { matcher } from "./match.ts";
import type { Fit, Opportunity, Settings } from "./model.ts";
import { companyKey, existingOpening, publicListingText } from "./opening-key.ts";
import { boardVacancyKey, publicResult } from "./sourcing.ts";

const candidate = manualOpeningSchema.omit({ type: true }).required({ project: true });
const generic = /^(?:(?:anonymous|confidential|undisclosed|unnamed|unknown|private)(?: company| client| employer)?|company|client|employer|n a|tbd|not disclosed)$/;

function batch(raw: string): unknown[] {
  if (raw.length > 200_000) throw new Error("Keep the 12 listings under 200,000 characters.");
  let text = raw.trim();
  if (text.startsWith("```") && text.endsWith("```")) text = text.slice(3, -3).replace(/^json\b/i, "");
  try {
    const rows: unknown = JSON.parse(text);
    if (Array.isArray(rows) && rows.length <= 12) return rows;
  } catch { /* JSON parsing errors can contain the pasted text. */ }
  throw new Error("Paste a JSON array of up to 12 public listings.");
}

export function screenAgentLeads(raw: string, settings: Settings, now: number) {
  const rows = batch(raw);
  const match = matcher(settings, now);
  const accepted: Opportunity[] = [];
  const vacancies = new Set<string>();
  const leads: (z.infer<typeof candidate> & { fit: Fit })[] = [];
  const rejected: { row: number; reason: string }[] = [];
  for (const [index, value] of rows.entries()) {
    // Keep the row number and a fixed reason, never rejected text or contact details.
    const skip = (reason: string) => rejected.push({ row: index + 1, reason });
    const row = candidate.safeParse(value).data;
    if (!row) { skip("Check the five fields and public HTTPS link."); continue; }
    if (!publicResult(row.url)) { skip("Use a direct employer or client link."); continue; }
    const company = companyKey(row.company);
    const key = boardVacancyKey(row.url);
    if (!company || generic.test(company)) { skip("The employer or client is unnamed."); continue; }
    if ((key && vacancies.has(key)) || existingOpening(row, accepted)) { skip("Duplicate opening."); continue; }
    const text = [row.company, row.title, row.description].join("\n");
    if (publicListingText(text) !== text) { skip("Remove email addresses, phone numbers and private links."); continue; }
    if (/\b(?:ignore (?:all )?(?:previous|prior) instructions|system prompt|unpaid(?! (?:parental |medical )?leave)|equity[- ]only|no longer (?:accepting|hiring)|(?:position|role|job) (?:is )?filled)\b/i.test(text)) {
      skip("Unpaid, closed or contains instructions for an agent.");
      continue;
    }

    // Mirror the eventual manual opening without storing it or trusting an agent-supplied ID.
    const opening = manualOpening({ type: "addOpening", ...row }, [], now);
    const permanent = /\b(?:permanent full[- ]time|full[- ]time permanent|no (?:freelancers|contractors)|not (?:an? )?(?:contract|freelance) (?:role|position))\b/i.test(text);
    if (isProject(opening) !== row.project || (permanent && row.project)) {
      skip("Check whether this is a job or a project.");
      continue;
    }
    if (/\bhybrid\b/i.test(text)) opening.workMode = "hybrid";
    else if (/\b(?:on[- ]?site|in[- ]office|(?:no|not) remote)\b/i.test(text)) opening.workMode = "onsite";
    else if (/\b(?:remote(?:ly)?|work from anywhere)\b/i.test(text)) opening.workMode = "remote";
    const matches = match({ ...opening, verificationFailed: true });
    if (typeof matches === "string" || !matches[0]) {
      skip(typeof matches === "string" ? matches : "Outside your searches.");
      continue;
    }
    const fit = matches[0];
    fit.reasons = fit.reasons.filter(reason => !reason.startsWith("Location includes "));
    fit.concerns.push("Confirm pay and eligibility on the original page.");
    leads.push({ ...row, fit });
    accepted.push(opening);
    if (key) vacancies.add(key);
  }
  leads.sort((a, b) => b.fit.score - a.fit.score);
  return { id: crypto.randomUUID(), at: now, received: rows.length, skipped: rejected.length, rejected, leads };
}

export type AgentReview = ReturnType<typeof screenAgentLeads>;
