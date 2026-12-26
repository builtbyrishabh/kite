import assert from "node:assert/strict";
import { samplePDF } from "./pdf.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { Kite, type Dependencies } from "../src/core/kite.ts";
import { dailySends, initialSettings, readSettings } from "../src/core/model.ts";
import type { AgentProvider, JobSource, Listing, Mail, MailAdapter, ThreadState } from "../src/core/ports.ts";
import { Store } from "../src/storage/store.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";

const role: Listing = {
  company: "Orbit Workshop", title: "Full-stack AI Engineer", workMode: "remote",
  externalId: "post-1", url: "https://jobs.example.org/post-1", location: "India",
  description: "Build an AI assistant with Next.js, TypeScript and React for research teams.",
  skills: ["Next.js", "TypeScript", "React"], kind: "full-time",
};

function setup(t: TestContext, changes: Partial<Dependencies> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kite-store-"));
  const file = join(dir, "test.sqlite");
  let clock = Date.now();
  let listings = [role];
  let alerts = 0;
  const source: JobSource = { id: "sample", name: "Sample", website: "https://jobs.example.org",
    async fetch() { return listings; } };
  const store = new Store(file);
  store.configure(initialSettings("demo", true));
  const deps: Dependencies = {
    store, now: () => clock, demo: false, agents: [demoAgent()], sources: () => [source], mail: createComposio(),
    notify() { alerts++; }, changed() {}, async open() { assert.fail("No external links"); }, ...changes,
  };
  let kite = new Kite(deps);
  t.after(() => { deps.store.close(); rmSync(dir, { recursive: true, force: true }); });
  return {
    get app() { return kite; }, get alerts() { return alerts; }, get store() { return deps.store; },
    async approveAndSend() {
      await kite.checkProviders();
      const latest = kite.snapshot().outbox[0]!;
      assert.ok(latest.canApprove);
      const { id, fingerprint } = latest;
      assert.deepEqual(await kite.act({ type: "approve", sender: kite.snapshot().mail.account, items: [{ id, fingerprint }] }), {});
      clock += 600_000;
      await kite.tick();
    },
    advance(hours: number) { clock += hours * 3_600_000; },
    feed(jobs: Listing[]) { listings = jobs; },
    async act(input: unknown) { assert.deepEqual(await kite.act(input), {}); },
    restart(options: Partial<Dependencies> = {}) {
      deps.store.close();
      Object.assign(deps, { store: new Store(file) }, options);
      kite = new Kite(deps);
    },
    get state() { return kite.snapshot(); },
  };
}

test("existing workspaces inherit the writer subscription without expanding access or automatic work", () => {
  const settings = initialSettings("first", false);
  settings.profile.name = "Morgan";
  const { cv, ...agents } = settings.agents;
  agents.writer = { ...agents.writer, provider: "second", access: ["listing"], instructions: "Email only." };
  assert.deepEqual(readSettings({ ...settings, agents }).agents.cv, {
    ...agents.writer, autonomy: "manual", instructions: "",
  });
  agents.writer.autonomy = "off";
  assert.equal(readSettings({ ...settings, agents }).agents.cv.autonomy, "off");
  assert.equal(readSettings(settings).agents.cv.provider, cv.provider);
});

test("Team shows each writer in turn for a combined letter and CV", async t => {
  const active: string[] = [];
  const f = setup(t, { changed() {
    const { writer, cv } = f.state.team;
    if (writer.now) active.push("writer");
    if (cv.now) active.push("cv");
  } });
  await f.act({ type: "scan" });
  await f.act({ type: "prepareMaterials", id: f.state.jobs[0]!.id,
    request: { letter: true, cv: true, brief: "", questions: [] } });
  assert.deepEqual(active, ["writer", "cv"]);
});

test("a manual application persists independently of search, email and the base résumé", async t => {
  const outputs: string[] = [];
  const f = setup(t, {
    async renderLetter(letter) { outputs.push(letter.body); return samplePDF(); },
    async renderCv(cv) { outputs.push(cv.contact, cv.summary); return samplePDF(); },
  });
  const input = { type: "addOpening", company: role.company, title: role.title, url: role.url, description: role.description };
  const { openingId: id } = await f.app.act(input);
  assert.ok(id);
  assert.match((await f.app.act(input)).error ?? "", /already/);
  const question = "What did you ship?";
  await f.act({ type: "chat", id, question: 'Prepare a CV and cover letter and answer "' + question + '"' });
  assert.partialDeepStrictEqual(f.state.chat[0]?.suggestion,
    { id, request: { letter: true, cv: true, questions: [{ text: question, limit: 500 }] } });
  assert.equal(f.app.snapshot().jobs[0]?.materials, undefined);
  const request = { letter: true, cv: true, brief: "Use my closest example.", questions: [{ text: question, limit: 400 }] };
  await f.act({ type: "prepareMaterials", id, request });
  f.restart();
  f.advance(200);
  const saved = f.state.jobs[0]!;
  const m = saved.materials!;
  assert.deepEqual(saved.matches, []);
  assert.equal(m.review?.verdict, "pass");
  const download = { type: "downloadMaterials", id, version: m.version, fingerprint: m.review.fingerprint, part: "both" };
  const result = await f.app.act(download);
  assert.deepEqual(result.documents?.map(file => file.name), ["Alex-CV.pdf", "Alex-Cover-Letter.pdf"]);
  assert.deepEqual(outputs, [f.state.settings.profile.cv?.contact, m.copy.summary, m.copy.letter]);
  assert.equal(f.state.applicationResume, undefined);
  assert.equal(f.state.jobs[0]?.stage, "new");
  assert.ok((await f.app.act({ type: "write", id })).error);
  assert.ok((await f.app.act({ type: "mailDraft", id, fingerprint: download.fingerprint, to: "person@example.test" })).error);
  assert.deepEqual(f.state.deliveries, []);

  const edit = { type: "editMaterials", id, version: m.version,
    copy: { ...m.copy, answers: ["This took 20 hours."] } };
  await f.act(edit);
  const edited = f.state.jobs[0]!.materials!;
  assert.notEqual(edited.version, m.version);
  assert.equal(edited.review, undefined);
  assert.ok((await f.app.act(edit)).error);
  assert.ok((await f.app.act(download)).error);
  await f.act({ type: "reviewMaterials", id, version: edited.version });
  assert.equal(f.state.jobs[0]?.materials?.review?.verdict, "revise");
  assert.equal(outputs.length, 3);
});

test("a rewrite leaves the earlier application intact until all requested writers finish", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  const request = { letter: false, cv: true, brief: "", questions: [] };
  await f.act({ type: "prepareMaterials", id, request });
  const original = f.state.jobs[0]!.materials!;
  assert.equal(original.review?.verdict, "pass");
  const update = { type: "prepareMaterials", id, version: original.version, request: {
    ...request, letter: true, questions: [{ text: "Are you authorized to work here?", limit: 150 }],
  } };
  await f.act(update);
  assert.deepEqual(f.state.jobs[0]?.materials, original);
  assert.match(f.state.jobs[0]?.hold?.question ?? "", /yourself/);
  const settings = f.state.settings;
  settings.profile.cv!.contact = "changed@example.test";
  await f.act({ type: "configure", settings });
  assert.equal(f.app.snapshot().jobs[0]?.materials?.review, undefined);
  assert.ok((await f.app.act({ type: "reviewMaterials", id, version: original.version })).error);
  await f.act({ ...update, request });
  assert.equal(f.state.jobs[0]?.hold, undefined);
  assert.equal(f.state.jobs[0]?.materials?.review?.verdict, "pass");
  await f.act({ type: "stage", id, stage: "applied" });
  assert.match((await f.app.act({ ...update, version: f.state.jobs[0]?.materials?.version })).error ?? "", /already tracked/);
});

test("the recruiter cannot reserve manual work on an ambiguous role or an advice question", async t => {
  const f = setup(t, { agents: [{ ...demoAgent(), async run() {
    return { answer: "Which opening?", choice: "cv", opening: 0, questions: [] };
  } }] });
  f.feed([role, { ...role, externalId: "post-2", title: "Product Engineer", url: "https://jobs.example.org/post-2" }]);
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs.length, 2);
  await f.act({ type: "chat", question: "Prepare a CV for Orbit Workshop." });
  assert.equal(f.state.chat[0]?.suggestion, undefined);
  await f.act({ type: "chat", id: f.state.jobs[0]?.id, question: "How should I format my CV?" });
  assert.equal(f.state.chat[0]?.suggestion, undefined);
  assert.ok(f.state.jobs.every(job => !job.hold));
});

test("only an explicit company mention brings a pasted listing into general recruiter chat", async t => {
  const inputs: string[] = [];
  const agent = demoAgent();
  const f = setup(t, { agents: [{ ...agent, async run(r, s) {
    inputs.push(JSON.stringify(r.input));
    return agent.run(r, s);
  } }] });
  const entry = await f.app.act({ type: "addOpening", company: "Arc", title: role.title, url: role.url, description: role.description });
  assert.ok(entry.openingId);
  await f.act({ type: "chat", question: "What other roles should I search for?" });
  assert.ok(!inputs[0]?.includes(role.description));
  await f.act({ type: "chat", question: "Prepare a letter for Arc." });
  assert.ok(inputs[1]?.includes(role.description));
  assert.equal(f.state.chat[0]?.suggestion?.id, entry.openingId);
  const remote = await f.app.act({ type: "addOpening", company: "Remote", title: role.title,
    url: "https://jobs.example.org/remote", description: "Private manual role for a Moonbase." });
  assert.ok(remote.openingId);
  for (const question of ["What remote jobs should I focus on?", "What are some tips for remote job applications?",
    "How do I qualify for a remote job?", "Should I apply for remote?"]) {
    await f.act({ type: "chat", question });
    assert.doesNotMatch(inputs.at(-1)!, /Moonbase/);
  }
  await f.act({ type: "chat", question: "Help with the job at Remote." });
  assert.match(inputs.at(-1)!, /Moonbase/);
});

test("a scheduled scan persists, respects pause, and suppresses repeats across restarts", async t => {
  const f = setup(t);
  f.feed([role, role]);
  await f.app.tick();
  assert.equal(f.state.jobs.length, 1);
  assert.equal(f.state.scans[0]?.excluded.Duplicate, 1);
  assert.equal(f.alerts, 1);
  f.restart();
  await f.app.tick();
  assert.equal(f.state.scans.length, 1);
  f.advance(7);
  await f.app.tick();
  assert.equal(f.state.scans[0]?.added, 0);
  assert.equal(f.alerts, 1);
  const settings = f.state.settings;
  settings.agents.scout.autonomy = "manual";
  await f.act({ type: "configure", settings });
  f.advance(48);
  await f.app.tick();
  assert.equal(f.state.scans.length, 2);
  assert.equal(f.state.inbox.length, 1);
});

test("recorded applications keep the draft for reference and block another attempt", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  await f.act({ type: "write", id });
  const { draft, review } = f.state.jobs[0]!;
  assert.ok(draft && review);
  await f.act({ type: "stage", id, stage: "screening" });
  const message = { type: "mailDraft", id, fingerprint: review.fingerprint, to: "jobs@example.org" };
  for (const cmd of [message, { type: "write", id }, { type: "edit", id, draft: { ...draft, body: "Another draft" } }]) {
    assert.match((await f.app.act(cmd)).error ?? "", /already tracked/);
  }
  f.restart();
  assert.deepEqual(f.state.jobs[0]?.draft, draft);
  assert.equal(f.state.deliveries.length, 0);
  await f.act({ type: "stage", id, stage: "new" });
  await f.act({ type: "write", id });
});

test("an outside application blocks repeat outreach across boards without merging provider listings", async t => {
  const listing = { ...role, invitation: "careers@example.org", publishedAt: new Date().toISOString() };
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: role.url,
    async fetch() { return [listing]; }, async verify() { return listing; } };
  const f = setup(t, { mailboxId: "user", recipient: "owner@example.org", sources: () => [source],
    mail: { ...createComposio(), mode: "live", async sendOutreach() { throw new Error("Unexpected send"); } },
    async renderLetter() { return samplePDF(); } });
  const track = { type: "track", company: role.company + " LLC", title: "Full Stack AI Engineer",
    url: "https://example.org/job", channel: "Employer form", notes: "Sent before joining", stage: "screening", at: Date.now() - 60_000 };
  assert.ok((await f.app.act({ ...track, url: "file:///tmp/example" })).error);
  assert.ok((await f.app.act({ ...track, url: "https://example.org/invite?token=sample" })).error);
  assert.ok((await f.app.act({ ...track, url: "https://example.org/job?session=sample" })).error);
  assert.ok((await f.app.act({ ...track, at: Date.now() + 60_000 })).error);
  await f.act(track);
  assert.match((await f.app.act(track)).error ?? "", /already listed/);
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 2 } });
  await f.act({ type: "applicationResume", file: { name: "candidate.pdf", bytes: samplePDF() } });
  await f.act({ type: "emailApplications", resumeId: f.state.applicationResume?.id });
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs.length, 2);
  assert.equal(f.state.jobs.find(j => j.stage === "screening")?.notes, track.notes);
  assert.ok(f.state.activity.some(a => a.title === "Held for review" && a.detail.includes("matching application")));
  assert.equal(f.state.deliveries.length, 0);
});

test("two jobs with the same employer and title keep independent stages and notes", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  await f.act({ type: "stage", id, stage: "applied" });
  await f.act({ type: "notes", id, notes: "Private discussion for post 1" });
  const second = { ...role, externalId: "post-2", url: "https://jobs.example.org/post-2" };
  f.feed([role, second]);
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs.length, 2);
  assert.equal(f.state.jobs.find(j => j.externalId === "post-2")?.notes, "");
  assert.equal(f.state.jobs.find(j => j.externalId === "post-2")?.stage, "new");
  await f.act({ type: "stage", id, stage: "closed" });
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs.find(j => j.id === id)?.stage, "closed");
  assert.equal(f.state.scans[0]?.added, 0);
});

test("changed eligibility removes a prior match and review without losing a saved note", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  await f.act({ type: "write", id });
  await f.act({ type: "notes", id, notes: "Keep me" });
  const fingerprint = f.state.jobs[0]?.review?.fingerprint;
  assert.ok(fingerprint);
  f.feed([{ ...role, location: "Canada", eligibleCountries: ["CA"] }]);
  await f.act({ type: "scan" });
  const job = f.state.jobs[0]!;
  assert.deepEqual(job.matches, []);
  assert.equal(job.notes, "Keep me");
  assert.equal(job.review, undefined);
  const result = await f.app.act({ type: "mailDraft", id, fingerprint, to: "person@example.org" });
  assert.ok(result.error);
  assert.deepEqual(f.state.deliveries, []);
});

test("an undated listing stops qualifying after a week without a sighting", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  f.feed([]);
  f.advance(8 * 24);
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs[0]?.matches.length, 0);
  assert.ok((await f.app.act({ type: "write", id: f.state.jobs[0]!.id })).error);
});

test("the daily automatic budget is durable and an edit immediately invalidates a review", async t => {
  const f = setup(t);
  const settings = f.state.settings;
  settings.dailyDrafts = 1;
  await f.act({ type: "configure", settings });
  await f.act({ type: "scan" });
  const first = f.state.jobs[0]!;
  assert.equal(first.review?.verdict, "pass");
  assert.ok(first.draft);
  f.restart();
  f.feed([{ ...role, company: "Birch", externalId: "post-2", url: "https://jobs.example.org/post-2" }]);
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs.filter(j => j.draft).length, 1);
  await f.act({ type: "edit", id: first.id, draft: { ...first.draft, body: first.draft.body + " I served 5000 users." } });
  const blocked = await f.app.act({ type: "mailDraft", id: first.id, to: "reader@example.org", fingerprint: first.review.fingerprint });
  assert.ok(blocked.error);
  await f.act({ type: "review", id: first.id });
  assert.equal(f.state.jobs.find(j => j.id === first.id)?.review?.verdict, "revise");
  assert.equal(f.state.deliveries.length, 0);
});

test("a later scan rechecks deferred matches, skips a closed listing and uses the next daily slot once", async t => {
  const rows = ["Orbit", "Birch", "Cedar"].map(company => ({ ...role, company, externalId: company }));
  const checks: string[] = [];
  let closed = false;
  const source: JobSource = {
    id: "board", name: "Board", website: role.url,
    async fetch() { return rows; },
    async verify(id) {
      checks.push(id);
      if (closed && id === "Birch") return null;
      return rows.find(row => row.externalId === id)!;
    },
  };
  const f = setup(t, { sources: () => [source] });
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 1 } });
  await f.app.tick();
  assert.deepEqual(checks, ["Orbit", "Birch", "Cedar"]);
  assert.deepEqual(f.state.jobs.filter(j => j.draft).map(j => j.company), ["Orbit"]);
  f.restart();
  f.advance(18);
  await f.app.tick();
  assert.equal(checks.length, 3, "No extra detail lookups while the writing budget is spent");
  closed = true;
  f.advance(6);
  await f.app.tick();
  assert.deepEqual(checks.slice(3), ["Birch", "Cedar"]);
  assert.equal(f.state.jobs.find(j => j.company === "Birch")?.withdrawn, true);
  assert.equal(f.state.jobs.find(j => j.company === "Cedar")?.review?.verdict, "pass");
  assert.equal(f.state.jobs.filter(j => j.draft).length, 2);
  assert.equal(f.state.inbox.length, 1);
  assert.equal(f.alerts, 1);
});

test("manual approval is bound to reviewed text and duplicate Gmail drafts are refused", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  await f.act({ type: "write", id });
  const command = { type: "mailDraft", id, to: "reader@example.org", fingerprint: f.state.jobs[0]?.review?.fingerprint };
  await f.act(command);
  f.restart();
  assert.ok((await f.app.act(command)).error);
  assert.equal(f.state.deliveries.length, 1);
  assert.equal(f.state.deliveries[0]?.status, "simulated");
});

test("revoking profile access removes personal context from the next model request", async t => {
  let input: unknown;
  const provider: AgentProvider = { ...demoAgent(), async run(request) {
    input = request.input;
    return { answer: "A private summary of 3 years.", choice: "none", opening: -1, questions: [] };
  } };
  const f = setup(t, { agents: [provider] });
  await f.act({ type: "chat", question: "Summarize my background." });
  const settings = f.state.settings;
  settings.agents.recruiter.access = ["listing"];
  await f.act({ type: "configure", settings });
  await f.act({ type: "chat", question: "What is open?" });
  assert.doesNotMatch(JSON.stringify(input), /private summary|Summarize my background|Full-stack engineer building/);
});

test("email opt-in is revoked after a changed recipient or missing connection", async t => {
  let count = 0;
  const mail: MailAdapter = { ...createComposio(), mode: "live", async sendDigest() { count++; return { id: "demo" }; } };
  const f = setup(t, { mail, recipient: "a@example.test" });
  await f.act({ type: "configure", settings: { ...f.state.settings, email: true } });
  f.restart({ recipient: "b@example.test" });
  await f.app.tick();
  assert.equal(count, 0);
  assert.equal(f.state.settings.email, false);
  await f.act({ type: "configure", settings: { ...f.state.settings, email: true } });
  f.restart({ mail: undefined });
  assert.equal(f.state.settings.email, false);
  await f.act({ type: "configure", settings: { ...f.state.settings, notify: false } });
});

test("cancellation after a mail attempt preserves uncertainty and never repeats on restart", async t => {
  let calls = 0;
  const started = Promise.withResolvers<void>();
  const mail: MailAdapter = { ...createComposio(), mode: "live", async sendDigest(_, signal) {
    calls++;
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("Lost response")), { once: true }));
  } };
  const f = setup(t, { mail, recipient: "owner@example.test" });
  await f.act({ type: "configure", settings: { ...f.state.settings, email: true } });
  const scan = f.app.act({ type: "scan" });
  await started.promise;
  f.app.cancel();
  assert.match((await scan).error ?? "", /unconfirmed/i);
  f.restart();
  assert.equal(f.state.deliveries[0]?.status, "unknown");
  assert.ok((await f.app.act({ type: "digest", id: f.state.inbox[0]!.id })).error);
  assert.equal(calls, 1);
});

test("verify the shortlisted role before any notification or automated writing", async t => {
  let status = "offline";
  const feed: JobSource = {
    id: "board", name: "Board", website: "https://jobs.example.org",
    async fetch() { return [role]; },
    async verify() {
      if (status === "offline") throw new Error("Unconfirmed");
      return status === "closed" ? null : role;
    },
  };
  const f = setup(t, { sources: () => [feed] });
  await f.act({ type: "scan" });
  assert.equal(f.alerts, 0);
  assert.equal(f.state.jobs[0]?.matches[0]?.bucket, "check");
  await f.act({ type: "configure", settings: f.state.settings });
  assert.equal(f.state.jobs[0]?.matches[0]?.bucket, "check");
  status = "online";
  await f.act({ type: "scan" });
  assert.equal(f.alerts, 1);
  assert.ok(f.state.jobs[0]?.verifiedAt);
  await f.act({ type: "scan" });
  assert.equal(f.alerts, 1);
  status = "closed";
  f.advance(1);
  const result = await f.app.act({ type: "write", id: f.state.jobs[0]?.id });
  assert.match(result.error ?? "", /closed/);
  assert.deepEqual(f.state.jobs[0]?.matches, []);
  assert.equal(f.state.jobs[0]?.draft, undefined);
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs[0]?.matches.length, 0, "A cached board page revived a closed listing.");
  await f.act({ type: "configure", settings: f.state.settings });
  assert.equal(f.state.jobs[0]?.matches.length, 0);
  status = "online";
  await f.act({ type: "recheck", id: f.state.jobs[0]?.id });
  assert.equal(f.app.snapshot().jobs[0]?.matches[0]?.bucket, "strong");
  assert.equal(f.alerts, 1);
});

test("only enabled, explicit public search phrases leave local filtering", async t => {
  let sent: string[] = [];
  const f = setup(t, { sources({country, publicQueries, projectQueries}) {
    sent = [country, ...publicQueries, ...projectQueries];
    return [{ id: "test", name: "Test", website: role.url, async fetch() { return []; } }];
  } });
  await f.act({ type: "scan" });
  assert.deepEqual(sent, ["IN"]);
  const settings = f.state.settings;
  Object.assign(settings.searches[0]!, { publicQuery: "AI automation", keywords: ["do not share"] });
  Object.assign(settings.searches[1]!, { enabled: false, publicQuery: "paused search" });
  await f.act({ type: "configure", settings });
  await f.act({ type: "scan" });
  assert.deepEqual(sent, ["IN", "AI automation"]);
});

test("a requested revision shares the current findings once and needs a fresh review", async t => {
  const seen: unknown[] = [];
  const fake = demoAgent();
  const provider: AgentProvider = { ...fake, async run(request, signal) {
    seen.push(request.input);
    return fake.run(request, signal);
  } };
  const f = setup(t, { agents: [provider] });
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  await f.act({ type: "write", id });
  const draft = f.state.jobs[0]!.draft!;
  await f.act({ type: "edit", id, draft: { ...draft, body: "I had 321 customers. Would a demo help?" } });
  await f.act({ type: "review", id });
  assert.equal(seen.length, 2, "Local checks should reject invented metrics without using a subscription");
  const revise = { type: "write", id, revise: true };
  const settings = f.state.settings;
  settings.agents.writer.access = ["listing", "evidence"];
  await f.act({ type: "configure", settings });
  assert.ok((await f.app.act(revise)).error);
  assert.equal(seen.length, 2);
  settings.agents.writer.access.push("profile");
  await f.act({ type: "configure", settings });
  await f.act(revise);
  assert.equal(seen.length, 4);
  assert.match(JSON.stringify(seen[2]), /321 customers.*findings.*missing from the selected evidence/);
  assert.doesNotMatch(JSON.stringify(seen[3]), /321 customers/);
  assert.equal(f.state.jobs[0]?.review?.verdict, "pass");
  assert.ok((await f.app.act(revise)).error);
  assert.equal(seen.length, 4);
});

test("conflicting copies of a new listing cannot override a country restriction", async t => {
  const f = setup(t);
  const otherCountry = { ...role, eligibleCountries: ["CA"] };
  for (const copies of [[role, otherCountry], [otherCountry, role]]) {
    f.feed(copies);
    await f.act({ type: "scan" });
    assert.equal(f.alerts, 0);
    assert.equal(f.state.jobs.length, 0);
  }
});

test("automated work spends no model calls when review lacks evidence access", async t => {
  let calls = 0;
  const provider: AgentProvider = { ...demoAgent(), async run() { calls++; throw new Error("unexpected call"); } };
  const f = setup(t, { agents: [provider] });
  const settings = f.state.settings;
  settings.dailyDrafts = 1;
  settings.agents.reviewer.access = ["listing"];
  await f.act({ type: "configure", settings });
  await f.app.tick();
  assert.equal(f.alerts, 1);
  assert.equal(calls, 0);
  assert.equal(f.state.jobs[0]?.draft, undefined);
  assert.ok(f.state.activity.some(entry => entry.title === "Automatic drafts paused"));
});

test("only authorized, verified invitations send once and a thread response survives rescans", async t => {
  let sent = 0;
  let replied = false;
  let unavailable = true;
  const mail: MailAdapter = { ...createComposio(), mode: "live",
    async upload([resume, letter]) {
      assert.deepEqual(resume.bytes, new Uint8Array(samplePDF()));
      assert.match(letter.name, /-Cover-Letter.pdf$/);
      return [{ name: resume.name, id: "one" }, { name: letter.name, id: "two" }];
    },
    async sendOutreach(message, files) {
      assert.equal(message.to, "jobs@example.test");
      assert.deepEqual(files?.map(({ id }) => id), ["one", "two"]);
      sent++;
      return { id: "d1", threadId: "d2" };
    },
    async readThread(id) {
      assert.equal(id, "d2");
      if (unavailable) throw new Error("Offline");
      return { status: replied ? "reply" : "acknowledged" };
    },
    async deliveryFailures(targets) { assert.deepEqual(targets.map(t => t.to), ["jobs@example.test"]); return new Set(); },
  };
  const listing = { ...role, invitation: "jobs@example.test", publishedAt: new Date().toISOString() };
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: role.url,
    async fetch() { return [listing]; }, async verify() { return listing; } };
  const f = setup(t, { mail, mailboxId: "demo-account", recipient: "me@example.test", sources: () => [source],
    async renderLetter(letter) {
      assert.equal(letter.company, listing.company);
      assert.equal(letter.role, listing.title);
      assert.ok(letter.body.includes(listing.company));
      return samplePDF();
    } });
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 4 } });
  await f.act({ type: "scan" });
  assert.equal(sent, 0);
  assert.match((await f.app.act({ type: "emailApplications", resumeId: crypto.randomUUID() })).error ?? "", /résumé/);
  await f.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } });
  await f.act({ type: "emailApplications", resumeId: f.state.applicationResume?.id });
  listing.externalId = "post-2";
  await f.act({ type: "scan" });
  assert.equal(sent, 0);
  assert.equal(f.state.outbox[0]?.source, listing.url);
  await f.approveAndSend();
  assert.equal(sent, 1);
  f.restart();
  await f.act({ type: "scan" });
  await f.app.tick();
  f.restart();
  await f.act({ type: "scan" });
  f.advance(1);
  await f.app.tick();
  const warnings = f.state.activity.filter(entry => entry.title === "Reply check unavailable");
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]!.detail.includes(listing.company));
  unavailable = false;
  await f.act({ type: "scan" });
  f.advance(1);
  await f.app.tick();
  const accepted = f.state.jobs.find(j => j.externalId === "post-2");
  assert.equal(accepted?.stage, "applied");
  assert.equal(accepted?.sentThread?.acknowledged, true);
  f.restart();
  replied = true;
  listing.externalId = "post-3";
  await f.act({ type: "scan" });
  assert.equal(sent, 1);
  f.advance(1);
  await f.app.tick();
  assert.equal(f.state.jobs.find(j => j.externalId === "post-2")?.stage, "reply");
  f.restart({ mailboxId: "different" });
  assert.equal(f.state.outreach.email, false);
});

test("automatic applications require both PDFs and a stop request is a reply, never a job rejection", async t => {
  const listing = { ...role, invitation: "jobs@example.test", publishedAt: new Date().toISOString() };
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: role.url,
    async fetch() { return [listing]; }, async verify() { return listing; } };
  let sends = 0;
  let renders = 0;
  const f = setup(t, { sources: () => [source], mailboxId: "account", recipient: "me@example.test",
    mail: { ...createComposio(), mode: "live",
      async sendOutreach(_, files) { assert.equal(files?.length, 2); sends++; return { id: "abc", threadId: "def" }; },
      async readThread() { return { status: "optout" }; },
      async deliveryFailures() { return new Set(); },
    },
    async renderLetter() { return ++renders === 1 ? new Uint8Array() : samplePDF(); },
  });
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 4 } });
  await f.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } });
  await f.act({ type: "emailApplications", resumeId: f.state.applicationResume?.id });
  const missing = t.mock.method(Store.prototype, "resumeBytes", () => undefined);
  await f.act({ type: "scan" });
  await f.approveAndSend();
  assert.equal(missing.mock.callCount(), 1);
  assert.equal(sends, 0);
  missing.mock.restore();
  listing.externalId = "no-letter";
  await f.act({ type: "scan" });
  assert.equal(renders, 0);
  await f.approveAndSend();
  assert.equal(renders, 1);
  assert.equal(sends, 0);
  listing.externalId = "post-2";
  await f.act({ type: "scan" });
  await f.approveAndSend();
  assert.equal(sends, 1);
  await f.act({ type: "scan" });
  f.advance(1);
  await f.app.tick();
  assert.equal(f.state.jobs.find(j => j.externalId === "post-2")?.stage, "reply");
});

async function sentApplication(t: TestContext, readThread: MailAdapter["readThread"], deliveryFailures: MailAdapter["deliveryFailures"]) {
  const listing = { ...role, invitation: "jobs@example.test", publishedAt: new Date().toISOString() };
  const letters: string[] = [];
  const emails: Mail[] = [];
  const f = setup(t, { mailboxId: "account", recipient: "me@example.test",
    sources: () => [{ id: "hn-hiring", name: "Hiring", website: role.url, async fetch() { return [listing]; }, async verify() { return listing; } }],
    mail: { ...createComposio(), mode: "live",
      async sendOutreach(email) { emails.push(email); return { id: "abc", threadId: "def" }; }, readThread, deliveryFailures,
    },
    async renderLetter({ body }) { letters.push(body); return samplePDF(); },
  });
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 4 } });
  await f.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } });
  await f.act({ type: "emailApplications", resumeId: f.state.applicationResume?.id });
  await f.act({ type: "scan" });
  await f.approveAndSend();
  return { f, listing, letters, emails };
}

test("a broken CV PDF stops the application", async t => {
  let bytes = new Uint8Array();
  const f = setup(t, { async renderLetter() { return samplePDF(); }, async renderCv() { return bytes; } });
  const { openingId: id } = await f.app.act({ type: "addOpening", company: role.company, title: role.title, url: role.url, description: role.description });
  await f.act({ type: "prepareMaterials", id, request: { letter: true, cv: true, brief: "", questions: [] } });
  const { version, review } = f.state.jobs[0]!.materials!;
  const download = (part: string) => f.app.act({ type: "downloadMaterials", id, version, fingerprint: review?.fingerprint, part });
  for (const broken of [new Uint8Array(), samplePDF().slice(0, -20)]) {
    bytes = broken;
    for (const part of ["cv", "both"]) assert.deepEqual(await download(part), { error: "Could not prepare the requested CV." });
  }
  bytes = samplePDF();
  assert.equal((await download("both")).documents?.length, 2);
});

test("a name of symbols gives a readable file name", async t => {
  const f = setup(t, { async renderCv() { return samplePDF(); } });
  const { openingId: id } = await f.app.act({ type: "addOpening", company: role.company, title: role.title, url: role.url, description: role.description });
  for (const [name, file] of [["***", "Applicant-CV.pdf"], ["(Ada) Quill.", "Ada-Quill-CV.pdf"]]) {
    const { settings } = f.state;
    await f.act({ type: "configure", settings: { ...settings, profile: { ...settings.profile, name } } });
    await f.act({ type: "prepareMaterials", id, version: f.state.jobs[0]?.materials?.version, request: { letter: false, cv: true, brief: "", questions: [] } });
    const { version, review } = f.state.jobs[0]!.materials!;
    const { documents } = await f.app.act({ type: "downloadMaterials", id, version, fingerprint: review?.fingerprint, part: "cv" });
    assert.deepEqual(documents?.map(({ name }) => name), [file]);
  }
});

test("the letter PDF leaves out the signature that ends the email", async t => {
  const { f, letters, emails } = await sentApplication(t, async () => ({ status: "none" }), async () => new Set());
  const { body } = f.state.jobs[0]!.draft!;
  assert.deepEqual(letters, [body]);
  assert.deepEqual(emails.map(email => email.body), [body + "\n\n" + f.state.settings.profile.name]);
});

test("a delivery failure outside the application thread blocks the address", async t => {
  const failures = new Set<string>();
  const { f, listing } = await sentApplication(t, async () => ({ status: "none" }), async () => failures);
  assert.equal(f.state.jobs[0]?.stage, "applied");
  assert.equal(f.store.suppressed([listing.invitation]), false);
  failures.add(listing.invitation);
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs[0]?.stage, "bounced");
  assert.ok(f.state.activity.some(entry => entry.title === "Delivery failed"));
  assert.ok(f.store.suppressed([listing.invitation]));
});

test("spam in an application's thread is reported once and a person's answer still counts later", async t => {
  let state: ThreadState = { status: "acknowledged" };
  const { f, listing } = await sentApplication(t, async () => state, async () => new Set());
  const read = async () => { f.advance(1); await f.app.tick(); };
  await read();
  state = { status: "unclear" };
  await read();
  await read();
  const lines = () => f.state.activity.filter(({ title }) => title === "Check a conversation").map(({ detail }) => detail);
  assert.deepEqual(lines(), [`Something arrived in the conversation with ${listing.company} that doesn't look like a person's answer. ` +
    "Kite stopped the follow-ups. Check it in Gmail, including Spam."]);
  assert.deepEqual([f.state.jobs[0]?.stage, f.state.outbox[0]?.state], ["applied", "done"]);
  state = { status: "screening", latest: { id: "person", from: "jobs@example.test", at: Date.now(), text: "Please schedule an interview." } };
  await read();
  assert.deepEqual([f.state.jobs[0]?.stage, lines().length], ["screening", 1]);
});

test("a repost cannot trigger email for a role the candidate dismissed", async t => {
  const listing = { ...role, invitation: "hiring@example.test", publishedAt: new Date().toISOString() };
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: role.url,
    async fetch() { return [listing]; }, async verify() { return listing; } };
  let sends = 0;
  const f = setup(t, { sources: () => [source], mailboxId: "account", recipient: "me@example.test",
    mail: { ...createComposio(), mode: "live", async sendOutreach() { sends++; return { id: "sent" }; } },
    async renderLetter() { return samplePDF(); },
  });
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 4 } });
  await f.act({ type: "scan" });
  await f.act({ type: "stage", id: f.state.jobs[0]!.id, stage: "closed" });
  await f.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } });
  await f.act({ type: "emailApplications", resumeId: f.state.applicationResume?.id });
  listing.externalId = "repost";
  listing.company += " Inc.";
  await f.act({ type: "scan" });
  assert.equal(sends, 0);
  assert.equal(f.state.jobs.find(j => j.externalId === "repost")?.draft, undefined);
  assert.ok(f.state.activity.some(a => a.title === "Held for review" && a.detail.includes("dismissed")));
});

test("a PDF change revokes automatic sending and rejects stale or incomplete live draft packets", async t => {
  let deliveries = 0;
  const f = setup(t, { mailboxId: "account", recipient: "me@example.test",
    mail: { ...createComposio(), mode: "live", async createDraft() { deliveries++; return { id: "test" }; } },
    async renderLetter() { return new Uint8Array(); },
  });
  const file = { name: "candidate.pdf", bytes: samplePDF() };
  assert.ok((await f.app.act({ type: "applicationResume", file: { ...file, bytes: new Uint8Array() } })).error);
  await f.act({ type: "applicationResume", file });
  const resumeId = f.state.applicationResume?.id;
  assert.ok(resumeId);
  assert.deepEqual(f.state.applicationResume, { id: resumeId, name: file.name });
  await f.act({ type: "emailApplications", resumeId });
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  await f.act({ type: "write", id });
  const save = { type: "mailDraft", id, to: "hr@example.test", fingerprint: f.state.jobs[0]?.review?.fingerprint };
  assert.match((await f.app.act({ ...save, resumeId })).error ?? "", /Cover letter PDF/);
  await f.act({ type: "applicationResume", file });
  f.restart();
  assert.equal(f.state.outreach.email, false);
  assert.notEqual(resumeId, f.state.applicationResume?.id);
  assert.match((await f.app.act({ ...save, resumeId })).error ?? "", /résumé/);
  assert.match((await f.app.act(save)).error ?? "", /résumé/);
  assert.equal(deliveries, 0);
  assert.equal(f.state.deliveries.length, 0);
});

test("public posts use a selected fact once and wait 72 hours between publications", async t => {
  const posts: string[] = [];
  const f = setup(t, { publisher: { member: "demo", async publish(text) { posts.push(text); return "ok"; } },
    agents: [{ ...demoAgent(), async run(request) {
      const input = request.input as { role?: string; evidence: string[] };
      return input.role === "social" ? { body: input.evidence[0] + " Would that help your team?" }
        : { verdict: "pass", findings: [], summary: "Supported" };
    } }] });
  f.feed([]);
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 3 } });
  await f.act({ type: "publicPosts", examples: f.state.settings.profile.evidence });
  await f.act({ type: "scan" });
  f.restart();
  await f.act({ type: "scan" });
  assert.equal(posts.length, 1);
  f.advance(73);
  await f.act({ type: "scan" });
  assert.equal(new Set(posts).size, 2);
});

test("a LinkedIn post takes one of the sends in 24 hours and waits when none is left", async t => {
  for (const [used, published] of [[dailySends - 1, 1], [dailySends, 0]] as const) {
    let posts = 0;
    const f = setup(t, { publisher: { member: "demo", async publish() { posts++; return "ok"; } },
      agents: [{ ...demoAgent(), async run(request) {
        const input = request.input as { role?: string; evidence: string[] };
        return input.role === "social" ? { body: input.evidence[0] + " Would that help your team?" }
          : { verdict: "pass", findings: [], summary: "Supported" };
      } }] });
    f.feed([]);
    await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 3 } });
    await f.act({ type: "publicPosts", examples: f.state.settings.profile.evidence });
    for (let i = 0; i < used; i++) assert.ok(f.store.claimOutreach("email-" + i, "Email", Date.now(), dailySends));
    await f.act({ type: "scan" });
    assert.deepEqual([posts, f.state.sentToday], [published, dailySends]);
  }
});

test("an example that leaves the profile takes its publishing permission along", async t => {
  const posts: string[] = [];
  const f = setup(t, { publisher: { member: "demo", async publish(text) { posts.push(text); return "ok"; } },
    agents: [{ ...demoAgent(), async run(request) {
      const input = request.input as { role?: string; evidence: string[] };
      return input.role === "social" ? { body: input.evidence[0] + " Would that help your team?" }
        : { verdict: "pass", findings: [], summary: "Supported" };
    } }] });
  f.feed([]);
  const settings = { ...f.state.settings, dailyDrafts: 3 };
  const [first, second] = settings.profile.evidence as [string, string];
  const use = (...evidence: string[]) => f.act({ type: "configure", settings: { ...settings, profile: { ...settings.profile, evidence } } });
  await use(first, second);
  await f.act({ type: "publicPosts", examples: [first, second] });
  await use(second, first);
  assert.deepEqual(f.state.outreach.publicExamples, [0, 1]);
  await use(first + " Twice.", second);
  assert.deepEqual(f.state.outreach.publicExamples, [1]);
  await use(first);
  await use(first, second);
  assert.deepEqual(f.state.outreach.publicExamples, []);
  await f.act({ type: "scan" });
  assert.equal(posts.length, 0);
  await f.act({ type: "publicPosts", examples: [second] });
  await f.act({ type: "scan" });
  assert.equal(posts.length, 1);
  assert.ok(posts[0]?.startsWith(second));
});

test("a paused specialist leaves a public example unused, while a failed review spends it", async t => {
  const posts: string[] = [];
  let calls = 0;
  let verdict = "pass";
  const f = setup(t, { publisher: { member: "demo", async publish(text) { posts.push(text); return "ok"; } },
    agents: [{ ...demoAgent(), async run(request) {
      calls++;
      const input = request.input as { role?: string; evidence: string[] };
      return input.role === "social" ? { body: input.evidence[0] + " Would that help your team?" }
        : { verdict, findings: verdict === "pass" ? [] : [{ issue: "Unclear", evidence: "Post", fix: "Rewrite" }], summary: "Checked" };
    } }] });
  f.feed([]);
  const settings = { ...f.state.settings, dailyDrafts: 3 };
  const { writer, reviewer } = settings.agents;
  const [first, second] = settings.profile.evidence;
  await f.act({ type: "configure", settings });
  await f.act({ type: "publicPosts", examples: [first] });
  for (const agents of [
    { ...settings.agents, writer: { ...writer, autonomy: "manual" } },
    { ...settings.agents, reviewer: { ...reviewer, autonomy: "off" } },
    { ...settings.agents, writer: { ...writer, access: ["listing"] } },
    { ...settings.agents, reviewer: { ...reviewer, access: ["listing"] } },
  ]) {
    await f.act({ type: "configure", settings: { ...settings, agents } });
    await f.act({ type: "scan" });
  }
  assert.equal(calls, 0);
  assert.equal(f.state.activity.filter(a => a.title === "LinkedIn posts paused").length, 4);
  await f.act({ type: "configure", settings });
  await f.act({ type: "scan" });
  assert.equal(posts.length, 1);
  assert.ok(posts[0]?.includes(first!));

  f.advance(73);
  verdict = "revise";
  await f.act({ type: "publicPosts", examples: [second] });
  await f.act({ type: "scan" });
  const attempted = calls;
  assert.equal(attempted, 4);
  verdict = "pass";
  f.advance(73);
  await f.act({ type: "scan" });
  assert.equal(calls, attempted);
  assert.equal(posts.length, 1);
});

test("a bookmark changed during discovery or writing survives the task", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  const agent = demoAgent();
  const fetching = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  const listings = Promise.withResolvers<Listing[]>();
  const resume = Promise.withResolvers<void>();
  f.restart({
    sources: () => [{ id: "sample", name: "Sample", website: "https://jobs.example.org",
      fetch() { fetching.resolve(); return listings.promise; } }],
    agents: [{ ...agent, async run(...args) { writing.resolve(); await resume.promise; return agent.run(...args); } }],
  });
  const scan = f.act({ type: "scan" });
  await fetching.promise;
  await f.act({ type: "saved", id, saved: true });
  await f.act({ type: "read", id: f.state.inbox[0]!.id });
  assert.ok(f.app.busy);
  listings.resolve([role]);
  await scan;
  assert.ok(f.state.inbox[0]!.read);
  assert.ok(f.state.jobs[0]!.saved);
  const draft = f.act({ type: "write", id });
  await writing.promise;
  await f.act({ type: "saved", id, saved: false });
  resume.resolve();
  await draft;
  assert.equal(f.state.jobs[0]!.saved, false);
  assert.ok(f.state.jobs[0]!.draft);
});

test("pause interrupts discovery and blocks scheduled and manual work until explicit resume", async t => {
  const started = Promise.withResolvers<AbortSignal>();
  const f = setup(t, { sources: () => [{ id: "sample", name: "Sample", website: "https://jobs.example.org",
    async fetch(signal) {
      started.resolve(signal);
      await new Promise(resolve => signal.addEventListener("abort", resolve));
      return [role];
    } }] });
  const scan = f.app.act({ type: "scan" });
  const signal = await started.promise;
  await f.act({ type: "pause", paused: true });
  assert.ok(signal.aborted);
  assert.match((await scan).error ?? "", /stopped/i);
  f.restart({ sources: () => [{ id: "sample", name: "Sample", website: "https://jobs.example.org", async fetch() { return [role]; } }] });
  f.advance(7);
  assert.ok(f.state.paused);
  await f.app.tick();
  for (const type of ["scan", "findClients"]) assert.match((await f.app.act({ type })).error ?? "", /paused/i);
  assert.equal(f.state.scans.length, 1);
  assert.equal(f.state.jobs.length, 0);
  await f.act({ type: "pause", paused: false });
  await f.app.tick();
  assert.equal(f.state.jobs.length, 1);
});

test("a new provider check cancels the old one and ignores its late result", async t => {
  const late = Promise.withResolvers<void>();
  const signals: AbortSignal[] = [];
  const agent: AgentProvider = { ...demoAgent(), async status(signal) {
    assert.ok(signal);
    signals.push(signal);
    if (signals.length === 1) {
      await late.promise;
      return { ready: false, message: "Timed out" };
    }
    return { ready: true, message: "Connected" };
  } };
  const f = setup(t, { agents: [agent] });
  const opening = f.app.checkProviders();
  assert.equal(f.state.providers[0]?.checking, true);
  await f.act({ type: "providers" });
  assert.ok(signals[0]?.aborted);
  assert.equal(signals[1]?.aborted, false);
  const connected = f.state.providers;
  assert.partialDeepStrictEqual(connected[0], { checking: false, ready: true, message: "Connected" });
  late.resolve();
  await opening;
  assert.deepEqual(f.state.providers, connected);
  const refresh = f.app.checkProviders();
  assert.partialDeepStrictEqual(f.state.providers[0], { checking: true, ready: false });
  await refresh;
  assert.deepEqual(f.state.providers, connected);
});

test("closing stops whatever runs and waits until nothing uses the store any more", { timeout: 20_000 }, async t => {
  let started = Promise.withResolvers<void>();
  // Needs a moment after it was asked to stop, like a program that is being ended
  const hang = (signal: AbortSignal) => {
    started.resolve();
    return new Promise<never>((_, reject) => signal.addEventListener("abort", () => setTimeout(reject, 20, signal.reason)));
  };
  const never = async () => { started.resolve(); return new Promise<never>(() => {}); };
  const board: JobSource = { id: "sample", name: "Sample", website: "https://jobs.example.org", fetch: hang };
  const chat = { account: hang, read: async () => [], reply: async () => assert.fail("No reply") };
  const scan = { type: "scan" };
  const cases: Record<string, [Partial<Dependencies>, object?]> = {
    "connecting a WhatsApp group": [{ chat }, { type: "watchGroup", group: "555555@g.us" }],
    "a scan": [{ sources: () => [board] }, scan],
    "a due scan": [{ sources: () => [board] }],
    "a specialist": [{ agents: [{ ...demoAgent(), run: (_request, signal) => hang(signal) }] }, { type: "chat", question: "Which roles use TypeScript?" }],
    "a page that never opens": [{ open: never }, { type: "searchWeb", browser: true, intent: "jobs", term: "TypeScript" }],
  };
  for (const [name, [changes, command]] of Object.entries(cases)) {
    started = Promise.withResolvers();
    const f = setup(t, changes);
    const work = command ? f.app.act(command) : f.app.tick();
    await started.promise;
    await f.app.close();
    assert.equal(f.app.busy, false, name);
    f.restart(); // Closes the store
    assert.deepEqual(await work, command && { error: "Task stopped." }, name);
    assert.equal(f.state.activity[0]?.title, "Stopped", name);
  }
  // The user opens a company's website while Kite is closing already, whatever it still waits for.
  const waits: Record<string, [Partial<Dependencies>, (app: Kite) => Promise<unknown>]> = {
    "a scan": [{ sources: () => [board] }, app => app.act(scan)],
    "a provider check": [{ agents: [{ ...demoAgent(), status: hang }] }, app => app.checkProviders().catch(() => {})],
    "the account lookup": [{ mail: { ...createComposio(), mode: "live", account: hang }, mailboxId: "mailbox", recipient: "owner@example.test" }, app => app.checkProviders()],
  };
  for (const [name, [changes, start]] of Object.entries(waits)) {
    started = Promise.withResolvers();
    const f = setup(t, { ...changes, open: never });
    f.store.put("prospects", { id: "example.test", company: "Example", website: "https://example.test", firstSeen: 1, lastSeen: 1, stage: "found",
      signal: { kind: "launch", text: "Launch", url: "https://news.example", at: new Date(1).toISOString() }, source: { id: "news", name: "News" }, score: 0, reasons: [] });
    const running = start(f.app);
    await started.promise;
    const closing = f.app.close();
    await new Promise(resolve => setImmediate(resolve));
    const opening = f.app.act({ type: "openProspect", id: "example.test", target: "website" });
    await closing;
    f.restart();
    assert.deepEqual(await opening, { error: "Task stopped." }, name);
    await running;
  }
});

test("a digest and a scan cannot start while closing waits for a provider", async t => {
  const release = Promise.withResolvers<void>();
  const agent = { ...demoAgent(), async status() { await release.promise; return { ready: true, message: "" }; } };
  const mail = createComposio();
  const digest = t.mock.method(mail, "sendDigest");
  const f = setup(t, { agents: [agent], mail });
  await f.act({ type: "scan" });
  const { scans, inbox } = f.state;
  const checking = f.app.checkProviders();
  const closing = f.app.close();
  const results = [await f.app.act({ type: "digest", id: inbox[0]!.id }), await f.app.act({ type: "scan" })];
  release.resolve();
  await Promise.all([closing, checking]);
  assert.equal(digest.mock.callCount(), 0);
  assert.equal(f.state.scans.length, scans.length);
  assert.ok(results.every(result => result.error?.includes("closing")));
});
