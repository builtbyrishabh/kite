import type { Profile, Search, Settings } from "./model.ts";
import { clean } from "./opening-key.ts";

export type Goal = "jobs" | "projects" | "both";

// "Engineer" and "developer" also occur in roles outside software.
const softwareRole = /\b(?:software|web|mobile|app(?:lication)?|ai|machine learning|product) (?:engineer(?:s|ing)?|develop(?:ers?|ment))\b/i;
const softwareStack = /\b(?:full[- ]?stack|front[- ]?end|back[- ]?end|typescript|javascript|react|next\.?js|node\.?js)\b/i;

function softwareSearch(search: Search) {
  return [...search.titles, ...search.coreSkills].some(term =>
    softwareRole.test(term) || softwareStack.test(term) || /^(?:software|developers?)$/i.test(term));
}

// Only the country, public terms and board choices cross the source boundary.
// Select fixed feed groups locally, without sending private skills or titles.
export function sourcePlan(settings: Settings) {
  const active = settings.searches.filter(s => s.enabled);
  const jobs = active.filter(s => s.kind !== "projects");
  const projects = active.filter(s => s.kind !== "jobs");
  const queries = (searches: Search[]) => [...new Set(searches.map(s => s.publicQuery).filter(Boolean))];
  return {
    country: settings.profile.country, boards: settings.boards,
    ...(active.length && settings.jobicyQuery ? { jobicyQuery: settings.jobicyQuery } : {}),
    jobs: jobs.length > 0, projects: projects.length > 0,
    softwareJobs: jobs.some(softwareSearch), softwareProjects: projects.some(softwareSearch),
    publicQueries: queries(jobs), projectQueries: queries(projects),
  };
}

// Listings name roles. Clients also name the outcome they want to buy.
// These are visible search terms only. They never become applicant skills.
const webProjects = ["Website", "Landing page", "Storefront"];
const specialties = [
  { role: /\b(?:product|ux|ui|user experience|interface) design(?:er)?\b|\bfigma\b/i,
    jobs: ["Product designer", "UX designer", "UI designer", "User experience designer", "User interface designer"],
    projects: ["Designer", "UX design", "UI design", "Redesign", "Redesigned", "Prototype", "Prototyping"] },
  { role: /\b(?:copywrit(?:er|ing)|content writ(?:er|ing)|copy editor)\b/i,
    jobs: ["Content writer", "Copywriter"], projects: ["Copywriting", "Blog", "Newsletter"] },
  { role: /\b(?:marketing|marketer|seo|paid search|google ads)\b/i,
    jobs: ["Marketing", "Marketer", "SEO"], projects: ["Campaign", "Paid search", "Lead generation"] },
  { role: /\b(?:brand|graphic|visual) design(?:er)?\b|\bbranding\b/i,
    jobs: ["Brand designer", "Graphic designer"], projects: ["Visual identity", "Logo", "Branding"] },
  { role: /\bweb develop(?:er|ment)\b/i, jobs: ["Web developer"], projects: webProjects },
  { role: /\b(?:web design(?:er)?|shopify|webflow|wordpress)\b/i, jobs: ["Web designer"], projects: webProjects },
  { role: /\b(?:ai|llm|agentic|machine learning)\b/i,
    jobs: ["AI engineer", "AI developer", "Applied AI"], projects: ["AI agent", "AI assistant", "Automation"] },
];

// Split complete roles, but keep a single title such as "Research & Development Engineer" intact.
const roleEnding = /\b(?:engineer|developer|designer|manager|writer|copywriter|editor|producer|analyst|specialist|consultant|researcher|recruiter|marketer|illustrator|artist|photographer|animator|strategist|director|architect|lead)$/i;

function roleTerms(headline: string): string[] {
  const primary = headline.split(/\s+(?:with|based|building|working|who|focused|speciali[sz]ing|using|[-–—])\s+|[|·,;:]/i)[0]!
    .replace(/^I(?: am|['’]m) an? /i, "")
    .replace(/^(?:(?:senior|junior|sr\.?|jr\.?|staff|principal|freelance|remote)\s+)+/i, "").trim();
  const roles = primary.split(/\s+[&/]\s+/);
  if (roles.length === 2 && roles.every(role => roleEnding.test(role))) return roles.flatMap(roleTerms);
  if (!clean(primary) || primary.length > 60 || primary.split(/\s+/).length > 5 ||
    /^(?:I\b|we\b)|@|https?|www\.|\d{4}/i.test(primary)) return [];
  if (/\b(engineer|developer)$/i.test(primary) && (softwareRole.test(primary) || softwareStack.test(primary))) {
    const alternative = /engineer$/i.test(primary) ? "developer" : "engineer";
    const focus = /^(?:full[- ]?stack|front[- ]?end|back[- ]?end)\b/i.exec(primary)?.[0];
    const broader = focus && /^full/i.test(focus) ? ["Software engineer", "Software developer"] : [];
    return [primary, primary.replace(/\w+$/, alternative), ...(focus ? [focus] : []), ...broader];
  }
  return [primary];
}

function unique(terms: string[]) {
  const seen = new Set<string>();
  return terms.filter(term => {
    const key = clean(term);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function searchPlan(profile: Pick<Profile, "headline" | "skills">, goal: Goal,
  publicQuery = "", existing: Search[] = []) {
  // An employer or client name can mention an unrelated specialty.
  const headline = profile.headline.trim().split(/\s+(?:at|for)\s+/i)[0]!;
  const roles = roleTerms(headline);
  const skills = unique(profile.skills).slice(0, 5);
  const suggestion = roles[0] ?? skills.find(skill => skill.length <= 60 && !/@|https?|www\.|\d{4}/i.test(skill));
  const searches: Search[] = [];
  if (!skills.length || !headline) return { suggestion, searches };
  const agency = /\b(?:agency|studio)\b/i.test(headline);
  const area = specialties.find(s => s.role.test(headline))
    ?? ((!roles.length || agency) ? specialties.find(s => s.role.test(skills.join(", "))) : undefined);
  const jobTitles = [...roles, ...(area?.jobs ?? [])];
  const services = [...(area?.projects ?? []), ...(agency ? ["Agency", "Studio"] : [])];
  const query = publicQuery.trim();
  for (const kind of ["jobs", "projects"] as const) {
    if (goal !== "both" && kind !== goal) continue;
    const titles = unique(kind === "projects" ? [...jobTitles, ...services, ...skills] : jobTitles.length ? jobTitles : skills);
    const terms = new Set(titles.map(clean));
    if (existing.some(search => search.kind === kind && search.publicQuery.toLowerCase() === query.toLowerCase()
      && search.titles.length === terms.size && search.titles.every(t => terms.has(clean(t))))) continue;
    const base = (suggestion ?? "Profile") + " " + kind;
    let id = "profile-" + kind, name = base;
    for (let n = 2; existing.some(s => s.id === id || s.name === name); n++) {
      id = "profile-" + kind + "-" + n;
      name = base + " " + n;
    }
    searches.push({
      id, name, kind, enabled: true, publicQuery: query,
      titles, keywords: [], coreSkills: [], exclude: [], remoteOnly: true,
      minMonthly: 0, minHourly: 0, minScore: 55,
    });
  }
  return { suggestion, searches };
}
