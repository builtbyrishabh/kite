import { createComposio } from "../src/integrations/composio/index.ts";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { outgoingFingerprint } from "../src/core/outbox.ts";
import { Kite } from "../src/core/kite.ts";
import { fingerprint } from "../src/core/review.ts";
import { initialSettings } from "../src/core/model.ts";
import { MailNotSent, type JobSource, type Listing, type MailAdapter } from "../src/core/ports.ts";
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
    ...createComposio(), mode: "live",
    async sendOutreach(message) { sent.push(message.to); return { id: "receipt" }; },
    async createDraft() { assert.fail(); }, async sendDigest() { assert.fail(); },
  };
  let render = () => {};
  const start = () => new Kite({
    store, now: () => now, demo: false, agents: [agent], sources: () => [source],
    mailboxId: "fixture", recipient: "owner@example.org", mail,
    async renderLetter() { render(); return samplePDF(); }, notify() {}, changed() {}, async open() { assert.fail(); },
  });
  let app = start();
  assert.deepEqual(await app.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } }), {});
  assert.deepEqual(await app.act({ type: "emailApplications", resumeId: app.snapshot().applicationResume?.id }), {});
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
  async function approve() {
    await app.checkProviders();
    const item = app.snapshot().outbox.find(i => i.owner.id === job().id);
    assert.ok(item?.canApprove);
    const { id, fingerprint } = item;
    assert.deepEqual(await app.act({ type: "approve", sender: app.snapshot().mail.account, items: [{ id, fingerprint }] }), {});
    now += 600_000;
  }
  async function sendDue() {
    await refresh();
    await approve();
    await app.tick();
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
  return { get app() { return app; }, get store() { return store; }, agent, source, mail, listing, job, sent, refresh, approve, sendDue, expectNoOutreach, repost, restart,
    duringRender(fn: () => void) { render = fn; },
    advance(hours: number) { now += hours * 3_600_000; } };
}

test("an untouched strong match gets an application when the next writing slot opens", async t => {
  const f = await setup(t);
  assert.equal((await f.sendDue()).stage, "applied");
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

test("an unknown delivery stops the item and warns on a renamed repost without retrying", async t => {
  const f = await setup(t);
  f.mail.sendOutreach = async message => { f.sent.push(message.to); throw new Error("Lost receipt"); };
  await f.sendDue();
  assert.equal(f.app.snapshot().deliveries[0]?.status, "unknown");
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
  f.restart();
  f.repost();
  f.listing.title = "AI Product Engineer";
  await f.refresh();
  const repost = f.app.snapshot().outbox[0]!;
  assert.equal(repost.to, "team@example.org");
  assert.match(repost.warning ?? "", /may already have emailed this company/);
  assert.equal(repost.canApprove, false);
  await f.app.tick();
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

test("a crash between the claim and the receipt never replays the application", async t => {
  const f = await setup(t);
  const attempted = Promise.withResolvers<void>();
  f.mail.sendOutreach = message => {
    f.sent.push(message.to);
    attempted.resolve();
    return new Promise(() => {});
  };
  void f.sendDue();
  await attempted.promise;
  f.restart();
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
  assert.equal(f.app.snapshot().outbox[0]?.stopped, "Gmail didn't confirm this one. Check your Sent folder.");
  assert.equal(f.app.snapshot().deliveries[0]?.status, "unknown");
  assert.equal(f.app.snapshot().outreach.email, true);
  await f.app.tick();
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

for (const status of ["confirmed", "unknown"] as const) {
  test(`an earlier ${status} delivery warns on a repost even when the original address was lost`, async t => {
    const f = await setup(t);
    const at = Date.UTC(2025, 11, 3, 12);
    f.restart((store, db) => {
      const key = "email-" + fingerprint("earlier@example.test");
      store.claimOutreach(key, "Application · ORBIT Workshop LLC", at, 5);
      store.recordDelivery("outreach-" + key, status);
      for (let i = 0; i < 55; i++) store.claim("draft-" + i, "Unrelated", at + i);
      db.exec("DROP TABLE outbox; DROP TABLE suppressions; CREATE TABLE mail_holds(id TEXT PRIMARY KEY, data TEXT);");
    });
    assert.equal(f.app.snapshot().outreach.email, true);
    f.repost();
    f.listing.invitation = "new@other.test";
    await f.refresh();
    const item = f.app.snapshot().outbox[0]!;
    assert.match(item.warning ?? "", /this company on December 3, 2025/);
    assert.equal(item.warning?.includes("may already"), status === "unknown");
    assert.deepEqual(f.sent, []);
    await f.approve();
    await f.app.tick();
    assert.deepEqual(f.sent, ["new@other.test"]);
  });
}

test("a confirmed delivery applies the job and a failed upload allows another address", async t => {
  const confirmed = await setup(t);
  assert.equal((await confirmed.sendDue()).stage, "applied");

  const f = await setup(t);
  const { upload } = f.mail;
  f.mail.upload = async () => { throw new MailNotSent("Upload failed. No email was sent."); };
  await f.sendDue();
  assert.equal(f.app.snapshot().deliveries.length, 0);
  assert.equal(f.app.snapshot().outbox[0]?.state, "waiting");
  f.mail.upload = upload;
  f.repost();
  assert.equal((await f.sendDue()).stage, "applied");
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

test("a public invitation only prepares one confirmed example, with a ten-minute undo period", async t => {
  const f = await setup(t);
  const run = t.mock.method(f.agent, "run");
  await f.refresh();
  const item = f.app.snapshot().outbox[0]!;
  assert.equal(item.state, "waiting");
  assert.equal(item.source, f.listing.url);
  assert.equal(item.to, f.listing.invitation);
  assert.ok(f.app.snapshot().settings.profile.evidence.includes(item.proof));
  const input = run.mock.calls[0]!.arguments[0].input;
  assert.ok(input && typeof input === "object" && "evidence" in input);
  assert.deepEqual(input.evidence, [item.proof]);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  const { id, fingerprint } = item;
  await f.app.checkProviders();
  assert.deepEqual(await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [{ id, fingerprint }] }), {});
  f.advance(599_999 / 3_600_000);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  assert.deepEqual(await f.app.act({ type: "undo", id }), {});
  f.advance(1);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
});

test("pause or revocation during a real adapter upload prevents Gmail dispatch", async t => {
  for (const command of [{ type: "pause", paused: true }, { type: "emailApplications", resumeId: null }]) {
    const f = await setup(t);
    const mail = createComposio({ apiKey: "fixture", userId: "example", connectedAccountId: "example",
      digestRecipient: "owner@example.org" });
    Object.assign(f.mail, { upload: mail.upload, sendOutreach: mail.sendOutreach });
    const requests: string[] = [];
    const mock = t.mock.method(globalThis, "fetch", async (request: Request) => {
      requests.push(request.method);
      if (request.method === "PUT") {
        assert.equal(f.app.snapshot().sentToday, 0, "An upload holds no place.");
        await f.app.act(command);
        return new Response(null);
      }
      return Response.json({ key: "fixture", new_presigned_url: "https://s3.amazonaws.com/fixture" });
    });
    await f.sendDue();
    mock.mock.restore();
    assert.deepEqual(requests, ["POST", "PUT"]);
    assert.equal(f.app.snapshot().deliveries.length, 0);
    assert.equal(f.app.snapshot().outbox[0]?.state, command.type === "pause" ? "approved" : "stopped");
    assert.equal(f.job().stage, "new");
  }
});

test("the sender is asked after the upload, so an application never leaves from an account that appeared meanwhile", async t => {
  const f = await setup(t);
  let account = "one@example.test";
  let uploads = 0;
  f.mail.account = async () => account;
  f.mail.upload = async files => {
    uploads++;
    account = "two@example.test";
    return files.map(({ name }) => ({ name, id: name }));
  };
  await f.sendDue();
  const item = () => f.app.snapshot().outbox[0]!;
  assert.deepEqual([f.sent, item().state, f.app.snapshot().sentToday], [[], "waiting", 0]);
  assert.match(item().problem ?? "", /go out from one@example\.test, but Gmail was connected as two@example\.test/);
  await f.approve();
  await f.app.tick();
  assert.deepEqual([f.sent, item().sender, uploads], [["jobs@example.org"], "two@example.test", 2]);
});

test("a scan in progress cannot undo a successful delivery, and undo loses after the claim", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.source.fetch = async () => { started.resolve(); await release.promise; return [f.listing]; };
  const scan = f.app.act({ type: "scan" });
  await started.promise;
  assert.deepEqual(await f.app.act({ type: "notes", id: f.job().id, notes: "Keep the referral" }), {});
  let undo: string | undefined;
  f.mail.sendOutreach = async message => {
    undo = (await f.app.act({ type: "undo", id: f.app.snapshot().outbox[0]!.id })).error;
    f.sent.push(message.to);
    return { id: "receipt", threadId: "abc" };
  };
  await f.app.tick();
  release.resolve();
  await scan;
  assert.ok(undo);
  assert.deepEqual(f.sent, ["jobs@example.org"]);
  assert.equal(f.job().stage, "applied");
  assert.equal(f.job().sentThread?.id, "abc");
  assert.equal(f.job().notes, "Keep the referral");
});

test("manual preparation, mailbox, résumé, grant and signature changes block approved applications", async t => {
  for (const change of ["manual", "account", "resume", "grant", "name"]) {
    const f = await setup(t);
    await f.refresh();
    await f.approve();
    const settings = f.app.snapshot().settings;
    if (change === "account") f.app.changeMail(f.mail, "owner@example.org", "second");
    if (change === "resume") await f.app.act({ type: "applicationResume", file: null });
    if (change === "grant") await f.app.act({ type: "emailApplications", resumeId: null });
    if (change === "name") await f.app.act({ type: "configure", settings: { ...settings,
      profile: { ...settings.profile, name: "Avery" } } });
    if (change === "manual") await f.app.act({ type: "saveBrief", id: f.job().id,
      request: { letter: true, cv: false, brief: "", questions: [] } });
    await f.app.tick();
    assert.deepEqual(f.sent, [], change);
    assert.equal(f.app.snapshot().deliveries.length, 0);
  }
});

test("a changed warning invalidates both a stale approval request and an approved message", async t => {
  const f = await setup(t);
  await f.refresh();
  const { id, fingerprint: original } = f.app.snapshot().outbox[0]!;
  function previous(label: string, at: number, address: string) {
    const key = "email-" + fingerprint(address);
    f.store.claimOutreach(key, label, at, 5);
    f.store.recordDelivery("outreach-" + key, "unknown");
  }
  previous("Orbit Workshop", 1, "archived@other.test");
  await f.app.checkProviders();
  assert.ok((await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [{ id, fingerprint: original }] })).error);
  await f.approve();
  previous("Other label", 86_400_001, "jobs@example.org");
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  const latest = f.app.snapshot().outbox[0]!;
  assert.match(latest.stopped ?? "", /already contacted/);
  assert.equal(latest.state, "stopped");
  assert.equal(latest.canApprove, false);
});

test("a delayed send checks the opening again and undo still wins before claim", async t => {
  for (const change of ["withdraw", "undo"]) {
    const f = await setup(t);
    await f.refresh();
    await f.approve();
    f.advance(1);
    const id = f.app.snapshot().outbox[0]!.id;
    f.source.verify = async () => {
      if (change === "withdraw") return null;
      await f.app.act({ type: "undo", id });
      return f.listing;
    };
    await f.app.tick();
    assert.deepEqual(f.sent, []);
    assert.equal(f.app.snapshot().outbox[0]?.state, change === "withdraw" ? "stopped" : "waiting");
    assert.equal(f.app.snapshot().deliveries.length, 0);
  }
});

test("a running writer preserves concurrent pipeline changes while the outbox delivers another application", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  const application = f.job();
  const job = { ...application, id: "other", externalId: "other", company: "Elm Studio",
    url: "https://example.test/other", applyUrl: undefined, invitation: undefined, draft: undefined, review: undefined };
  f.store.put("opportunities", job);
  const run = f.agent.run;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.agent.run = async (request, signal) => {
    started.resolve();
    await release.promise;
    return run(request, signal);
  };
  const draft = f.app.act({ type: "write", id: job.id });
  await started.promise;
  f.mail.sendOutreach = async message => { f.sent.push(message.to); return { id: "sent", threadId: "abc" }; };
  await f.app.tick();
  const sent = f.job();
  assert.equal(sent.stage, "applied");
  assert.equal(sent.sentThread?.id, "abc");
  const fields = { saved: true, notes: "A new note", stage: sent.stage, stageAt: sent.stageAt, sentThread: sent.sentThread };
  f.store.update("opportunities", job.id, current => ({ ...current, ...fields }));
  release.resolve();
  assert.deepEqual(await draft, {});
  const saved = f.store.get("opportunities", job.id)!;
  assert.ok(saved.draft);
  assert.deepEqual(saved, { ...saved, ...fields });
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

test("the first review and every edited review ask about both PDFs and supply the listing title and text", async t => {
  const f = await setup(t);
  const calls = t.mock.method(f.agent, "run");
  await f.refresh();
  const item = f.app.snapshot().outbox[0]!;
  assert.deepEqual(await f.app.act({ type: "editOutgoing", id: item.id, version: item.version,
    messages: [{ ...item.messages[0], subject: "New subject" }] }), {});
  const edited = f.app.snapshot().outbox[0]!;
  assert.deepEqual(await f.app.act({ type: "reviewOutgoing", id: edited.id, version: edited.version }), {});
  const reviews = calls.mock.calls.flatMap(call => {
    const input = call.arguments[0].input;
    return input && typeof input === "object" && "task" in input && "evidence" in input ? [input] : [];
  });
  assert.equal(reviews.length, 2);
  for (const review of reviews) {
    assert.match(String(review.task), /résumé and a cover letter as PDF files/);
    assert.match(String(review.task), /revise.*title or description.*refuses files.*plain text/);
    assert.ok(Array.isArray(review.evidence));
    assert.ok(review.evidence.some(value => value.includes(f.listing.title) && value.includes(f.listing.description)));
  }
});

test("opening, matching role, persisted pause and cancellation are checked at claim after rendering", async t => {
  for (const change of ["opening", "matching role", "paused", "cancel"]) {
    const f = await setup(t);
    await f.refresh();
    await f.approve();
    f.duringRender(() => {
      if (change === "paused") f.store.allow({ ...f.store.outreach(), paused: true });
      if (change === "cancel") f.app.cancel();
      if (change === "opening") f.store.update("opportunities", f.job().id, job => ({ ...job, stage: "closed" }));
      if (change === "matching role") f.store.put("opportunities", { ...f.job(), id: "other", stage: "applied" });
    });
    await f.app.tick();
    assert.deepEqual(f.sent, [], change);
    assert.equal(f.app.snapshot().outbox[0]?.state, ["paused", "cancel"].includes(change) ? "approved" : "stopped", change);
  }
});

test("a rechecked opening must match the approved listing even with the same invitation", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  f.advance(1);
  f.source.verify = async () => ({ ...f.listing, description: f.listing.description + " The role has changed." });
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  assert.match(f.app.snapshot().outbox[0]?.problem ?? "", /opening changed/);
});

test("board offline retains approval for an hour and consumes no delivery", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  f.advance(1);
  f.source.verify = async () => { throw new Error("offline"); };
  await f.app.tick();
  assert.equal(f.app.snapshot().outbox[0]?.state, "approved");
  assert.equal(f.app.snapshot().sentToday, 0);
  f.source.verify = async () => f.listing;
  f.advance(0.99);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  f.advance(0.01);
  await f.app.tick();
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

test("an application opt-out is stored for the original and responding addresses and companies", async t => {
  const f = await setup(t);
  f.mail.sendOutreach = async () => ({ id: "msg", threadId: "abc" });
  f.mail.readThread = async () => ({ status: "optout", optouts: ["other@example.net", "third@example.com"] });
  await f.sendDue();
  await f.app.tick();
  for (const key of ["jobs@example.org", "example.org", "other@example.net", "example.net", "example.com"]) assert.ok(f.store.suppressed([key]), key);
  assert.equal(f.job().stage, "reply");
});

test("an opt-out from an application that is not in the outbox is stored for everyone who asked", async t => {
  const f = await setup(t);
  const { binding } = f.store.outreach().email!;
  f.store.update("opportunities", f.job().id, job => ({ ...job, stage: "applied", stageAt: Date.now(), sentThread: { id: "abc", binding } }));
  f.mail.deliveryFailures = async () => new Set();
  f.mail.readThread = async () => ({ status: "optout", optouts: ["other@example.net", "third@example.com"] });
  await f.app.act({ type: "scan" });
  for (const key of ["other@example.net", "example.net", "example.com"]) assert.ok(f.store.suppressed([key]), key);
  assert.equal(f.job().stage, "reply");
});

test("an opt-out in an application's conversation wins over a failure notice outside it", async t => {
  const keys = ["jobs@example.org", "example.org", "pat@example.net", "example.net"];
  for (const [messageText, stage, blocked] of [["Unsubscribe", "reply", keys], ["Can we talk?", "bounced", ["jobs@example.org"]]] as const) {
    const f = await setup(t);
    const { binding } = f.store.outreach().email!;
    const stageAt = Date.now(), messageTimestamp = new Date(stageAt + 1000).toISOString();
    f.store.update("opportunities", f.job().id, job => ({ ...job, stage: "applied", stageAt, sentThread: { id: "abc", binding, to: "jobs@example.org" } }));
    const { readThread, deliveryFailures } = createComposio({ apiKey: "fixture", userId: "example", connectedAccountId: "example", digestRecipient: "owner@example.org" });
    Object.assign(f.mail, { readThread, deliveryFailures });
    const notice = { sender: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", messageTimestamp,
      messageText: "Your message wasn't delivered to jobs@example.org because the address couldn't be found." };
    const answer = { sender: "pat@example.net", messageId: "ab", labelIds: ["INBOX"], messageTimestamp, messageText };
    let readable = false;
    const network = t.mock.method(globalThis, "fetch", async (request: Request) => {
      const search = request.url.endsWith("GMAIL_FETCH_EMAILS");
      return search || readable ? Response.json({ successful: true, data: { messages: [search ? notice : answer] } }) : new Response(null, { status: 503 });
    });
    await f.app.act({ type: "scan" });
    assert.equal(f.job().stage, "applied", "Kite waits until it has read the conversation.");
    readable = true;
    await f.app.act({ type: "scan" });
    network.mock.restore();
    assert.equal(f.job().stage, stage);
    assert.deepEqual(keys.filter(key => f.store.suppressed([key])), blocked);
  }
});

test("a reviewer model or unrelated exclusion does not revoke an approved application", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  const settings = f.app.snapshot().settings;
  settings.profile.excludedCompanies.push("Elsewhere");
  settings.agents.reviewer.model = "model-two";
  assert.deepEqual(await f.app.act({ type: "configure", settings }), {});
  await f.app.tick();
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

test("an invalidated unsent application can be prepared again within the next draft budget", async t => {
  const f = await setup(t);
  await f.refresh();
  const settings = f.app.snapshot().settings;
  settings.profile.headline = "New headline";
  assert.deepEqual(await f.app.act({ type: "configure", settings }), {});
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
  await f.refresh();
  assert.deepEqual(f.app.snapshot().outbox.map(item => item.state), ["waiting", "stopped"]);
  assert.ok(f.app.snapshot().outbox[0]?.canApprove);
});

test("a changed invitation address at the board prevents an approved send", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  f.advance(1);
  f.source.verify = async () => ({ ...f.listing, invitation: "different@example.org" });
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("a manual stop never causes a replacement application draft", async t => {
  const f = await setup(t);
  await f.refresh();
  const { id } = f.app.snapshot().outbox[0]!;
  assert.deepEqual(await f.app.act({ type: "stopOutgoing", id }), {});
  const writer = t.mock.method(f.agent, "run");
  await f.refresh();
  assert.equal(writer.mock.callCount(), 0);
  assert.deepEqual(f.app.snapshot().outbox.map(i => i.state), ["stopped"]);
});

test("a stage change stops a waiting application immediately", async t => {
  const f = await setup(t);
  await f.refresh();
  assert.deepEqual(await f.app.act({ type: "stage", id: f.job().id, stage: "closed" }), {});
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("a failed manual recheck during a board outage recovers before sending", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  f.advance(1);
  f.source.verify = async () => { throw new Error("offline"); };
  await f.app.tick();
  assert.ok((await f.app.act({ type: "recheck", id: f.job().id })).error);
  assert.ok(f.job().verificationFailed);
  f.source.verify = async () => f.listing;
  f.advance(1);
  await f.app.tick();
  assert.deepEqual(f.sent, ["jobs@example.org"]);
});

test("a snapshot loads all openings once for twenty waiting applications", async t => {
  const f = await setup(t);
  await f.refresh();
  const job = f.job();
  const item = f.app.snapshot().outbox[0]!;
  f.store.atomic(() => {
    for (let i = 1; i < 3000; i++) {
      const id = "opening-" + i;
      f.store.put("opportunities", { ...job, id, review: undefined, draft: i < 20 ? job.draft : undefined });
      if (i < 20) {
        const copy = { ...item, id, owner: { type: "opening" as const, id } };
        const key = outgoingFingerprint(copy, f.store.outreach().email!.binding);
        f.store.put("outbox", { ...copy, review: { ...item.review!, fingerprint: key } });
      }
    }
  });
  const list = t.mock.method(f.store, "list");
  const start = performance.now();
  const result = f.app.snapshot();
  t.diagnostic("Snapshot ms " + (performance.now() - start).toFixed(1));
  assert.equal(result.jobs.length, 3000);
  assert.equal(result.outbox.filter(row => row.canApprove).length, 20);
  assert.equal(list.mock.calls.filter(call => call.arguments[0] === "opportunities").length, 1);
});

test("quitting waits for a dispatched application to save its receipt before restart", async t => {
  const f = await setup(t);
  await f.refresh();
  await f.approve();
  const started = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<{ id: string; threadId: string }>();
  f.mail.sendOutreach = async () => { started.resolve(); return receipt.promise; };
  const tick = f.app.tick();
  await started.promise;
  let closed = false;
  const closing = f.app.close().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  receipt.resolve({ id: "late", threadId: "abc" });
  await closing;
  f.restart();
  await tick;
  assert.equal(f.job().stage, "applied");
  assert.equal(f.job().sentThread?.id, "abc");
  const { outbox, deliveries } = f.app.snapshot();
  assert.equal(outbox[0]?.state, "done");
  assert.equal(outbox[0]?.sent[0]?.id, "late");
  assert.deepEqual(deliveries.map(row => row.status), ["confirmed"]);
});
