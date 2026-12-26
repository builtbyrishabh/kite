import assert from "node:assert/strict";
import { test } from "node:test";
import { manualOpening } from "../src/core/manual.ts";
import { manualOpeningSchema } from "../src/core/brief.ts";
import { existingOpening } from "../src/core/opening-key.ts";

const input = manualOpeningSchema.parse({
  type: "addOpening", company: "Orbit Studio", title: "Full-Stack Engineer",
  url: "https://jobs.example.org/roles?jobCode=234",
  description: " Build a queue for generating and reviewing reports.\nInclude a shipped example. ",
});

test("a pasted listing starts saved, unranked and unsubmitted", () => {
  const job = manualOpening(input, [], 123);
  assert.equal(job.id, manualOpening(input, [], 456).id);
  assert.equal(job.source.id, "manual-opening");
  assert.equal(job.source.checkable, false);
  assert.equal(job.url, input.url);
  assert.equal(job.description, "Build a queue for generating and reviewing reports.\nInclude a shipped example.");
  assert.equal(job.saved, true);
  assert.equal(job.stage, "new");
  assert.deepEqual(job.matches, []);
  assert.equal(job.invitation, undefined);
  assert.equal(job.announcedAt, undefined);
  assert.equal(manualOpeningSchema.safeParse({ ...input, stage: "applied" }).success, false);
  assert.equal(manualOpeningSchema.safeParse({ ...input, description: "too short" }).success, false);
  assert.equal(manualOpeningSchema.safeParse({ ...input, description: "a".repeat(16001) }).success, false);
});

test("the same role or listing links to the existing record, even after submission", () => {
  const job = manualOpening(input, [], 123);
  job.stage = "screening";
  job.applyUrl = "https://application.example.org/form/31";
  const different = { ...input, title: "Data Scientist", url: "https://jobs.example.org/roles?jobCode=235" };
  for (const candidate of [
    { ...different, company: "Orbit Studio LLC", title: "full stack engineer" },
    { ...different, url: input.url + "&utm_source=feed" },
    { ...different, url: job.applyUrl + "/" },
  ]) {
    assert.equal(existingOpening(candidate, [job]), job);
    assert.throws(() => manualOpening(candidate, [job], 456), /already in Kite/);
  }
  assert.notEqual(manualOpening(different, [job], 456).id, job.id);
  assert.equal(job.stage, "screening");
});

test("manual intake blocks private links and local or non-HTTPS addresses", () => {
  for (const url of [
    "http://example.org/jobs", "file:///local", "https://admin@example.org", "https://localhost",
    "https://jobs.localhost./1", "https://jobs.internal", "https://192.168.1.1", "https://127.1", "https://[::1]",
    "https://example.org/invite/abcd", "https://example.org/roles?access_token=abc", "https://example.org/#token=abc",
    "https://example.org/roles?%74oken=abc", "https://example.org?invitationId=42",
  ]) assert.equal(manualOpeningSchema.safeParse({ ...input, url }).success, false, url);
});
