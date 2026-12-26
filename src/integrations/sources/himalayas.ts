import { z } from "zod";
import type { Listing } from "../../core/ports.ts";
import type { Feed } from "./http.ts";
import { applicationAddress, description, field, isoDate, link, plainText, readJobs, salary } from "./normalize.ts";

const website = "https://himalayas.app";
const jobUrl = link.refine(url => url.startsWith(website + "/companies/"));
const job = z.object({
  title: field, companyName: field, guid: jobUrl, applicationLink: jobUrl,
  description, categories: z.array(field),
  locationRestrictions: z.array(field), timezoneRestrictions: z.array(z.number().min(-12).max(14)),
  pubDate: z.number().positive(), expiryDate: z.number().positive(),
  employmentType: field, minSalary: z.number().nullish(), maxSalary: z.number().nullish(),
  currency: field.nullish(), salaryPeriod: field.default("annual"),
});

// Skip obsolete region codes. Otherwise aliases like FX could replace the current code for France.
const countries = new Map<string, string>();
const display = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
for (const a of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
  for (const b of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    const name = display.of(a + b);
    if (name && new Intl.Locale("und-" + a + b).region === a + b) countries.set(name, a + b);
  }
}

function kind(type: string): Listing["kind"] {
  switch (type) {
    case "Full Time": return "full-time";
    case "Part Time": return "part-time";
    case "Contractor": case "Temporary": return "contract";
    case "Intern": return "internship";
    default: return "unknown";
  }
}

function listing(row: z.infer<typeof job>, country: string): Listing | undefined {
  const expiresAt = isoDate(row.expiryDate);
  const updatedAt = isoDate(row.pubDate);
  if (!updatedAt || !expiresAt) return;
  const text = plainText(row.description);
  const invitation = applicationAddress(text);
  const locations = row.locationRestrictions;
  const eligible = locations.map(name => countries.get(name)).filter(code => code !== undefined);
  const primary = locations.find(name => countries.get(name) === country) ?? locations[0];
  const location = locations.length > 3 ? `${primary} + ${locations.length - 1} other countries`
    : locations.join(", ") || "Worldwide";
  return {
    externalId: row.guid,
    url: row.guid, applyUrl: row.applicationLink, company: row.companyName, title: row.title,
    location, workMode: "remote", kind: kind(row.employmentType),
    eligibleCountries: eligible.length === locations.length ? eligible : undefined,
    utcOffsets: row.timezoneRestrictions,
    updatedAt, expiresAt,
    ...(invitation ? { invitation } : {}),
    description: text.replace(/\S+@\S+/g, "[contact in original post]"), skills: row.categories,
    salary: salary(row.currency, row.salaryPeriod, row.minSalary, row.maxSalary),
  };
}

export function himalayas(country: string, query: string, focus?: "contracts" | "part-time" | "mid-level" | "projects", page: 1 | 2 = 1): Feed {
  const params = new URLSearchParams({ country, q: query, sort: "recent" });
  if (!query) params.delete("q");
  // Retain paid model evaluation work in the contract and part-time feeds.
  if (focus === "projects") params.set("employment_type", "Contractor,Part Time");
  else if (focus === "contracts") params.set("employment_type", "Contractor");
  else if (focus === "part-time") params.set("employment_type", "Part Time");
  else params.set("ai_training", "hide");
  if (focus === "mid-level") params.set("seniority", "Mid-level");
  if (page === 2) params.set("page", "2");
  const label = [query || "All fields", focus, page === 2 ? "page 2" : undefined].filter(Boolean).join(" ");
  return {
    id: "himalayas-" + label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name: "Himalayas · " + label, website,
    async lookup(id, get) {
      const guid = jobUrl.parse(id);
      const { pathname } = new URL(guid);
      if (!/^\/companies\/[\w-]+\/jobs\/[\w-]+$/.test(pathname)) throw new Error("Invalid posting path.");
      const result = await get(website + "/jobs/api" + pathname);
      if (result === null) return null;
      const response = z.object({ job }).parse(result);
      const current = listing(response.job, country);
      if (!current?.description || current.url !== id) throw new Error("Could not confirm the same job.");
      return current;
    },
    async read(get) {
      const response = await get(`${website}/jobs/api/search?${params}`);
      return readJobs(response, job, row => listing(row, country));
    },
  };
}
