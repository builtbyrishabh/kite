import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Kite } from "../src/core/kite.ts";
import { outgoingFingerprint, safeOutgoingText, selectExample, type Outgoing } from "../src/core/outbox.ts";
import type { MailAdapter, ThreadStatus } from "../src/core/ports.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { Store } from "../src/storage/store.ts";

const day = 86_400_000;
function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let now = 100 * day;
  let status: ThreadStatus | "offline" = "none";
  const sent: string[] = [];
  const mail: MailAdapter = { ...createComposio(),
    async sendOutreach(message) { sent.push(message.to); return { id: "first", threadId: "abc" }; },
    async readThread() {
      if (status === "offline") throw new Error();
      return { status };
    },
    async reply(thread, message) { sent.push(thread + message.body); return { id: "next", threadId: thread }; },
  };
  const app = new Kite({ store, now: () => now, demo: true, agents: [demoAgent()], sources: () => [], mail,
    changed() {}, notify() {}, async open() {} });
  function add(to = "Team+tag@Example.test", kind: Outgoing["kind"] = "pitch") {
    const item: Outgoing = {
      id: crypto.randomUUID(), version: crypto.randomUUID(), kind, to, label: "Example", source: "https://example.test",
      owner: { type: "prospect", id: to.split("@")[1]!.toLowerCase() }, attachments: false,
      messages: [0, 4, 9].slice(0, kind === "reply" ? 1 : 3).map(after => ({ subject: "Hello", body: "Help?", after })),
      thread: kind === "reply" ? "abc" : undefined, proof: app.snapshot().settings.profile.evidence[0]!,
      sent: [], state: "waiting", createdAt: now,
    };
    const fingerprint = outgoingFingerprint(item, "emulator");
    store.put("outbox", { ...item, review: { verdict: "pass", summary: "OK", findings: [], fingerprint, reviewer: "Demo" } });
    return { id: item.id, fingerprint };
  }
  return { app, store, mail, sent, add, advance(days: number) { now += days * day; },
    status(value: typeof status) { status = value; },
    async approve(...items: ReturnType<typeof add>[]) { assert.deepEqual(await app.act({ type: "approve", items }), {}); } };
}

test("one example wins by overlap and ties keep profile order, contact details must match exactly", () => {
  assert.equal(selectExample(["Built search", "Built billing", "Billing app"], "Billing"), "Built billing");
  const proof = "See https://example.test/page and team@example.test";
  assert.ok(safeOutgoingText(proof, proof));
  for (const text of ["example.org", "https://example.test/page2", "a@team.test", "+1 (555) 123-4567", "555.123.4567",
    "example.test/path", "mailto:a@test.org", "https://127.0.0.1", "例子。测试"]) assert.equal(safeOutgoingText(text, proof), false, text);
});

test("a batch is atomic, concurrent ticks claim one first contact per domain", async t => {
  const f = setup(t);
  const a = f.add(), b = f.add("hi@example.test");
  assert.ok((await f.app.act({ type: "approve", items: [a, { ...b, fingerprint: a.fingerprint }] })).error);
  assert.ok(f.app.snapshot().outbox.every(i => i.canApprove));
  await f.approve(a, b);
  await Promise.all([f.app.tick(), f.app.tick()]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.app.snapshot().outbox.filter(i => i.state === "stopped").length, 1);
});

test("unreadable threads defer, acknowledgments allow a threaded follow-up, replies stop the next one", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  f.advance(4);
  f.status("offline");
  await f.app.tick();
  const count = f.app.snapshot().activity.length;
  await f.app.tick();
  assert.equal(f.app.snapshot().activity.length, count);
  assert.equal(f.sent.length, 1);
  f.status("acknowledged");
  await f.app.tick();
  assert.deepEqual(f.sent, ["Team+tag@Example.test", "abcHelp?"]);
  f.status("reply");
  await f.app.tick();
  f.advance(9);
  f.status("none");
  await f.app.tick();
  assert.equal(f.sent.length, 2);
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("opt-out blocks colleagues and bounce blocks aliases", async t => {
  for (const status of ["optout", "bounced"] as const) {
    const f = setup(t);
    await f.approve(f.add());
    await f.app.tick();
    f.status(status);
    await f.app.tick();
    assert.ok(f.store.suppressed(["team@example.test"]));
    assert.equal(f.store.suppressed(["example.test"]), status === "optout");
    const item = f.add(status === "optout" ? "hi@example.test" : "team@example.test", "reply");
    await f.app.act({ type: "approve", items: [item] });
    f.status("none");
    await f.app.tick();
    assert.equal(f.sent.length, 1);
  }
});

test("five claims in a rolling day, including across clock rollback", async t => {
  const f = setup(t);
  await f.approve(...Array.from({ length: 6 }, (_, i) => f.add("team@company" + i + ".test")));
  await f.app.tick();
  assert.equal(f.sent.length, 5);
  f.advance(-1);
  await f.app.tick();
  f.advance(1.99);
  await f.app.tick();
  assert.equal(f.sent.length, 5);
  f.advance(0.01);
  await f.app.tick();
  assert.equal(f.sent.length, 6);
});
