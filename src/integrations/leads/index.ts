import { z } from "zod";
import { publicListingText } from "../../core/opening-key.ts";
import type { Lead, LeadSource } from "../../core/ports.ts";
import { api, role, threadComments, validRows, website } from "../sources/hacker-news.ts";
import { publicSource, type PublicFeed, type Transport } from "../sources/http.ts";
import { description, field, plainText } from "../sources/normalize.ts";
import { demoTransport } from "./demo.ts";
import { companySite } from "./website.ts";

const story = z.object({
  objectID: z.string().regex(/^[1-9]\d*$/), title: field, created_at_i: z.int().positive(),
  points: z.int(), url: z.string().max(2048).nullish(), story_text: description.nullish(),
}).refine(hit => hit.url !== undefined || hit.story_text !== undefined);

function excerpt(text: string) {
  // Local numbers may omit the area code.
  return publicListingText(text).replace(/\b\d{3}[-. ]?\d{4}\b/g, "[contact omitted]");
}

function add(rows: Map<string, Lead>, site: string | undefined, name: string, kind: Lead["signal"]["kind"],
  text: string, id: string | number, date: Date) {
  if (!site) return;
  const company = name.split(/\(|https?:\/\/|\s[-–—|]\s|:\s/i, 1)[0]?.trim();
  if (!company || company.length > 100 || !/\p{L}/u.test(company) || excerpt(company) !== company) return;
  const at = date.toISOString();
  const previous = rows.get(site);
  if (previous && previous.signal.at >= at) return;
  rows.set(site, {
    company, website: site,
    signal: { kind, text: excerpt(text).slice(0, 600), url: `${website}/item?id=${id}`, at },
  });
}

function stories(show: boolean): PublicFeed<Lead> {
  const query = show ? "Show HN" : "Launch HN";
  return {
    id: show ? "hn-show" : "hn-launch", name: "Hacker News · " + query, website,
    async read(get) {
      const now = Math.floor(Date.now() / 1000);
      const since = now - (show ? 14 : 45) * 86400;
      const params = new URLSearchParams({
        query, tags: "story", restrictSearchableAttributes: "title", hitsPerPage: "1000",
        numericFilters: `created_at_i>=${since}` + (show ? ",points>5" : ""),
      });
      const body = z.object({ hits: z.array(z.unknown()) }).parse(await get(`${api}/search_by_date?${params}`));
      const rows = new Map<string, Lead>();
      for (const hit of validRows(body.hits, story)) {
        if (hit.created_at_i < since || hit.created_at_i > now || (show && hit.points <= 5)) continue;
        const title = plainText(hit.title);
        if (!title.toLowerCase().startsWith(query.toLowerCase() + ":")) continue;
        const html = hit.story_text ?? "";
        const site = companySite(html, hit.url);
        add(rows, site, title.slice(query.length + 1).trim(), "launch",
          [title, plainText(html)].filter(Boolean).join("\n"), hit.objectID, new Date(hit.created_at_i * 1000));
      }
      return [...rows.values()];
    },
  };
}

const hiring: PublicFeed<Lead> = {
  id: "hn-hiring-leads", name: "Hacker News · Who is hiring?", website,
  async read(get) {
    const rows = new Map<string, Lead>();
    for (const post of await threadComments(get, false)) {
      const text = plainText(post.text);
      const [first, details] = text.split(/[|\n]|\s[-–—]\s|\sis hiring\b/i, 2);
      if (!first || !details || role.test(first)) continue;
      if (/^(?:seeking work|hiring|remote|onsite|full[- ]time|we are hiring)\b/i.test(first)) continue;
      add(rows, companySite(post.text), first, "hiring", text, post.id, new Date(post.created_at));
    }
    return [...rows.values()];
  },
};

interface Options {
  demo?: boolean;
  transport?: Transport;
  cache?: Map<string, LeadSource>;
}

export function createLeadSources({
  demo = false, transport = fetch, cache = new Map<string, LeadSource>(),
}: Options = {}): LeadSource[] {
  return [stories(false), stories(true), hiring].map(feed => {
    const key = demo ? "demo:" + feed.id : feed.id;
    const existing = cache.get(key);
    if (existing) return existing;
    const source = publicSource(feed, demo ? demoTransport : transport);
    cache.set(key, source);
    return source;
  });
}
