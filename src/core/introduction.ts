import { z } from "zod";
import { approach } from "./approach.ts";
import { publicListingText } from "./opening-key.ts";
import { draftSchema, type Draft, type Opportunity, type Settings } from "./model.ts";
import type { AgentProvider } from "./ports.ts";
import { fingerprint, reviewWork, type Review, type ReviewPacket } from "./review.ts";
import { contribution, evidence, listing, literal, localIssues, reader, readerBrief, required, task } from "./specialists.ts";

export type Introduction = {
  version: string;
  kind: "introduction" | "pitch" | "follow-up";
  draft: Draft;
  review?: Review;
};

const output = z.strictObject({
  subject: z.string(), body: z.string(), quote: z.string().trim().min(12).max(250), proofIndex: z.int(),
});


function purpose(job: Opportunity): Introduction["kind"] {
  const route = approach(job);
  if (route.limit === "personal") throw new Error(route.instruction);
  if (!route.directAllowed) throw new Error("Follow the listing’s application instructions. Direct outreach is restricted.");
  if (job.withdrawn || job.verificationFailed) throw new Error("Check that this opening is still available.");
  if (job.stage === "new") return route.project ? "pitch" : "introduction";
  if (job.stage === "applied" || job.stage === "pitch") return "follow-up";
  throw new Error("This stage does not need an introduction or follow-up.");
}

function brief(kind: Introduction["kind"], stage: Opportunity["stage"]) {
  const goal = kind === "follow-up"
    ? "Politely follow up on the " + (stage === "pitch" ? "pitch" : "application") + " already submitted. Ask one small question about next steps. No pressure, assumptions about replies or claims of prior conversations."
    : kind === "pitch" ? "Pitch a concrete first step for this project. Ask one small question about the first deliverable."
      : "Introduce yourself for this role. Ask one small question about the work this team needs.";
  return goal + " Write a short subject and a first-person body of at most 90 words. Use one confirmed action and its result. End with the question. No greetings, assumed relationship, recipient names, signatures, contact details, links, identifiers, attachments or pricing.";
}

function context(job: Opportunity, settings: Settings, role: "writer" | "reviewer") {
  const agent = settings.agents[role];
  const profile = reader(agent, settings.profile);
  const facts = evidence(agent, settings.profile).filter(f => publicListingText(f) === f);
  const source = listing(job);
  if (!facts.length || (profile && [profile.headline, ...profile.skills].some(s => publicListingText(s) !== s))) {
    throw new Error("Use a listing, profile summary and confirmed examples without private contact details.");
  }
  return { profile, listing: source, evidence: facts };
}

function issues(draft: Draft, years: number) {
  const text = draft.subject + "\n" + draft.body;
  if (draft.body.trim().split(/\s+/).length > 90) return ["Shorten the note to 90 words or fewer."];
  const problems = localIssues(draft, years);
  if (!/\bI\b/.test(draft.body)) problems.push("Write in the first person.");
  if (!/^[^?]+\?$/.test(draft.body.trim()) || draft.subject.includes("?")) problems.push("End with one short question.");
  if (publicListingText(text) !== text || /\b(?:https?:\/\/|www\.|attached|attachments?|enclosed|salary|pricing|hourly rate|my rate)\b|[$₹£€]/i.test(text)) {
    problems.push("Remove contact details, links, rates and attachment references.");
  }
  if (/^(?:hi|hello|dear|hey)\b|\b(?:as discussed|we (?:met|spoke|discussed)|our (?:conversation|meeting)|referred me)\b/im.test(text)) {
    problems.push("Remove greetings or assumptions about the recipient.");
  }
  return problems;
}

export async function writeIntroduction(job: Opportunity, settings: Settings, providers: AgentProvider[],
  signal: AbortSignal): Promise<Introduction> {
  const kind = purpose(job);
  const writer = required(settings, "writer", providers);
  const input = context(job, settings, "writer");
  const result = await task(output, writer, [
    brief(kind, job.stage), contribution,
    "Return the zero-based proofIndex of the one supporting example. In quote, copy 12 to 250 consecutive characters from listing.description exactly.",
  ].join(" "), { role: "introduction", kind, stage: job.stage, ...input }, signal);
  const { proofIndex, ...copy } = result;
  const parsed = draftSchema.safeParse({ ...copy, proof: input.evidence[proofIndex] });
  if (!parsed.success || !job.description.includes(copy.quote) || !literal(input.listing.description, copy.quote)) {
    throw new Error("The note lacks an exact source quote or confirmed example.");
  }
  const [problem] = issues(parsed.data, settings.profile.years);
  if (problem) throw new Error("The writer returned an unusable note. " + problem);
  return { version: crypto.randomUUID(), kind, draft: parsed.data };
}

function assessment(job: Opportunity, note: Introduction, settings: Settings) {
  const input = context(job, settings, "reviewer");
  const { draft, kind, version } = note;
  if (purpose(job) !== kind || !input.evidence.includes(draft.proof) ||
      !job.description.includes(draft.quote) || !literal(input.listing.description, draft.quote)) {
    throw new Error("The stage, listing or evidence changed. Prepare a new note.");
  }
  const packet: ReviewPacket = {
    task: brief(kind, job.stage) + " " + readerBrief,
    work: JSON.stringify(draft),
    evidence: [JSON.stringify(input.listing), draft.proof, ...(input.profile ? [JSON.stringify(input.profile)] : [])],
  };
  // Bind the review to this opening and stage without sharing local identifiers.
  const stamp = fingerprint([version, kind, job.id, job.url, job.applyUrl, job.stage, job.stageAt, packet]);
  return { packet, stamp };
}

export async function checkIntroduction(job: Opportunity, note: Introduction, settings: Settings,
  providers: AgentProvider[], signal: AbortSignal): Promise<Review> {
  const { provider, agent } = required(settings, "reviewer", providers);
  const { packet, stamp } = assessment(job, note, settings);
  const problems = issues(note.draft, settings.profile.years);
  if (problems.length) return {
    reviewer: "Local checks", verdict: "revise", summary: "Fix these issues before a model review.",
    findings: problems.map(issue => ({ issue, evidence: "Current note", fix: issue })), fingerprint: stamp,
  };
  const review = await reviewWork(packet, provider, signal, agent);
  return { ...review, fingerprint: stamp };
}

export function currentIntroduction(job: Opportunity, note: Introduction, settings: Settings): boolean {
  if (note.review?.verdict !== "pass" || issues(note.draft, settings.profile.years).length) return false;
  try {
    return note.review.fingerprint === assessment(job, note, settings).stamp;
  } catch {
    return false;
  }
}
