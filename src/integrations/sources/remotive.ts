import { z } from "zod";
import type { Listing } from "../../core/ports.ts";
import type { Feed } from "./http.ts";
import { description, field, isoDate, link, plainText, readJobs, salary } from "./normalize.ts";

const website = "https://remotive.com";
const job = z.object({
  id: z.number().int().positive(), title: field, company_name: field, description,
  url: link.refine(url => url.startsWith(website + "/remote-jobs/")),
  job_type: z.string().nullish(), candidate_required_location: z.string().nullish(),
  tags: z.array(z.string()).nullish(), publication_date: z.iso.datetime({ local: true, offset: true }),
  salary: z.string().max(200).nullish().catch(undefined),
});

function kind(value?: string | null): Listing["kind"] {
  switch (value) {
    case "contract": case "freelance": return "contract";
    case "full_time": return "full-time";
    case "part_time": return "part-time";
    case "internship": return "internship";
    default: return "unknown";
  }
}

// Only quote a USD range when the salary field gives a pay interval.
function pay(value?: string | null) {
  const match = /^(?:USD\s*|\$)([\d,.]+)(k?)\s*[-–—]\s*\$?([\d,.]+)(k?)\s*\/\s*(hour|hr|month|year)$/i.exec(value?.trim() ?? "");
  if (!match) return;
  const [, lower, k1, upper, k2, unit] = match;
  if (!lower || !upper || !unit || Boolean(k1) !== Boolean(k2)) return;
  const amount = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
  if (!amount.test(lower) || !amount.test(upper)) return;
  const min = Number(lower.replaceAll(",", "")) * (k1 ? 1000 : 1);
  const max = Number(upper.replaceAll(",", "")) * (k2 ? 1000 : 1);
  const period = /hour|hr/i.test(unit) ? "hourly" : /month/i.test(unit) ? "monthly" : "annual";
  if (min > 0 && max >= min) return salary("USD", period, min, max);
}

export const remotive: Feed = {
  id: "remotive", name: "Remotive", website, cacheHours: 6,
  async read(get) {
    const result = await get(website + "/api/remote-jobs?category=software-dev&limit=300");
    return readJobs(result, job, row => ({
      externalId: String(row.id), title: row.title, company: row.company_name, url: row.url,
      kind: kind(row.job_type), workMode: "remote", location: row.candidate_required_location || "Not specified",
      description: plainText(row.description), skills: (row.tags ?? []).map(s => s.trim()).filter(Boolean),
      // Remotive supplies local times with no UTC offset. Keep the stated calendar date.
      publishedAt: isoDate(row.publication_date.slice(0, 10)), salary: pay(row.salary),
    }));
  },
};
