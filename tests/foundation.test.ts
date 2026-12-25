import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Kite, type Dependencies } from "../src/core/kite.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { commands } from "../src/core/commands.ts";
import { briefLimit } from "../src/core/contacts.ts";
import { initialSettings, readSettings } from "../src/core/model.ts";
import { outgoingFingerprint, type Outgoing } from "../src/core/outbox.ts";
import { Store } from "../src/storage/store.ts";

import { optOutLine } from "../src/core/outgoing-text.ts";

const sample = initialSettings("demo", true);
const footer = "\n" + sample.clients.address + "\n" + optOutLine;
const item: Outgoing = {
  id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "pitch",
  owner: { type: "prospect", id: "example.test" }, label: "Cloud Loom",
  to: "hello@example.test", source: "https://example.test/contact",
  messages: [
    { subject: "Search", body: "Could I help?\nAlex" + footer, after: 0 },
    { subject: "Search demo", body: "Would a demo help?\nAlex" + footer, after: 4 },
  ],
  attachments: false, proof: sample.profile.evidence[0]!, state: "waiting", sent: [], createdAt: 1,
};

test("approval binds the mailbox, recipient, exact sequence, files, thread and version", () => {
  const original = outgoingFingerprint(item, "account");
  assert.notEqual(outgoingFingerprint(item, "other"), original);
  for (const change of [
    { to: "hi@example.test" }, { attachments: true }, { resumeId: crypto.randomUUID() },
    { proof: "updated" }, { source: "another" }, { answering: "new" }, { thread: "another" }, { version: crypto.randomUUID() }, { messages: item.messages.slice(0, 1) },
  ]) assert.notEqual(outgoingFingerprint({ ...item, ...change }, "account"), original);
  for (const [index, message] of item.messages.entries()) {
    for (const change of [{ subject: message.subject + " " }, { body: message.body + "\n" }, { after: message.after + 1 }]) {
      const messages = item.messages.with(index, { ...message, ...change });
      assert.notEqual(outgoingFingerprint({ ...item, messages }, "account"), original);
    }
  }
});

test("client finding is opt-in for older settings and enabled for the sample", () => {
  const { clients, ...legacy } = initialSettings("demo", true);
  assert.ok(clients.enabled && clients.address && clients.keywords.length && clients.offer);
  const settings = readSettings(legacy);
  assert.equal(settings.clients.enabled, false);
  assert.equal(settings.clients.perDay, 3);
  for (const change of [{ perDay: 0 }, { perDay: 6 }, { offer: "o".repeat(601) }, { address: "a".repeat(201) }]) {
    assert.throws(() => readSettings({ ...legacy, clients: { ...clients, ...change } }));
  }
});

test("only bounded messages, approvals and briefs cross the command boundary", () => {
  const { id, version, messages } = item;
  const edit = { type: "editOutgoing", id, version, messages };
  const approval = { id, fingerprint: outgoingFingerprint(item, "account") };
  const approve = { type: "approve", sender: "alex@example.test", items: [approval] };
  const brief = { type: "readBrief", provider: "demo", text: "a".repeat(briefLimit) };
  for (const value of [edit, approve, brief, { type: "prospect", id: "example.test", stage: "won" }]) {
    assert.deepEqual(commands.parse(value), value);
    assert.ok(!commands.safeParse({ ...value, extra: true }).success);
  }
  for (const change of [{ subject: "a\nb" }, { subject: "a".repeat(181) }, { body: "a".repeat(3001) }, { to: item.to }]) {
    assert.ok(!commands.safeParse({ ...edit, messages: [{ ...messages[0], ...change }] }).success);
  }
  for (const value of [{ ...edit, messages: [] }, { ...edit, messages: [...messages, ...messages] },
    { ...approve, items: [] }, { ...approve, sender: "Alex" }, { ...approve, items: Array(21).fill(approval) }, { ...brief, text: brief.text + "b" }]) {
    assert.ok(!commands.safeParse(value).success);
  }
});

test("record updates see current values and roll back with surrounding suppression changes", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  db.put("outbox", item);
  db.update("outbox", item.id, current => ({ ...current, state: "approved" }));
  assert.throws(() => db.atomic(() => {
    db.suppress(item.to, "bounce", 10);
    db.update("outbox", item.id, current => ({ ...current, state: "stopped" }));
    assert.equal(db.get("outbox", item.id)?.state, "stopped");
    throw new Error("rollback");
  }), /rollback/);
  assert.equal(db.get("outbox", item.id)?.state, "approved");
  assert.equal(db.suppressed([item.to]), false);
  db.suppress(item.owner.id, "optout", 11);
  assert.ok(db.suppressed([item.to, item.owner.id]));
});

test("a full disk keeps SQLite's own error, and a result without an open delivery is not ignored", t => {
  const db = new Store(":memory:");
  t.after(() => db.close());
  const { exec } = DatabaseSync.prototype;
  const full = t.mock.method(DatabaseSync.prototype, "exec", function (this: DatabaseSync, sql: string) {
    if (sql === "BEGIN IMMEDIATE") exec.call(this, "PRAGMA max_page_count = 1");
    exec.call(this, sql);
  });
  assert.throws(() => db.atomic(() => db.put("outbox", { ...item, proof: "a".repeat(1_000_000) })), /disk is full/);
  full.mock.restore();
  assert.equal(db.get("outbox", item.id), undefined);

  assert.throws(() => db.recordDelivery("outreach-a", "confirmed"), /no open delivery/);
  assert.ok(db.claimOutreach("a", "Example", 1, 5));
  db.recordDelivery("outreach-a", "confirmed");
  db.recordDelivery("outreach-a", "unknown");
  assert.equal(db.deliveries()[0]?.status, "confirmed");
});

function workspace(t: TestContext, changes: Partial<Dependencies> = {}) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.configure(initialSettings("demo", true));
  const kite = new Kite({ store, demo: true, agents: [demoAgent()], sources: () => [], mail: createComposio(),
    now: () => 100_000_000, changed() {}, notify() {}, async open() {}, ...changes });
  return { kite, store };
}

test("snapshot shows the latest client pass, current approval and rolling outreach attempts", t => {
  const { kite, store } = workspace(t);
  const fingerprint = outgoingFingerprint(item, "emulator");
  store.put("outbox", { ...item, review: { verdict: "pass", summary: "Checked", findings: [], reviewer: "demo", fingerprint } });
  store.put("client_runs", { id: "one", at: 1, finished: 2, state: "completed", total: 1, added: 1, ready: 1, held: 0, sources: [] });
  store.put("prospects", { id: item.owner.id, company: item.label, website: "https://example.test",
    signal: { kind: "launch", text: "Search", url: item.source, at: new Date(1).toISOString() },
    source: { id: "demo", name: "Demo" }, firstSeen: 1, lastSeen: 1, score: 90, reasons: [], stage: "ready" });
  for (const key of ["email-old", "email-new", "social-post"]) {
    store.claimOutreach(key, "Demo", key === "email-old" ? 1 : 99_000_000, 5);
    store.recordDelivery("outreach-" + key, "simulated");
  }
  const snapshot = kite.snapshot();
  assert.equal(snapshot.prospects[0]?.company, item.label);
  assert.equal(snapshot.clientRun?.ready, 1);
  assert.equal(snapshot.sentToday, 2);
  assert.ok(snapshot.outbox[0]?.canApprove);
  store.update("outbox", item.id, current => ({ ...current, to: "team@example.test" }));
  assert.equal(kite.snapshot().outbox[0]?.canApprove, false);
});

test("all channels and outcomes spend the same rolling outreach budget", t => {
  const { kite, store } = workspace(t);
  const now = 100_000_000;
  store.claim("live-digest-example", "Digest", now);
  for (const [key, status] of [["email-a", "unknown"], ["email-b", "failed"], ["group-c", "confirmed"]] as const) {
    assert.ok(store.claimOutreach(key, "Attempt", now, 4));
    store.recordDelivery("outreach-" + key, status);
  }
  assert.ok(store.claimOutreach("social-d", "Pending", now, 4));
  assert.equal(kite.snapshot().sentToday, 4);
  assert.equal(store.claimOutreach("email-e", "Full", now, 4), false);
  assert.equal(store.sentToday(now + 86_400_000), 0);
  assert.ok(store.claimOutreach("email-e", "Available", now + 86_400_000, 4));
});

test("a pitch needs a waiting state, passing review and postal address", t => {
  const { kite, store } = workspace(t);
  const review = { verdict: "pass", summary: "Checked", findings: [], reviewer: "demo",
    fingerprint: outgoingFingerprint(item, "emulator") } satisfies NonNullable<Outgoing["review"]>;
  const eligible = () => kite.snapshot().outbox[0]?.canApprove;
  store.put("outbox", { ...item, review, state: "approved" });
  assert.equal(eligible(), false);
  store.put("outbox", { ...item, review: { ...review, verdict: "needs_context" } });
  assert.equal(eligible(), false);
  store.put("outbox", { ...item, review });
  assert.ok(eligible());
  const settings = kite.snapshot().settings;
  store.configure({ ...settings, clients: { ...settings.clients, address: "" } });
  assert.equal(eligible(), false);
});

test("a workspace from before outreach keeps its history and gains client tables", t => {
  const dir = mkdtempSync(join(tmpdir(), "kite-version-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "workspace.sqlite");
  const previous = new Store(file);
  previous.claim("live-digest-example", "Digest", 1);
  previous.recordDelivery("live-digest-example", "confirmed");
  previous.close();
  // Recreate the tables present in 29f115c.
  const db = new DatabaseSync(file);
  db.exec(`
    DROP TABLE outreach; DROP TABLE application_resume; DROP TABLE conversations;
    DROP TABLE group_stops;
    DROP TABLE prospects; DROP TABLE outbox; DROP TABLE client_runs; DROP TABLE suppressions;
  `);
  db.close();
  const store = new Store(file);
  t.after(() => store.close());
  assert.equal(store.deliveries()[0]?.status, "confirmed");
  for (const table of ["prospects", "outbox", "client_runs"] as const) assert.deepEqual(store.list(table), []);
  assert.equal(store.suppressed([item.to]), false);
});

test("pause blocks scans, drafting, Gmail drafts, digests and group polls while expiring community results", async t => {
  let now = 1;
  let updates = 0;
  const { kite } = workspace(t, { now: () => now, changed() { updates++; },
    connections: { community: { async read() { return []; } } } });
  assert.deepEqual(await kite.act({ type: "scanCommunities" }), {});
  await kite.act({ type: "pause", paused: true });
  const id = "example";
  for (const command of [{ type: "scan" }, { type: "write", id }, { type: "writeIntro", id },
    { type: "prepareMaterials", id, request: { letter: true, cv: false, brief: "", questions: [] } },
    { type: "mailDraft", id, to: item.to, fingerprint: "a".repeat(64) }, { type: "digest", id }, { type: "pollGroup" }]) {
    assert.match((await kite.act(command)).error ?? "", /paused/, command.type);
  }
  await kite.checkProviders();
  updates = 0;
  now += 3_600_000;
  await kite.tick();
  assert.equal(updates, 1);
  assert.equal(kite.snapshot().discovery.community, undefined);
  assert.equal(kite.snapshot().team.scout.next, undefined);
  assert.deepEqual(kite.snapshot().scans, []);
});

for (const paused of [true, false]) test(`WhatsApp account check respects ${paused ? "pause" : "resume"}`, async t => {
  const account = Promise.withResolvers<string>();
  const { kite } = workspace(t, { demo: false, chat: {
    account: () => account.promise, async read() { return []; }, async reply() { assert.fail(); },
  } });
  await kite.act({ type: "pause", paused: !paused });
  const group = "12345@g.us";
  const pending = kite.act({ type: "watchGroup", group });
  await kite.act({ type: "pause", paused });
  account.resolve("sample");
  const result = await pending;
  assert.equal(kite.snapshot().paused, paused);
  assert.equal(kite.snapshot().outreach.group, paused ? undefined : group);
  assert.equal(Boolean(result.error), paused);
});

test("specialist results belong to their roles even when a company is called Scout", async t => {
  const { kite } = workspace(t);
  const { openingId: id } = await kite.act({ type: "addOpening", company: "Scout", title: "AI Engineer",
    url: item.source, description: "Build an AI assistant with Next.js, TypeScript and React for research teams." });
  assert.ok(id);
  const chat = kite.act({ type: "chat", id, question: "Prepare a CV and cover letter" });
  assert.ok(kite.snapshot().team.recruiter.now);
  assert.deepEqual(await chat, {});
  assert.equal(kite.snapshot().team.recruiter.now, undefined);
  const request = { letter: true, cv: true, brief: "", questions: [] };
  assert.deepEqual(await kite.act({ type: "prepareMaterials", id, request }), {});
  assert.deepEqual(await kite.act({ type: "stage", id, stage: "closed" }), {});
  const { team } = kite.snapshot();
  assert.equal(team.scout.last, undefined);
  assert.ok(team.scout.next);
  for (const role of ["recruiter", "cv", "writer", "reviewer"] as const) assert.ok(team[role].last, role);
});
