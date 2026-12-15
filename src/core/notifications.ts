import type { Notice, Opportunity } from "./model.ts";
import type { Mail } from "./ports.ts";

export function newMatches(jobs: Opportunity[], at: number): Notice {
  const top = jobs.slice(0, 5);
  const title = jobs.length === 1 ? "One new match" : `${jobs.length} new matches`;
  return {
    id: crypto.randomUUID(), at, title, read: false,
    body: top.map(j => `${j.title} at ${j.company}`).join("\n"),
    opportunityIds: top.map(j => j.id),
  };
}

export function composeDigest(to: string, jobs: Opportunity[]): Mail {
  const paragraphs = jobs.slice(0, 5).map(job => [
    `${job.title} at ${job.company}`,
    job.location,
    job.matches[0]?.reasons.join(". "),
    `Listing on ${job.source.name}`,
    job.url,
  ].filter(Boolean).join("\n"));
  return {
    to, subject: `Kite found ${paragraphs.length} ${paragraphs.length === 1 ? "opening" : "openings"} for you`,
    body: paragraphs.join("\n\n") + "\n\nOpen Kite to read the requirements and prepare a draft.",
  };
}
