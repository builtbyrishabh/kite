import { Kite } from "../src/core/kite.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands } from "../src/core/commands.ts";
import { initialSettings, readSettings } from "../src/core/model.ts";
import { outgoingFingerprint, type Outgoing } from "../src/core/outbox.ts";
import { Store } from "../src/storage/store.ts";

const item: Outgoing = {
  id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "pitch",
  owner: { type: "prospect", id: "example.test" }, label: "Cloud Loom",
  to: "hello@example.test", source: "https://example.test/contact",
  messages: [
    { subject: "Search", body: "Could I help?\nAlex", after: 0 },
    { subject: "Search demo", body: "Would a demo help?\nAlex", after: 4 },
  ],
  attachments: false, proof: "I built a search assistant.", state: "waiting", sent: [], createdAt: 1,
};

test("approval binds the mailbox, recipient, exact sequence, files, thread and version", () => {
  const original = outgoingFingerprint(item, "account");
  assert.notEqual(outgoingFingerprint(item, "other"), original);
  for (const change of [
    { to: "hi@example.test" }, { attachments: true }, { resumeId: crypto.randomUUID() },
    { thread: "another" }, { version: crypto.randomUUID() }, { messages: item.messages.slice(0, 1) },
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
  const approve = { type: "approve", items: [approval] };
  const brief = { type: "readBrief", provider: "demo", text: "a".repeat(60_000) };
  for (const value of [edit, approve, brief, { type: "prospect", id: "example.test", stage: "won" }]) {
    assert.deepEqual(commands.parse(value), value);
    assert.ok(!commands.safeParse({ ...value, extra: true }).success);
  }
  for (const change of [{ subject: "a\nb" }, { subject: "a".repeat(181) }, { body: "a".repeat(3001) }, { to: item.to }]) {
    assert.ok(!commands.safeParse({ ...edit, messages: [{ ...messages[0], ...change }] }).success);
  }
  for (const value of [{ ...edit, messages: [] }, { ...edit, messages: [...messages, ...messages] },
    { ...approve, items: [] }, { ...approve, items: Array(21).fill(approval) }, { ...brief, text: brief.text + "b" }]) {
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

test("snapshot shows the latest client pass, current approval and confirmed email count", t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const kite = new Kite({ store, demo: true, agents: [demoAgent()], sources: () => [], mail: createComposio(),
    now: () => 100_000_000, changed() {}, notify() {}, async open() {} });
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
  assert.equal(snapshot.sentToday, 1);
  assert.ok(snapshot.outbox[0]?.canApprove);
  store.update("outbox", item.id, current => ({ ...current, to: "team@example.test" }));
  assert.equal(kite.snapshot().outbox[0]?.canApprove, false);
});
