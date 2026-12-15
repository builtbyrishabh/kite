import type { Listing } from "./ports.ts";

const day = 86_400_000;

// A board can stop returning an opening without supplying a closing date.
export function stale(job: Listing & { lastSeen?: number; withdrawn?: boolean }, now: number) {
  const posted = Date.parse(job.publishedAt ?? job.updatedAt ?? "");
  return !!job.withdrawn || Date.parse(job.expiresAt ?? "") <= now || posted < now - 45 * day ||
    (job.lastSeen !== undefined && job.lastSeen < now - 7 * day);
}
