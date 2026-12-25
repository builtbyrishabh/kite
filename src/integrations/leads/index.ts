import { z } from "zod";
import { publicListingText } from "../../core/opening-key.ts";
import type { Lead, LeadSource } from "../../core/ports.ts";
import { api, looksLikeLocation, threadComments, validRows, website } from "../sources/hacker-news.ts";
import { publicSource, type PublicFeed, type Transport } from "../sources/http.ts";
import { description, field } from "../sources/normalize.ts";
import { demoTransport } from "./demo.ts";
import { companySite, postText, redactEmails, siteKey } from "./website.ts";

const story = z.object({
  objectID: z.string().regex(/^[1-9]\d*$/), title: field, created_at_i: z.int().positive(),
  points: z.int(), url: z.string().max(2048).nullish(), story_text: description.nullish(),
}).refine(hit => hit.url !== undefined || hit.story_text !== undefined);

function excerpt(text: string) {
  // Local numbers may omit the area code.
  return publicListingText(redactEmails(text)).replace(/\b\d{3}[-. ]?\d{4}\b/g, "[contact omitted]");
}

function namePart(text: string) {
  return text.split(/\((?!\s*(?:at|a|[@＠])\s*\))|https?:\/\//i, 1)[0]?.trim() ?? "";
}

function companyName(text: string) {
  return excerpt(text).split(/\[contact omitted\]/, 1)[0]?.replace(/^\*+|\*+$/g, "").trim() ?? "";
}

function storyName(title: string) {
  const name = companyName(namePart(title).split(/[,;:–—|]|\s+-|-\s+/, 1)[0] ?? "");
  if (name.split(/\s+/).length > 3 || /^(?:i|we|a|an|the|my|how)\b/i.test(name)) return "";
  if (/\s[a-z]/.test(name) || /^(?:build|make|track|create|turn|find|run|use)\s/i.test(name)) return "";
  return name;
}

function add(rows: Map<string, Lead>, lead: Lead) {
  const { company, website } = lead;
  if (!company || company.length > 100 || !/\p{L}/u.test(company) || excerpt(company) !== company) return;
  const key = siteKey(website);
  const previous = rows.get(key);
  if (!previous || previous.signal.at < lead.signal.at) rows.set(key, lead);
}

function signal(kind: Lead["signal"]["kind"], text: string, id: string | number, date: Date) {
  return { kind, text: excerpt(text).slice(0, 600), url: `${website}/item?id=${id}`, at: date.toISOString() };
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
        const title = postText(hit.title);
        if (!title.toLowerCase().startsWith(query.toLowerCase() + ":")) continue;
        const html = hit.story_text ?? "";
        const name = storyName(title.slice(query.length + 1).trim());
        const site = companySite(name, html, hit.url);
        if (!site) continue;
        const company = name || siteKey(site);
        const text = [title, postText(html)].filter(Boolean).join("\n");
        add(rows, { company, website: site, signal: signal("launch", text, hit.objectID, new Date(hit.created_at_i * 1000)) });
      }
      return [...rows.values()];
    },
  };
}

function hiringHeader(text: string) {
  const [header = "", body] = text.split("\n", 2);
  if (header.length > 500) return;
  const parts = header.split(/\||\s(?:--|[-–—])\s|\sis hiring\b/i).map(part => part.trim()).filter(Boolean);
  const first = namePart(parts.shift() ?? "");
  if (!first || (!parts.length && !body)) return;
  const reversed = /^[^,]+,\s+[^,]+$/.test(first) && !/,\s*(?:inc|llc|ltd|corp)\.?$/i.test(first);
  const company = companyName(reversed ? namePart(parts.shift() ?? "") : first);
  if (/^(?:seeking work|hiring|remote|onsite|full[- ]time|we are hiring|applications closed)\b/i.test(company)) return;
  if (reversed) parts.unshift(first);
  const location = parts.filter(part => excerpt(part) === part && looksLikeLocation(part)).join(" · ");
  return { company, location: location || undefined };
}

const hiring: PublicFeed<Lead> = {
  id: "hn-hiring-leads", name: "Hacker News · Who is hiring?", website,
  async read(get) {
    const rows = new Map<string, Lead>();
    for (const post of await threadComments(get, "leads")) {
      const text = postText(post.text);
      const header = hiringHeader(text);
      if (!header) continue;
      const { company, location } = header;
      const site = companySite(company, post.text);
      if (!site) continue;
      add(rows, {
        company, website: site, location,
        signal: signal("hiring", text, post.id, new Date(post.created_at)),
      });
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
