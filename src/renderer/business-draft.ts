import { clientsSchema, defaultClients } from "../core/clients/model.ts";
import { profileSchema, roles, type Role, type Settings } from "../core/model.ts";
import { searchPlan, type Goal } from "../core/search-plan.ts";
import type { Proposal } from "../core/setup.ts";
import type { Problems } from "./fields.tsx";
import { suggestName } from "./resume.ts";

export interface Example {
  id: string; text: string; use: boolean; from?: { place: string; text: string };
  out?: { job: string; at: number }[]; // Where its line belongs in the work history while it is taken out
  left?: string; // The role where the person took its line away and left the example
}
export interface Job {
  id: string; heading: string; bullets: string;
  waiting?: string[]; // What an update found for this role. It enters when the person adds it.
  emptied?: true; // Its last line went out with an example
}
export type Listed = "skills" | "keywords" | "education";
export interface Source { name: string; text: string; file?: true }

// A business as its form holds it. Lists are the text someone types. What stands in the last line helps to check
// and to update the form: it is never saved.
export interface Business {
  name: string; country: string; years: string; headline: string; skills: string;
  offer: string; keywords: string; clients: boolean; perDay: string; address: string;
  examples: Example[]; jobs: Job[]; education: string; contact: string; excludedCompanies: string; resumeName: string;
  sources: Source[]; note: string; waiting: Record<Listed, string[]>;
  seen: string[]; // Seen: each line that stood here. The person took out what is missing now.
}

const flat = (text: string) => text.trim().replace(/\s+/g, " ");
const unique = (rows: string[]) => [...new Set(rows.map(flat).filter(Boolean))];
export const values = (text: string) => unique(text.split(/[\n,]/));
export const lines = (text: string) => unique(text.split("\n"));
const split: Record<Listed, (text: string) => string[]> = { skills: values, keywords: values, education: lines };
const nothing: Business["waiting"] = { skills: [], keywords: [], education: [] };

function jobRows(jobs: Proposal["cv"]["experience"]): Job[] {
  return jobs.map(({ heading, bullets }, i) => ({
    id: jobs.findIndex(job => job.heading === heading) === i ? heading : heading + " " + i, heading, bullets: bullets.join("\n"),
  }));
}

export function fromSettings({ profile, clients }: Pick<Settings, "profile" | "clients">): Business {
  const { name, country, headline, resumeName, cv } = profile;
  return {
    name, country, headline, resumeName, years: String(profile.years), skills: profile.skills.join(", "),
    offer: clients.offer, keywords: clients.keywords.join(", "), clients: clients.enabled,
    perDay: String(clients.perDay), address: clients.address,
    examples: unique(profile.evidence).map(text => ({ id: text, text, use: true })),
    jobs: jobRows(cv?.experience ?? []),
    education: cv?.education.join("\n") ?? "", contact: cv?.contact ?? "", excludedCompanies: profile.excludedCompanies.join("\n"),
    sources: [], note: "", waiting: nothing, seen: [...profile.evidence, ...cv?.experience.flatMap(job => job.bullets) ?? []].map(flat),
  };
}

export const blank: Business = {
  name: "", country: "", years: "", headline: "", skills: "", offer: "", keywords: "", examples: [], jobs: [],
  education: "", contact: "", excludedCompanies: "", resumeName: "", clients: true, perDay: String(defaultClients().perDay), address: "",
  sources: [], note: "", waiting: nothing, seen: [],
};

// Where an excerpt begins. A reading joins wrapped lines, so the search ignores line ends.
function locate(excerpt: string, sources: Source[]) {
  for (const { name, text } of sources) {
    let joined = "";
    const starts = text.split("\n").map(line => {
      const start = joined && joined.length + 1;
      if (flat(line)) joined += (joined && " ") + flat(line);
      return Number(start);
    });
    const at = joined.indexOf(excerpt);
    if (at >= 0) return { place: `${name}, line ${starts.findLastIndex(start => start <= at) + 1}`, text: excerpt };
  }
}

// The newest texts, and each older one that still holds something the page shows and the newer ones do not.
function keepSources(older: Source[], newer: Source[], shown: string[]) {
  return older.reduce((kept, source) => {
    if (!shown.some(line => !locate(line, kept) && locate(line, [source]))) return kept;
    let { name } = source;
    while (kept.some(other => other.name === name)) name += " (earlier)";
    return [...kept, { ...source, name }];
  }, newer);
}

export function fromReading(reading: Omit<Proposal, "dropped">, sources: Source[]): Business {
  const { headline, years, skills, offer, keywords, evidence, cv } = reading;
  return {
    ...blank, sources, headline, offer, skills: skills.join(", "), keywords: keywords.join(", "),
    resumeName: sources.find(source => source.file)?.name ?? "",
    name: sources.map(source => suggestName(source.text)).find(Boolean) ?? "",
    years: years ? String(years) : "", // Zero means the text gave no dates
    examples: unique(evidence).map(text => ({ id: text, text, use: true, from: locate(text, sources) })),
    jobs: jobRows(cv.experience.filter(job => job.bullets.length)), // A CV role needs at least one fact
    education: cv.education.join("\n"),
  };
}

// An example can also be a line of the work history. One sentence shows in both places or in neither, so whatever
// happens to the example happens to that line, wherever it stands. Without a change the example goes.
export function changeExample(business: Business, row: Example, change?: Partial<Example>): Pick<Business, "examples" | "jobs"> {
  const next = change && { ...row, ...change };
  const others = business.examples.filter(other => other.id !== row.id);
  const put = (changed?: Example) => business.examples.flatMap(other => other.id !== row.id ? other : changed ?? []);
  if (next && !row.use && !next.use && next.text !== row.text) return { jobs: business.jobs, examples: put(next) }; // It is not in there
  const line = next?.use ? flat(next.text) : "";
  const isRow = (other: string) => !!flat(row.text) && flat(other) === flat(row.text);
  const out: NonNullable<Example["out"]> = [];
  const jobs = business.jobs.map(job => {
    let rows = job.bullets ? job.bullets.split("\n") : [];
    // Places count the lines that other examples keep out, so that lines return in their old order.
    const gaps = others.flatMap(other => other.out ?? []).filter(place => place.job === job.id).map(place => place.at).sort((a, b) => a - b);
    const before = row.out?.find(place => place.job === job.id)?.at, found = rows.findIndex(isRow);
    if (before === undefined && found < 0) return job;
    const at = before ?? gaps.reduce((place, gap) => gap <= place ? place + 1 : place, found);
    // While someone types, the text can equal another line for a moment. That line stays.
    if (before === undefined || !next?.use) rows = rows.filter(other => !isRow(other));
    if (line && !rows.some(other => flat(other) === line)) rows.splice(at - gaps.filter(gap => gap < at).length, 0, line);
    else out.push({ job: job.id, at });
    return { ...job, bullets: rows.join("\n"), emptied: rows.some(flat) ? undefined : true as const };
  });
  return { jobs, examples: put(next && { ...next, out: out.length ? out : undefined }) };
}

// One go at the lines of a role, until the person leaves the field: the business as it was, and which example each line is.
export interface LineEdit { from: Business; owners: (string | undefined)[] }

function ownersOf(rows: string[], examples: Example[]) {
  const free = examples.filter(row => row.use && flat(row.text));
  return rows.map(line => {
    const at = free.findIndex(row => flat(row.text) === flat(line));
    return at < 0 ? undefined : free.splice(at, 1)[0]!.id;
  });
}

// The other direction: an example follows its line. A line that was deleted, split or joined is nobody's line any more.
// Its example stays, and an emptied line gives back the words it had, because deleting goes letter by letter too.
export function changeLines(business: Business, job: Job, bullets: string, started?: LineEdit): { change: Pick<Business, "examples" | "jobs">; line: LineEdit } {
  const before = job.bullets.split("\n"), after = bullets.split("\n");
  const { from, owners } = started ?? { from: business, owners: ownersOf(before, business.examples) };
  let now = owners;
  if (after.length !== before.length) {
    const shorter = Math.min(before.length, after.length);
    let start = 0, end = 0; // The lines above and below the change
    while (start < shorter && before[start] === after[start]) start++;
    while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end++;
    const above = owners.slice(0, start), below = owners.slice(before.length - end);
    const free = business.examples.filter(row => !above.includes(row.id) && !below.includes(row.id));
    now = [...above, ...ownersOf(after.slice(start, after.length - end), free), ...below];
  }
  const corrected = new Map<string, string>(); // The same sentence can stand under another role
  const examples = business.examples.map(row => {
    const at = now.indexOf(row.id);
    if (at < 0) return owners.includes(row.id) ? { ...row, left: job.id } : row;
    const old = from.examples.find(other => other.id === row.id)?.text ?? row.text, line = after[at]!;
    if (!flat(line)) return { ...row, text: old, left: job.id };
    corrected.set(flat(old), flat(line));
    return { ...row, text: line, left: undefined };
  });
  const jobs = business.jobs.map(row => row.id === job.id ? { ...row, bullets, emptied: undefined } : { ...row,
    bullets: (from.jobs.find(other => other.id === row.id) ?? row).bullets.split("\n").map(line => corrected.get(flat(line)) ?? line).join("\n") });
  return { change: { examples, jobs }, line: { from, owners: now } };
}

// Ticked examples whose line the person took out of this role. They still count, so the page has to say it.
export const leftBehind = ({ examples }: Business, job: Job) =>
  examples.filter(row => row.use && row.left === job.id && !lines(job.bullets).includes(flat(row.text)));

const allLines = ({ examples, jobs }: Pick<Business, "examples" | "jobs">) =>
  unique([...examples.flatMap(row => [row.id, row.text]), ...jobs.flatMap(job => [...lines(job.bullets), ...job.waiting ?? []])]);

// The lines of examples that are not ticked. They return with their tick and never on their own.
function withheld(examples: Example[]) {
  const shown = new Set(examples.filter(row => row.use).map(row => flat(row.text)));
  return new Set(examples.map(row => flat(row.text)).filter(line => !shown.has(line)));
}

// Three versions of one list: what stands there, what the last reading put there, and what the new one found.
// Whatever the person added or changed stays, and what they took out does not return.
function mergeRows<T extends { id: string }>(current: T[], previous: T[], next: T[]) {
  const same = (row: T, other: T | undefined) => JSON.stringify(row) === JSON.stringify(other);
  const known = new Set([...current, ...previous].map(row => row.id));
  return [
    ...current.filter(row => next.some(found => found.id === row.id) || !same(row, previous.find(old => old.id === row.id))),
    ...next.filter(row => !known.has(row.id)),
  ];
}

function mergeItems(split: (text: string) => string[], ...versions: [current: string, previous: string, next: string]) {
  const [current, previous, next] = versions.map(text => split(text).map(id => ({ id })));
  return mergeRows(current!, previous!, next!).map(row => row.id);
}

function mergeJobs(current: Business, previous: Job[], next: Job[], removed: Set<string>) {
  // A line the person corrected as an example arrives corrected.
  const corrected = new Map(current.examples.map(row => [row.id, flat(row.text)]));
  const found = next.flatMap(job => {
    const before = lines(previous.find(row => row.id === job.id)?.bullets ?? "");
    const bullets = lines(job.bullets).map(line => before.includes(line) ? line : corrected.get(line) ?? line)
      .filter(line => line && !removed.has(line));
    return bullets.length ? { job: { ...job, bullets: bullets.join("\n") }, before: before.join("\n") } : [];
  });
  return mergeRows(current.jobs, previous, found.map(row => row.job)).map(job => {
    const read = found.find(row => row.job.id === job.id);
    if (!read || read.job === job) return job;
    const bullets = mergeItems(lines, job.bullets, read.before, read.job.bullets);
    return bullets.join("\n") === lines(job.bullets).join("\n") ? job : { ...job, bullets: bullets.join("\n"), emptied: undefined };
  });
}

function combine(current: Business, previous: Business, next: Business): Business {
  const newer = (field: "name" | "years" | "headline" | "offer") =>
    current[field] === previous[field] ? next[field] : current[field];
  const items = (field: "skills" | "keywords") => mergeItems(values, current[field], previous[field], next[field]).join(", ");
  const typed = new Set(current.examples.map(row => flat(row.text)));
  const here = new Set(allLines(current)), removed = new Set(current.seen.filter(line => !here.has(line)));
  const merged: Business = {
    ...current, name: newer("name"), years: newer("years"), headline: newer("headline"), offer: newer("offer"),
    skills: items("skills"), keywords: items("keywords"),
    examples: mergeRows(current.examples, previous.examples, next.examples.filter(row =>
      !removed.has(row.text) && (!typed.has(row.text) || current.examples.some(mine => mine.id === row.id)))),
    jobs: mergeJobs(current, previous.jobs, next.jobs, removed),
    education: mergeItems(lines, current.education, previous.education, next.education).join("\n"),
    resumeName: next.resumeName || (current.resumeName === previous.resumeName ? "" : current.resumeName),
  };
  merged.seen = [...removed, ...allLines(merged)];
  merged.sources = keepSources(current.sources, next.sources, [
    ...merged.examples.flatMap(row => row.from?.text ?? []), ...merged.jobs.flatMap(job => [...lines(job.bullets), ...job.waiting ?? []]),
    ...lines(merged.education), ...merged.waiting.education,
  ]);
  merged.examples = merged.examples.map(row => row.from ? { ...row, from: locate(row.from.text, merged.sources) ?? row.from } : row);
  return merged;
}

// A reading can bring back a line that an unticked example keeps out.
function takeOut(merged: Business): Business {
  return merged.examples.filter(row => !row.use).reduce((business, row) => {
    const back = new Set(business.jobs.filter(job => lines(job.bullets).includes(flat(row.text))).map(job => job.id));
    return { ...business, ...changeExample(business, { ...row, out: row.out?.filter(place => !back.has(place.job)) }, {}) };
  }, merged);
}

// Use a new reading without losing what the person typed or confirmed since the previous one.
export function merge(current: Business, previous: Business, next: Business): Business {
  return takeOut(combine(current, previous, next));
}

const without = (items: string[], known: string[]) => items.filter(item => !known.includes(item));
const several = (count: number, thing: string) => `${count} ${thing}${count === 1 ? "" : "s"}`;

// What an update found and the person has not added yet.
export const waitingAt = ({ examples }: Business, job: Job) =>
  without(job.waiting ?? [], [...lines(job.bullets), ...withheld(examples)]);
export const waitingIn = (business: Business, field: Listed) => without(business.waiting[field], split[field](business[field]));

export function addWaiting(business: Business, job: Job, items = waitingAt(business, job)): Job {
  const rest = without(waitingAt(business, job), items);
  return { ...job, bullets: [...lines(job.bullets), ...items].join("\n"), waiting: rest.length ? rest : undefined, emptied: undefined };
}
export function addFound(business: Business, field: Listed, items = waitingIn(business, field)): Partial<Business> {
  return { [field]: [...split[field](business[field]), ...items].join(field === "education" ? "\n" : ", ") };
}

const newExamples = (saved: Business, form: Business) =>
  form.examples.filter(row => !saved.examples.some(known => known.id === row.id));
const listed: Listed[] = ["skills", "keywords", "education"];
export const somethingWaits = (saved: Business, form: Business) => newExamples(saved, form).some(row => !row.use) ||
  form.jobs.some(job => waitingAt(form, job).length > 0) || listed.some(field => waitingIn(form, field).length > 0);

// Ticks and adds whatever waits, in the order of the page. What the settings have no room for keeps waiting.
export function addEverything(saved: Business, form: Business): Business {
  const known = check(form).problems;
  let next = form;
  function add(change: Partial<Business>) {
    const tried = { ...next, ...change };
    if (Object.keys(check(tried).problems).every(field => field in known)) next = tried;
  }
  for (const row of newExamples(saved, form)) if (!row.use) add(changeExample(next, row, { use: true }));
  for (const job of form.jobs) for (const line of waitingAt(form, job)) {
    add({ jobs: next.jobs.map(row => row.id === job.id ? addWaiting(next, row, [line]) : row) });
  }
  for (const field of listed) for (const item of waitingIn(form, field)) add(addFound(next, field, [item]));
  return next;
}

// What saving the form would add to the saved business, down to each line of work, and what waits for the person.
export function whatIsNew(saved: Business, form: Business): { text: string; lines?: string[] }[] {
  const examples = newExamples(saved, form);
  const news = (label: string, items: string[]) => items.length ? [{ text: `${label}: ${items.join(", ")}` }] : [];
  const filled = ([["name", "your name"], ["years", "years of experience"], ["headline", "what you do"], ["offer", "what you offer"]] as const)
    .filter(([field]) => !saved[field].trim() && form[field].trim()).map(([, label]) => label);
  return [
    ...examples.length ? [{ text: `${several(examples.length, "new example")}, ${examples.filter(row => row.use).length} ticked. Kite shows only the ones you tick.` }] : [],
    ...form.jobs.flatMap(job => {
      const known = saved.jobs.find(row => row.id === job.id);
      const text = `${known ? "New under" : "New role:"} ${job.heading}`;
      const waiting = examples.filter(row => !row.use && row.out?.some(place => place.job === job.id)).map(row => flat(row.text));
      return [
        { text, lines: without(lines(job.bullets), lines(known?.bullets ?? "")) },
        { text: text + " (only if you tick the examples)", lines: waiting },
        { text: text + " (only if you add the lines there)", lines: waitingAt(form, job) },
      ].filter(row => row.lines.length);
    }),
    ...([["skills", "New skills"], ["keywords", "New words that show a company may need you"], ["education", "New under Education"]] as const)
      .flatMap(([field, label]) => [
        ...news(label, without(split[field](form[field]), split[field](saved[field]))),
        ...news(label + " (only if you add them)", waitingIn(form, field)),
      ]),
    ...news("Filled in", filled),
  ];
}

// Adds a reading to a business that is already confirmed. Kite does not remember what the person once took out and
// saved, so nothing enters a list by itself: examples wait unticked, and everything else waits at its place.
// A line that is confirmed as work history is not news.
export function addReading(current: Business, reading: Business): Business {
  const confirmed = new Set(current.jobs.flatMap(job => lines(job.bullets)));
  const examples = reading.examples.filter(row => !confirmed.has(row.text)).map(row => ({ ...row, use: false }));
  const next = combine(current, blank, { ...reading, examples, skills: "", keywords: "", education: "" });
  const ofExamples = withheld(next.examples);
  const jobs = next.jobs.map(job => {
    const rows = lines(job.bullets), known = lines(current.jobs.find(row => row.id === job.id)?.bullets ?? "");
    const found = rows.filter(line => !known.includes(line) && !ofExamples.has(line)), bullets = without(rows, found);
    return !found.length ? job : { ...job, bullets: bullets.join("\n"), emptied: bullets.length ? undefined : true as const,
      waiting: unique([...job.waiting ?? [], ...found]) };
  });
  const wait = (field: Listed) => unique([...current.waiting[field], ...without(split[field](reading[field]), split[field](current[field]))]);
  return takeOut({ ...next, jobs, waiting: { skills: wait("skills"), keywords: wait("keywords"), education: wait("education") } });
}

// Someone who looks only for jobs does not see the client fields. What they typed there stays in the form.
export function jobsOnly(business: Business): Business {
  const { offer, keywords, address, perDay } = blank;
  return { ...business, offer, keywords, address, perDay, clients: false };
}

// One message for each part that can be refused, so that a new part cannot go without one.
type Checked = keyof Settings["profile"] | keyof Settings["clients"] | keyof NonNullable<Settings["profile"]["cv"]>;
const wrong: Record<Checked, string> = {
  name: "Enter your name, up to 140 characters.",
  country: "Choose your country. Kite checks which openings accept you.",
  years: "Enter your years of experience as a whole number from 0 to 80.",
  headline: "Say what you do in one line of up to 140 characters.",
  skills: "Name 1 to 60 skills, separated by commas.",
  excludedCompanies: "Keep each company on its own line of up to 140 characters.",
  offer: "Say what you offer and for whom, in up to 600 characters.",
  keywords: "Name 1 to 60 words that a company in need of you would use.",
  address: "Keep the address under 200 characters.",
  perDay: "Choose 1 to 5 companies per day.",
  evidence: "Tick up to 25 examples.",
  experience: "Keep up to 8 roles.",
  education: "Use up to 4 lines of 200 characters each.",
  contact: "Keep this on one line of up to 320 characters.",
  cv: "Check your work history.",
  resumeName: "Give the résumé file a shorter name.",
  enabled: "Choose whether Kite looks for clients.",
};

// What still needs attention, by field, or the settings Kite may use.
export function check(business: Business) {
  const { name, country, headline, resumeName, clients: enabled } = business;
  const examples = business.examples.filter(row => row.use && row.text.trim());
  // Whatever happened in the form, the CV never carries the sentence of an unticked example.
  const hidden = withheld(business.examples);
  const jobs = business.jobs.map(row => ({ ...row, rows: lines(row.bullets).filter(line => !hidden.has(line)) }))
    .filter(row => row.rows.length || !row.emptied && !row.bullets.trim() && row.heading.trim());
  const contact = business.contact.trim(), education = lines(business.education);
  const profile = profileSchema.safeParse({
    name, country, headline, resumeName, years: business.years.trim() ? Number(business.years) : undefined,
    skills: values(business.skills), excludedCompanies: lines(business.excludedCompanies), evidence: examples.map(row => flat(row.text)),
    cv: contact || jobs.length || education.length ? { contact, education,
      experience: jobs.map(row => ({ heading: flat(row.heading), bullets: row.rows })) } : undefined,
  });
  const clients = clientsSchema.safeParse({
    enabled, offer: business.offer, keywords: values(business.keywords), address: business.address,
    perDay: business.perDay.trim() ? Number(business.perDay) : undefined,
  });
  const problems: Problems = {};
  for (const { path } of [...profile.error?.issues ?? [], ...clients.error?.issues ?? []]) {
    const [field, row, part] = path[0] === "cv" ? path.slice(1) : path;
    if (field === "evidence" && typeof row === "number") {
      problems["example " + examples[row]!.id] = "Keep an example under 1,200 characters.";
    } else if (field === "experience" && typeof row === "number") {
      problems[`job ${jobs[row]!.id} ${part === "heading" ? "heading" : "bullets"}`] = part === "heading"
        ? "Name the role, employer and dates in up to 200 characters." : "Add 1 to 8 lines of up to 500 characters each.";
    } else {
      const part = (Object.keys(wrong) as Checked[]).find(name => name === field) ?? "cv";
      problems[part] = wrong[part];
    }
  }
  // A company is contacted only when its public text shares a keyword, and an email starts from the offer.
  if (enabled && !business.offer.trim()) problems.offer = wrong.offer;
  if (enabled && !values(business.keywords).length) problems.keywords = wrong.keywords;
  const ready = !Object.keys(problems).length && profile.data && clients.data;
  return { problems, confirmed: ready ? { profile: profile.data, clients: clients.data } : undefined };
}

export function startSettings(base: Settings, confirmed: Pick<Settings, "profile" | "clients">, goal: Goal, provider?: string): Settings {
  const agents = { ...base.agents };
  if (provider) for (const role of Object.keys(roles) as Role[]) agents[role] = { ...agents[role], provider };
  return { ...base, ...confirmed, agents, searches: searchPlan(confirmed.profile, goal).searches };
}
