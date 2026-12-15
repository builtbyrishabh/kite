import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";
import { Kite, type Dependencies } from "../src/core/kite.ts";
import { initialSettings } from "../src/core/model.ts";
import type { AgentProvider, JobSource, Listing, MailAdapter } from "../src/core/ports.ts";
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
    get app() { return kite; }, get alerts() { return alerts; },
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
    return { answer: "A private summary of 3 years." };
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
  const f = setup(t, { sources(country, phrases) {
    sent = [country, ...phrases];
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
