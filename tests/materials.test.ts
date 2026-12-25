import assert from "node:assert/strict";
import { test } from "node:test";
import { manualOpening } from "../src/core/manual.ts";
import { editMaterials, NeedsEvidence, prepareMaterials, reviewMaterials } from "../src/core/materials.ts";
import { initialSettings } from "../src/core/model.ts";
import type { AgentProvider, AgentRequest } from "../src/core/ports.ts";
import { ask, copyIssues, localIssues } from "../src/core/specialists.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";

const job = manualOpening({
  type: "addOpening", company: "Cirrus Studio", title: "Workflow developer", url: "https://example.org/work",
  description: "Build a dashboard that lets operators retry failed jobs. Applicants must be available for 20 hours per week.",
}, [], Date.now());
const request = { letter: true, cv: true, brief: "Keep it short.", questions: [{ text: "What did you ship?", limit: 300 }] };
const signal = new AbortController().signal;

test("each writer sees only its own task and the independent reader gets selected evidence", async () => {
  const settings = initialSettings("demo", true);
  settings.profile.name = "Private Name";
  settings.profile.excludedCompanies = ["Secret Company"];
  settings.profile.resumeName = "private-resume.pdf";
  settings.profile.evidence.push("Unused project description.");
  settings.agents.writer.access = ["listing", "evidence"];
  settings.agents.cv.provider = "second";
  settings.agents.cv.model = "small";
  const calls: AgentRequest[] = [];
  const first = demoAgent();
  const second = demoAgent();
  const providers: AgentProvider[] = [
    { ...first, async run(r, s) { calls.push(r); return first.run(r, s); } },
    { ...second, id: "second", async run(r, s) {
      assert.equal(r.model, "small"); calls.push(r); return second.run(r, s);
    } },
  ];
  const opening = { ...job, notes: "Private notes." };
  const m = await prepareMaterials(opening, request, settings, providers, signal, () => {});
  const review = await reviewMaterials(opening, m, settings, providers, signal);
  assert.equal(review.verdict, "pass");
  assert.equal(calls.length, 3);
  assert.doesNotMatch(JSON.stringify(calls), /Private Name|Private notes|alex@example|Secret Company|private-resume/);
  const [letter, cv, reader] = calls.map(call => JSON.stringify(call.input));
  assert.match(letter!, /What did you ship/);
  assert.doesNotMatch(letter!, /Northwind|profile|Lakeside/);
  assert.match(cv!, /Northwind/);
  assert.doesNotMatch(cv!, /What did you ship|Lakeside/);
  assert.match(reader!, /What did you ship/);
  assert.match(reader!, /Northwind/);
  assert.doesNotMatch(reader!, /Unused project/);
  const forged = structuredClone(m);
  forged.cv!.experience[0]!.bullets.push("Ran an unrelated project.");
  await assert.rejects(reviewMaterials(opening, forged, settings, providers, signal), /supporting facts/);
  assert.equal(calls.length, 3);
});

test("a missing permission or personal declaration stops before any provider sees the request", async () => {
  const settings = initialSettings("demo", true);
  const forbidden: AgentProvider = { ...demoAgent(), async run() { assert.fail("Unexpected provider call"); } };
  const prepare = (text: string) => prepareMaterials(job, { ...request, questions: [{ text, limit: 100 }] },
    settings, [forbidden], signal, () => {});
  await assert.rejects(prepareMaterials({ ...job, description: job.description + " Please write this in your own words." },
    request, settings, [forbidden], signal, () => {}), NeedsEvidence);
  for (const text of ["Will you now or in the future need sponsorship to work in the US?",
    "Do you have a valid work permit for the UK?", "Will you require us to sponsor your work visa?",
    "Are you a citizen or permanent resident?", "Have you ever been convicted of a crime?",
    "What is your veteran status?", "What is your gender identity?", "Are you at least 18 years old?",
    "I confirm that I have read the privacy statement.",
    "Are you willing to consent to a background check?", "I certify this information is true."]) {
    await assert.rejects(prepare(text), NeedsEvidence);
  }
  settings.agents.cv.access = ["listing", "profile"];
  await assert.rejects(prepare("What did you build?"), /confirmed evidence/);
});

test("a writer must supply a real quote and valid, distinct indexes for each requested part", async () => {
  const settings = initialSettings("demo", true);
  const writing = { letter: "A short example.", answers: ["I shipped it."], proofIndexes: [0], quote: job.description };
  for (const override of [{ quote: "A different role description" }, { answers: [] }, { proofIndexes: [3] },
    { proofIndexes: [0, 0] }, { letter: "L".repeat(6001) }]) {
    const provider = { ...demoAgent(), async run() { return { result: { ...writing, ...override } }; } };
    await assert.rejects(prepareMaterials(job, { ...request, cv: false }, settings, [provider], signal, () => {}));
  }
});

test("local checks reject job numbers and invented links, and accept only overall experience from the profile", async () => {
  const settings = initialSettings("demo", true);
  const agent = demoAgent();
  const m = await prepareMaterials(job, request, settings, [agent], signal, () => {});
  const edits = editMaterials(m, { ...m.copy, answers: ["I worked 20 hours per week."] });
  const result = await reviewMaterials(job, edits, settings, [agent], signal);
  assert.equal(result.reviewer, "Local checks");
  assert.equal(result.verdict, "revise");
  assert.deepEqual(copyIssues("I have 3 years of experience.", [], 3), []);
  assert.ok(copyIssues("I have 3 years of experience in secure payments.", [], 3).length);
  assert.ok(copyIssues("I have 13 years of experience.", [], 3).length);
  assert.ok(copyIssues("See https://invented.example.org", ["See https://example.org"]).length);
  assert.ok(localIssues({ body: "I shipped this.", subject: "Saved 90%", quote: job.description, proof: "I shipped this." }).length);
});

test("a chat suggestion can only select the supplied opening and questions the applicant actually gave", async () => {
  const settings = initialSettings("demo", true);
  const response = { answer: "Check the brief.", choice: "both", opening: 1, questions: ["What shipped?", "Invented field?"] };
  const provider = { ...demoAgent(), async run() { return response; } };
  const run = () => ask('Draft both and answer "What shipped?"', [job], [], settings, [provider], signal);
  assert.equal((await run()).suggestion, undefined);
  response.opening = 0;
  const suggestion = (await run()).suggestion;
  assert.partialDeepStrictEqual(suggestion, { id: job.id, request: {
    letter: true, cv: true, questions: [{ text: "What shipped?", limit: 500 }],
  } });
  assert.doesNotMatch(suggestion!.request.brief, /What shipped/);
});

test("chat keeps document instructions separate from the limit on a quoted answer", async () => {
  const settings = initialSettings("demo", true);
  const run = async (message: string) => (await ask(message, [job], [], settings, [demoAgent()], signal)).suggestion?.request;
  assert.deepEqual(await run('Write a cover letter in 700 characters. Answer "What did you ship?" in 120 characters.'), {
    letter: true, cv: false, brief: "Write a cover letter in 700 characters.",
    questions: [{ text: "What did you ship?", limit: 120 }],
  });
  assert.deepEqual(await run('Prepare a cover letter and CV for Cirrus Studio and answer "What similar workflow have you shipped?" within 200 characters.'), {
    letter: true, cv: true, brief: "Prepare a cover letter and CV for Cirrus Studio",
    questions: [{ text: "What similar workflow have you shipped?", limit: 200 }],
  });
  assert.deepEqual(await run('Draft a letter. Answer "What shipped?" and "Why?" in 250 characters each. Answer "Why?"'), {
    letter: true, cv: false, brief: "Draft a letter.",
    questions: [{ text: "What shipped?", limit: 250 }, { text: "Why?", limit: 250 }],
  });
});

test("chat assigns limits beside each question in the applicant’s order and leaves missing limits editable", async () => {
  const questions = ["What did you test?", "Why this role?", "What did you ship?"];
  const provider = { ...demoAgent(), async run() { return { answer: "Check the brief.", choice: "both", opening: 0, questions }; } };
  const message = 'Answer “What did you ship?” under 120 chars, “Why this role?” and “What did you test?” (max 250 characters). Keep the CV summary under 400 characters.';
  const result = await ask(message, [job], [], initialSettings("demo", true), [provider], signal);
  assert.deepEqual(result.suggestion?.request, {
    letter: true, cv: true, brief: "Keep the CV summary under 400 characters.",
    questions: [{ text: "What did you ship?", limit: 120 }, { text: "Why this role?", limit: 500 }, { text: "What did you test?", limit: 250 }],
  });
});

test("a letter-only follow-up leaves the approved CV and answers intact but requires a new review", async () => {
  const agent = demoAgent();
  const settings = initialSettings("demo", true);
  const fact = "I tested the recovery flow with a network interruption.";
  const initial = { ...request, fact };
  const m = await prepareMaterials(job, initial, settings, [agent], signal, () => {});
  m.review = await reviewMaterials(job, m, settings, [agent], signal);
  assert.equal(m.review.verdict, "pass");
  const opening = { ...job, materials: m };
  const focused = { letter: true, cv: false, questions: [], fact, brief: "Shorten the letter." };
  settings.agents.cv.autonomy = "off";
  const edit = { ...agent, async run(r: AgentRequest) {
    assert.partialDeepStrictEqual(r.input, { role: "letter", previous: { letter: m.copy.letter } });
    assert.doesNotMatch(JSON.stringify(r.input), /What did you ship|Northwind Labs/);
    return { result: { letter: "I’d start by testing retries. " + fact, answers: [], proofIndexes: [2], quote: job.description } };
  } };
  const next = await prepareMaterials(opening, focused, settings, [edit], signal, () => {}, true);
  assert.deepEqual(next.cv, m.cv);
  assert.deepEqual(next.copy.answers, m.copy.answers);
  assert.deepEqual(next.request.questions, initial.questions);
  assert.deepEqual(next.letter?.proofs, [fact]);
  assert.notEqual(next.copy.letter, m.copy.letter);
  assert.equal(next.review, undefined);
  assert.equal((await reviewMaterials(opening, next, settings, [agent], signal)).verdict, "pass");
  settings.agents.cv.autonomy = "manual";
  const withoutFact = { ...agent, async run(r: AgentRequest, s: AbortSignal) {
    assert.doesNotMatch(JSON.stringify(r.input), /network interruption|previous/);
    return agent.run(r, s);
  } };
  const reset = await prepareMaterials({ ...job, materials: next }, request, settings, [withoutFact], signal, () => {});
  assert.doesNotMatch(JSON.stringify(reset), /network interruption/);
  settings.profile.cv!.contact = "new@example.test";
  await assert.rejects(prepareMaterials(opening, focused, settings, [edit], signal, () => {}, true), /changed/);
});
