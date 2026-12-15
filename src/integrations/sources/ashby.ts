import { z } from "zod";
import type { Listing } from "../../core/ports.ts";
import type { Feed } from "./http.ts";
import { description, field, isoDate, link, plainText, readJobs, salary } from "./normalize.ts";

const component = z.object({
  compensationType: field, interval: field.nullish(), currencyCode: field.nullish(),
  minValue: z.number().nullish(), maxValue: z.number().nullish(),
});
const job = z.object({
  id: field.optional(), title: field, isListed: z.boolean(),
  jobUrl: link, applyUrl: link,
  location: field, secondaryLocations: z.array(z.object({ location: field })).default([]),
  employmentType: field.optional(), workplaceType: field.optional(), publishedAt: z.iso.datetime({ offset: true }).optional(),
  descriptionPlain: description.nullish(), descriptionHtml: description.nullish(),
  compensation: z.object({
    compensationTiers: z.array(z.object({ components: z.array(component) })),
  }).nullish().catch(undefined),
});

function kind(type?: string): Listing["kind"] {
  switch (type) {
    case "FullTime": return "full-time";
    case "PartTime": return "part-time";
    case "Temporary": case "Contract": return "contract";
    case "Intern": return "internship";
    default: return "unknown";
  }
}

export function ashby(board: string, company: string): Feed {
  const website = `https://jobs.ashbyhq.com/${board}`;
  return {
    id: "ashby-" + board.toLowerCase(),
    name: company + " · Ashby", website,
    async read(get) {
      const payload = await get(`https://api.ashbyhq.com/posting-api/job-board/${board}?includeCompensation=true`);
      return readJobs(payload, job, row => {
        if (!row.isListed || ![row.jobUrl, row.applyUrl].every(url =>
          url.toLowerCase().startsWith(website.toLowerCase() + "/"))) return;
        const locations = new Set([row.location, ...row.secondaryLocations.map(x => x.location)]);
        // isRemote includes hybrid positions. Only workplaceType distinguishes the two.
        const workMode = row.workplaceType === "Remote" ? "remote" : row.workplaceType === "Hybrid"
          ? "hybrid" : row.workplaceType === "OnSite" ? "onsite" : "unknown";
        // A range across zones might quote the wrong salary for the applicant.
        const tiers = row.compensation?.compensationTiers;
        const pay = tiers?.length === 1
          ? tiers[0]?.components.find(c => c.compensationType === "Salary") : undefined;
        return {
          externalId: row.id ?? row.jobUrl, company, title: row.title, url: row.jobUrl, applyUrl: row.applyUrl,
          kind: kind(row.employmentType), workMode, location: [...locations].join(", "),
          description: row.descriptionPlain?.trim() || plainText(row.descriptionHtml ?? ""),
          publishedAt: isoDate(row.publishedAt), skills: [],
          salary: pay && salary(pay.currencyCode, pay.interval, pay.minValue, pay.maxValue),
        };
      });
    },
  };
}
