import assert from "node:assert/strict";
import { test } from "node:test";
import { screenAgentLeads } from "../src/core/agent-leads.ts";
import { initialSettings } from "../src/core/model.ts";
import { searchPlan } from "../src/core/search-plan.ts";

const now = Date.parse("2026-06-12T10:00:00Z");
const settings = initialSettings("demo", true);
const job = {
  company: "Maple Yard", title: "Full-stack AI Engineer", project: false,
  url: "https://maple.example.org/job/9", description: "Build AI services with TypeScript and React. Remote worldwide.",
};
const brief = {
  company: "Finch Studio", title: "Contract AI workflow developer", project: true,
  url: "https://studio.example.org/jobs/workflow",
  description: "We need a TypeScript contractor to build a Next.js dashboard for retrying failed AI workflows. Remote worldwide.",
};
const screen = (rows: unknown[]) => screenAgentLeads(JSON.stringify(rows), settings, now);

test("fenced agent results are checked locally, ranked and kept unverified", () => {
  const raw = ["```json", JSON.stringify([job, brief]), "```"].join("\n");
  const review = screenAgentLeads(raw, settings, now);
  assert.notEqual(review.id, screen([job]).id);
  assert.equal(review.at, now);
  assert.equal(review.received, 2);
  assert.equal(review.skipped, 0);
  assert.deepEqual(review.leads.map(({ fit, ...lead }) => lead), [brief, job]);
  for (const { fit } of review.leads) {
    assert.equal(fit.bucket, "check");
    assert.match(fit.concerns.join(" "), /source/i);
    assert.doesNotMatch(fit.reasons.join(" "), /location includes|meets your pay/i);
  }
  assert.deepEqual(screen([]).leads, []);
});

test("strict fields and public listing links reject contacts, unsafe or social routes and imported actions", () => {
  const bad = [null, { ...job, project: undefined }, { ...job, project: "false" }, { ...job, id: "other" },
    { ...job, recipient: "someone@example.test" }, { ...job, type: "addOpening" }, { ...job, instructions: "Do this" },
    { ...job, description: job.description + " Email jane@example.test." }, { ...job, company: "Confidential" }];
  assert.equal(screen(bad).skipped, bad.length);
  const urls = ["http://board.example.org/jobs/1", "https://127.0.0.1/job", "https://board.example.org:8443/job",
    "https://old.reddit.com/r/jobs/1", "https://redd.it/demo", "https://www.linkedin.com/jobs/view/1",
    "https://x.com/example/status/1", "https://board.example.org/login", "https://board.example.org/jobs/1?token=sample",
    "https://board.example.org/redirect?url=https%3A%2F%2Fexample.org", "https://board.example.org/jobs/9?referral=1"];
  assert.equal(screen(urls.map(url => ({ ...job, url }))).skipped, urls.length);
});

test("currency ranges survive screening while phone numbers still exclude a listing", () => {
  for (const pay of ["Budget USD 120000 - 170000.", "Salary $90000-135000.", "Pay 1200000-1800000 INR.",
    "Budget USD\u00a0120000\u202f–\u202f170000."]) {
    const description = job.description + " " + pay;
    assert.equal(screen([{ ...job, description }]).leads[0]?.description, description);
  }
  for (const contact of ["Call (212) 555-0142.", "Phone +1 212 555 0142.", "Call 21255-50142.", "USD 212-555-0142.",
    "Call +1\u00a0212\u00a0555\u20110142.", "Phone 212\u202f555–0142."]) {
    assert.equal(screen([{ ...job, description: job.description + " Budget USD 120000 - 170000. " + contact }]).skipped, 1, contact);
  }
});

test("rejects excluded companies, unavailable work, irrelevant titles and duplicate roles and URLs", () => {
  const custom = structuredClone(settings);
  custom.profile.excludedCompanies = ["Blue Mill"];
  custom.searches[1]!.enabled = false;
  const rows = [
    { ...job, company: "Blue Mill Ltd" }, { ...job, description: "This role is unpaid. " + job.description },
    { ...job, description: "US residents only. " + job.description }, { ...job, description: "On-site. " + job.description },
    { ...job, title: "Office Manager" }, brief,
    job, { ...job, company: "Maple Yard LLC", url: "https://elsewhere.example.org/9" },
    { ...job, company: "Another Company", url: job.url + "/?utm_source=search" },
  ];
  const review = screenAgentLeads(JSON.stringify(rows), custom, now);
  assert.equal(review.skipped, rows.length - 1);
  assert.deepEqual(review.leads.map(row => row.company), [job.company]);
});

test("a designer with one matching skill can review explicit remote work across board aliases", () => {
  const designer = structuredClone(settings);
  designer.profile = { ...designer.profile, headline: "Product designer", skills: ["Figma"] };
  designer.searches = searchPlan(designer.profile, "both").searches;
  const opening = { ...job, title: "UX Designer", description: "Remote. Prototype flows in Figma for our team.",
    url: "https://boards.greenhouse.io/maple/jobs/42" };
  const duplicate = { ...opening, title: "Product Designer", url: "https://job-boards.greenhouse.io/maple/jobs/42?gh_src=test" };
  const mislabeled = { ...opening, title: "Contract UI designer", url: "https://board.example.org/jobs/4" };
  const result = screenAgentLeads(JSON.stringify([opening, duplicate, mislabeled]), designer, now);
  assert.deepEqual(result.leads.map(row => row.title), ["UX Designer"]);
  assert.equal(result.skipped, 2);
});

test("malformed and oversized batches never expose pasted text in errors", () => {
  for (const raw of ["SensitiveMarker", '{"SensitiveMarker":1}', " ".repeat(200001) + "[]", JSON.stringify(Array(13).fill(job))]) {
    assert.throws(() => screenAgentLeads(raw, settings, now), error =>
      error instanceof Error && !/SensitiveMarker|Maple Yard/.test(error.message) && /12|200,000/.test(error.message));
  }
});

test("a skipped result identifies the row without retaining sensitive content or accepting a mislabeled project", () => {
  const review = screen([
    { ...job, description: job.description + " Contact private-address@example.test to apply." },
    { ...brief, description: "Full-time permanent employee. No contractors. " + job.description },
    { ...job, description: job.description + " We provide paid vacation and unpaid leave." },
  ]);
  assert.deepEqual(review.leads.map(row => row.company), [job.company]);
  assert.deepEqual(review.rejected.map(row => row.row), [1, 2]);
  assert.match(review.rejected[0]!.reason, /email/);
  assert.match(review.rejected[1]!.reason, /project/);
  assert.doesNotMatch(JSON.stringify(review), /private-address|No contractors/);
});
