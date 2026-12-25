import { createComposio } from "../src/integrations/composio/index.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Kite } from "../src/core/kite.ts";
import { initialSettings } from "../src/core/model.ts";
import type { JobSource, Listing } from "../src/core/ports.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { Store } from "../src/storage/store.ts";
import { samplePDF } from "./pdf.ts";

const day = 86_400_000;

async function workspace(t: TestContext, automatic = false) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let now = Date.parse("2026-05-11T10:00:00Z");
  const listing: Listing = {
    company: "Orbit Workshop", title: "Full-stack AI Engineer", workMode: "remote", location: "India",
    externalId: "post-1", url: "https://jobs.example.test/one", applyUrl: "https://apply.example.test/one",
    description: "Build a TypeScript AI search assistant with Next.js and React for research teams.",
    skills: [], kind: "full-time", invitation: "apply@example.test", publishedAt: new Date(now).toISOString(),
  };
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: "https://jobs.example.test",
    async fetch() { return [listing]; }, async verify() { return listing; } };
  const sent: string[] = [], opened: string[] = [], calls: string[] = [];
  const provider = demoAgent();
  const writer = { ...provider, async run(...args: Parameters<typeof provider.run>) {
    calls.push(JSON.stringify(args[0].input));
    return provider.run(...args);
  } };
  store.configure({ ...initialSettings("demo", true), dailyDrafts: automatic ? 1 : 0 });
  const app = new Kite({
    store, now: () => now, demo: false, agents: [writer], sources: () => [source],
    mailboxId: "fixture", recipient: "owner@example.test",
    mail: {
      ...createComposio(), mode: "live",
      async sendOutreach(message) { sent.push(message.to); return { id: "simulated" }; },
      async createDraft() { assert.fail(); }, async sendDigest() { assert.fail(); },
    },
    async renderLetter() { return samplePDF(); }, notify() {}, changed() {}, async open(url) { opened.push(url); },
  });
  const run = async (input: unknown) => assert.deepEqual(await app.act(input), {});
  if (automatic) {
    await run({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } });
    await run({ type: "emailApplications", resumeId: app.snapshot().applicationResume?.id });
    assert.ok(store.reserveDraft("earlier", now, 1));
  }
  await run({ type: "scan" });
  const id = app.snapshot().jobs[0]!.id;
  const job = (key = id) => app.snapshot().jobs.find(item => item.id === key)!;
  assert.equal(job().matches[0]?.bucket, "strong");
  return { app, run, job, id, source, listing, writer, calls, sent, opened, advance(ms: number) { now += ms; } };
}

test("an employer's writing restriction stops automatic and requested drafts, while a manual submission can still be prepared", async t => {
  const { run, app, job, id, advance, listing, sent, calls } = await workspace(t, true);
  const initial = listing.description;
  listing.description = initial + " No AI-generated applications. Send your CV to apply@example.test.";
  advance(25 * 3_600_000);
  await run({ type: "scan" });
  assert.equal(job().matches[0]?.bucket, "check");
  assert.match((await app.act({ type: "write", id })).error ?? "", /write it yourself/);
  assert.match((await app.act({ type: "writeIntro", id })).error ?? "", /write it yourself/);
  assert.deepEqual(calls, []);
  assert.deepEqual(sent, []);
  listing.description = initial + " Automated applications will be ignored.";
  await run({ type: "scan" });
  assert.deepEqual(calls, []);
  await run({ type: "write", id });
  assert.equal(job().review?.verdict, "pass");
  assert.deepEqual(sent, []);
});

test("the recruiter can point to the right work without writing or sharing contacts", async t => {
  const { run, job, id, calls, opened, listing, app } = await workspace(t);
  listing.description += " Hiring manager: Devon Lake. Email the team at apply@example.test or call (212) 555-0142.";
  await run({ type: "scan" });
  await run({ type: "chat", id, question: "Who should I contact here?" });
  assert.deepEqual(app.snapshot().chat[0]?.next, { tab: "contact", id });
  assert.doesNotMatch(calls.join(" "), /apply@example|555-0142/);
  assert.match(calls.join(" "), /Devon Lake/);
  assert.equal(job().hold, undefined);
  assert.equal(job().introduction, undefined);
  assert.deepEqual(opened, []);
});

test("a reviewer outage preserves the request for a message, and changed questions require fresh answers", async t => {
  const { app, run, job, id, listing, writer } = await workspace(t);
  const questions = [{ text: "What did you build?", limit: 450 }];
  listing.form = { manual: 1, questions: [{ ...questions[0]!, required: true }] };
  await run({ type: "scan" });
  const before = writer.run;
  writer.run = async (...args) => {
    const input = args[0].input;
    if (input && typeof input === "object" && "work" in input) throw new Error("Reviewer offline");
    return before(...args);
  };
  const result = await app.act({ type: "prepareMaterials", id, includeIntro: true,
    request: { letter: true, cv: false, questions, brief: "" } });
  assert.match(result.error ?? "", /Reviewer offline/);
  assert.equal(job().introPending, true);
  assert.equal(job().introduction, undefined);
  const version = job().materials?.version;
  assert.ok(version);
  writer.run = before;
  await run({ type: "reviewMaterials", id, version });
  assert.equal(job().materials?.review?.verdict, "pass");
  await run({ type: "writeIntro", id });
  assert.equal(job().introPending, undefined);
  listing.form.questions[0]!.limit = 10;
  await run({ type: "scan" });
  assert.equal(job().materials?.outdated, true);
  assert.match((await app.act({ type: "reviewMaterials", id, version })).error ?? "", /fresh documents/);
});

test("a saved employer question must still exist within the confirmed cap before either writer runs", async t => {
  const { run, job, id, listing, calls, advance } = await workspace(t);
  const old = { text: "What did you ship? (max 500 characters)", limit: 500 };
  const own = { text: "Which tools did you use?", limit: 300 };
  listing.form = { manual: 0, questions: [{ ...old, required: true }] };
  await run({ type: "recheck", id });
  const request = { letter: true, cv: true, questions: [old, own], brief: "Keep my instructions." };
  await run({ type: "saveBrief", id, request });
  const saved = job().hold!.request;
  assert.equal(saved.questions[0]?.fromForm, true);
  assert.equal(saved.questions[1]?.fromForm, undefined);

  advance(16 * 60_000);
  const current = { text: "What did you ship? (max 120 characters)", limit: 120 };
  listing.form.questions = [{ ...current, required: true }];
  await run({ type: "prepareMaterials", id, request: saved });
  assert.match(job().hold?.question ?? "", /remove or replace/);
  assert.deepEqual(job().hold?.request, saved);
  assert.equal(job().materials, undefined);
  assert.equal(calls.length, 0);

  await run({ type: "prepareMaterials", id, request: { ...saved, questions: [current, own] } });
  const materials = job().materials!;
  assert.equal(materials.review?.verdict, "pass");
  assert.doesNotMatch(calls.join(" "), /fromForm/);
  calls.length = 0;
  listing.form.questions[0]!.limit = 12;
  await run({ type: "recheck", id });
  await run({ type: "prepareMaterials", id, version: materials.version, request: materials.request });
  assert.match(job().hold?.question ?? "", /12 characters/);
  assert.equal(job().materials?.version, materials.version);
  assert.equal(job().materials?.review, undefined);
  assert.equal(calls.length, 0);
});

test("a document rewrite keeps the separately reviewed message intact", async t => {
  const { run, job, id, sent } = await workspace(t);
  const request = { letter: true, cv: false, questions: [], brief: "" };
  const prepare = { type: "prepareMaterials", id, includeIntro: true, request };
  await run(prepare);
  const original = job().introduction;
  assert.equal(original?.review?.verdict, "pass");
  const version = job().materials?.version;
  await run({ ...prepare, version, request: { ...request, brief: "Shorter." } });
  assert.notEqual(job().materials?.version, version);
  assert.deepEqual(job().introduction, original);
  assert.deepEqual(sent, []);
});

test("confirmed contact details stay local and only the current message can pass review", async t => {
  const { app, run, job, id, calls, opened, sent } = await workspace(t);
  const person = { name: "Devon Lake", role: "Hiring manager", url: "https://example.test/people/devon", verified: true };
  const confirm = { type: "contact", id, person };
  assert.ok((await app.act({ ...confirm, person: { ...person, verified: false } })).error);
  assert.ok((await app.act({ ...confirm, person: { ...person, url: person.url + "?token=private" } })).error);
  assert.equal(job().contact, undefined);
  await run(confirm);
  assert.equal(job().contact?.name, person.name);
  assert.deepEqual(opened, []);
  await run({ type: "open", id, target: "contact" });
  assert.deepEqual(opened, [person.url]);
  await run({ type: "writeIntro", id });
  const first = job().introduction!;
  assert.equal(first.kind, "introduction");
  assert.equal(first.review?.verdict, "pass");
  assert.equal(job().draft, undefined);
  const edit = { type: "editIntro", id, version: first.version, subject: "Search at Orbit", body: first.draft.body };
  await run(edit);
  const next = job().introduction!;
  assert.notEqual(next.version, first.version);
  assert.equal(next.review, undefined);
  for (const stale of [edit, { type: "writeIntro", id, version: first.version }, { type: "reviewIntro", id, version: first.version }]) {
    assert.ok((await app.act(stale)).error);
  }
  await run({ type: "reviewIntro", id, version: next.version });
  assert.equal(job().introduction?.review?.verdict, "pass");
  await run({ type: "scan" });
  assert.equal(job().contact?.url, person.url);
  assert.equal(job().introduction?.version, next.version);
  assert.equal(calls.length, 3);
  assert.doesNotMatch(calls.join("\n"), /Devon Lake|people\/devon|apply@example\.test/);
  await run({ ...confirm, person: null });
  assert.ok((await app.act({ type: "open", id, target: "contact" })).error);
  assert.deepEqual(opened, [person.url]);
  assert.deepEqual(sent, []);
});

test("a renamed or removed contact cannot reauthorize automatic applications", async t => {
  const { run, job, id, listing, sent, advance } = await workspace(t, true);
  await run({ type: "contact", id, person: {
    name: "Jo Lee", role: "Hiring manager", url: "https://example.test/team", verified: true,
  } });
  advance(day + 1);
  listing.company += " LLC";
  await run({ type: "scan" });
  assert.equal(job().contact?.name, "Jo Lee");
  await run({ type: "contact", id, person: null });
  listing.company = "New Employer";
  await run({ type: "scan" });
  assert.equal(job().contact, undefined);
  assert.deepEqual(sent, []);
});

test("cancelling a manual introduction protects the opening and a renamed repost when an automatic slot opens", async t => {
  const { app, run, job, id, listing, writer, sent, advance } = await workspace(t, true);
  const original = writer.run;
  writer.run = async (_, signal) => { app.cancel(); signal.throwIfAborted(); assert.fail(); };
  assert.match((await app.act({ type: "writeIntro", id })).error ?? "", /stopped/i);
  assert.equal(job().introduction, undefined);
  assert.equal(job().introPending, true);
  writer.run = original;
  advance(day + 1);
  await run({ type: "scan" });
  assert.equal(job().draft, undefined);
  Object.assign(listing, { externalId: "two", url: "https://jobs.example.test/two", title: "AI Product Engineer" });
  await run({ type: "scan" });
  const repost = app.snapshot().jobs.find(item => item.externalId === "two")!;
  assert.equal(repost.matches[0]?.bucket, "strong");
  assert.equal(repost.applyUrl, job().applyUrl);
  assert.equal(repost.draft, undefined);
  assert.deepEqual(sent, []);
  // An unrelated job still gets the available slot in the fake mailbox.
  Object.assign(listing, { externalId: "other", company: "Pine Studio", url: "https://example.test/other",
    applyUrl: "https://apply.example.test/other", invitation: "pine@example.test" });
  await run({ type: "scan" });
  assert.deepEqual(sent, []);
  const queue = app.snapshot().outbox;
  assert.deepEqual(queue.map(item => item.to), ["pine@example.test"]);
  const approval = queue[0]!;
  await app.checkProviders();
  await run({ type: "approve", sender: app.snapshot().mail.account ?? undefined, items: [{ id: approval.id, fingerprint: approval.fingerprint }] });
  advance(600_000);
  await app.tick();
  assert.deepEqual(sent, ["pine@example.test"]);
});

test("a changed posting revokes approval and restrictions or a withdrawal stop writing", async t => {
  const { app, run, job, id, listing, source, calls } = await workspace(t);
  await run({ type: "writeIntro", id });
  const first = job().introduction!;
  assert.equal(first.review?.verdict, "pass");
  listing.description += " Do not send direct messages.";
  await run({ type: "recheck", id });
  assert.equal(job().introduction?.review, undefined);
  assert.match((await app.act({ type: "writeIntro", id, version: first.version })).error ?? "", /restricted/i);
  source.verify = async () => null;
  assert.ok((await app.act({ type: "recheck", id })).error);
  assert.ok(job().withdrawn);
  assert.ok((await app.act({ type: "writeIntro", id, version: first.version })).error);
  assert.equal(calls.length, 2);
});

test("a manual client pitch keeps its own history and one follow-up becomes due after six days", async t => {
  const { app, run, job, advance, sent } = await workspace(t);
  const { openingId: id } = await app.act({ type: "addOpening", company: "Maple House",
    title: "Freelance AI Developer", url: "https://example.test/project", description: "Help operators retry failed AI workflows." });
  assert.ok(id);
  await run({ type: "writeIntro", id });
  const pitch = job(id).introduction!;
  assert.equal(pitch.kind, "pitch");
  assert.equal(pitch.review?.verdict, "pass");
  const at = job(id).stageAt;
  advance(3600);
  await run({ type: "stage", id, stage: "pitch" });
  assert.equal(job(id).introduction?.review, undefined);
  for (const invalid of [job(id).firstSeen - 1, job(id).stageAt + 1]) {
    assert.ok((await app.act({ type: "stage", id, stage: "new", at: invalid })).error);
    assert.equal(job(id).stage, "pitch");
  }
  await run({ type: "stage", id, stage: "new", at });
  assert.equal(job(id).stageAt, at);
  assert.deepEqual(job(id).introduction?.review, pitch.review);
  await run({ type: "stage", id, stage: "pitch" });
  advance(6 * day - 1);
  assert.ok((await app.act({ type: "writeIntro", id })).error);
  assert.ok((await app.act({ type: "followedUp", id })).error);
  advance(1);
  await run({ type: "writeIntro", id });
  const later = job(id).followUp!;
  assert.equal(later.kind, "follow-up");
  assert.equal(later.review?.verdict, "pass");
  assert.equal(job(id).introduction?.version, pitch.version);
  assert.equal(job(id).followedUpAt, undefined);
  await run({ type: "followedUp", id });
  assert.equal(job(id).followedUpAt, job(id).stageAt + 6 * day);
  assert.ok((await app.act({ type: "followedUp", id })).error);
  assert.ok((await app.act({ type: "writeIntro", id, version: later.version })).error);
  await run({ type: "stage", id, stage: "reply" });
  assert.equal(job(id).followUp?.review, undefined);
  assert.deepEqual(sent, []);
});

test("an outside pitch can record a follow-up without treating private notes as a listing", async t => {
  const { app, run, job, calls } = await workspace(t);
  const at = job().stageAt - 6 * day;
  await run({ type: "track", stage: "pitch", channel: "Client pitch", at, company: "Cider Studio",
    title: "Research widget", url: "https://example.test/brief", notes: "Private conversation with the owner." });
  const record = app.snapshot().jobs.find(item => item.source.id === "application-record")!;
  const id = record.id;
  assert.ok((await app.act({ type: "writeIntro", id })).error);
  await run({ type: "followedUp", id });
  assert.equal(job(id).followedUpAt, at + 6 * day);
  assert.equal(job(id).followUp, undefined);
  assert.deepEqual(calls, []);
});
