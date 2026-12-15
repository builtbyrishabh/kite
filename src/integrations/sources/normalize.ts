import { decodeHTML } from "entities";
import { z } from "zod";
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

// Render only the returned text as text. Never evaluate a feed's markup or embedded links.
export function plainText(html: string) {
  let skip = false;
  const text = html.split(/(<[^<>]*>)/).map((part, i) => {
    if (i % 2 === 0) return skip ? "" : part;
    if (/^<(script|style)\b/i.test(part)) skip = true;
    if (/^<\/(script|style)>/i.test(part)) skip = false;
    return /^<\/?(p|li|br|h[1-6]|div|tr)\b/i.test(part) ? "\n" : "";
  }).join("");
  return decodeHTML(text).replace(/[^\S\n]+/g, " ").replace(/ *\n\s*/g, "\n").trim();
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
