import type { Listing } from "./ports.ts";
import type { Fit, Opportunity, Profile, Search, Settings } from "./model.ts";
import { stale } from "./freshness.ts";
import { fingerprint } from "./review.ts";
import { applicationLimit, isProject } from "./approach.ts";
import { clean, companyKey } from "./opening-key.ts";
import { skillAliases } from "./skill-terms.ts";
export { companyKey, roleKey } from "./opening-key.ts";

const day = 86_400_000;
const countries = new Intl.DisplayNames("en", { type: "region" });

export function identity(job: Listing) {
  // Listings returned by several searches share the origin and provider ID.
  // The same company can hire for two different openings with the same title.
  return fingerprint([URL.parse(job.url)?.origin ?? job.url, job.externalId]).slice(0, 24);
}

export function safeLink(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !/[\s\\]/.test(raw);
  } catch {
    return false;
  }
}

const synonyms: Record<string, string[]> = {
  "typescript": ["typescript", "ts"],
  "javascript": ["javascript", "js"],
  "node js": ["node js", "node"],
  "ai agents": ["ai agents", "agentic", "llm agent", "agent workflows"],
  "full stack": ["full stack", "fullstack"],
  "frontend": ["front end", "frontend"],
  "backend": ["back end", "backend"],
};
for (const [alias, skill] of Object.entries(skillAliases)) {
  const key = clean(skill);
  (synonyms[key] ??= [key]).push(clean(alias));
}

export function contains(normalized: string, term: string) {
  const key = clean(term);
  return (Object.hasOwn(synonyms, key) ? synonyms[key]! : [key]).some(alias => alias && normalized.includes(` ${alias} `));
}

function requiredYears(text: string) {
  const years = [...text.matchAll(/\b(\d{1,2})\s*(?:[-–—]|to)?\s*(?:\d{1,2})?\s*\+?\s*(?:years?|yrs?)\b(?:\s+of)?\s+(?:hands[- ]on |professional |relevant |industry |commercial |proven |work |software |engineering |development )*(?:experience|working|building|developing|in\b|with\b)/gi)];
  const explicit = [...text.matchAll(/(?:\b(?:experience|minimum|at least|seeking|requirement|you have|you bring)\s*[:\s]+|^\s*[-•]?\s*)(\d{1,2})\s*(?:[+]|(?:[-–—]|to)\s*\d+)?\s*(?:years?|yrs?)\b/gim)];
  return Math.max(0, ...[...years, ...explicit].map(m => Number(m[1])));
}

const countryNames = new Map([["us", "US"], ["usa", "US"], ["united states of america", "US"], ["uk", "GB"], ["gb", "GB"]]);
for (const code of ["US", "GB", "CA", "IN", "AU", "NZ", "IE", "DE", "FR", "ES", "NL", "SG", "BR", "MX"]) {
  countryNames.set(countries.of(code)!.toLowerCase(), code);
}

// Only trust a standalone restriction when we understand its entire list.
// “US or Canada only” includes both. “Our customers are in the US only” is unrelated.
function countryList(text: string) {
  if (!/\b(?:only|must (?:be based|be located|reside|live))\b/i.test(text)) return;
  const normalized = text.toLowerCase().replace(/\bu\.(?:s(?:\.a)?|k)\.?/g, name => name.replaceAll(".", ""));
  for (const clause of normalized.split(/[.!?;\n|•]|\s[-–—]\s/)) {
    const line = clause.trim();
    const list = /^(?:(?:you|applicants?|candidates?|contractors?) )?must (?:be based|be located|reside|live) (?:in|within) (.{2,100}?)(?: only)?$/.exec(line)
      ?? /^(?:(?:remote|location|based in|open to)\s*[:–-]?\s*)?\(?(.{2,100}?)(?:[- ](?:based )?(?:applicants?|candidates?|residents?|contractors?|freelancers?))?[- ]only\)?$/.exec(line);
    if (!list) continue;
    const names = list[1]!.split(/,\s*(?:or |and )?|\b(?:or|and)\b|[&/]/);
    const codes = names.map(name => countryNames.get(name.trim().replace(/^the /, "")));
    if (codes.every(Boolean)) return codes;
  }
}

function locationFit(job: Listing, profile: Profile): "yes" | "no" | "unknown" {
  const country = countries.of(profile.country) || profile.country;
  const location = ` ${clean(job.location)} `;
  const local = contains(location, country) || job.location.trim() === profile.country
    || (profile.country === "IN" && /\b(bengaluru|bangalore|mumbai|hyderabad|pune|chennai|delhi|gurugram|noida)\b/i.test(location));
  if (job.eligibleCountries?.length && !job.eligibleCountries.includes(profile.country)) return "no";
  const title = job.title.replace(/^.*[(\[](.+)[)\]]$/, "$1");
  const exclusive = countryList([job.location, title, job.description].join("\n"));
  if (exclusive && !exclusive.includes(profile.country)) return "no";
  if (profile.country === "IN") {
    if (job.utcOffsets?.length && !job.utcOffsets.includes(5.5)) return "no";
    const restrictions = /\b(?:(?:must|need to|required to) (?:be )?(?:located|based|reside|live|work|authorized to work|eligible to work) (?:within|in|from)|(?:open|available) only to (?:applicants|candidates) (?:based |located )?in|remote\s*[:–-]?)\s*(?:the )?(?:u\.?s\.?a?|united states|uk|united kingdom|canada|europe|eu|emea|latam|north america|australia)\b(?!\s*(?:or|and|,|\/)\s*(?:india|asia|apac))|\b(?:europe|north america|eu|emea|latam)[- ]+(?:residents? |candidates? |citizens? |remote )?only\b|\b(?:not (?:open|available) (?:in|to)|excluding|except)\s+india\b/i;
    if (/(?:\(|\s[-–—|]\s|,\s*)(?:remote[ ,-]*)?(?:china|canada|united states|usa?|u\.s\.|uk|united kingdom|europe|emea|latam|australia|brazil|germany|poland|france|singapore)(?: only)?\)?\s*$/i.test(job.title)
      || (!local && /\b(us|usa|united states|u s|united kingdom|uk|canada|europe|eu|emea|americas?|latam|australia|germany|london|brazil|singapore|ireland|france|poland|japan|china)\b/.test(location))
      || restrictions.test(job.description)) return "no";
  }
  if (local || job.eligibleCountries?.includes(profile.country) ||
    /\b(worldwide|world wide|anywhere|global|all countries|any country)\b/i.test(location) ||
    /\b(remote (?:from )?(?:anywhere|worldwide)|work from anywhere (?:in the world|worldwide)|open to all countries)\b/i.test(job.description)) return "yes";
  return "unknown";
}

type Assessment = Fit | string;

function optionalStack(job: Listing, terms: string[]) {
  const bonus = /\b(?:(?:is|are|would be) (?:a )?(?:plus|bonus|nice[- ]to[- ]have|optional)|bonus points for|nice[- ]to[- ]have:|optional:)/i;
  if (!terms.length || !bonus.test(job.description)) return false;
  const matches = (text: string) => {
    const normalized = " " + clean(text) + " ";
    return terms.some(term => contains(normalized, term));
  };
  if (matches(job.title)) return false;
  // Board tags often include optional skills. Check how the description actually uses them.
  const clauses = job.description.split(/[;\n!?]|\.\s+/).filter(matches);
  return clauses.length > 0 && clauses.every(part => bonus.test(part));
}

function unfamiliarBackend(description: string, profile: Profile) {
  const imperative = /(?:(?:solid|strong) (?:knowledge of|fundamentals in our stack|experience (?:in|with))|(?:must|need to|comfortable) (?:be )?(?:working )?(?:in|with)|(?:our|primary) (?:back[- ]?end|language|stack)|back[- ]?end\s*[:-]|(?:required|proficient|expertise|proficiency|programming experience) (?:in|with))[^;\n]{0,100}$|\bstrong\s+$/i;
  for (const match of description.matchAll(/\b(?:rust|ruby|java|golang|python|php)\b|c#|\.net/gi)) {
    const language = match[0];
    if (profile.skills.some(skill => clean(skill) === clean(language))) continue;
    const before = description.slice(Math.max(0, match.index - 150), match.index);
    const after = description.slice(match.index + language.length, match.index + language.length + 50);
    const alternative = /^\s+(?:and\/or|or)\s+([\w.+#]+)/i.exec(after)?.[1];
    if (alternative && profile.skills.some(s => contains(" " + clean(alternative) + " ", s))) continue;
    if (imperative.test(before) || /^\s+(?:services?|back[- ]?end|apis?|codebase|is required)\b/i.test(after)) return language;
  }
}

function assess(job: Listing, search: Search, profile: Profile, now: number, location: string): Assessment {
  const title = ` ${clean(job.title)} `;
  const full = `${title} ${clean(job.skills.join(" ") + " " + job.description)} `;
  const project = isProject(job);
  if ((search.kind === "jobs" && project) || (search.kind === "projects" && !project)) return "Work type";
  if (search.remoteOnly && (job.workMode === "hybrid" || job.workMode === "onsite")) return "On-site or hybrid";
  const titleTerm = search.titles.find(term => contains(title, term));
  if (!titleTerm || search.exclude.some(term => contains(title, term))) return "Role";
  if (search.keywords.length && !search.keywords.some(term => contains(full, term))) return "Focus area";

  if (search.coreSkills.length && !search.coreSkills.some(term => contains(full, term))) return "Required stack";
  const skills = profile.skills.filter(skill => contains(full, skill));
  if (!skills.length) return "No matching skills";
  const reasons = [`Matches “${titleTerm}”`, `Lists ${skills.slice(0, 4).join(", ")}`];
  const concerns: string[] = [];
  if (/\bcommission[- ]only\b/i.test(job.title + " " + job.description)) concerns.push("Confirm whether any pay is guaranteed.");
  if (/\b(?:no guaranteed (?:or consistent )?(?:task flow|hours|assignments|work|projects)|(?:hours|tasks|work) (?:are|is) not guaranteed)\b/i.test(job.description)) {
    concerns.push("Work volume is not guaranteed. Check how often paid tasks are available.");
  }
  if (/\b(?:provide|include|share|mention|disclose) (?:your )?(?:current|previous|last drawn) (?:ctc|salary|compensation|pay)\b/i.test(job.description)) {
    concerns.push("The employer asks for salary history. Check whether disclosure is required.");
  }
  const credential = /\b(?:certifications?|security clearance)\s+(?:(?:is|are)\s+)?(?:required|mandatory|a must)\b|\b(?:must (?:hold|have|possess)|required to hold) [^.;\n]{0,60}\b(?:certifications?|security clearance)\b/i.test(job.description);
  if (credential) concerns.push("Confirm the required certification or clearance.");
  const bonusOnly = optionalStack(job, search.coreSkills);
  if (bonusOnly) concerns.push("Your preferred stack appears only as an optional skill.");
  const pool = /\b(?:building|join|creating|growing) (?:our |a )?(?:candidate|talent) pool\b|\b(?:future openings|expression of interest)\b/i.test(job.description);
  if (pool) {
    concerns.push("This may be a talent pool for future work.");
  }
  if (skills.length === 1 && profile.skills.length > 1) concerns.push("Only one confirmed skill overlaps.");
  if (search.remoteOnly && /(?:may|will|might|potentially|expected to) (?:require |transition to |move to |return to |switch to |become |be )(?:a |an )?(?:on[- ]?site|in[- ]?office|hybrid|the office)/i.test(job.description)) {
    concerns.push("Remote now, with a possible move onsite.");
  }
  if (profile.country !== "US" && /\b(1099|c2c|corp[- ]to[- ]corp|w[- ]?2 only)\b/i.test(job.description)) {
    concerns.push("Check whether the contract allows international invoicing.");
  }
  const addressedToBot = /\b(if you(?: are|['’]re) (?:an? )?(?:ai|llm)|ignore (?:all )?(?:previous|prior) instructions|(?:attention|instructions? for) (?:ai|llms?))\b/i.test(job.description);
  if (addressedToBot) {
    concerns.push("This post addresses automated tools. Read the instructions yourself.");
  }
  const limit = applicationLimit(job.title + "\n" + job.description);
  if (limit === "personal") concerns.push("The employer asks you to write the application yourself.");
  if (limit === "manual") concerns.push("The employer rules out automated applications.");
  if (search.remoteOnly && job.workMode === "unknown") concerns.push("Confirm remote work.");
  if (location === "unknown") concerns.push(`Confirm eligibility in ${countries.of(profile.country)}.`);
  else reasons.push(`Location includes ${countries.of(profile.country)}`);
  const years = requiredYears(job.description);
  if (years > profile.years) concerns.push(`Asks for ${years}+ years. You listed ${profile.years}.`);
  const backend = unfamiliarBackend(job.description, profile);
  if (backend) concerns.push("Check the backend requirements for " + backend + ".");
  if (!profile.skills.some(s => /\b(?:electron|desktop)\b/i.test(s)) &&
      (contains(title, "Electron") || /\b(?:shipped|built|released)\b[^.\n]{0,60}\b(?:Electron|desktop app)\b/i.test(job.description))) {
    concerns.push("Confirm shipped desktop app experience.");
  }
  const senior = /\b(senior|sr|principal|staff|lead|head of|director)\b/i.test(title)
    || /\b(?:looking for|hiring|seeking|we need) (?:an? )?(?:senior|staff|lead|principal)\b/i.test(job.description);
  if (profile.years < 5 && senior) {
    concerns.push("Senior scope. Check the ownership expected.");
  }
  const salary = job.salary;
  if (salary && salary.currency === "USD") {
    const minimum = { year: search.minMonthly * 12, month: search.minMonthly, hour: search.minHourly, project: 0 }[salary.period];
    if (minimum && salary.max !== undefined && salary.max < minimum) return "Below pay floor";
    if (minimum && salary.min !== undefined && salary.min < minimum) concerns.push("The range starts below your minimum.");
    else if (minimum && salary.min) reasons.push("Meets your pay floor");
  } else if (salary && (search.minMonthly || search.minHourly)) {
    concerns.push(`Check ${salary.currency} pay against your USD floor.`);
  }
  const post = Date.parse(job.publishedAt ?? job.updatedAt ?? "");
  if (post < now - 21 * day) concerns.push("Over three weeks old. Confirm the role is open.");
  const recent = post >= now - 7 * day;
  const score = Math.min(100, 40 + Math.min(30, 10 * skills.length)
    + (location === "yes" ? 15 : 0) + (job.workMode === "remote" ? 5 : 0)
    + (recent ? 5 : 0) + (project ? 5 : 0));
  if (score < search.minScore) return "Below score threshold";
  const stretch = credential || bonusOnly || pool || addressedToBot || years > profile.years ||
    (profile.years < 5 && senior) || post < now - 21 * day;
  return { searchId: search.id, score, reasons, concerns, skills, stretch, bucket: concerns.length ? "check" : "strong" };
}

// Hard exclusions come first. An impressive skill score cannot offset a hiring restriction.
export function matcher(settings: Settings, now: number) {
  const { profile } = settings;
  const excluded = new Set(profile.excludedCompanies.map(companyKey));
  const searches = settings.searches.filter(s => s.enabled);
  return (job: Listing & { verificationFailed?: boolean }): Fit[] | string => {
    if (!job.title.trim() || !job.company.trim() || !job.description.trim() || !safeLink(job.url)
      || (job.applyUrl && !safeLink(job.applyUrl))) return "Incomplete source";
    if (excluded.has(companyKey(job.company))) return "Excluded company";
    if (/\b(?:unpaid|equity[- ]only|volunteer)\b/i.test(job.title) ||
        /\b(?:this (?:role|position|job|project|internship) is (?:an? )?|compensation\s*:\s*|pay\s*:\s*)(?:unpaid|equity[- ]only|volunteer)\b/i.test(job.description)) {
      return "Unpaid";
    }
    if (stale(job, now)) return "Expired or stale";
    const location = locationFit(job, profile);
    if (location === "no") return "Location restriction";
    const results = searches.map(s => assess(job, s, profile, now, location));
    const fits = results.filter((v): v is Fit => typeof v !== "string");
    if (job.verificationFailed) for (const fit of fits) {
      fit.bucket = "check";
      fit.stretch = true;
      fit.concerns.unshift("Could not confirm the opening. Check the source.");
    }
    return fits.length ? fits.sort((a, b) => a.bucket === b.bucket ? b.score - a.score : a.bucket === "strong" ? -1 : 1)
      : results.find((v): v is string => typeof v === "string" && v !== "Work type") ?? "Work type";
  };
}

export function rank(a: Opportunity, b: Opportunity) {
  const x = a.matches[0], y = b.matches[0];
  if (x?.bucket !== y?.bucket) return x?.bucket === "strong" || !y ? -1 : 1;
  // Prefer a recent, reachable opening with one question over a distant stretch role.
  return Number(!!x?.stretch) - Number(!!y?.stretch) ||
    (x?.concerns.length ?? 0) - (y?.concerns.length ?? 0) ||
    (y?.score ?? 0) - (x?.score ?? 0) || b.firstSeen - a.firstSeen ||
    (Date.parse(b.publishedAt ?? b.updatedAt ?? "") || 0) - (Date.parse(a.publishedAt ?? a.updatedAt ?? "") || 0);
}
