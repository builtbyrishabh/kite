import { z } from "zod";
import type { Listing } from "../../core/ports.ts";
import type { Feed, GetJson } from "./http.ts";
import { applicationAddress, field, isoDate, plainText, salary } from "./normalize.ts";

export const api = "https://hn.algolia.com/api/v1";
export const website = "https://news.ycombinator.com";
const threadHit = z.object({
  objectID: z.string().regex(/^\d+$/), author: field, title: field, created_at_i: z.number(),
});

function parseRows<T>(rows: unknown[], schema: z.ZodType<T>): T[] {
  const valid: T[] = [];
  for (const row of rows) {
    const result = schema.safeParse(row);
    if (result.success) valid.push(result.data);
  }
  return valid;
}

export function validRows<T>(rows: unknown[], schema: z.ZodType<T>): T[] {
  const valid = parseRows(rows, schema);
  if (rows.length && !valid.length) throw new Error("No rows matched the Hacker News feed format.");
  return valid;
}

const comment = z.object({
  type: z.literal("comment"), id: z.number().int().positive(), parent_id: z.number().int(),
  text: z.string().max(40_000), created_at: z.iso.datetime({ offset: true }),
});

const freelanceOffer = /^seeking (?:a )?freelancers?\b/i;
const role = /\b(engineers?|developers?|designers?|architects?|founders?|managers?|scientists?|programmers?|analysts?|full[- ]?stack|devops|front[- ]?end|back[- ]?end)\b/i;
const geography = /\b(remote|worldwide|anywhere|on[- ]?site|hybrid|UTC|GMT)\b/i;
const payType = /\b(full[- ]?time|part[- ]?time|contract(?:or)?|freelance|intern(?:ship)?)\b/i;

function employment(header: string): Listing["kind"] {
  if (/\b(contract(?:or)?|freelance)\b/i.test(header)) return "contract";
  if (/\bpart[- ]?time\b/i.test(header)) return "part-time";
  if (/\bfull[- ]?time\b/i.test(header)) return "full-time";
  if (/\bintern(ship)?\b/i.test(header)) return "internship";
  return "unknown";
}

// A header may quote different pay per country. Ignore ambiguous currency and unlabelled periods.
function headerSalary(header: string, country: string) {
  const parts = header.split(/[|;]/).map(p => p.trim()).filter(p => /(?:USD|INR|[$₹])\s*\d/i.test(p));
  const local = parts.find(p => p.toLowerCase().startsWith(country.toLowerCase() + ":"));
  const pay = local?.slice(country.length + 1).trim() ?? (parts.length === 1 ? parts[0] : undefined);
  if (!pay) return;
  const result = /^(USD|US\$|INR|₹)\s*([\d,]+)(?:\s*[-–—]\s*([\d,]+))?\s*(LPA|\/(?:month|year|hour|hr))\b/i.exec(pay);
  if (!result) return;
  const [, symbol, lower, upper, unit] = result;
  if (!symbol || !lower || !unit) return;
  const currency = /INR|₹/i.test(symbol) ? "INR" : "USD";
  const lakhs = unit.toUpperCase() === "LPA";
  if (lakhs && currency !== "INR") return;
  const period = /month/i.test(unit) ? "monthly" : /hour|hr/i.test(unit) ? "hourly" : "annual";
  const amount = (value: string) => /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value)
    ? Number(value.replaceAll(",", "")) * (lakhs ? 100_000 : 1) : undefined;
  return salary(currency, period, amount(lower), amount(upper ?? lower));
}

// Lead headers can list several job titles and benefits alongside the location.
export function looksLikeLocation(part: string) {
  if (part.length > 80 || role.test(part) || payType.test(part) || /:\/\/|\w\.\w/.test(part)) return false;
  if (/\b(?:visa|sponsorship|benefits|equity|salary|roles?|interns|policy)\b/i.test(part)) return false;
  return geography.test(part) || /^(?:St\. |[\p{Lu}][\p{L} -]+, )[\p{Lu}][\p{L} -]+$/u.test(part);
}

function headerLocation(segments: string[], title = segments.find(part => role.test(part))) {
  return segments.filter(part => part !== title && (geography.test(part)
    || (!payType.test(part) && !part.includes("://") && !/[$£€₹]|USD|INR/i.test(part)))).join(" · ");
}

function listing(post: z.infer<typeof comment>, freelance: boolean, country: string): Listing | undefined {
  const text = plainText(post.text);
  const description = text.replace(/\S+/g, word =>
    word.includes("@") && word.includes(".") ? "[contact in original post]" : word);
  const [header = ""] = description.split("\n");
  if (!header || header.length > 500 || /^seeking work\b/i.test(header)) return;
  if (freelance && !freelanceOffer.test(header)) return;
  const segments = header.split(/\||\s[–—]\s/).map(part => part.trim()).filter(Boolean);
  const first = segments.shift();
  if (!first) return;
  const position = segments.find(part => role.test(part));
  if (!position && !freelance) return;
  const title = position || segments.find(part => !geography.test(part)) || "Freelance project";
  const location = headerLocation(segments, title);
  const noRemote = /\b(no|not)\s+remote\b/i.test(header);
  const onsite = noRemote || /\bon[- ]?site\b/i.test(header);
  const remote = !noRemote && /\b(remote|worldwide|anywhere)\b/i.test(header);
  const hybrid = /\bhybrid\b/i.test(header) || (onsite && remote && !/\bor\s+(remote|onsite)\b/i.test(header));
  return {
    invitation: applicationAddress(text),
    externalId: String(post.id), company: freelance ? "Hacker News client #" + post.id : first, title,
    url: `${website}/item?id=${post.id}`, description, skills: [], publishedAt: isoDate(post.created_at),
    location: location || "Not specified", salary: headerSalary(header, country),
    workMode: hybrid ? "hybrid" : remote ? "remote" : onsite ? "onsite" : "unknown",
    kind: freelance ? "contract" : employment(header),
  };
}

export async function threadComments(get: GetJson, feed: "freelance" | "hiring" | "leads") {
  const freelance = feed === "freelance";
  const title = freelance ? /^Ask HN: Freelancer\? Seeking freelancer\? \(\w+ \d{4}\)$/i
    : /^Ask HN: Who is hiring\? \(\w+ \d{4}\)$/i;
  const params = new URLSearchParams({
    tags: freelance ? "story" : "story,author_whoishiring",
    query: freelance ? "seeking freelancer" : "who is hiring",
    restrictSearchableAttributes: "title", hitsPerPage: "8",
  });
  const stories = z.object({ hits: z.array(z.unknown()) }).parse(await get(`${api}/search_by_date?${params}`));
  // The freelance thread is community-run. Never fall back to a stale hiring month.
  const hits = feed === "leads" ? validRows(stories.hits, threadHit) : z.array(threadHit).parse(stories.hits);
  const story = hits.find(hit => title.test(hit.title) && (freelance || hit.author === "whoishiring")
    && hit.created_at_i * 1000 > Date.now() - 40 * 86_400_000);
  if (!story && freelance) return [];
  if (!story) throw new Error("Could not find a recent Hacker News thread.");
  const thread = z.object({
    id: z.literal(Number(story.objectID)), author: z.literal(story.author),
    title: z.literal(story.title), children: z.array(z.unknown()),
  }).parse(await get(`${api}/items/${story.objectID}`));
  const comments = feed === "leads" ? validRows(thread.children, comment) : parseRows(thread.children, comment);
  return comments.filter(post => post.parent_id === thread.id);
}

export function hackerNews(countryCode: string, freelance: boolean): Feed {
  const country = new Intl.DisplayNames("en", { type: "region" }).of(countryCode) ?? countryCode;
  return {
    id: freelance ? "hn-freelance" : "hn-hiring",
    name: "Hacker News · " + (freelance ? "Freelance" : "Hiring"), website,
    async lookup(id, get) {
      if (!/^\d+$/.test(id)) throw new Error("Invalid post identifier.");
      const raw = await get(`${api}/items/${id}`);
      if (!raw) return null;
      const current = comment.parse(raw);
      return listing(current, freelance, country) ?? null;
    },
    async read(get) {
      const jobs: Listing[] = [];
      for (const post of await threadComments(get, freelance ? "freelance" : "hiring")) {
        const row = listing(post, freelance, country);
        if (row) jobs.push(row);
      }
      return jobs;
    },
  };
}
