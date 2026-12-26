import { z } from "zod";
import type { Feed } from "./http.ts";
import { description, field, isoDate, link, plainText, readJobs, salary } from "./normalize.ts";

const website = "https://jobicy.com";
const job = z.object({
  id: z.number().int().positive(),
  url: link.refine(url => url.startsWith(website + "/jobs/")),
  jobTitle: field, companyName: field, jobGeo: field,
  jobTypeSlugs: z.array(z.enum(["contract", "part-time", "full-time", "internship"])),
  jobDescription: description, pubDate: z.iso.datetime({ offset: true }),
  expiryDate: z.iso.datetime({ offset: true }).nullish(),
  salaryMin: z.number().nullish(), salaryMax: z.number().nullish(),
  salaryCurrency: field.nullish(), salaryPeriod: field.nullish(),
});

export function parseJobicy(input: unknown) {
  return readJobs(input, job, row => ({
    externalId: String(row.id), url: row.url,
    company: row.companyName, title: row.jobTitle, location: row.jobGeo, workMode: "remote",
    kind: row.jobTypeSlugs[0] ?? "unknown",
    description: plainText(row.jobDescription), skills: [],
    publishedAt: isoDate(row.pubDate), expiresAt: isoDate(row.expiryDate),
    salary: salary(row.salaryCurrency, row.salaryPeriod, row.salaryMin, row.salaryMax),
  }));
}

export const indiaRegion = "india,apac,anywhere";

export function jobicy(country: string): Feed {
  const region = country === "IN" ? "&geo=" + indiaRegion : "";
  return {
    id: "jobicy", name: "Jobicy", website,
    async read(get) {
      const response = await get(website + "/api/jobs?count=100" + region);
      return parseJobicy(response);
    },
  };
}
