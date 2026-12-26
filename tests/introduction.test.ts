import assert from "node:assert/strict";
import { test } from "node:test";
import { checkIntroduction, currentIntroduction, writeIntroduction } from "../src/core/introduction.ts";
import { manualOpening } from "../src/core/manual.ts";
import { initialSettings } from "../src/core/model.ts";
import type { AgentProvider, AgentRequest } from "../src/core/ports.ts";

const signal = new AbortController().signal;
const quote = "Tie each answer to a source.";
const job = manualOpening({
  type: "addOpening", company: "Orbit Studio", title: "Full-stack Engineer",
  url: "https://example.test/opening", description: quote + " Questions go to private@example.test.",
}, [], 123);
job.invitation = "apply@example.test";
job.notes = "Private notes";
const body = "I built a TypeScript search assistant that links every answer to a source. Which sources should the first version cover?";
const response = { subject: "Source checks for Orbit", body, quote, proofIndex: 0 };
function fixture(output: unknown = response) {
  const settings = initialSettings("writer", true);
  settings.agents.reviewer.provider = "reviewer";
  const calls: AgentRequest[] = [];
  const providers: AgentProvider[] = ["writer", "reviewer"].map(id => ({
    id, name: id,
    async status() { return { ready: true, message: "" }; },
    async run(request) {
      calls.push(request);
      return id === "writer" ? output : { verdict: "pass", summary: "Grounded in one relevant example.", findings: [] };
    },
  }));
  return { settings, providers, calls };
}

test("a new role, contract and submitted application use distinct messages with one proof and no private records", async () => {
  for (const [stage, kind, purpose] of [
    ["new", "full-time", "introduction"], ["new", "contract", "pitch"],
    ["applied", "full-time", "follow-up"], ["pitch", "contract", "follow-up"],
  ] as const) {
    const { settings, providers, calls } = fixture();
    settings.profile.evidence.push("Private example contact me@example.test", "Call (415) 555-0110",
      "Preview https://example.test/application?token=privateFixture882", "Reach manager%40example.test");
    const opening = { ...job, stage, kind, description: job.description +
      " Call (415) 555-0110 or manager%40example.test. Use https://example.test/application?token=privateFixture882" };
    const note = await writeIntroduction(opening, settings, providers, signal);
    assert.equal(note.kind, purpose);
    assert.equal(note.draft.proof, settings.profile.evidence[0]);
    assert.partialDeepStrictEqual(calls[0]!.input, { role: "introduction", kind: purpose, stage });
    assert.equal(currentIntroduction(opening, note, settings), false);
    note.review = await checkIntroduction(opening, note, settings, providers, signal);
    assert.equal(currentIntroduction(opening, note, settings), true);
    assert.equal(note.review.reviewer, "reviewer");
    assert.equal(calls.length, 2);
    assert.ok(!JSON.stringify(calls[1]).includes(settings.profile.evidence[1]!));
    assert.doesNotMatch(JSON.stringify(calls), /(?:@|%40)example\.test|555-0110|privateFixture882|Private notes|Northwind Labs|example\.test\/opening/);
  }
});

test("approval follows the exact note, opening, stage and confirmed facts", async () => {
  const { settings, providers } = fixture();
  const note = await writeIntroduction(job, settings, providers, signal);
  note.review = await checkIntroduction(job, note, settings, providers, signal);
  assert.equal(currentIntroduction(job, note, settings), true);
  for (const next of [
    { ...job, stageAt: job.stageAt + 1 }, { ...job, stage: "applied" as const }, { ...job, id: "another" },
    { ...job, description: quote + " Do not contact us." }, { ...job, verificationFailed: true },
  ]) assert.equal(currentIntroduction(next, note, settings), false);
  assert.equal(currentIntroduction(job, { ...note, version: "another" }, settings), false);
  assert.equal(currentIntroduction(job, { ...note, draft: { ...note.draft, subject: "A different subject" } }, settings), false);
  settings.profile.evidence.shift();
  assert.equal(currentIntroduction(job, note, settings), false);
  await assert.rejects(checkIntroduction(job, note, settings, providers, signal), /evidence changed/);
});

test("restricted postings and missing access stop before a subscription is called", async () => {
  const { settings, providers, calls } = fixture();
  for (const opening of [
    { ...job, description: quote + " No DMs." }, { ...job, stage: "reply" as const },
    { ...job, description: quote + " Please apply only through the portal." },
  ]) await assert.rejects(writeIntroduction(opening, settings, providers, signal));
  settings.agents.writer.access = ["listing"];
  await assert.rejects(writeIntroduction(job, settings, providers, signal), /evidence/);
  assert.equal(calls.length, 0);
  settings.agents.writer.access = ["listing", "evidence"];
  const note = await writeIntroduction(job, settings, providers, signal);
  assert.equal(JSON.stringify(calls[0]).includes(settings.profile.headline), false);
  settings.agents.reviewer.access = ["evidence"];
  await assert.rejects(checkIntroduction(job, note, settings, providers, signal), /listings/);
  assert.equal(calls.length, 1);
});

test("unsubstantiated claims and unusable questions cannot pass through the writer or an edit", async () => {
  const { settings, providers, calls } = fixture();
  const note = await writeIntroduction(job, settings, providers, signal);
  for (const copy of [
    "I can help.", "What is first?", "I can help. Who owns this? When can we talk?",
    "Dear Jordan, " + body, "As discussed, " + body, "My rate is $90. " + body, "CV attached. " + body,
    "I doubled throughput by 40%. " + body, "Email me@example.test. " + body, "A ".repeat(90) + body,
  ]) {
    const bad = fixture({ ...response, body: copy });
    await assert.rejects(writeIntroduction(job, bad.settings, bad.providers, signal), /unusable/);
    const edit = { ...note, draft: { ...note.draft, body: copy } };
    const review = await checkIntroduction(job, edit, settings, providers, signal);
    assert.equal(review.verdict, "revise");
    assert.equal(review.reviewer, "Local checks");
  }
  for (const invalid of [{ quote: "An invented requirement." }, { proofIndex: -1 }, { proofIndex: 12 }]) {
    const bad = fixture({ ...response, ...invalid });
    await assert.rejects(writeIntroduction(job, bad.settings, bad.providers, signal), /source quote/);
  }
  assert.equal(calls.length, 1);
});
