import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { Kite } from "../src/core/kite.ts";
import { initialSettings } from "../src/core/model.ts";
import { AttachmentError, type JobSource, type Listing, type MailAdapter } from "../src/core/ports.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { Store } from "../src/storage/store.ts";
import { samplePDF } from "./pdf.ts";

async function setup(t: TestContext, { manualOpening = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kite-outreach-"));
  const file = join(dir, "test.sqlite");
  let store = new Store(file);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  let now = Date.now();
  const listing: Listing = {
    company: "Orbit Workshop", title: "Full-stack AI Engineer", workMode: "remote", location: "India",
    externalId: "post-1", url: "https://jobs.example.org/post-1", applyUrl: "https://apply.example.org/1",
    description: "Build an AI assistant with Next.js, TypeScript and React for research teams.",
    skills: ["Next.js", "TypeScript", "React"], kind: "full-time", invitation: "jobs@example.org",
    publishedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  };
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: "https://jobs.example.org",
    async fetch() { return [listing]; }, async verify() { return listing; } };
  const sent: string[] = [];
  const agent = demoAgent();
  store.configure({ ...initialSettings("demo", true), dailyDrafts: 1 });
  const mail: MailAdapter = {
    mode: "live",
    async sendOutreach(message) { sent.push(message.to); return { id: "receipt" }; },
    async createDraft() { assert.fail(); }, async sendDigest() { assert.fail(); },
  };
  const start = () => new Kite({
    store, now: () => now, demo: false, agents: [agent], sources: () => [source],
    mailboxId: "fixture", recipient: "owner@example.org", mail,
    async renderLetter() { return samplePDF(); }, notify() {}, changed() {}, async open() { assert.fail(); },
  });
  let app = start();
  assert.deepEqual(await app.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } }), {});
  assert.deepEqual(await app.act({ type: "outreach", email: true, group: "", resumeId: app.snapshot().applicationResume?.id }), {});
  if (manualOpening) {
    const result = await app.act({ type: "addOpening", company: listing.company, title: "Product Developer",
      url: listing.applyUrl + "?utm_source=friend", description: listing.description });
    assert.ok(result.openingId);
  }

  // Leave the strong match pending until the applicant has had time to start a manual draft.
  assert.ok(store.reserveDraft("earlier", now, 1));
  assert.deepEqual(await app.act({ type: "scan" }), {});
  const job = () => app.snapshot().jobs.find(j => j.source.id === source.id && j.externalId === listing.externalId)!;
  assert.equal(job().matches[0]?.bucket, "strong");
  assert.equal(job().draft, undefined);
  async function refresh() {
    now += 25 * 3_600_000;
    listing.updatedAt = new Date(now).toISOString();
    assert.deepEqual(await app.act({ type: "scan" }), {});
    assert.equal(job().updatedAt, listing.updatedAt);
    return job();
  }
  async function expectNoOutreach() {
    const current = await refresh();
    assert.deepEqual(sent, []);
    assert.equal(current.stage, "new");
    assert.equal(current.draft, undefined);
    return current;
  }
  function repost() {
    Object.assign(listing, { externalId: "post-2", url: "https://jobs.example.org/post-2", invitation: "team@example.org" });
  }
  function restart(change?: (store: Store, db: DatabaseSync) => void) {
    if (change) {
      const db = new DatabaseSync(file);
      change(store, db);
      db.close();
    }
    store.close();
    store = new Store(file);
    app = start();
  }
  return { get app() { return app; }, agent, source, mail, listing, job, sent, refresh, expectNoOutreach, repost, restart,
    advance(hours: number) { now += hours * 3_600_000; } };
}

test("an untouched strong match gets an application when the next writing slot opens", async t => {
  const f = await setup(t);
  assert.equal((await f.refresh()).stage, "applied");
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

test("a consent question stays on hold across a listing update without writing or sending", async t => {
  const f = await setup(t);
  const run = t.mock.method(f.agent, "run");
  const request = { letter: true, cv: false, brief: "",
    questions: [{ text: "Do you consent to a background check?", limit: 200 }] };
  assert.deepEqual(await f.app.act({ type: "prepareMaterials", id: f.job().id, request }), {});
  const hold = f.job().hold;
  assert.ok(hold?.question);
  assert.deepEqual(hold.request, request);
  assert.deepEqual((await f.expectNoOutreach()).hold, hold);
  assert.equal(run.mock.callCount(), 0);
});

test("a manual opening with the same application URL blocks a differently titled repost", async t => {
  const f = await setup(t, { manualOpening: true });
  await f.expectNoOutreach();
});

test("a pending chat handoff or saved brief holds outreach before either writer starts", async t => {
  for (const start of ["chat", "saveBrief"]) {
    const f = await setup(t);
    const id = f.job().id;
    const command = start === "chat" ? { type: start, id, question: "Prepare a CV and cover letter. Nothing sent." } :
      { type: start, id, request: { letter: true, cv: false, brief: "Keep it concise.", questions: [] } };
    assert.deepEqual(await f.app.act(command), {});
    const current = await f.expectNoOutreach();
    assert.ok(current.hold?.request.letter);
    assert.equal(current.materials, undefined);
  }
});

test("a cancelled rewrite takes an automatic draft and its future reposts out of automatic outreach", async t => {
  const f = await setup(t);
  delete f.listing.invitation;
  const original = await f.refresh();
  assert.ok(original.draft && original.automaticDraft);
  const writer = f.agent.run;
  f.agent.run = async (_request, signal) => { f.app.cancel(); signal.throwIfAborted(); };
  assert.match((await f.app.act({ type: "write", id: original.id, revise: false })).error ?? "", /stopped/i);
  f.agent.run = writer;
  assert.deepEqual(f.job().draft, original.draft);
  f.listing.externalId = "relisted";
  f.listing.invitation = "jobs@example.org";
  await f.expectNoOutreach();
});

test("a manually written email blocks automatic outreach for a repost", async t => {
  const f = await setup(t);
  assert.deepEqual(await f.app.act({ type: "write", id: f.job().id }), {});
  assert.equal(f.job().review?.verdict, "pass");
  f.listing.externalId = "reposted";
  await f.refresh();
  assert.deepEqual(f.sent, []);
  assert.equal(f.app.snapshot().jobs.find(j => j.externalId === "reposted")?.draft, undefined);
});

test("a recruiter handoff after an automatic note blocks outreach on a repost with an invitation", async t => {
  const f = await setup(t);
  delete f.listing.invitation;
  const original = await f.refresh();
  assert.ok(original.draft && original.automaticDraft);
  assert.equal(original.stage, "new");
  assert.deepEqual(await f.app.act({ type: "chat", id: original.id, question: "Prepare a CV and cover letter." }), {});
  assert.ok(f.job().hold?.request.cv);

  f.listing.externalId = "post-2";
  f.listing.url = "https://jobs.example.org/post-2";
  f.listing.title = "AI Product Engineer";
  f.listing.invitation = "jobs@example.org";
  const repost = await f.expectNoOutreach();
  assert.equal(repost.matches[0]?.bucket, "strong");
  assert.notEqual(repost.id, original.id);
  assert.equal(repost.applyUrl, original.applyUrl);
});

for (const outcome of ["failed", "cancelled"]) {
  test(`a ${outcome} first writing request cannot turn into automatic email`, async t => {
    const f = await setup(t);
    const run = f.agent.run;
    f.agent.run = async (request, signal) => {
      if (typeof request.input === "object" && request.input && "role" in request.input && request.input.role === "cv") {
        if (outcome === "cancelled") f.app.cancel();
        signal.throwIfAborted();
        throw new Error("CV provider timed out.");
      }
      return run(request, signal);
    };
    const command = { type: "prepareMaterials", id: f.job().id,
      request: { letter: true, cv: true, brief: "", questions: [] } };
    const result = await f.app.act(command);
    assert.match(result.error ?? "", outcome === "cancelled" ? /stopped/i : /timed out/i);
    assert.equal(f.job().materials, undefined);
    f.agent.run = run;
    assert.equal((await f.expectNoOutreach()).hold?.retry, true);
    assert.deepEqual(await f.app.act(command), {});
    assert.ok(f.job().materials);
    assert.equal(f.job().hold, undefined);
    assert.deepEqual(f.sent, []);
  });
}

async function loseReceipt(f: Awaited<ReturnType<typeof setup>>) {
  const id = f.job().id;
  const send = f.mail.sendOutreach;
  let sending: string[] | undefined;
  f.mail.sendOutreach = async message => {
    f.sent.push(message.to);
    sending = f.app.snapshot().mailHolds;
    throw new Error("Lost receipt");
  };
  await f.refresh();
  assert.deepEqual(sending, [], "Kite warned before Gmail answered.");
  f.mail.sendOutreach = send;
  assert.equal(f.app.snapshot().deliveries[0]?.status, "unknown");
  assert.deepEqual(f.app.snapshot().mailHolds, [id]);
  return id;
}

test("only the applicant's own check releases an unconfirmed email", async t => {
  const f = await setup(t);
  const id = await loseReceipt(f);
  f.repost();
  const repost = await f.refresh();
  assert.equal(repost.matches[0]?.bucket, "strong");
  assert.equal(repost.draft, undefined);
  assert.ok(f.app.snapshot().activity.some(a => a.title === "Held for review" && a.detail.includes("unconfirmed")));

  for (const stages of [["new"], ["closed", "new"], ["applied", "new"]]) {
    for (const stage of stages) assert.deepEqual(await f.app.act({ type: "stage", id, stage }), {});
    assert.equal((await f.refresh()).draft, undefined);
    assert.deepEqual(f.app.snapshot().mailHolds, [id]);
  }
  assert.deepEqual(f.sent, ["jobs@example.org"]);

  assert.deepEqual(await f.app.act({ type: "mailNotSent", id }), {});
  assert.deepEqual(f.app.snapshot().mailHolds, []);
  assert.match(f.app.snapshot().activity[0]?.detail ?? "", /not sent/);
  assert.match((await f.app.act({ type: "mailNotSent", id })).error ?? "", /no unconfirmed email/);
  assert.equal((await f.refresh()).stage, "applied");
  assert.deepEqual(f.sent, ["jobs@example.org", "team@example.org"]);
});

test("a crash during the send holds the opening and its reposts", async t => {
  const f = await setup(t);
  const id = f.job().id;
  const attempted = Promise.withResolvers<void>();
  const send = f.mail.sendOutreach;
  f.mail.sendOutreach = () => { attempted.resolve(); return new Promise(() => {}); };
  void f.refresh();
  await attempted.promise;
  f.restart();
  f.mail.sendOutreach = send;
  assert.deepEqual(f.app.snapshot().mailHolds, [id]);
  f.repost();
  await f.expectNoOutreach();
});

for (const title of ["Full-stack AI Engineer", "AI Product Engineer"]) {
  test(`an unconfirmed email holds a repost titled ${title} after the listing is renamed`, async t => {
    const f = await setup(t);
    await loseReceipt(f);
    f.listing.title = "AI Product Engineer";
    assert.equal((await f.refresh()).title, "AI Product Engineer");
    f.repost();
    Object.assign(f.listing, { title, applyUrl: "https://apply.example.org/2" });
    const repost = await f.refresh();
    assert.equal(repost.matches[0]?.bucket, "strong");
    assert.equal(repost.draft, undefined);
    assert.deepEqual(f.sent, ["jobs@example.org"]);
  });
}

const earlierVersion = "DROP TABLE mail_holds; PRAGMA user_version = 0;";

for (const invitation of [undefined, "careers@example.org"]) {
  for (const [version, before] of [["the first release", earlierVersion], ["version 2", "DELETE FROM mail_holds; PRAGMA user_version = 2;"]] as const) {
    test(`an unknown delivery from ${version} is held after its address ${invitation ? "changed" : "disappeared"}`, async t => {
      const f = await setup(t);
      const id = await loseReceipt(f);
      f.listing.invitation = invitation;
      assert.equal((await f.refresh()).invitation, invitation);
      const other = { ...f.job(), title: "Platform Engineer", url: "https://jobs.example.org/post-3", applyUrl: undefined };
      f.restart((store, db) => {
        store.put("opportunities", { ...other, id: "tracked", stage: "applied" });
        store.put("opportunities", { ...other, id: "elsewhere", company: "Pine Studio" });
        db.exec(before);
      });
      assert.deepEqual(f.app.snapshot().mailHolds, [id]);
      f.repost();
      assert.equal((await f.refresh()).draft, undefined);
      assert.deepEqual(f.sent, ["jobs@example.org"]);
    });
  }
}

test("an unknown delivery from an earlier version is held once", async t => {
  const f = await setup(t);
  const id = await loseReceipt(f);
  // Two more openings share the address. Kite wrote a note for one, so either could have been emailed.
  const sibling = { ...f.job(), id: "sibling", title: "Platform Engineer", url: "https://jobs.example.org/post-3", applyUrl: undefined };
  f.restart((store, db) => {
    store.put("opportunities", sibling);
    store.put("opportunities", { ...sibling, id: "unwritten", draft: undefined });
    store.claimOutreach("group-example", "WhatsApp", 1, 5);
    db.exec(earlierVersion);
  });
  assert.deepEqual(f.app.snapshot().mailHolds.sort(), [id, "sibling"].sort());
  f.repost();
  assert.equal((await f.refresh()).draft, undefined);
  assert.deepEqual(f.sent, ["jobs@example.org"]);

  assert.deepEqual(await f.app.act({ type: "mailNotSent", id }), {});
  f.restart((_store, db) => db.exec("PRAGMA user_version = 1;"));
  assert.deepEqual(f.app.snapshot().mailHolds, ["sibling"]);
  assert.equal((await f.refresh()).stage, "applied");
});

test("a confirmed or rejected email leaves no unconfirmed hold", async t => {
  const confirmed = await setup(t);
  assert.equal((await confirmed.refresh()).stage, "applied");
  assert.deepEqual(confirmed.app.snapshot().mailHolds, []);

  const f = await setup(t);
  const send = f.mail.sendOutreach;
  f.mail.sendOutreach = async () => { throw new AttachmentError("Upload failed. No email was sent."); };
  await f.refresh();
  assert.deepEqual(f.app.snapshot().mailHolds, []);
  assert.equal(f.app.snapshot().deliveries[0]?.status, "failed");
  f.mail.sendOutreach = send;
  f.repost();
  assert.equal((await f.refresh()).stage, "applied");
  assert.deepEqual(f.sent, ["team@example.org"]);
});

for (const type of ["mailDraft", "applicationFiles"]) {
  for (const cancelled of [false, true]) {
    test(`${cancelled ? "a cancelled" : "a completed"} ${type} request takes over the opening and its reposts`, async t => {
      const f = await setup(t);
      delete f.listing.invitation;
      const original = await f.refresh();
      assert.ok(original.draft && original.automaticDraft);
      assert.equal(original.review?.verdict, "pass");
      f.mail.createDraft = async () => ({ id: "draft" });
      const command = { type, id: original.id, fingerprint: original.review.fingerprint,
        resumeId: f.app.snapshot().applicationResume?.id, ...(type === "mailDraft" && { to: "team@example.org" }) };
      if (cancelled) {
        const verify = f.source.verify;
        f.source.verify = async () => { f.app.cancel(); return f.listing; };
        f.advance(1);
        assert.match((await f.app.act(command)).error ?? "", /stopped/i);
        f.source.verify = verify;
      } else assert.equal((await f.app.act(command)).error, undefined);
      f.repost();
      await f.expectNoOutreach();
    });
  }
}
