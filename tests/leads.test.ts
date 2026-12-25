import assert from "node:assert/strict";
import { test } from "node:test";
import { qualifyPosts } from "../src/core/leads.ts";
import { initialSettings } from "../src/core/model.ts";
import type { CommunityPost } from "../src/core/ports.ts";
import { searchPlan } from "../src/core/search-plan.ts";

const now = Date.parse("2026-06-20T12:00Z");
const settings = initialSettings("test", true);
const project: CommunityPost = {
  id: "one", channel: "projects", url: "https://example.test/posts/one", publishedAt: "2026-06-20T10:00Z",
  title: "Need someone to fix a Next.js checkout",
  text: "Our AI assistant loses orders on retry. Paid TypeScript project, remote worldwide. Budget USD 2,000.",
};
const job: CommunityPost = {
  id: "two", channel: "jobs", url: "https://example.test/posts/two", publishedAt: "2026-06-19T13:00Z",
  title: "[Hiring] Full-stack engineer for our AI team",
  text: "Full-time, remote worldwide. Build AI agents in TypeScript and React.",
};

test("a client request and a staff opening carry the source's words and a specific next check", () => {
  const leads = qualifyPosts([job, project], settings, now);
  assert.equal(leads.length, 2);
  const client = leads.find(l => l.kind === "projects");
  const role = leads.find(l => l.kind === "jobs");
  assert.equal(client?.match.searchId, "freelance");
  assert.equal(client.evidence, project.title);
  assert.match(client.nextStep, /scope|deliverable|deadline/i);
  assert.equal(role?.match.searchId, "engineering");
  assert.equal(role.evidence, job.title);
  assert.match(role.nextStep, /pay|salary/i);
  assert.equal(role.match.bucket, "check");
  assert.ok(role.match.skills.includes("TypeScript"));
});

test("buyer intent in a post body works without a made-up budget", () => {
  const request = "We're looking for a freelancer to build an AI search workflow in TypeScript.";
  const [lead] = qualifyPosts([{ ...project, title: "New search UI", text: request + " React, remote worldwide." }], settings, now);
  assert.equal(lead?.kind, "projects");
  assert.equal(lead.evidence, request);
  assert.match(lead.nextStep, /budget/i);
  assert.equal(lead.match.bucket, "check");
  const repair = { ...project, title: "Need a Next.js developer to fix our checkout", text: "Our AI widget fails in React and TypeScript." };
  assert.equal(qualifyPosts([repair], settings, now)[0]?.kind, "projects");
});

test("a fee tied to a writing or design deliverable reaches a clients-only search", () => {
  const custom = initialSettings("test", false);
  function client(headline: string, skills: string[], title: string, text: string) {
    custom.profile = { ...custom.profile, country: "GB", headline, skills };
    custom.searches = searchPlan(custom.profile, "projects").searches;
    return qualifyPosts([{ ...project, title, text }], custom, now)[0];
  }
  const title = "Looking for a copywriter to write three SEO blog posts.";
  const scope = "USD 500 for all three. Remote worldwide. Copywriting samples required.";
  const writer = (text: string) => client("Copywriter", ["SEO", "Copywriting"], title, text);
  assert.equal(writer(scope)?.kind, "projects");
  assert.equal(writer(scope)?.evidence, title);
  assert.equal(writer("£150 per article. Remote worldwide.")?.kind, "projects");
  assert.equal(writer("$500 for three blog posts. Remote worldwide.")?.kind, "projects");
  assert.equal(client("Brand designer", ["Figma"], "Need a brand designer to create a logo.",
    "€400 flat fee. Figma files required.")?.kind, "projects");
  assert.equal(writer("Full-time role. " + scope), undefined);
  assert.equal(writer("Salary USD 5000 per month to write articles. Remote worldwide."), undefined);
  assert.equal(writer("$0 total. Remote worldwide."), undefined);
});

test("distinguish people seeking work from buyers describing the work to be done", () => {
  const custom = initialSettings("test", true);
  custom.searches = searchPlan(custom.profile, "both").searches;
  function kinds(title: string, text = "") {
    return qualifyPosts([{ ...project, title, text: text + " Remote worldwide. React and TypeScript." }], custom, now)
      .map(item => item.kind);
  }
  for (const title of [
    "Looking for a Next.js developer to work remotely on my project",
    "I need a full-stack engineer for contract work",
    "Looking for a TypeScript developer to build a job board",
  ]) assert.deepEqual(kinds(title), ["projects"], title);
  for (const title of [
    "Seeking full-stack engineer positions", "Looking for a full-stack engineer position in a remote team",
    "I am looking for full-stack engineer contracts", "Looking for an engineering job as a full-stack developer",
  ]) assert.deepEqual(kinds(title), [], title);
  assert.deepEqual(kinds("We are hiring a full-stack engineer", "Demo project included."), ["jobs"]);
  custom.profile.headline = "Video editor";
  custom.profile.skills = ["Premiere Pro"];
  custom.searches = searchPlan(custom.profile, "projects").searches;
  assert.deepEqual(kinds("Seeking a video editor for a paid Premiere Pro project"), ["projects"]);
});

test("self-promotion, closed listings, discussions and unpaid work stay out of buyer results", () => {
  for (const title of [
    "[For hire] Full-stack engineer looking for work", "Full-stack engineer available for paid work",
    "Any AI team hiring a full-stack engineer?", "Advice about hiring a full-stack engineer",
    "Looking for a remote job as a full-stack engineer", "Seeking paid work as an AI engineer",
    "Hiring a full-stack engineer is difficult", "Hiring process for a full-stack engineer",
    "Seeking recommendations for AI freelancers", "Need advice from an AI engineer",
    "How much should hiring a full-stack engineer cost?", "How to find someone to fix a Next.js checkout",
    "[Closed] Hiring a full-stack engineer", "Not hiring a full-stack engineer",
  ]) {
    assert.deepEqual(qualifyPosts([{ ...job, title }], settings, now), [], title);
  }
  for (const phrase of ["Found someone.", "Position filled.", "Equity only.", "Only equity.", "No budget.", "This is unpaid.", "Volunteers only."]) {
    const post = { ...job, text: job.text + " " + phrase };
    assert.deepEqual(qualifyPosts([post], settings, now), [], phrase);
  }
});

test("saved searches, profile and hard restrictions still govern informal posts", () => {
  const custom = initialSettings("test", true);
  custom.searches[1]!.enabled = false;
  custom.profile.excludedCompanies = ["Forest Tools LLC"];
  for (const post of [
    project,
    { ...job, text: job.text + " Remote US only." },
    { ...job, text: "Hybrid in Mumbai. Use TypeScript, React and Node.js." },
    { ...job, text: job.text + " Salary USD 3,000/month." },
    { ...job, text: job.text + " Join Forest Tools." },
    { ...job, title: "[Hiring] Full-stack engineer", text: "Build React and TypeScript forms. Remote worldwide." },
    { ...job, title: "[Hiring] Full-stack engineer for Android" },
  ]) assert.deepEqual(qualifyPosts([post], custom, now), [], post.text);
});

test("the original post time and link are checked, and repeated posts appear once in score order", () => {
  for (const publishedAt of ["2026-06-13T11:59Z", "2026-06-20T12:01Z", "not a date"]) {
    assert.deepEqual(qualifyPosts([{ ...job, publishedAt }], settings, now), []);
  }
  const high = { ...job, text: job.text + " Pay USD 8,000/month." };
  const entries = [project, high, { ...high, channel: "other" }, { ...project, id: "three" },
    { ...job, id: "four", url: "file:///private" }];
  const results = qualifyPosts(entries, settings, now);
  assert.deepEqual(results.map(l => l.id), [high.id, project.id]);
});
