import { ashby } from "./ashby.ts";
import { himalayas } from "./himalayas.ts";
import { jobSource, type Feed } from "./http.ts";

// Keep fictional posts on the same parsing path, including pay periods and location restrictions.
function demo(feed: Feed, jobs: unknown[]) {
  const website = "https://kite.example";
  return jobSource({
    ...feed, website, lookup: undefined, id: "demo-" + feed.id,
    async read(get) {
      return (await feed.read(get)).map(job => {
        const url = website + new URL(job.url).pathname;
        return { ...job, url, applyUrl: url + "/apply" };
      });
    },
  }, async () => Response.json({ jobs }));
}

export function demoSources() {
  const now = Math.floor(Date.now() / 1000);
  const hoursAgo = (n: number) => now - n * 3600;
  const post = (slug: string) => {
    const guid = "https://himalayas.app/companies/demo/jobs/" + slug;
    return {
      guid, applicationLink: guid + "?utm_source=api", expiryDate: now + 14 * 86400,
      locationRestrictions: ["India"], timezoneRestrictions: [5.5], currency: "USD",
      employmentType: "Full Time", salaryPeriod: "annual",
    };
  };
  const openings = [
    {
      ...post("northstar"), title: "Full-stack AI Engineer", companyName: "Northstar Labs",
      pubDate: hoursAgo(2), minSalary: 84000, maxSalary: 108000,
      categories: ["TypeScript", "Next.js", "Node.js", "PostgreSQL", "AI agents"],
      description: "<p>Build a research assistant that ties every answer to its sources.</p><p>Own the retrieval service in Node.js and PostgreSQL, the Next.js interface, and evaluations for AI agents. We’re looking for 3+ years of experience building SaaS products with TypeScript.</p><p>Remote in India. Share one example of how you checked the quality of a generated answer.</p>",
    },
    {
      ...post("loft"), title: "Senior AI Engineer", companyName: "Loft Signal",
      pubDate: hoursAgo(12), minSalary: 110000, maxSalary: 135000,
      categories: ["TypeScript", "React", "Node.js", "RAG"],
      description: "<p>Lead our RAG evaluation team and help customers measure answer accuracy.</p><p>We need 6+ years of experience building production AI products, including React interfaces and TypeScript services.</p>",
    },
    {
      ...post("canyon"), title: "Full-stack AI Engineer", companyName: "Canyon Ledger",
      pubDate: hoursAgo(1), locationRestrictions: ["United States"], timezoneRestrictions: [-8, -5],
      categories: ["TypeScript", "Next.js", "React", "AI agents"],
      description: "<p>Build AI agents with TypeScript and React. Must be based in the United States.</p>",
    },
  ];
  const projects = [
    {
      ...post("cirrus"), title: "AI Workflow Developer", companyName: "Cirrus Studio",
      pubDate: hoursAgo(4), employmentType: "Contractor", locationRestrictions: [], timezoneRestrictions: [],
      salaryPeriod: "hourly", minSalary: 60, maxSalary: 85,
      categories: ["TypeScript", "Next.js", "React", "AI agents"],
      description: "<p>Design a dashboard that shows which AI workflows failed and lets operators retry them.</p><p>We have a TypeScript API, a Next.js frontend, and four weeks to ship. We need a contractor for 20 hours per week, fully remote worldwide.</p><p>Include an example of a similar workflow you have shipped.</p>",
    },
    {
      ...post("juniper"), title: "Freelance AI Product Engineer", companyName: "Juniper Desk",
      pubDate: hoursAgo(31), employmentType: "Contractor", salaryPeriod: "hourly",
      minSalary: 48, maxSalary: 62, categories: ["Node.js", "TypeScript", "PostgreSQL"],
      description: "<p>Ship a small AI search widget for an existing help desk.</p><p>Build the TypeScript integration in Node.js and store feedback in PostgreSQL. Our design team can provide mockups on day one. The project runs for six weeks.</p>",
    },
  ];
  const jobUrl = "https://jobs.ashbyhq.com/acorn/product-engineer";
  return [
    demo(himalayas("IN", "TypeScript"), openings),
    demo(himalayas("IN", "TypeScript", "contracts"), projects),
    demo(ashby("acorn", "Acorn Cloud"), [{
      title: "Product Engineer", id: "acorn-product", jobUrl, applyUrl: jobUrl + "/application",
      publishedAt: new Date(hoursAgo(26) * 1000).toISOString(),
      employmentType: "FullTime", workplaceType: "Remote", isListed: true, isRemote: true, location: "India",
      descriptionPlain: "Build a React dashboard that helps support teams inspect AI responses and improve prompts.\nYou’ll work with our founding designer on a TypeScript and PostgreSQL stack. Two years of SaaS experience is enough. Our team is fully remote in India.",
    }]),
  ];
}
