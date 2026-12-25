import type { z } from "zod";
import type { manualOpeningSchema } from "./brief.ts";
import { identity } from "./match.ts";
import type { Opportunity } from "./model.ts";
import { existingOpening } from "./opening-key.ts";
import type { Listing } from "./ports.ts";
import { fingerprint } from "./review.ts";

export function manualOpening(input: z.infer<typeof manualOpeningSchema>, previous: Opportunity[], now: number): Opportunity {
  if (existingOpening(input, previous)) throw new Error("This opening is already in Kite. Open the existing record to continue.");
  const { company, title, url, description } = input;
  const listing: Listing = {
    company, title, url, description, externalId: "manual-opening-" + fingerprint(url),
    location: "Unknown", workMode: "unknown", kind: input.project ? "contract" : "unknown", skills: [],
  };
  return {
    ...listing, id: identity(listing),
    source: { id: "manual-opening", name: "Added by you", website: new URL(url).origin, checkable: false },
    stage: "new", firstSeen: now, lastSeen: now, stageAt: now, matches: [], notes: "", saved: true,
  };
}
