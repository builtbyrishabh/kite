import assert from "node:assert/strict";
import { test } from "node:test";
import { qualifyPosts } from "../src/core/leads.ts";
import { matcher } from "../src/core/match.ts";
import { initialSettings, settingsSchema, type Settings } from "../src/core/model.ts";
import type { JobSource, Listing } from "../src/core/ports.ts";
import { searchPlan, sourcePlan } from "../src/core/search-plan.ts";
import { createSources } from "../src/integrations/sources/index.ts";
import { suggestExamples, suggestSkills } from "../src/renderer/resume.ts";

const designer = { headline: "Senior product designer at Example", skills: ["Figma", "UX research", "Webflow"] };
const opening: Listing = {
  externalId: "42", company: "Fictional", url: "https://jobs.example.test/42",
  title: "Product Designer", kind: "full-time", location: "Worldwide", workMode: "remote",
  description: "Design interfaces with Figma.", skills: [],
};

test("profile-based searches find relevant jobs and client projects without an assumed stack or salary floor", () => {
  const settings = initialSettings("demo", true);
  Object.assign(settings.profile, designer);
  const plan = searchPlan(settings.profile, "both");
  assert.equal(plan.suggestion, "product designer");
  assert.deepEqual(plan.searches.map(s => [s.kind, s.publicQuery, s.minMonthly, s.minHourly]),
    [["jobs", "", 0, 0], ["projects", "", 0, 0]]);
  settings.searches = plan.searches;
  const match = matcher(settingsSchema.parse(settings), Date.now());
  const job = match(opening);
  assert.equal(typeof job !== "string" && job[0]?.searchId, plan.searches[0]?.id);
  assert.notEqual(typeof match({ ...opening, title: "User Experience Designer" }), "string");
  for (const title of ["Fix a Webflow site", "Need a checkout redesigned"]) {
    const client = match({ ...opening, title, kind: "contract" });
    assert.equal(typeof client !== "string" && client[0]?.searchId, plan.searches[1]?.id);
  }
  assert.equal(match({ ...opening, description: "Use a different toolkit." }), "No matching skills");
});

test("résumé aliases and paired job titles still match individual jobs and projects locally", () => {
  for (const [headline, title, skill] of [
    ["Copywriter", "Copywriter", "Search engine optimization"],
    ["Recruiter", "Recruiter", "Recruitment"],
    ["Video Editor & Motion Designer", "Video Editor", "Premiere Pro"],
    ["Video Editor / Motion Designer", "Motion Designer", "Motion graphics"],
  ] as const) {
    const settings = initialSettings("demo", true);
    Object.assign(settings.profile, { headline, skills: suggestSkills(skill) });
    settings.searches = searchPlan(settings.profile, "both").searches;
    const match = matcher(settingsSchema.parse(settings), Date.now());
    for (const kind of ["full-time", "contract"] as const) {
      assert.notEqual(typeof match({ ...opening, title, kind, description: "We need experience with " + skill + "." }), "string", headline);
    }
    assert.deepEqual(sourcePlan(settings).publicQueries, []);
    assert.deepEqual(sourcePlan(settings).projectQueries, []);
  }
});

test("a UK profile keeps Great Britain listings eligible when the board sends GB", () => {
  const settings = initialSettings("demo", true);
  Object.assign(settings.profile, designer, { country: "UK" });
  settings.searches = searchPlan(settings.profile, "jobs").searches;
  const saved = settingsSchema.parse(settings);
  assert.equal(sourcePlan(saved).country, "GB");
  const result = matcher(saved, Date.now())({ ...opening, location: "United Kingdom", eligibleCountries: ["GB"] });
  assert.notEqual(typeof result, "string");
});

test("only a separately chosen Jobicy phrase enables its MCP source and the cache follows edits", () => {
  const settings = initialSettings("demo", true);
  settings.searches[0]!.publicQuery = "Other board";
  const cache = new Map<string, JobSource>();
  function source() {
    return createSources({ ...sourcePlan(settingsSchema.parse(settings)), cache }).find(s => s.id === "jobicy-mcp");
  }
  assert.equal(source(), undefined);
  for (const value of ["name@example.org", "https://example.org", "+1 555-555-0111", ""]) {
    assert.equal(settingsSchema.safeParse({ ...settings, jobicyQuery: value }).success, false);
  }
  settings.jobicyQuery = "  TypeScript  ";
  const chosen = source();
  assert.ok(chosen);
  settings.jobicyQuery = "TypeScript";
  assert.equal(source(), chosen);
  settings.jobicyQuery = "Design";
  assert.notEqual(source(), chosen);
  for (const search of settings.searches) search.enabled = false;
  assert.equal(source(), undefined);
});

test("a deliberate public phrase stays separate from local role and skill suggestions", () => {
  const { profile } = initialSettings("demo", true);
  const jobs = searchPlan(profile, "jobs", "  Workflow tools  ");
  assert.deepEqual(jobs.searches.map(search => search.publicQuery), ["Workflow tools"]);
  assert.equal(jobs.searches[0]?.kind, "jobs");
  assert.ok(jobs.searches[0]?.titles.includes("Full-stack"));
  assert.ok(jobs.searches[0]?.titles.includes("Software engineer"));
  const client = searchPlan({ headline: "I build sites for clients", skills: ["Webflow", "webflow"] }, "projects");
  assert.equal(client.searches[0]?.titles.filter(t => t.toLowerCase() === "webflow").length, 1);
  assert.equal(client.searches[0]?.publicQuery, "");
  assert.deepEqual(searchPlan({ headline: "Product designer", skills: [] }, "jobs").searches, []);
});

async function plannedSources(settings: Settings) {
  const requests: Record<string, string>[] = [];
  const sources = createSources({ ...sourcePlan(settings), transport: async url => {
    const request = new URL(url);
    assert.equal(request.origin + request.pathname, "https://himalayas.app/jobs/api/search");
    assert.equal(request.searchParams.size, new Set(request.searchParams.keys()).size);
    requests.push(Object.fromEntries(request.searchParams));
    return Response.json({ jobs: [] });
  } });
  const signal = new AbortController().signal;
  for (const source of sources.filter(s => s.website === "https://himalayas.app")) await source.fetch(signal);
  return { ids: sources.map(source => source.id), requests };
}

test("both goals share a public phrase once per feed, including an overlapping any-kind search", async () => {
  const settings = initialSettings("demo", true);
  settings.searches = searchPlan(settings.profile, "both", "Workflow tools").searches;
  settings.searches.push({ ...settings.searches[0]!, id: "either", kind: "any", publicQuery: "workflow tools" });
  const { ids, requests } = await plannedSources(settings);
  assert.ok(ids.includes("himalayas-typescript"));
  assert.ok(ids.includes("himalayas-typescript-contracts"));
  assert.deepEqual(requests.filter(r => r.q?.toLowerCase() === "workflow tools"), [
    { country: "IN", sort: "recent", q: "Workflow tools", ai_training: "hide" },
    { country: "IN", sort: "recent", q: "Workflow tools", employment_type: "Contractor,Part Time" },
  ]);

  for (const search of settings.searches) search.enabled = search.kind === "any";
  assert.deepEqual(sourcePlan(settings), {
    country: "IN", boards: [], jobs: true, projects: true, softwareJobs: true, softwareProjects: true,
    publicQueries: ["workflow tools"], projectQueries: ["workflow tools"],
  });
  settings.searches.at(-1)!.enabled = false;
  assert.deepEqual(sourcePlan(settings), {
    country: "IN", boards: [], jobs: false, projects: false, softwareJobs: false, softwareProjects: false,
    publicQueries: [], projectQueries: [],
  });
  assert.deepEqual((await plannedSources(settings)).requests, []);
  const paused = createSources({
    jobs: false, projects: false, publicQueries: ["Old role"], projectQueries: ["Old service"],
  });
  assert.ok(!paused.some(source => source.website === "https://himalayas.app"));
});

test("civil engineering, web design and business development do not imply software work", async () => {
  const settings = initialSettings("demo", true);
  settings.boards = [{ platform: "ashby", slug: "studio", company: "Sample Studio" }];
  for (const [role, skill, unrelated, employer = ""] of [
    ["Civil engineer", "AutoCAD", "Civil developer", " at Example AI"],
    ["Web designer", "Webflow", "Web developer"],
    ["Business developer", "Sales", "Business engineer", " for AI companies"],
    ["Business development manager", "CRM", "Software developer"],
  ] as const) {
    const headline = role + employer;
    settings.searches = searchPlan({ headline, skills: [skill] }, "both").searches;
    for (const search of settings.searches) {
      assert.ok(search.titles.includes(role));
      assert.ok(!search.titles.includes(unrelated), headline);
    }
    const { ids, requests } = await plannedSources(settings);
    assert.deepEqual(ids.filter(id => id.startsWith("ashby-")), ["ashby-studio"], headline);
    assert.ok(requests.every(params => !params.q), headline);
  }
});

test("mixed goals add software feeds only for the relevant work type", async () => {
  const settings = initialSettings("demo", true);
  const developer = { headline: "Web developer", skills: ["CSS"] };
  for (const tech of ["jobs", "projects"] as const) {
    settings.searches = [
      ...searchPlan(developer, tech).searches,
      ...searchPlan(designer, tech === "jobs" ? "projects" : "jobs").searches,
    ];
    const { requests } = await plannedSources(settings);
    const software = requests.filter(params => params.q);
    assert.ok(software.length);
    assert.ok(software.every(params => Boolean(params.employment_type) === (tech === "projects")));
  }
});

test("designer searches send only the active public phrase and use the matching Himalayas work filter", async () => {
  for (const goal of ["jobs", "projects"] as const) {
    const settings = initialSettings("demo", true);
    Object.assign(settings.profile, designer, { country: "CA" });
    const paused = settings.searches.find(search => search.kind !== goal)!;
    settings.searches = [
      ...searchPlan(designer, goal, "  Brand & product  ").searches,
      { ...paused, enabled: false, publicQuery: "Paused software search" },
    ];
    const { ids, requests } = await plannedSources(settings);
    const projects = goal === "projects";
    assert.equal(ids.includes("hn-freelance"), projects);
    assert.equal(ids.includes("social-freelance"), projects);
    assert.equal(ids.includes("hn-hiring"), !projects);
    const common = { country: "CA", sort: "recent" };
    const filters = projects ? { ...common, employment_type: "Contractor,Part Time" } : { ...common, ai_training: "hide" };
    assert.deepEqual(requests, [filters, { ...filters, q: "Brand & product" }]);
  }
});

test("a client can name a deliverable instead of a role while the profile still requires a real skill match", () => {
  const examples = [
    { profile: designer, title: "Need someone to create an interactive prototype", description: "Turn our flows into a Figma prototype." },
    { profile: { headline: "Digital marketer", skills: ["Google Ads"] },
      title: "Need someone to run a new campaign", description: "Please rebuild our Google Ads strategy." },
    { profile: { headline: "Creative agency", skills: ["Branding", "Illustrator"] },
      title: "Looking for an agency to design a logo", description: "Deliver the files in Illustrator." },
  ];
  for (const { profile, title, description } of examples) {
    const settings = initialSettings("demo", true);
    Object.assign(settings.profile, profile);
    settings.searches = searchPlan(profile, "projects").searches;
    const match = matcher(settings, Date.now());
    const project = { ...opening, title, description, kind: "contract" as const };
    assert.ok(Array.isArray(match(project)), title);
    assert.equal(match({ ...project, description: "A different field." }), "No matching skills");
    assert.equal(match({ ...project, kind: "full-time" }), "Work type");
    const post = { channel: "studio", id: "sample", url: project.url, title,
      text: description + " Remote contract.", publishedAt: "2026-03-01T13:00:00Z" };
    assert.equal(qualifyPosts([post], settings, Date.parse(post.publishedAt))[0]?.kind, "projects", title);
  }
});

test("résumé examples are exact selectable lines and skip contact details", () => {
  const result = "Designed a checkout prototype in Figma and tested it with six shop owners.";
  assert.deepEqual(suggestExamples([
    "Sample Designer", "• " + result, result, "Built a site.", "Launched our portfolio https://example.test/portfolio",
    "Led a launch for a forthcoming event. Contact us at team@example.test.",
  ].join("\n")), [result]);
});

test("adding suggestions keeps custom and paused searches intact and avoids duplicate IDs or repeated filters", () => {
  const settings = initialSettings("demo", true);
  settings.searches[0]!.id = "profile-jobs";
  const before = structuredClone(settings.searches);
  const { searches } = searchPlan(designer, "both", "", settings.searches);
  assert.deepEqual(settings.searches, before);
  assert.equal(searches.length, 2);
  searches[0]!.enabled = false;
  const combined = [...settings.searches, ...searches];
  settingsSchema.parse({ ...settings, searches: combined });
  assert.deepEqual(searchPlan(designer, "both", "", combined).searches, []);
  assert.equal(searches[0]?.enabled, false);
});
