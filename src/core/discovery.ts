import { stale } from "./freshness.ts";
import { companyKey, identity, matcher, rank } from "./match.ts";
import type { JobSource, Listing } from "./ports.ts";
import type { Opportunity, Scan, Settings } from "./model.ts";

export function startScan(at: number): Scan {
  return {
    id: crypto.randomUUID(), at, total: 0, added: 0, strong: 0, state: "running", excluded: {}, sources: [],
  };
}

export function withoutReviews(stored: Opportunity): Opportunity {
  const job = structuredClone(stored);
  delete job.review;
  if (job.introduction) delete job.introduction.review;
  if (job.followUp) delete job.followUp.review;
  if (job.materials) delete job.materials.review;
  return job;
}

export async function discover(sources: JobSource[], scan: Scan, settings: Settings, previous: Opportunity[], signal: AbortSignal) {
  const match = matcher(settings, scan.at);
  const old = new Map(previous.map(j => [j.id, j]));
  const selected = new Map<string, Opportunity>();
  const rejected = new Set<string>();
  const retired = new Map<string, Opportunity>();
  const exclude = (reason: string) => { scan.excluded[reason] = (scan.excluded[reason] ?? 0) + 1; };
  const results = await Promise.all(sources.map(async source => {
    try {
      const listings = await source.fetch(AbortSignal.any([signal, AbortSignal.timeout(45_000)]));
      return { source, listings, failed: false };
    } catch {
      return { source, listings: [], failed: true };
    }
  }));
  signal.throwIfAborted();

  for (const { source, listings, failed } of results) {
    const { id: sourceId, name, website } = source;
    const origin = { id: sourceId, name, website, checkable: Boolean(source.verify) };
    scan.sources.push({ id: sourceId, name, count: listings.length, failed });
    scan.total += listings.length;
    for (const summary of listings) {
      const id = identity(summary);
      const existing = old.get(id);
      const listing = existing?.source.id === source.id && source.complete ? source.complete(summary, {
        company: existing.company, publishedAt: existing.publishedAt, updatedAt: existing.updatedAt, expiresAt: existing.expiresAt, form: existing.form,
      }) : summary;
      if (existing?.stage === "closed") {
        exclude("Dismissed");
        continue;
      }
      // A cached search page cannot supersede a definitive removal from the detail endpoint.
      if (existing?.withdrawn) {
        exclude("Closed by source");
        continue;
      }
      if (rejected.has(id)) {
        exclude("Duplicate");
        continue;
      }
      const matches = match(listing);
      if (typeof matches === "string") {
        // An explicit rejection overrides an older in-memory result from another feed.
        rejected.add(id);
        if (selected.delete(id)) exclude("Duplicate");
        if (existing) {
          const updated = mergeListing(listing, origin, [], existing, scan.at);
          retired.set(id, { ...withoutReviews(updated), insights: undefined });
        }
        exclude(matches);
        continue;
      }
      const job = mergeListing(listing, origin, matches, existing, scan.at);
      const duplicate = selected.get(id);
      if (duplicate) {
        exclude("Duplicate");
        if (rank(duplicate, job) <= 0) continue;
      }
      selected.set(id, job);
    }
  }
  for (const job of previous) {
    if (!selected.has(job.id) && !retired.has(job.id) && job.matches.length && stale(job, scan.at)) {
      retired.set(job.id, { ...withoutReviews(job), matches: [], insights: undefined });
    }
  }
  // Confirm the next shortlist against the live detail endpoint when one exists.
  const candidates = [...selected.values()].filter(job => job.stage === "new" &&
    (!job.announcedAt || old.get(job.id)?.verificationFailed) && job.matches[0]?.bucket === "strong").sort(rank).slice(0, 5);
  const checks = candidates.filter(job => job.source.checkable);
  // Several search feeds can share one board and its detail endpoint.
  const byBoard = Map.groupBy(checks, job => job.source.website);
  const verified = new Map<string, Opportunity>();
  await Promise.all([...byBoard.values()].map(async group => {
    for (const job of group) {
      signal.throwIfAborted();
      verified.set(job.id, await verifyOpening(job, sources, settings, scan.at, signal));
    }
  }));
  for (const job of checks) {
    const current = verified.get(job.id)!;
    if (current.matches.length) selected.set(job.id, current);
    else {
      selected.delete(job.id);
      if (current.withdrawn || old.has(job.id)) retired.set(job.id, current);
      exclude("Closed or changed");
    }
  }
  signal.throwIfAborted();
  const jobs = [...selected.values()].sort(rank);
  const fresh = jobs.filter(job => !old.has(job.id));
  const shortlist = new Set(candidates.map(j => j.id));
  const strong = jobs.filter(job => shortlist.has(job.id) && !job.announcedAt && job.matches[0]?.bucket === "strong");
  for (const job of strong) job.announcedAt = scan.at;
  scan.added = fresh.length;
  scan.strong = strong.length;
  const successes = scan.sources.filter(source => !source.failed).length;
  scan.state = !successes ? "failed" : successes < sources.length ? "partial" : "completed";
  return { jobs, fresh, strong, retired: [...retired.values()] };
}

function mergeListing(listing: Listing, source: Opportunity["source"], matches: Opportunity["matches"],
  old: Opportunity | undefined, now: number): Opportunity {
  const keys = [...Object.keys(listing), "applyUrl", "invitation", "form", "salary", "eligibleCountries", "utcOffsets",
    "publishedAt", "updatedAt", "expiresAt"] as (keyof Listing)[];
  const changed = old && keys.some(key =>
    JSON.stringify(old[key]) !== JSON.stringify(listing[key]));
  return {
    ...listing, id: identity(listing), matches, source, lastSeen: now,
    firstSeen: old?.firstSeen ?? now, stageAt: old?.stageAt ?? now, stage: old?.stage ?? "new",
    sentThread: old?.sentThread,
    saved: old?.saved ?? false, notes: old?.notes ?? "", draft: old?.draft, automaticDraft: old?.automaticDraft,
    contact: old?.contact && companyKey(old.company) === companyKey(listing.company) ? old.contact : undefined,
    manualOutreach: old?.manualOutreach,
    introPending: old?.introPending, followedUpAt: old?.followedUpAt,
    introduction: changed && old?.introduction ? { ...old.introduction, review: undefined } : old?.introduction,
    followUp: changed && old?.followUp ? { ...old.followUp, review: undefined } : old?.followUp,
    materials: changed && old?.materials ? { ...old.materials, review: undefined } : old?.materials,
    // A refreshed listing must not return a paused application to automatic outreach.
    hold: old?.hold,
    verifiedAt: changed ? undefined : old?.verifiedAt, announcedAt: old?.announcedAt,
    insights: changed ? undefined : old?.insights,
    review: changed ? undefined : old?.review,
  };
}

export async function verifyOpening(job: Opportunity, sources: JobSource[], settings: Settings, now: number,
  signal: AbortSignal): Promise<Opportunity> {
  const source = sources.find(s => s.id === job.source.id)
    ?? sources.find(s => s.website === job.source.website && s.verify);
  if (!job.source.checkable) return job;
  try {
    if (!source?.verify) throw new Error("Source unavailable.");
    const listing = await source.verify(job.externalId, signal);
    signal.throwIfAborted();
    if (!listing) {
      return { ...withoutReviews(job), withdrawn: true, verificationFailed: false, verifiedAt: undefined,
        matches: [], insights: undefined };
    }
    if (identity(listing) !== job.id) throw new Error("Different listing.");
    const matches = matcher(settings, now)(listing);
    const current = mergeListing(listing, job.source, typeof matches === "string" ? [] : matches, job, now);
    current.verifiedAt = now;
    return current.matches.length ? current : withoutReviews(current);
  } catch {
    signal.throwIfAborted();
    const unconfirmed = { ...withoutReviews(job), verificationFailed: true, verifiedAt: undefined };
    const matches = matcher(settings, now)(unconfirmed);
    return { ...unconfirmed, matches: typeof matches === "string" ? [] : matches };
  }
}
