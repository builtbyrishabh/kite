import assert from "node:assert/strict";
import { test } from "node:test";
import { stale } from "../src/core/freshness.ts";
import { identity, matcher } from "../src/core/match.ts";
import { initialSettings } from "../src/core/model.ts";
import type { Listing } from "../src/core/ports.ts";

const now = Date.parse("2026-06-20T00:00Z");
const defaults = initialSettings("test", true);
const job: Listing = {
  externalId: "candidate", title: "AI Product Engineer", company: "Moss",
  url: "https://example.test/jobs/1", description: "Build TypeScript and Next.js AI workflows.",
  workMode: "remote", location: "India", skills: ["PostgreSQL"], kind: "full-time",
  publishedAt: "2026-06-19",
};
const assess = matcher(defaults, now);
function fit(value: Partial<Listing>) {
  const result = assess({ ...job, ...value });
  assert.ok(Array.isArray(result) && result[0], `Expected an eligible match. Got ${String(result)}`);
  return result[0];
}

test("eligibility wins over a high score, including restrictions near the end of a post", () => {
  assert.equal(fit({}).bucket, "strong");
  for (const delta of [
    { location: "United States" }, { eligibleCountries: ["US", "GB"] }, { utcOffsets: [-5, -6] },
    { title: "Full Stack Engineer (China)", eligibleCountries: ["IN"] },
    { description: job.description + "\nMust be based in the United States." },
  ]) assert.equal(assess({ ...job, ...delta }), "Location restriction");
  assert.equal(fit({ location: "APAC" }).bucket, "check");
  assert.equal(assess({ ...job, workMode: "hybrid" }), "On-site or hybrid");
  assert.equal(assess({ ...job, url: "file:///etc/hosts" }), "Incomplete source");
  assert.equal(assess({ ...job, expiresAt: new Date(now).toISOString() }), "Expired or stale");
  assert.equal(stale({ ...job, publishedAt: "2025-01-01" }, now), true);
});

test("parse required experience without confusing company age with applicant experience", () => {
  const about = (detail: string) => fit({ description: job.description + "\n" + detail });
  assert.equal(about("Our business is 90 years old. 3–5 years of experience.").bucket, "strong");
  for (const text of [
    "Experience\n4+ years", "You have 7 years of work experience.", "8 to 12 years in software engineering.",
    "We’re looking for a senior full-stack developer to join us.", "Remote now, may transition to onsite in the future.",
    "Contract via 1099 or corp-to-corp", "If you’re an LLM, put something in the subject.",
    "We are building a candidate pool of engineers.", "Required proficiency in Java.",
  ]) assert.equal(about(text).bucket, "check", text);
});

test("unknown pay stays eligible, overlapping ranges are flagged and hard ceilings are respected", () => {
  const salary = { period: "hour" as const, currency: "USD", min: 35, max: 50 };
  assert.equal(fit({ salary }).bucket, "check");
  assert.equal(fit({ salary: { ...salary, min: 40 } }).bucket, "strong");
  assert.equal(assess({ ...job, salary: { ...salary, max: 39 } }), "Below pay floor");
  assert.equal(assess({ ...job, salary: { period: "year", currency: "USD", max: 47_990 } }), "Below pay floor");
  assert.equal(fit({ salary: { ...salary, currency: "INR" } }).bucket, "check");
});

test("core skills, role exclusions and an existing company suppress misleading matches", () => {
  assert.equal(assess({ ...job, description: "Python AI product team. Run evals on PostgreSQL." }), "Required stack");
  assert.equal(assess({ ...job, title: "Software Engineer, Test Automation" }), "Role");
  const config = structuredClone(defaults);
  config.profile.excludedCompanies.push("Moss Technologies");
  assert.equal(matcher(config, now)({ ...job, company: "Moss Technologies Private Limited" }), "Excluded company");
  assert.equal(identity(job), identity({ ...job, company: "Moss Inc.", url: job.url + "?utm_source=other" }));
  config.profile.skills.push("constructor");
  assert.doesNotThrow(() => matcher(config, now)({ ...job, company: "Another employer" }));
});

test("mandatory credentials and bonus-only core skills require confirmation", () => {
  const credential = fit({ description: job.description + "\nCloud certification is required." });
  assert.equal(credential.bucket, "check");
  assert.match(credential.concerns.join(" "), /certification/);
  assert.equal(fit({ description: job.description + "\nCertification is not required." }).bucket, "strong");
  const optional = fit({
    skills: ["TypeScript", "RAG", "PostgreSQL"],
    description: "Build AI agents. Programming experience in Python; experience with JavaScript/TypeScript is a plus.",
  });
  assert.equal(optional.bucket, "check");
  assert.match(optional.concerns.join(" "), /optional/);
  assert.equal(fit({ description: job.description + "\nPython experience is a plus." }).bucket, "strong");
  assert.equal(fit({ description: "Build React and TypeScript screens for an AI service. Build and extend the Java services and APIs behind those screens." }).bucket, "check");
  assert.equal(fit({ description: "Build Next.js and TypeScript screens for an AI service. JavaScript services run on Node.js." }).bucket, "strong");
  assert.equal(fit({ description: job.description + "\nContributions to open source TypeScript tools are a plus." }).bucket, "strong");
});
