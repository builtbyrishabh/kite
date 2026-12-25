import type { Listing } from "./ports.ts";
import type { Opportunity } from "./model.ts";

const day = 86_400_000;

export function followUpDue(job: Opportunity, now: number) {
  return (job.stage === "applied" || job.stage === "pitch") && now - job.stageAt >= 6 * day &&
    (job.followedUpAt === undefined || job.followedUpAt < job.stageAt);
}

// A board can stop returning an opening without supplying a closing date.
export function stale(job: Listing & { lastSeen?: number; withdrawn?: boolean; source?: { id: string } }, now: number) {
  const posted = Date.parse(job.publishedAt ?? job.updatedAt ?? "");
  return !!job.withdrawn || Date.parse(job.expiresAt ?? "") <= now || posted < now - 45 * day ||
    (job.source?.id !== "manual-opening" && job.lastSeen !== undefined && job.lastSeen < now - 7 * day);
}

export function canPrepare(job: Opportunity, now: number) {
  return job.stage === "new" && !stale(job, now) && !job.verificationFailed &&
    (job.source.id === "manual-opening" || job.matches.length > 0);
}
