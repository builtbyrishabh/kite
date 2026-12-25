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

test("editing revokes approval, unsafe copy fails locally and a clean edit needs a fresh review", async t => {
  const f = setup(t);
  const approval = f.add();
  await f.approve(approval);
  const { id, version, proof } = f.app.snapshot().outbox[0]!;
  const edit = { type: "editOutgoing", id, version, messages: [{ subject: "Hello", body: "Email spam@example.org", after: 0 }] };
  assert.deepEqual(await f.app.act(edit), {});
  const changed = f.app.snapshot().outbox[0]!;
  assert.ok(!changed.approval && !changed.review && changed.version !== version);
  assert.ok((await f.app.act({ type: "reviewOutgoing", id, version: changed.version })).error);
  assert.ok((await f.app.act({ type: "approve", items: [approval] })).error);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  const body = "For Example, " + proof;
  assert.deepEqual(await f.app.act({ ...edit, version: changed.version, messages: [{ body, subject: "Hello", after: 0 }] }), {});
  const latest = f.app.snapshot().outbox[0]!;
  assert.deepEqual(await f.app.act({ type: "reviewOutgoing", id, version: latest.version }), {});
  const reviewed = f.app.snapshot().outbox[0]!;
  assert.ok(reviewed.canApprove);
  await f.approve({ id, fingerprint: reviewed.fingerprint });
  await f.app.tick();
  assert.equal(f.sent.length, 1);
});

test("manual stop wins while an active follow-up is reading the thread", async t => {
  const f = setup(t);
  const item = f.add();
  await f.approve(item);
  await f.app.tick();
  f.advance(4);
  f.mail.readThread = async () => {
    await f.app.act({ type: "stopOutgoing", id: item.id });
    return { status: "none" };
  };
  await f.app.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("approved answers use the original thread and defer to a newer opt-out", async t => {
  const f = setup(t);
  const a = f.add("team@example.test", "reply");
  f.mail.readThread = async () => ({ status: "reply", latest: { at: 1, id: "inbound", from: "dana@example.test", text: "What did you build?" } });
  await f.approve(a);
  await f.app.tick();
  assert.deepEqual(f.sent, ["abcHelp?"]);
  await f.approve(f.add("hello@example.test", "reply"));
  f.mail.readThread = async () => ({ status: "optout" });
  await f.app.tick();
  assert.ok(f.store.suppressed(["example.test"]));
  assert.deepEqual(f.sent, ["abcHelp?"]);
});

test("changes to the approved sequence or the signature block delivery", async t => {
  for (const change of ["body", "address"]) {
    const f = setup(t);
    const { id, fingerprint } = f.add();
    await f.approve({ id, fingerprint });
    const settings = f.app.snapshot().settings;
    if (change === "body") f.store.update("outbox", id, item => ({
      ...item, messages: item.messages.map(m => ({ ...m, body: m.body + "!" })),
    }));
    else assert.deepEqual(await f.app.act({ type: "configure", settings: { ...settings,
      clients: { ...settings.clients, address: "New address" } } }), {});
    await f.app.tick();
    assert.equal(f.sent.length, 0);
    assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
  }
});

test("a full cross-channel budget explains the next slot once and waits for it", async t => {
  const f = setup(t);
  for (let i = 0; i < 5; i++) {
    const key = (i ? "social-" : "group-") + i;
    assert.ok(f.store.claimOutreach(key, "Example", 100 * day - 1000 + i, 5));
    f.store.recordDelivery("outreach-" + key, i ? "failed" : "unknown");
  }
  await f.approve(f.add());
  await f.app.tick();
  await f.app.tick();
  assert.equal(f.sent.length, 0);
  const notices = f.app.snapshot().activity.filter(a => a.title === "Daily outreach limit reached");
  assert.equal(notices.length, 1);
  assert.ok(notices[0]!.detail.includes(new Date(101 * day - 1000).toLocaleString()));
  f.advance(1 - 1000 / day);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
});

test("a second tick cannot start another delivery while the first receipt is pending", async t => {
  const f = setup(t);
  await f.approve(f.add("team@first.test"), f.add("team@second.test"));
  const release = Promise.withResolvers<void>();
  f.mail.sendOutreach = async message => {
    f.sent.push(message.to);
    await release.promise;
    return { id: "sent", threadId: "abc" };
  };
  const first = f.app.tick();
  const second = f.app.tick();
  assert.deepEqual(f.sent, ["team@first.test"]);
  assert.equal(f.app.snapshot().deliveries.length, 1);
  release.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(f.sent, ["team@first.test", "team@second.test"]);
});

test("a lost pitch receipt stops the sequence and permanently claims its recipient", async t => {
  const f = setup(t);
  f.mail.sendOutreach = async message => { f.sent.push(message.to); throw new Error("timeout"); };
  await f.approve(f.add());
  await f.app.tick();
  f.advance(2);
  const alias = f.add("team@example.test");
  assert.ok((await f.app.act({ type: "approve", items: [alias] })).error);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.app.snapshot().deliveries[0]?.status, "unknown");
  assert.equal(f.app.snapshot().outbox[1]?.stopped, "Gmail didn't confirm this one. Check your Sent folder.");
});
