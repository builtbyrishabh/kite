import type { Opportunity, Scan } from "../../core/model.ts";
import type { JobSource } from "../../core/ports.ts";
import { boardsSchema } from "../../core/sourcing.ts";
import type { sourcePlan } from "../../core/search-plan.ts";
import { ashby } from "./ashby.ts";
import { greenhouse } from "./greenhouse.ts";
import { demoSources } from "./demo.ts";
import { hackerNews } from "./hacker-news.ts";
import { himalayas } from "./himalayas.ts";
import { jobSource, type Transport } from "./http.ts";
import { jobicy } from "./jobicy.ts";
import { jobicyMcp } from "./jobicy-mcp.ts";
import { social } from "./social.ts";
import { remotive } from "./remotive.ts";

interface Options extends Partial<ReturnType<typeof sourcePlan>> {
  demo?: boolean;
  explore?: string[];
  cache?: Map<string, JobSource>;
  transport?: Transport;
}

export function createSources({ demo = false, explore = [], country = "IN", publicQueries = [], projectQueries = [],
  boards = [], jobs = true, projects = true, softwareJobs = true, softwareProjects = true, jobicyQuery,
  cache = new Map<string, JobSource>(), transport = fetch }: Options = {}): JobSource[] {
  const targeted = jobs || projects ? jobicyQuery?.trim() : undefined;
  if (demo) return demoSources(boards, targeted);
  if (!/^[A-Z]{2}$/.test(country)) throw new Error("Expected a two-letter country code.");
  const feeds = [jobicy(country), remotive];
  if (jobs) feeds.push(himalayas(country, ""), hackerNews(country, false));
  if (projects) feeds.push(himalayas(country, "", "projects"), hackerNews(country, true), social("freelance"));
  if (jobs && softwareJobs) feeds.push(himalayas(country, "TypeScript"), himalayas(country, "Next.js", "mid-level"),
    himalayas(country, "Next.js", "mid-level", 2));
  if (projects && softwareProjects) feeds.push(himalayas(country, "TypeScript", "contracts"),
    himalayas(country, "Full Stack", "contracts"), himalayas(country, "React", "part-time"));
  if ((jobs && softwareJobs) || (projects && softwareProjects)) feeds.push(ashby("atlan", "Atlan"), ashby("korza", "Korza"));
  for (const { platform, slug, company } of boardsSchema.parse(boards)) {
    const feed = platform === "ashby" ? ashby(slug, company) : greenhouse(slug, company);
    if (!feeds.some(s => s.id === feed.id)) feeds.push(feed);
  }
  feeds.push(...alternatives.filter(feed => explore.includes(feed.id) && !feeds.some(s => s.id === feed.id)));
  for (const [terms, focus] of [[publicQueries, undefined], [projectQueries, "projects"]] as const) {
    if (focus ? !projects : !jobs) continue;
    const phrases = new Set(!focus && softwareJobs ? ["typescript"] : []);
    for (const query of terms) {
      const key = query.trim().toLowerCase();
      if (!key || phrases.has(key)) continue;
      phrases.add(key);
      feeds.push({ ...himalayas(country, query.trim(), focus), id: (focus ? "project-query-" : "public-query-") + key });
    }
  }
  const sources = feeds.map(feed => {
    const key = country + ":" + feed.id + ":" + feed.name;
    let source = cache.get(key);
    if (!source) {
      source = jobSource(feed, transport);
      cache.set(key, source);
    }
    return source;
  });
  if (targeted) {
    const options = { term: targeted, country, projectsOnly: !jobs };
    const key = "jobicy-mcp:" + JSON.stringify(options);
    const source = cache.get(key) ?? jobicyMcp(options, transport);
    cache.set(key, source);
    sources.push(source);
  }
  return sources;
}

const alternatives = [
  social("hiring"), ashby("supabase", "Supabase"), social("freelance"), ashby("posthog", "PostHog"),
  social("getfedihired"), ashby("trailhq", "Trail"), ashby("railway", "Railway"),
  ashby("openrouter", "OpenRouter"), ashby("linear", "Linear"), ashby("replit", "Replit"),
];

// Keep one productive channel and test the least recently tried alternative.
export function exploration(scans: Scan[], jobs: Opportunity[]) {
  const choices = alternatives.map(feed => feed.id);
  const score = (id: string) => jobs.filter(j => j.source.id === id && !["closed", "bounced", "declined"].includes(j.stage)).reduce((total, j) =>
    total + (["reply", "interview", "offer", "paid"].includes(j.stage) ? 20 : ["applied", "pitch", "screening"].includes(j.stage) ? 4 : j.matches[0]?.bucket === "strong" ? 1 : 0), 0);
  const last = (id: string) => scans.find(s => s.sources.some(source => source.id === id))?.at ?? 0;
  const byAge = choices.sort((a,b) => last(a) - last(b));
  const best = [...byAge].sort((a,b) => score(b) - score(a))[0]!;
  return [best, byAge.find(id => id !== best)!];
}
