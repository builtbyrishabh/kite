import type { MaterialRequest } from "../core/brief.ts";
import type { Opportunity } from "../core/model.ts";
import { unsaved } from "./unsaved.ts";

export const requests = unsaved<MaterialRequest>();
export const defaultRequest: MaterialRequest = { letter: true, cv: true, brief: "", questions: [] };

export function acceptBrief(job: Opportunity, brief: MaterialRequest) {
  const prior = job.hold?.request ?? job.materials?.request;
  const questions = brief.questions.length === 1 && !brief.questions[0]!.text && prior?.questions.length
    ? prior.questions : brief.questions;
  requests.hold(job.id, { ...brief, questions, fact: prior?.fact });
}

// The writer commits a version before review. A stopped or failed review must leave it open.
export function interruptedBrief(request: MaterialRequest, prior?: string, current?: string) {
  return current && current !== prior ? undefined : request;
}
