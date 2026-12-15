import type { JobSource } from "../../core/ports.ts";
import { ashby } from "./ashby.ts";
import { demoSources } from "./demo.ts";
import { hackerNews } from "./hacker-news.ts";
import { himalayas } from "./himalayas.ts";
import { jobSource, type Transport } from "./http.ts";
import { jobicy } from "./jobicy.ts";
import { remotive } from "./remotive.ts";

interface Options {
  demo?: boolean;
  country?: string;
  publicQueries?: string[];
  cache?: Map<string, JobSource>;
  transport?: Transport;
}

export function createSources({ demo = false, country = "IN", publicQueries = [],
  cache = new Map<string, JobSource>(), transport = fetch }: Options = {}): JobSource[] {
  if (demo) return demoSources();
  if (!/^[A-Z]{2}$/.test(country)) throw new Error("Expected a two-letter country code.");
  const feeds = [
    himalayas(country, "TypeScript"),
    himalayas(country, "Next.js", "mid-level"),
    himalayas(country, "Next.js", "mid-level", 2),
    himalayas(country, "TypeScript", "contracts"),
    himalayas(country, "Full Stack", "contracts"),
    ashby("atlan", "Atlan"),
    ashby("korza", "Korza"),
    jobicy(country),
    remotive,
    hackerNews(country, false),
    hackerNews(country, true),
  ];
  const phrases = new Set(["typescript"]);
  for (const query of publicQueries) {
    const key = query.trim().toLowerCase();
    if (!key || phrases.has(key)) continue;
    phrases.add(key);
    feeds.push({ ...himalayas(country, query.trim()), id: "public-query-" + key });
  }
  return feeds.map(feed => {
    const key = country + ":" + feed.id;
    let source = cache.get(key);
    if (!source) {
      source = jobSource(feed, transport);
      cache.set(key, source);
    }
    return source;
  });
}
