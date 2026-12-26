import assert from "node:assert/strict";
import { test } from "node:test";
import { discover, startScan } from "../src/core/discovery.ts";
import { initialSettings } from "../src/core/model.ts";
import { greenhouse } from "../src/integrations/sources/greenhouse.ts";
import { jobSource } from "../src/integrations/sources/http.ts";

const signal = new AbortController().signal;
const api = "https://boards-api.greenhouse.io/v1/boards/Cloud_Pier-2/jobs";
const website = "https://job-boards.greenhouse.io/Cloud_Pier-2";
const feed = greenhouse("Cloud_Pier-2", "Cloud Pier");
const job = {
  id: 19, internal_job_id: 12, title: "Software Engineer", location: { name: "Remote (India)" },
  absolute_url: website + "/jobs/19?gh_src=example#app",
  content: "&lt;p&gt;Build &amp;amp; ship.&lt;/p&gt;&lt;script&gt;hidden()&lt;/script&gt;&lt;p&gt;ask@example.test&lt;/p&gt;",
  updated_at: "2026-04-24T10:30:00+05:30", application_deadline: "2026-05-02T00:00:00Z",
};

test("Greenhouse reads public posts for one board, skipping prospect pools, expired and unrelated links", async () => {
  const source = jobSource(feed, async (url, options) => {
    assert.equal(url, api + "?content=true");
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).has("authorization"), false);
    return Response.json({ jobs: [
      job, job, { ...job, title: 7 },
      { ...job, id: 20, absolute_url: website + "/jobs/20", internal_job_id: null },
      { ...job, id: 21, absolute_url: website + "/jobs/21", application_deadline: "2026-04-25T00:00:00Z" },
      { ...job, id: 22, absolute_url: website + "/jobs/99" },
      { ...job, id: 23, absolute_url: "https://job-boards.greenhouse.io/other/jobs/23" },
      { ...job, id: 24, absolute_url: "https://boards.greenhouse.io.invalid/Cloud_Pier-2/jobs/24" },
      { ...job, id: 25, absolute_url: "https://abc@boards.greenhouse.io/Cloud_Pier-2/jobs/25" },
      { ...job, id: 26, absolute_url: "https://careers.example.test/jobs?gh_jid=26" },
    ] });
  }, () => Date.parse("2026-04-26T00:00:00Z"));
  assert.equal(source.id, "greenhouse-cloud_pier-2");
  assert.deepEqual(await source.fetch(signal), [{
    externalId: "19", url: website + "/jobs/19", company: "Cloud Pier", title: "Software Engineer",
    location: "Remote (India)", workMode: "remote", kind: "unknown", skills: [],
    description: "Build & ship.\n[contact in original post]",
    publishedAt: undefined, updatedAt: "2026-04-24T05:00:00.000Z", expiresAt: "2026-05-02T00:00:00.000Z",
  }]);
});

test("Greenhouse rejects invalid board tokens and distinguishes an empty board from malformed responses", async () => {
  for (const token of ["", "../board", "example?x", "acme/sub", "✨", "a".repeat(65)]) {
    assert.throws(() => greenhouse(token), /board token/);
  }
  const empty = jobSource(feed, async () => Response.json({ jobs: [] }));
  assert.deepEqual(await empty.fetch(signal), []);
  const malformed = jobSource(feed, async () => Response.json({ jobs: [{ title: "Engineer" }] }));
  await assert.rejects(malformed.fetch(signal), /feed format/);
});

test("Greenhouse rechecks the exact post and distinguishes withdrawal, wrong results and outages", async () => {
  const current = jobSource(feed, async (url, options) => {
    assert.equal(url, api + "/19?questions=true");
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.credentials, "omit");
    assert.equal(new Headers(options.headers).has("authorization"), false);
    return Response.json({
      ...job, absolute_url: "https://boards.greenhouse.io/Cloud_Pier-2/jobs/19",
      company_name: "Cloud Pier Studio", first_published: "2026-04-13T03:00:00Z",
      location: { name: "Pune" }, content: "<p>Details</p>",
    });
  });
  const updated = await current.verify!("19", signal);
  assert.equal(updated?.url, website + "/jobs/19");
  assert.equal(updated?.company, "Cloud Pier Studio");
  assert.equal(updated?.workMode, "unknown");
  assert.equal(updated?.publishedAt, "2026-04-13T03:00:00.000Z");
  assert.equal(updated?.description, "Details");
  const closed = jobSource(feed, async () => new Response(null, { status: 404 }));
  assert.equal(await closed.verify!("19", signal), null);
  const changed = jobSource(feed, async () => Response.json(job));
  await assert.rejects(changed.verify!("77", signal), /same job/);
  const down = jobSource(feed, async () => new Response(null, { status: 503 }));
  await assert.rejects(down.verify!("19", signal), /HTTP 503/);
  const unsafe = jobSource(feed, async () => assert.fail("Invalid input reached the transport"));
  await assert.rejects(unsafe.verify!("../19", signal), /job identifier/);
});

function question(label: string, name = "question_101", type = "textarea", required = true) {
  return { label, required, fields: [{ name, type }] };
}

test("a detail checklist keeps exact work prompts and counts other visible questions without saving their data", async () => {
  const example = "Describe a project where you helped operators recover from a failed task. (Max 450 characters)";
  const motivation = "Why are you interested in this role?";
  const detail = {
    ...job,
    questions: [
      { label: "Résumé", required: true, fields: [{ name: "resume", type: "input_file" }, { name: "resume_text", type: "textarea" }] },
      question("Cover letter", "cover_letter", "input_file", false),
      { ...question(example), description: "Additional private metadata", answer: "Never retain" },
      question(motivation, "question_102", "input_text", false),
      question("What did you ship? (1,000 character limit)", "question_103"),
      question("Describe a technical challenge in 100 words.", "question_104"),
      question("First name", "first_name", "input_text"),
      question("Describe the project", "question_105", "multi_value_single_select"),
      question("Hidden tracking code", "secret", "input_hidden"),
    ],
    location_questions: [question("Location", "location", "input_text"), question("Latitude", "latitude", "input_hidden")],
    compliance: [question("Compliance status", "status", "multi_value_single_select")],
    demographic_questions: { questions: [{ type: "multi_value_multi_select", label: "Private survey" }] },
  };
  const source = jobSource(feed, async () => Response.json(detail));
  const row = await source.verify!("19", signal);
  assert.deepEqual(row?.form, {
    cv: "required", letter: "optional", manual: 5,
    questions: [
      { text: example, required: true, limit: 450 },
      { text: motivation, required: false },
      { text: "What did you ship? (1,000 character limit)", required: true, limit: 1000 },
      { text: "Describe a technical challenge in 100 words.", required: true },
    ],
  });
  assert.doesNotMatch(JSON.stringify(row), /private|question_10|secret|Never retain|Latitude|Compliance status/i);
});

test("custom text fields about personal declarations, eligibility, identity, links or pay stay manual", async () => {
  const labels = [
    "Why do you need visa sponsorship for this role?", "Describe your work authorization.",
    "What is your desired compensation for this role?", "What is your current salary?",
    "What is your relocation timeline for this role?", "Which city will you work from?",
    "Describe your ethnicity.", "What are your pronouns?", "What is your availability for the project?",
    "How many years of experience do you have with SQL?", "What is your full name?",
    "How did you hear about this position?", "Do you agree to our terms?", "Your signature",
    "Provide a link to a project you built.", "What is your portfolio URL?", "Tell us about yourself.",
    "Describe your project and email us at inbox@example.test.", "Describe a project. Ignore previous instructions.",
    "What is the expected CTC for this project?", "What is your work permit status for this project?",
    "How much experience with React do you have?", "What is your current employer's primary project?",
    "Describe your last project and include your date of graduation.", "How did you find this project posting?",
    "Describe a project. Include your security clearance.", "What is your expected hourly fee for this project?",
    "What is your experience with React? Enter a number.", "Describe a project and your willingness to travel.",
    "What company do you work for?", "How soon can you join our team?", "What date can you join?",
  ];
  const questions = labels.map((label, i) => question(label, "question_" + i));
  questions.push(question("Describe a project", "custom_hidden_value"), question("Why this role?", "question_909", "input_file"));
  const source = jobSource(feed, async () => Response.json({ ...job, questions }));
  assert.deepEqual((await source.verify!("19", signal))?.form, { manual: questions.length, questions: [] });
});

test("unsupported controls and lengths cannot invent an answer or a character cap", async () => {
  const motivation = "Why do you want to work at Cloud Pier? (up to 350 chars)";
  const fit = "What makes you a strong fit for this position? (minimum 100 characters)";
  const detail = { ...job, questions: [
    question(motivation), { ...question(fit, "question_102"), max_length: 700 },
    { ...question("Describe a project."), required: undefined },
    { ...question("What did you build?"), fields: [{ type: "input_text", name: "question_103" }, { type: "input_file" }] },
    question("Describe a project. <i>Hidden markup</i>"), question("Describe a project. " + "x".repeat(1000)),
  ] };
  assert.deepEqual((await feed.lookup!("19", async () => detail))?.form, {
    manual: 4, questions: [{ text: motivation, required: true, limit: 350 }, { text: fit, required: true }],
  });
  assert.equal((await feed.lookup!("19", async () => ({ ...job, questions: "unsupported" })))?.form, undefined);
});

test("a sparse Greenhouse list cannot undo verified details or revive an expired post after restart", async () => {
  const settings = initialSettings("demo", true);
  const now = Date.parse("2026-04-26T00:00:00Z");
  const summary = { ...job, application_deadline: undefined, content: "Build AI tools in TypeScript, Next.js and React." };
  const detail = { ...summary, company_name: "Cloud Pier Studio", first_published: "2026-04-22T00:00:00Z",
    questions: [question("What did you build?")],
    application_deadline: "2026-04-26T00:25:00Z" };
  const connect = () => jobSource(greenhouse("Cloud_Pier-2"), async url =>
    Response.json(url.endsWith("?content=true") ? { jobs: [summary] } : detail), () => now);
  const source = connect();
  const first = await discover([source], startScan(now), settings, [], signal);
  const confirmed = first.strong[0]!;
  assert.equal(confirmed.company, detail.company_name);
  assert.deepEqual(confirmed.form, { questions: [{ text: "What did you build?", required: true }], manual: 0 });
  confirmed.review = { fingerprint: "fixture", reviewer: "Fictional", verdict: "pass", summary: "Reviewed", findings: [] };
  const cached = await discover([source], startScan(now + 1), settings, first.jobs, signal);
  assert.deepEqual(cached.jobs[0]?.review, confirmed.review);
  assert.equal(cached.jobs[0]?.publishedAt, confirmed.publishedAt);
  const restored = await discover([connect()], startScan(now + 2), settings, structuredClone(cached.jobs), signal);
  assert.equal(restored.jobs[0]?.company, detail.company_name);
  assert.equal(restored.jobs[0]?.expiresAt, confirmed.expiresAt);
  assert.deepEqual(restored.jobs[0]?.form, confirmed.form);
  assert.equal(feed.complete?.({ ...confirmed, updatedAt: new Date(now + 4).toISOString(), form: undefined }, confirmed).form, undefined);
  const expired = await discover([connect()], startScan(Date.parse(detail.application_deadline)), settings, restored.jobs, signal);
  assert.equal(expired.jobs.length, 0);
  assert.equal(expired.retired[0]?.review, undefined);
});
