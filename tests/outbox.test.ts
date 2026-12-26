import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Kite } from "../src/core/kite.ts";
import { optOutLine, safeOutgoingText, selectExample } from "../src/core/outgoing-text.ts";
import { Outbox, outgoingFingerprint, type Outgoing } from "../src/core/outbox.ts";
import { recipientKeys } from "../src/core/mail-threads.ts";
import { MailNotSent, type MailAdapter, type MailReceipt, type ThreadStatus } from "../src/core/ports.ts";
import { fingerprint } from "../src/core/review.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { newChoices } from "../src/renderer/queue.ts";
import { Store } from "../src/storage/store.ts";

const day = 86_400_000;
const footer = "\n42 Kite Lane, Example City, IN 000000\n" + optOutLine;
function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let now = 100 * day;
  let status: ThreadStatus | "offline" = "none";
  const sent: string[] = [];
  let watch = () => {};
  const mail: MailAdapter = { ...createComposio(),
    async sendOutreach(message) { sent.push(message.to); return { id: "first", threadId: "abc" }; },
    async readThread() {
      if (status === "offline") throw new Error();
      return { status };
    },
    async reply(thread, message) { sent.push(thread + message.body); return { id: "next", threadId: thread }; },
  };
  const app = new Kite({ store, now: () => now, demo: true, agents: [demoAgent()], sources: () => [], mail,
    changed: () => watch(), notify() {}, async open() {} });
  function add(to = "Team+tag@Example.test", kind: Outgoing["kind"] = "pitch", label = "Example") {
    const item: Outgoing = {
      id: crypto.randomUUID(), version: crypto.randomUUID(), kind, to, label, source: "https://example.test",
      owner: { type: "prospect", id: to.split("@")[1]!.toLowerCase() }, attachments: false,
      messages: [0, 4, 9].slice(0, kind === "reply" ? 1 : 3).map(after => ({ subject: "Hello", body: "Help?" + (kind === "pitch" ? footer : ""), after })),
      originalTo: kind === "reply" ? to : undefined,
      answering: kind === "reply" ? "inbound" : undefined, thread: kind === "reply" ? "abc" : undefined, proof: app.snapshot().settings.profile.evidence[0]!,
      sent: [], state: "waiting", createdAt: now,
    };
    const fingerprint = outgoingFingerprint(item, "emulator");
    store.put("outbox", { ...item, review: { verdict: "pass", summary: "OK", findings: [], fingerprint, reviewer: "Demo" } });
    return { id: item.id, fingerprint };
  }
  return { app, store, mail, sent, add, now: () => now, watch(value: typeof watch) { watch = value; }, advance(days: number) { now += days * day; },
    status(value: typeof status) { status = value; },
    async approve(...items: ReturnType<typeof add>[]) {
      await app.checkProviders();
      assert.deepEqual(await app.act({ type: "approve", sender: app.snapshot().mail.account, items }), {});
    } };
}

test("the address of the mailbox follows the connection and a failed question waits 15 minutes", async t => {
  const f = setup(t);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  let asked = 0;
  let known = false;
  const other: MailAdapter = { ...f.mail, mode: "live", async account() {
    asked++;
    if (!known) throw new Error("Account unavailable.");
    return "other@example.test";
  } };
  await f.app.checkProviders();
  await settle();
  assert.equal(f.app.snapshot().mail.account, "alex@example.test");
  f.app.changeMail(other, "me@example.test", "other");
  assert.equal(f.app.snapshot().mail.account, undefined);
  await settle();
  known = true;
  await f.app.tick();
  await settle();
  assert.equal(asked, 1);
  assert.equal(f.app.snapshot().mail.account, null, "Asked, but not told");
  f.advance(1 / 96);
  await f.app.tick();
  await settle();
  assert.equal(f.app.snapshot().mail.account, "other@example.test");
  await f.app.tick();
  assert.equal(asked, 2);
});

// A live mailbox whose account can change behind the same connection
function live(t: TestContext) {
  const f = setup(t);
  const gmail = { account: "one@example.test" as string | undefined, asked: 0 };
  const mail: MailAdapter = { ...f.mail, mode: "live", async account() {
    gmail.asked++;
    if (!gmail.account) throw new Error("Account unavailable.");
    return gmail.account;
  } };
  const start = (mailboxId = "account") => new Kite({ store: f.store, now: f.now, demo: false, agents: [demoAgent()], sources: () => [], mail,
    mailboxId, recipient: "user@example.test", changed() {}, notify() {}, async open() {} });
  let app = start();
  const item = (id: string) => app.snapshot().outbox.find(row => row.id === id)!;
  return { ...f, mail, gmail, item, get app() { return app; }, minutes(count: number) { f.advance(count / 1440); },
    async restart(mailboxId?: string) { app = start(mailboxId); await app.checkProviders(); },
    // Reviewed for this connection
    add(to: string, label: string, kind?: Outgoing["kind"]) {
      const { id } = f.add(to, kind, label);
      f.store.update("outbox", id, row => ({ ...row, review: { ...row.review!, fingerprint: outgoingFingerprint(row, fingerprint(["account", "user@example.test"])) } }));
      return id;
    },
    approve: (...ids: string[]) => app.act({ type: "approve", sender: app.snapshot().mail.account ?? undefined,
      items: ids.map(id => ({ id, fingerprint: item(id).fingerprint })) }) };
}
const unnamed = "Kite couldn’t check which Gmail address this goes out from. It asks Gmail again every 15 minutes.";
const withdrawn = "You approved this to go out from one@example.test, but Gmail was connected as two@example.test. Check the sender and approve it again.";
const elsewhere = "This conversation is in one@example.test, but Gmail is now connected as two@example.test.";

test("an approval covers one sender, and nothing leaves while Gmail doesn't name it", async t => {
  const f = live(t);
  const running = f.add("hi@running.test", "Running"), waiting = f.add("hi@waiting.test", "Waiting");
  assert.match((await f.approve(running)).error ?? "", /still asking Gmail/, "No approval without a sender on the screen");
  await f.app.checkProviders();
  assert.deepEqual(await f.approve(running), {});
  f.minutes(60);
  await f.app.tick();
  assert.deepEqual(f.sent, ["hi@running.test"]);
  assert.deepEqual(await f.approve(waiting), {});

  // Gmail doesn't answer after a restart.
  f.gmail.account = undefined;
  await f.restart();
  f.minutes(60);
  await f.app.tick();
  assert.deepEqual([f.item(waiting).state, f.item(waiting).problem, f.item(waiting).retryAt], ["approved", unnamed, undefined]);
  const late = f.add("hi@late.test", "Late");
  assert.deepEqual([f.item(late).canApprove, f.item(late).problem], [false, unnamed]);
  f.gmail.asked = 0;
  for (let i = 0; i < 14; i++) { f.minutes(1); await f.app.tick(); }
  assert.deepEqual([f.gmail.asked, f.sent.length], [0, 1]);

  // The same connection now belongs to somebody else.
  f.gmail.account = "two@example.test";
  f.minutes(1);
  await f.app.tick();
  assert.deepEqual([f.item(waiting).state, f.item(waiting).problem, f.item(waiting).canApprove], ["waiting", withdrawn, true]);
  assert.equal(f.app.snapshot().activity.find(row => row.title === "Approval withdrawn")?.detail, "Waiting · " + withdrawn);
  assert.equal(f.item(running).problem, elsewhere);
  let reads = 0;
  f.mail.readThread = async () => { reads++; return { status: "none" }; };
  f.advance(4);
  await f.app.tick();
  assert.deepEqual([f.item(running).state, f.item(running).canApprove, reads, f.sent.length], ["waiting", false, 0, 1]);
  assert.deepEqual(await f.approve(waiting), {});
  f.minutes(60);
  await f.app.tick();
  assert.deepEqual(f.sent, ["hi@running.test", "hi@waiting.test"]);

  // Back in the first mailbox, its conversation can go on, although nothing is due.
  f.gmail.account = "one@example.test";
  f.minutes(14);
  await f.app.tick();
  assert.equal(f.item(running).problem, elsewhere);
  f.minutes(1);
  await f.app.tick();
  assert.equal(f.app.snapshot().mail.account, "one@example.test");
  assert.deepEqual(await f.approve(running), {});
  f.minutes(60);
  await f.app.tick();
  assert.equal(f.sent.length, 3);
});

test("Gmail names the sender right before each send, however shortly it changed", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const change = () => { f.gmail.account = "two@example.test"; };
  const { sendOutreach } = f.mail;

  // Eleven minutes after the approval, and while the first of two leaves
  const single = f.add("hi@single.test", "Single");
  assert.deepEqual(await f.approve(single), {});
  change();
  f.minutes(11);
  await f.app.tick();
  assert.deepEqual([f.sent, f.item(single).state, f.item(single).problem, f.app.snapshot().mail.account], [[], "waiting", withdrawn, "two@example.test"]);
  await f.app.act({ type: "stopOutgoing", id: single });

  f.gmail.account = "one@example.test";
  await f.app.checkProviders();
  const first = f.add("hi@first.test", "First"), second = f.add("hi@second.test", "Second");
  assert.deepEqual(await f.approve(first, second), {});
  f.mail.sendOutreach = async message => { change(); return sendOutreach(message); };
  f.minutes(11);
  await f.app.tick();
  assert.deepEqual([f.sent, f.item(second).state, f.item(second).problem], [["hi@first.test"], "waiting", withdrawn]);

  // While Kite reads the conversation before a follow-up, and when the other mailbox doesn't have it
  for (const status of ["none", "offline"] as const) {
    f.gmail.account = "one@example.test";
    await f.app.checkProviders();
    if (status === "offline") assert.deepEqual(await f.approve(first), {});
    f.mail.readThread = async () => {
      change();
      if (status === "offline") throw new Error();
      return { status };
    };
    f.advance(4);
    await f.app.tick();
    assert.deepEqual([f.sent.length, f.item(first).state, f.store.get("outbox", first)?.problem], [1, "waiting", withdrawn], status);
  }
});

test("an email approved for another sender asks for a new approval at once, not when its turn comes", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const [first, second, third] = ["First", "Second", "Third"].map(label => f.add(`hi@${label.toLowerCase()}.test`, label));
  assert.deepEqual(await f.approve(first!, second!, third!), {});
  f.minutes(11);
  f.mail.sendOutreach = async message => { f.sent.push(message.to); throw new Error("socket hang up"); };
  await f.app.tick();
  const paused = "Kite waits an hour after an unconfirmed delivery.";
  assert.equal(f.item(second!).problem, paused);
  f.gmail.account = "two@example.test";
  await f.app.checkProviders();
  f.gmail.account = "one@example.test"; // Back by the time the claim asks
  f.minutes(1);
  await f.app.tick();
  assert.deepEqual([f.item(second!).problem, f.sent], [paused, ["hi@first.test"]]);
  f.gmail.account = "two@example.test";
  await f.app.checkProviders();
  f.minutes(1);
  await f.app.tick();
  assert.deepEqual([second, third].map(id => f.item(id!).problem), [withdrawn, withdrawn]);

  // The same with a full daily limit
  for (let i = 0; i < 4; i++) f.store.claimOutreach("group-" + i, "Group", f.now(), 5);
  assert.deepEqual(await f.approve(second!, third!), {});
  f.minutes(61);
  await f.app.tick();
  assert.equal(f.item(second!).problem, "Held back by the daily outreach limit.");
  f.gmail.account = "one@example.test";
  await f.app.checkProviders();
  f.minutes(1);
  await f.app.tick();
  assert.deepEqual([f.item(second!).state, f.item(third!).state, f.sent], ["waiting", "waiting", ["hi@first.test"]]);
});

test("a click covers the address on the screen", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const id = f.add("hi@example.test", "Example"), items = [{ id, fingerprint: f.item(id).fingerprint }];
  f.gmail.account = "two@example.test";
  await f.app.checkProviders();
  assert.equal(f.item(id).fingerprint, items[0]!.fingerprint, "The tick stays.");
  for (const sender of ["one@example.test", undefined]) {
    assert.deepEqual(await f.app.act({ type: "approve", sender, items }), { error: "Check the latest message and mailbox before approving." });
  }
  assert.equal(f.item(id).state, "waiting");
  assert.deepEqual(await f.approve(id), {});
  assert.equal(f.item(id).sender, "two@example.test");
});

test("a blocked answer asks every 15 minutes whether its account is back", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const id = f.add("hi@example.test", "Example", "reply");
  f.mail.readThread = async () => ({ status: "reply", latest: { id: "inbound", at: 0, from: "hi@example.test", text: "Hi" } });
  assert.deepEqual(await f.approve(id), {});
  f.gmail.account = "two@example.test";
  f.minutes(11);
  await f.app.tick();
  assert.deepEqual([f.item(id).state, f.item(id).problem, f.item(id).canApprove], ["waiting", elsewhere, false]);
  f.gmail.account = "one@example.test";
  f.gmail.asked = 0;
  for (let i = 0; i < 14; i++) { f.minutes(1); await f.app.tick(); }
  assert.deepEqual([f.gmail.asked, f.item(id).problem], [0, elsewhere]);
  f.minutes(1);
  await f.app.tick();
  assert.deepEqual([f.gmail.asked, f.app.snapshot().mail.account, f.item(id).problem, f.item(id).canApprove], [1, "one@example.test", withdrawn, true]);
  for (let i = 0; i < 30; i++) { f.minutes(1); await f.app.tick(); }
  assert.equal(f.gmail.asked, 1, "Kite only asks while something depends on it.");
  assert.deepEqual(await f.approve(id), {});
  f.minutes(11);
  await f.app.tick();
  assert.deepEqual([f.item(id).state, f.item(id).sent.length], ["done", 1]);
});

test("only the messages that haven't left can change, and one of them has to stay", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const id = f.add("hi@example.test", "Example");
  assert.deepEqual(await f.approve(id), {});
  f.minutes(11);
  await f.app.tick();
  f.gmail.account = "two@example.test";
  f.advance(4);
  await f.app.tick();
  assert.deepEqual([f.item(id).state, f.item(id).sent.length], ["waiting", 1]);
  f.gmail.account = "one@example.test";
  await f.app.checkProviders();

  // What is sent can hold an earlier postal address. That is no reason to stop the rest.
  f.store.update("outbox", id, row => ({ ...row, messages: row.messages.map((message, i) => i ? message : { ...message, body: "Hello" }) }));
  const { version, messages: [first, second, third] } = f.item(id);
  const edit = (...messages: unknown[]) => f.app.act({ type: "editOutgoing", id, version, messages });
  assert.deepEqual(await edit({ ...first!, body: "Hi" + footer }, second), { error: "What is already sent can’t change." });
  assert.deepEqual(await edit({ ...first!, subject: "Hi" }, second), { error: "What is already sent can’t change." });
  assert.deepEqual(await edit(first), { error: "Keep one message to send, or skip this email." });
  assert.equal(f.item(id).version, version);

  // Nine days after the first email instead of four. The approval doesn't make it leave sooner.
  assert.deepEqual(await edit(first, third), {});
  assert.equal(f.item(id).problem, "Check it again before you approve it.");
  f.store.update("outbox", id, row => ({ ...row, review: { ...row.review, verdict: "revise", summary: "", findings: [], reviewer: "Demo",
    fingerprint: outgoingFingerprint(row, fingerprint(["account", "user@example.test"])) } }));
  assert.equal(f.item(id).problem, "The text needs an edit before you can approve it.");
  f.store.update("outbox", id, row => ({ ...row, review: { ...row.review!, verdict: "pass" } }));
  assert.deepEqual(await f.approve(id), {});
  assert.equal(f.item(id).approval?.sendAt, f.item(id).sent[0]!.at + 9 * day);
  f.advance(4.9);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
  f.advance(.1);
  await f.app.tick();
  assert.deepEqual([f.sent.length, f.item(id).state], [2, "done"]);
});

test("an answer in a finished conversation is found after the account was away, and no unnamed mailbox is read", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const id = f.add("hi@example.test", "Example");
  f.store.update("outbox", id, row => ({ ...row, messages: row.messages.slice(0, 1) }));
  f.store.update("outbox", id, row => ({ ...row, review: { ...row.review!, fingerprint: outgoingFingerprint(row, fingerprint(["account", "user@example.test"])) } }));
  assert.deepEqual(await f.approve(id), {});
  f.minutes(11);
  await f.app.tick();
  assert.equal(f.item(id).state, "done");
  let reads = 0;
  f.mail.readThread = async () => { reads++; return { status: "reply", latest: { id: "inbound", at: f.now(), from: "hi@example.test", text: "Yes" } }; };
  for (const account of ["two@example.test", undefined]) {
    f.gmail.account = account;
    await f.app.checkProviders();
    f.minutes(120);
    await f.app.tick();
    assert.deepEqual([reads, f.item(id).state], [0, "done"], account);
  }
  f.gmail.account = "two@example.test";
  await f.app.checkProviders();
  f.gmail.account = "one@example.test";
  f.minutes(15);
  await f.app.tick();
  assert.deepEqual([reads, f.item(id).state], [1, "stopped"]);
  assert.match(f.item(id).stopped ?? "", /They replied/);

  // It goes away again between two reads.
  f.gmail.account = "one@example.test";
  await f.app.checkProviders();
  const other = f.store.get("outbox", id)!;
  f.store.put("outbox", { ...other, id: crypto.randomUUID() });
  f.minutes(240);
  reads = 0;
  f.mail.readThread = async () => {
    reads++;
    f.gmail.account = "two@example.test";
    await f.app.checkProviders();
    return { status: "none" };
  };
  await f.app.tick();
  assert.equal(reads, 1);

  // Nobody asks for a conversation that is over.
  f.gmail.account = "two@example.test";
  await f.app.checkProviders();
  f.advance(31);
  f.gmail.asked = 0;
  await f.app.tick();
  assert.equal(f.gmail.asked, 0);
});

test("what the user took back stays unticked after a restart, also once it is edited and checked", async t => {
  const f = setup(t);
  const one = f.add("hi@one.test"), two = f.add("hi@two.test"), answer = f.add("hi@four.test", "reply");
  const files: Outgoing = { ...f.store.get("outbox", f.add("hi@three.test", "application").id)!, attachments: true, resumeId: "resume" };
  files.messages.length = 1;
  const application = { id: files.id, fingerprint: outgoingFingerprint(files, "emulator") };
  f.store.put("outbox", { ...files, review: { ...files.review!, fingerprint: application.fingerprint } });
  const all = [one, two, application, answer];
  const item = ({ id }: { id: string }) => f.app.snapshot().outbox.find(row => row.id === id)!;
  // The window starts without any choices.
  const ticked = () => newChoices(f.app.snapshot().outbox, new Map(), true).filter(([, choice]) => choice.ticked).map(([id]) => id).sort();
  assert.deepEqual(ticked(), [one.id, two.id, application.id].sort());
  await f.approve(...all);
  for (const { id } of all) assert.deepEqual(await f.app.act({ type: "undo", id }), {});
  const back = "You took this email back. Tick it on Today to send it.";
  assert.deepEqual(all.map(row => item(row).problem), [back, back, back, "You took this answer back. Tick it on Today to send it."]);
  assert.ok(all.every(row => item(row).canApprove));
  assert.deepEqual(ticked(), []);

  f.store.put("prospects", { id: "one.test", company: "Example", website: "https://one.test", source: { id: "demo", name: "Launches" }, reasons: [], score: 1,
    signal: { kind: "launch", text: "Launched", url: "https://one.test", at: "" }, firstSeen: 1, lastSeen: 1, stage: "ready", outgoing: one.id });
  const { version, messages, proof } = item(one);
  assert.deepEqual(await f.app.act({ type: "editOutgoing", id: one.id, version, messages: messages.map(row => ({ ...row, body: "Hello,\n" + proof + footer })) }), {});
  assert.equal(item(one).problem, "Check it again before you approve it.");
  assert.deepEqual(await f.app.act({ type: "reviewOutgoing", id: one.id, version: item(one).version }), {});
  assert.deepEqual([item(one).canApprove, item(one).problem, ticked()], [true, back, []]);
  await f.approve({ id: one.id, fingerprint: item(one).fingerprint }, two);
  assert.deepEqual([item(one), item(two)].map(row => [row.state, f.store.get("outbox", row.id)?.problem]), [["approved", undefined], ["approved", undefined]]);
});

test("a late answer about the account never replaces a newer one", async t => {
  const f = live(t);
  const late = Promise.withResolvers<string>();
  const { account } = f.mail;
  f.mail.account = () => late.promise;
  const asking = f.app.checkProviders();
  f.mail.account = account;
  f.gmail.account = "two@example.test";
  await f.app.checkProviders();
  late.resolve("one@example.test");
  await asking;
  assert.equal(f.app.snapshot().mail.account, "two@example.test");
});

test("an approval doesn't cover another connection, even with the same address", async t => {
  const f = live(t);
  await f.app.checkProviders();
  const id = f.add("hi@example.test", "Example");
  assert.deepEqual(await f.approve(id), {});
  await f.restart("other");
  f.minutes(11);
  await f.app.tick();
  assert.deepEqual([f.sent, f.item(id).state, f.item(id).invalidated], [[], "stopped", "Your mailbox changed."]);
});

for (const when of ["check", "start"]) test(`a receipt that can't be stored stops the email on the next ${when} and keeps its claim`, async t => {
  const f = live(t);
  await f.app.checkProviders();
  const id = f.add("hi@first.test", "First"), next = f.add("hi@next.test", "Next");
  assert.deepEqual(await f.approve(id, next), {});
  f.minutes(11);
  const full = t.mock.method(f.store, "recordDelivery", () => { throw new Error("disk is full"); });
  await assert.rejects(f.app.tick(), /disk is full/);
  assert.ok(f.item(id).pending);
  full.mock.restore();
  f.minutes(1);
  await (when === "start" ? f.restart() : f.app.tick());
  const { state, pending, stopped, unconfirmedAt } = f.item(id);
  assert.deepEqual([state, pending, stopped, unconfirmedAt], ["stopped", undefined, "Gmail didn't confirm this one. Check your Sent folder.", f.now()]);
  assert.deepEqual(f.app.snapshot().deliveries.map(row => row.status), ["unknown"]);
  assert.equal(f.item(next).problem, "Kite waits an hour after an unconfirmed delivery.");
  const again = f.add("hi@first.test", "First");
  assert.equal(f.item(again).canApprove, false);
  assert.deepEqual(f.sent, ["hi@first.test"]);
  f.minutes(60);
  await f.app.tick();
  assert.deepEqual(f.sent, ["hi@first.test", "hi@next.test"]);
});

test("an approval from a version that didn't record the sender asks for a new one", async t => {
  const f = setup(t);
  const first = f.add(), running = f.add("hi@running.test", "pitch", "Running");
  await f.approve(first, running);
  const { sender, ...old } = f.store.get("outbox", first.id)!;
  assert.equal(sender, "alex@example.test");
  f.store.put("outbox", old);
  const active: Outgoing = { ...f.store.get("outbox", running.id)!, sender: undefined, state: "active", thread: "abc", sent: [{ at: f.now(), id: "a" }] };
  f.store.put("outbox", { ...active, review: { ...active.review!, fingerprint: outgoingFingerprint(active, "emulator") } });
  await f.app.tick();
  const item = (id: string) => f.app.snapshot().outbox.find(row => row.id === id)!;
  const reason = "Kite now ties each approval to the address it goes out from. Check the sender and approve this again.";
  assert.deepEqual([item(first.id).state, item(first.id).problem, item(first.id).canApprove], ["waiting", reason, true]);
  assert.equal(item(running.id).state, "active", "A follow-up asks once it is due.");
  f.advance(4);
  await f.app.tick();
  assert.deepEqual([item(running.id).state, item(running.id).problem], ["waiting", reason]);
  assert.deepEqual(f.sent, []);
});

test("one example wins by overlap and ties keep profile order, contact details must match exactly", () => {
  assert.equal(selectExample(["Built search", "Built billing", "Billing app"], "Billing"), "Built billing");
  const proof = "See https://example.test/page and team@example.test";
  assert.ok(safeOutgoingText(proof, proof));
  for (const text of ["example.org", "https://example.test/page2", "a@team.test", "+1 (555) 123-4567", "555.123.4567",
    "example.test/path", "mailto:a@test.org", "https://127.0.0.1", "例子。com"]) assert.equal(safeOutgoingText(text, proof), false, text);
});

test("a batch is atomic, concurrent ticks claim one first contact per domain", async t => {
  const f = setup(t);
  const a = f.add(), b = f.add("hi@example.test");
  await f.app.checkProviders();
  assert.ok((await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [a, { ...b, fingerprint: a.fingerprint }] })).error);
  assert.ok(f.app.snapshot().outbox.every(i => i.canApprove));
  await f.approve(a, b);
  await Promise.all([f.app.tick(), f.app.tick()]);
  assert.equal(f.sent.length, 1);
  assert.equal(f.app.snapshot().outbox.filter(i => i.state === "stopped").length, 1);
});

test("unreadable threads defer, only silence allows a threaded follow-up, replies stop the next one", async t => {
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
  f.status("none");
  f.advance(1 / 24);
  await f.app.tick();
  assert.deepEqual(f.sent, ["Team+tag@Example.test", "abcHelp?" + footer]);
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
    await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [item] });
    f.status("none");
    await f.app.tick();
    assert.equal(f.sent.length, 1);
  }
});

// Reads the conversation through the live Gmail adapter, with an answer that never left this machine.
function gmail(t: TestContext, f: ReturnType<typeof setup>, answer: () => Response) {
  t.mock.method(globalThis, "fetch", async () => answer());
  const { readThread } = createComposio({ apiKey: "test-key", userId: "user", connectedAccountId: "ca_test", digestRecipient: "owner@example.test" });
  f.mail.readThread = readThread;
}

function inbound(messageId: string, messageText: string, sender = "team@example.test") {
  return { messageId, messageText, sender, labelIds: ["INBOX"], subject: "Re: Hello", messageTimestamp: "2026-04-01T10:00:00Z" };
}

test("an opt-out above a full signature blocks the address and the company for good", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  gmail(t, f, () => Response.json({ successful: true, data: { messages: [inbound("ab",
    "Please do not contact me anymore.\n\nMarta Quill\nOperations Lead\nNorth Harbour Ltd\n+1 555 0142", "marta@harbour.test")] } }));
  f.advance(4);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
  assert.match(f.app.snapshot().outbox[0]?.stopped ?? "", /not to be contacted/);
  for (const key of ["team@example.test", "example.test", "marta@harbour.test", "harbour.test"]) assert.ok(f.store.suppressed([key]), key);
});

test("whoever opts out is blocked next to another message, a failed delivery or an oversized page", async t => {
  const marta = inbound("ab", "Unsubscribe", "marta@harbour.test");
  const dana = inbound("bc", "Can we talk?", "dana@other.test");
  const bounce = { ...inbound("cd", "Failed", "postmaster@example.test"), subject: "Undeliverable" };
  const large = () => Response.json({ successful: true, data: { messages: [] }, padding: "x".repeat(8 * 1024 * 1024) });
  for (const [messages, next] of [[[marta, dana]], [[bounce, marta]], [[marta], large]] as const) {
    const f = setup(t);
    await f.approve(f.add());
    await f.app.tick();
    let calls = 0;
    gmail(t, f, () => calls++ && next ? next() : Response.json({ successful: true, data: { messages, nextPageToken: next && "more" } }));
    f.advance(4);
    await f.app.tick();
    assert.match(f.app.snapshot().outbox[0]?.stopped ?? "", /not to be contacted/);
    for (const key of ["team@example.test", "example.test", "marta@harbour.test", "harbour.test"]) assert.ok(f.store.suppressed([key]), key);
    assert.ok(!f.store.suppressed(["dana@other.test", "other.test"]), "Dana only answered.");
    t.mock.restoreAll();
  }
});

test("a conversation over the size limit ends its own follow-ups at once and holds nothing else up", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  gmail(t, f, () => Response.json({ successful: true, data: { messages: [] }, padding: "x".repeat(8 * 1024 * 1024) }));
  await f.approve(f.add("team@other.test"));
  f.advance(4);
  await f.app.tick();
  assert.deepEqual(f.sent, ["Team+tag@Example.test", "team@other.test"]);
  const item = f.app.snapshot().outbox.find(({ to }) => to === "Team+tag@Example.test");
  assert.deepEqual([item?.state, item?.stopped, item?.retryAt],
    ["stopped", "Something arrived that doesn't look like a person's answer, so Kite stopped the follow-ups. Check it in Gmail, including Spam.", undefined]);
  f.advance(9);
  await f.app.tick();
  assert.ok(!f.sent.some(body => body.startsWith("abcHelp?")));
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
  const { id, version, proof, owner } = f.app.snapshot().outbox[0]!;
  // A new review needs the evidence about the company.
  f.store.put("prospects", {
    id: owner.id, company: "Example", website: "https://example.test", source: { id: "news", name: "News" }, stage: "ready", outgoing: id,
    signal: { kind: "launch", text: "Example launches", url: "https://news.example.test", at: "2027-01-10T00:00:00Z" },
    firstSeen: 0, lastSeen: 0, score: 50, reasons: [],
  });
  const edit = { type: "editOutgoing", id, version, messages: [{ subject: "Hello", body: "Email spam@example.org", after: 0 }] };
  assert.deepEqual(await f.app.act(edit), {});
  const changed = f.app.snapshot().outbox[0]!;
  assert.ok(!changed.approval && !changed.review && changed.version !== version);
  assert.ok((await f.app.act({ type: "reviewOutgoing", id, version: changed.version })).error);
  assert.ok((await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [approval] })).error);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  const body = "For Example, " + proof + footer;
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
  f.mail.readThread = async () => ({ status: "reply", latest: { at: 1, id: "inbound", from: "team@example.test", text: "What did you build?" } });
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
  assert.equal(f.app.snapshot().outbox[0]?.retryAt, 101 * day - 1000);
  assert.match(f.app.snapshot().outbox[0]?.problem ?? "", /daily outreach limit/);
  assert.ok(notices[0]!.detail.includes(new Date(101 * day - 1000).toLocaleString("en-US",
    { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })));
  f.advance(1 - 1000 / day);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
});

test("a second tick cannot start another delivery while the first receipt is pending", async t => {
  const f = setup(t);
  await f.approve(f.add("team@first.test"), f.add("team@second.test"));
  const leaving = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.mail.sendOutreach = async message => {
    f.sent.push(message.to);
    leaving.resolve();
    await release.promise;
    return { id: "sent", threadId: "abc" };
  };
  const first = f.app.tick();
  const second = f.app.tick();
  await leaving.promise;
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
  assert.ok((await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [alias] })).error);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.app.snapshot().deliveries[0]?.status, "unknown");
  assert.equal(f.app.snapshot().outbox[1]?.stopped, "Gmail didn't confirm this one. Check your Sent folder.");
});

test("ordinary technology, numbers and dates pass, disguised contact details fail", () => {
  for (const value of ["Node.js", "Socket.IO", "3.5 years", "99.9%", "$1.5M", "2019-2023", "2024-06-01",
    "12.06.2024", "v2.1.0", "Python 3.12", "works.Then"]) assert.ok(safeOutgoingText(value), value);
  for (const value of ["**evil**.com", "evil .com", "@evil on Telegram", "555/123/4567", "127.0.0.1"]) {
    assert.equal(safeOutgoingText(value), false, value);
  }
  assert.ok(safeOutgoingText("We use Example.io", "Example.io"));
  assert.equal(selectExample(["We worked with the best team of people", "Built billing with Stripe"],
    "We need the best people to work with our team on billing with Stripe"), "Built billing with Stripe");
});

test("a subject link names the exact problem and each edited pitch needs its postal address and opt-out", async t => {
  const f = setup(t);
  const { id } = f.add();
  for (const [subject, body, problem] of [
    ["See **evil**.com", "Hi" + footer, /\*\*evil\*\*\.com/],
    ["Hello", optOutLine, /postal address/],
    ["Hello", f.app.snapshot().settings.clients.address, /opt-out/],
  ] as const) {
    const { version, messages } = f.app.snapshot().outbox[0]!;
    assert.deepEqual(await f.app.act({ type: "editOutgoing", id, version, messages: [messages[0], { subject, body, after: 1 }] }), {});
    const current = f.app.snapshot().outbox[0]!;
    assert.match(current.problem ?? "", problem);
    assert.ok((await f.app.act({ type: "reviewOutgoing", id, version: current.version })).error);
  }
});

test("approval requires canApprove even with an exact fingerprint", async t => {
  const f = setup(t);
  const item = f.add();
  f.store.suppress("example.test", "optout", 1);
  await f.app.checkProviders();
  assert.ok(!f.app.snapshot().outbox[0]?.canApprove);
  assert.ok((await f.app.act({ type: "approve", sender: f.app.snapshot().mail.account, items: [item] })).error);
  assert.equal(f.app.snapshot().outbox[0]?.state, "waiting");
});

test("an offline batch burns nothing, defers the first item and leaves the rest untouched", async t => {
  const f = setup(t);
  await f.approve(f.add(), f.add("user@another.test"));
  const send = f.mail.sendOutreach;
  let calls = 0;
  f.mail.sendOutreach = async () => { calls++; throw new MailNotSent("Offline", 900_000); };
  await f.app.tick();
  assert.equal(calls, 1);
  assert.equal(f.app.snapshot().sentToday, 0);
  assert.equal(f.store.suppressed(["first:example.test"]), false);
  assert.ok(f.app.snapshot().outbox.every(item => item.state === "approved" && !item.pending));
  f.mail.sendOutreach = send;
  f.advance(14 / 1440);
  await f.app.tick();
  assert.deepEqual(f.sent, ["user@another.test"]);
  f.advance(1 / 1440);
  await f.app.tick();
  assert.equal(f.sent.length, 2);
});

test("a lost receipt ends the entire pass and records one unconfirmed delivery", async t => {
  const f = setup(t);
  await f.approve(f.add(), f.add("user@another.test"));
  f.mail.sendOutreach = async () => { throw new Error("timeout"); };
  await f.app.tick();
  assert.equal(f.app.snapshot().deliveries.length, 1);
  assert.equal(f.app.snapshot().activity.filter(row => row.title === "Delivery unconfirmed").length, 1);
});

test("a real workspace without Gmail cannot approve or send through the simulator", async t => {
  const f = setup(t);
  await f.approve(f.add());
  const waiting = f.add("person@other.test");
  const app = new Kite({ store: f.store, demo: false, agents: [demoAgent()], now: () => 100 * day,
    mail: f.mail, sources: () => [], notify() {}, changed() {}, async open() {} });
  assert.ok(app.snapshot().outbox.every(item => item.problem?.includes("Gmail")));
  assert.ok((await app.act({ type: "approve", sender: app.snapshot().mail.account, items: [waiting] })).error);
  await app.tick();
  assert.deepEqual(f.sent, []);
});

test("one hundred past pitches have spaced reads, at most ten per pass and none past 30 days", async t => {
  const f = setup(t);
  const base = f.store.get("outbox", f.add().id)!;
  let reads = 0;
  f.mail.readThread = async () => { reads++; return { status: "none" }; };
  for (let i = 0; i < 100; i++) f.store.put("outbox", { ...base, id: String(i), thread: "t" + i,
    state: i % 2 ? "done" : "stopped", sent: [{ id: "sent", at: 76 * day }] });
  for (let i = 0; i < 48; i++) {
    const before = reads;
    await f.app.tick();
    assert.ok(reads - before <= 10);
    f.advance(1 / 48);
  }
  assert.equal(reads, 100);
  f.advance(6);
  await f.app.tick();
  assert.equal(reads, 100);
});

test("a stopped thread still records opt-outs for both participants without blocking public mailboxes", async t => {
  const f = setup(t);
  const item = f.add("Team+Sales@Example.test");
  await f.approve(item);
  await f.app.tick();
  await f.app.act({ type: "stopOutgoing", id: item.id });
  f.mail.readThread = async () => ({ status: "optout", optouts: ["user+tag@gmail.com"] });
  await f.app.tick();
  for (const key of ["team@example.test", "example.test", "user@gmail.com"]) assert.ok(f.store.suppressed([key]), key);
  assert.ok(!f.store.suppressed(["gmail.com", ""]));
  await f.approve(f.add("other@gmail.com"), f.add("more@gmail.com"));
  await f.app.tick();
  assert.equal(f.sent.length, 3);
});

test("a mailbox change and return, clients off and on, or a changed profile stop approvals permanently", async t => {
  for (const change of ["mailbox", "clients", "profile"]) {
    const f = setup(t);
    await f.approve(f.add());
    const settings = f.app.snapshot().settings;
    if (change === "mailbox") {
      f.app.changeMail({ ...f.mail, mode: "live" }, "me@example.test", "other");
      f.app.changeMail(f.mail);
    } else {
      const changed = change === "clients" ? { ...settings, clients: { ...settings.clients, enabled: false } }
        : { ...settings, profile: { ...settings.profile, headline: "Updated headline" } };
      assert.deepEqual(await f.app.act({ type: "configure", settings: changed }), {});
      assert.equal(f.app.snapshot().outbox[0]?.state, "stopped", change);
      assert.deepEqual(await f.app.act({ type: "configure", settings }), {});
    }
    await f.app.tick();
    assert.deepEqual(f.sent, [], change);
  }
});

test("stop and edit lose after claim, a changed signature lets the receipt finish but stops follow-ups", async t => {
  const f = setup(t);
  const item = f.add();
  await f.approve(item);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  f.mail.sendOutreach = async () => { started.resolve(); await finish.promise; return { id: "sent", threadId: "t" }; };
  const pass = f.app.tick();
  await started.promise;
  const { version, messages, id } = f.app.snapshot().outbox[0]!;
  assert.ok((await f.app.act({ type: "stopOutgoing", id })).error);
  assert.ok((await f.app.act({ type: "editOutgoing", id, version, messages })).error);
  const settings = f.app.snapshot().settings;
  await f.app.act({ type: "configure", settings: { ...settings, profile: { ...settings.profile, name: "Someone else" } } });
  finish.resolve();
  await pass;
  const current = f.app.snapshot().outbox[0]!;
  assert.equal(current.sent.length, 1);
  assert.equal(current.state, "stopped");
  f.advance(4);
  await f.app.tick();
  assert.deepEqual(f.sent, []);
});

test("a missing Gmail thread stops further messages", async t => {
  const f = setup(t);
  f.mail.sendOutreach = async () => ({ id: "sent" });
  await f.approve(f.add());
  await f.app.tick();
  assert.match(f.app.snapshot().outbox[0]?.stopped ?? "", /thread/);
});

test("pausing blocks reads and claims, even when resumed during a read", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  f.advance(4);
  await f.app.act({ type: "pause", paused: true });
  let reads = 0;
  f.mail.readThread = async () => {
    reads++;
    await f.app.act({ type: "pause", paused: true });
    await f.app.act({ type: "pause", paused: false });
    return { status: "optout" };
  };
  await f.app.tick();
  assert.equal(reads, 0);
  await f.app.act({ type: "pause", paused: false });
  await f.app.tick();
  assert.equal(reads, 1);
  assert.equal(f.sent.length, 1);
  assert.equal(f.app.snapshot().outbox[0]?.state, "active");
});

test("a due follow-up gets the last slot before first contacts and the pass logs one limit notice", async t => {
  const f = setup(t);
  const a = f.add("a@first.test"), b = f.add("b@second.test");
  await f.approve(f.add());
  await f.app.tick();
  f.advance(4);
  for (let i = 0; i < 4; i++) f.store.claimOutreach("group-" + i, "Group", 104 * day, 5);
  await f.approve(a, b);
  await f.app.tick();
  assert.equal(f.sent[1], "abcHelp?" + footer);
  assert.equal(f.app.snapshot().activity.filter(a => a.title === "Daily outreach limit reached").length, 1);
});

test("cancel between the thread read and claim prevents dispatch and the rest of the pass", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  f.advance(4);
  const second = f.add("team@other.test", "reply");
  await f.approve(second);
  let reads = 0;
  f.mail.readThread = async () => {
    reads++;
    queueMicrotask(() => queueMicrotask(() => f.app.cancel()));
    return { status: "none" };
  };
  await f.app.tick();
  assert.equal(reads, 1);
  assert.equal(f.sent.length, 1);
});

test("a changed approval warning with no recipient block requires a fresh decision", async t => {
  const f = setup(t);
  await f.approve(f.add());
  f.store.claimOutreach("email-other", "Example", 1, 5);
  f.store.recordDelivery("outreach-email-other", "confirmed");
  await f.app.tick();
  const item = f.app.snapshot().outbox[0]!;
  assert.equal(item.state, "waiting");
  assert.ok(item.canApprove && item.warning);
  assert.equal(f.app.snapshot().activity.filter(a => a.title === "Approval withdrawn").length, 1);
});

test("an answer ignores history warnings but a newer inbound id at the same time stops it", async t => {
  const f = setup(t);
  f.store.claimOutreach("email-other", "Example", 1, 5);
  f.store.recordDelivery("outreach-email-other", "confirmed");
  await f.approve(f.add("team@example.test", "reply"));
  assert.equal(f.app.snapshot().outbox[0]?.warning, undefined);
  f.mail.readThread = async () => ({ status: "reply", latest: { id: "new", from: "team@example.test", at: 1, text: "Update" } });
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("an approved answer stays here if Gmail shows two messages from them at the same time", async t => {
  const f = setup(t);
  await f.approve(f.add("team@example.test", "reply"));
  gmail(t, f, () => Response.json({ successful: true, data: { messages: [
    inbound("inbound", "Can we talk?"), inbound("ab", "We have already hired someone."),
  ] } }));
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("a public mailbox is trusted only when the reply comes from the same address", t => {
  const f = setup(t);
  const { id } = f.add("person@gmail.com", "reply");
  f.store.update("outbox", id, item => ({ ...item, originalTo: "Person@gmail.com" }));
  assert.equal(f.app.snapshot().outbox[0]?.warning, undefined);
  f.store.update("outbox", id, item => ({ ...item, originalTo: "other@gmail.com" }));
  assert.match(f.app.snapshot().outbox[0]?.warning ?? "", /person@gmail.com.*other@gmail.com/);
});

test("a changed sender cannot inherit an approved answer even with the same message id", async t => {
  const f = setup(t);
  await f.approve(f.add("team@example.test", "reply"));
  f.mail.readThread = async () => ({ status: "reply", latest: { id: "inbound", from: "someone@other.test", at: 1, text: "Hi" } });
  await f.app.tick();
  assert.deepEqual(f.sent, []);
  assert.equal(f.app.snapshot().outbox[0]?.state, "stopped");
});

test("an automatic reply at dispatch stops all follow-ups once and leaves both address and company unsuppressed", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  f.advance(4);
  f.status("acknowledged");
  await f.app.tick();
  const item = f.app.snapshot().outbox[0]!;
  assert.equal(item.state, "stopped");
  assert.match(item.stopped ?? "", /automatic reply/);
  assert.ok(!f.store.suppressed(["team@example.test", "example.test"]));
  f.advance(1);
  await f.app.tick();
  assert.equal(f.app.snapshot().activity.filter(row => row.detail.includes("automatic reply")).length, 1);
  f.status("none");
  f.advance(9);
  await f.app.tick();
  assert.equal(f.sent.length, 1);
});

test("a later automatic message leaves an approved answer bound to the same person", async t => {
  const f = setup(t);
  await f.approve(f.add("team@example.test", "reply"));
  f.mail.readThread = async () => ({ status: "acknowledged",
    latest: { id: "inbound", from: "team@example.test", at: 100 * day + 1000, text: "How?" } });
  await f.app.tick();
  assert.deepEqual(f.sent, ["abcHelp?"]);
});

test("a deleted conversation defers only its item for an hour and stops after thirty days", async t => {
  const f = setup(t);
  const deleted = f.add();
  await f.approve(deleted);
  await f.app.tick();
  f.advance(4);
  let reads = 0;
  f.mail.readThread = async () => { reads++; throw new Error("gone"); };
  await f.approve(f.add("team@other.test"));
  await f.app.tick();
  const item = () => f.app.snapshot().outbox.find(i => i.id === deleted.id)!;
  assert.equal(f.sent.length, 2);
  assert.equal(item().retryAt, 104 * day + 3_600_000);
  f.advance(0.5 / 24);
  await f.app.tick();
  assert.equal(reads, 2, "Only the other conversation is checked again");
  f.advance(0.5 / 24);
  await f.app.tick();
  assert.equal(reads, 3);
  f.advance(30);
  await f.app.tick();
  assert.equal(item().state, "stopped");
  assert.equal(item().retryAt, undefined);
  assert.match(item().problem ?? "", /30 days/);
});

test("the outbox never reads another mailbox's conversations", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  const read = t.mock.method(f.mail, "readThread");
  f.app.changeMail({ ...f.mail, mode: "live" }, "owner@example.test", "different");
  await f.app.tick();
  assert.equal(read.mock.callCount(), 0);
});

test("an unconfirmed send pauses new sends for one hour across restarts", async t => {
  const f = setup(t);
  await f.approve(f.add(), f.add("hi@next.test", "pitch", "Next"));
  const send = f.mail.sendOutreach;
  f.mail.sendOutreach = async () => { throw new Error("lost"); };
  await f.app.tick();
  f.mail.sendOutreach = send;
  let now = 100 * day + 3_599_999;
  const app = new Kite({ store: f.store, now: () => now, demo: true, mail: f.mail,
    agents: [demoAgent()], sources: () => [], changed() {}, notify() {}, async open() {} });
  await app.tick();
  assert.deepEqual(f.sent, []);
  assert.match(app.snapshot().outbox.find(item => item.state === "approved")?.problem ?? "", /unconfirmed/);
  now++;
  await app.tick();
  assert.equal(f.sent.length, 1);
});

for (const followUp of [false, true]) test(`claim checks removed skills before a ${followUp ? "follow-up" : "first email"}`, async t => {
  const f = setup(t);
  const settings = f.app.snapshot().settings;
  f.store.configure({ ...settings, profile: { ...settings.profile, skills: [...settings.profile.skills, "Tool.io"] } });
  const { id } = f.add();
  f.store.update("outbox", id, item => {
    const messages = item.messages.map(m => ({ ...m, subject: "Tool.io" }));
    return { ...item, messages, review: { ...item.review!, fingerprint: outgoingFingerprint({ ...item, messages }, "emulator") } };
  });
  await f.approve({ id, fingerprint: f.app.snapshot().outbox[0]!.fingerprint });
  if (followUp) {
    await f.app.tick();
    f.advance(4);
  }
  assert.deepEqual(await f.app.act({ type: "configure", settings }), {});
  assert.equal(f.app.snapshot().outbox[0]?.state, followUp ? "active" : "approved");
  await f.app.tick();
  const item = f.app.snapshot().outbox[0]!;
  assert.equal(item.state, followUp ? "stopped" : "waiting");
  assert.match(item.problem ?? "", /Tool\.io/);
  assert.equal(f.sent.length, followUp ? 1 : 0);
  assert.equal(f.app.snapshot().deliveries.length, followUp ? 1 : 0);
});

test("an incoming message gets one answer, however often it is drafted", async t => {
  const failures = { lost: new Error("No receipt."), refused: new MailNotSent("Gmail refused it."), none: undefined };
  for (const [name, attempts] of [["lost", 1], ["none", 1], ["refused", 2]] as const) {
    const f = setup(t);
    f.mail.readThread = async () => ({ status: "reply", latest: { id: "inbound", at: 0, from: "hi@client.test", text: "Yes" } });
    f.mail.reply = async (thread, { body }) => {
      f.sent.push(body);
      if (f.sent.length === 1 && failures[name]) throw failures[name];
      return { id: "next", threadId: thread };
    };
    await f.approve(f.add("hi@client.test", "reply"));
    await f.app.tick();
    f.advance(1);
    const again = f.add("hi@client.test", "reply");
    await f.approve(again);
    await f.app.tick();
    assert.equal(f.sent.length, attempts, name);
    const { state, stopped } = f.store.get("outbox", again.id)!;
    assert.deepEqual([state, stopped], name === "refused" ? ["done", undefined] : ["stopped", "This delivery has already been attempted."]);
  }
});

test("an opt-out covers every part of the company's domain, also one from an earlier version", async t => {
  const f = setup(t);
  await f.approve(f.add("hello@example.test"), f.add("team@jobs.other.test", "pitch", "Other"));
  f.mail.sendOutreach = async ({ to }) => { f.sent.push(to); return { id: "a", threadId: to }; };
  await f.app.tick();
  // Two sequences with one company, as earlier versions allowed.
  const { id } = f.add("team@jobs.example.test", "pitch", "Jobs");
  const active = { ...f.store.get("outbox", f.app.snapshot().outbox.find(item => item.to === "hello@example.test")!.id)!, id, to: "team@jobs.example.test", thread: "jobs" };
  const key = outgoingFingerprint(active, "emulator");
  f.store.put("outbox", { ...active, approval: { ...active.approval!, fingerprint: key }, review: { ...active.review!, fingerprint: key } });
  f.mail.readThread = async thread => ({ status: thread === "hello@example.test" ? "optout" : "none" });
  f.advance(4);
  await f.app.tick();
  assert.equal(f.store.get("outbox", id)?.state, "stopped");
  assert.deepEqual(f.sent.filter(to => to.includes("example.test") && !to.startsWith("hello")), []);

  f.store.suppress("careers.old.test", "optout", 1);
  f.store.suppress("first:app.written.test", "First contact", 1);
  f.store.suppress("someone@gmail.com", "optout", 1);
  f.store.suppress("rediffmail.com", "optout", 1); // No provider of public mailboxes in earlier versions
  const app = new Kite({ store: f.store, now: f.now, demo: true, agents: [demoAgent()], sources: () => [], mail: f.mail, changed() {}, notify() {}, async open() {} });
  await app.checkProviders();
  const allowed = (to: string) => {
    const added = f.add(to, "pitch", to);
    return app.snapshot().outbox.find(item => item.id === added.id)!.canApprove;
  };
  const addresses = ["hi@careers.old.test", "hi@old.test", "hi@app.written.test", "hi@written.test", "someone@gmail.com", "other@gmail.com", "other@rediffmail.com", "hi@shop1.old.test"];
  assert.deepEqual(addresses.filter(allowed), ["other@gmail.com", "other@rediffmail.com", "hi@shop1.old.test"]);
});

test("a stopped email keeps the wait between two reads of an unreadable conversation", async t => {
  const f = setup(t);
  const item = f.add();
  await f.approve(item);
  await f.app.tick();
  let reads = 0;
  f.mail.readThread = async () => { reads++; throw new Error("Offline."); };
  f.advance(4);
  await f.app.tick();
  const { unreadableSince } = f.store.get("outbox", item.id)!;
  assert.ok(reads === 1 && unreadableSince);
  assert.deepEqual(await f.app.act({ type: "stopOutgoing", id: item.id }), {});
  const minute = async () => { for (let i = 0; i < 60; i++) { f.advance(1 / 86_400); await f.app.tick(); } };
  await minute();
  assert.equal(reads, 1);
  f.advance(1 / 3);
  await minute();
  assert.equal(reads, 2, "It still looks for an answer.");
  // Stopped by an earlier version, which forgot when to look again
  f.store.update("outbox", item.id, row => ({ ...row, unreadableSince }));
  f.advance(1 / 24);
  await minute();
  assert.equal(reads, 3);
});

test("consumer ISP mailboxes cannot suppress unrelated subscribers", () => {
  for (const domain of ["orange.fr", "free.fr", "t-online.de", "comcast.net", "att.net", "btinternet.com"]) {
    assert.deepEqual(recipientKeys("Alex+work@" + domain), ["alex@" + domain, ""]);
  }
});

test("HTTP refusals retain approval and release every claim until retry", async t => {
  for (const status of [401, 403, 429]) {
    const f = setup(t);
    const adapter = createComposio({ apiKey: "test", userId: "test", connectedAccountId: "test", digestRecipient: "me@example.org" });
    const network = t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));
    const send = f.mail.sendOutreach;
    f.mail.sendOutreach = adapter.sendOutreach;
    await f.approve(f.add(), f.add("hi@other.test"));
    await f.app.tick();
    assert.equal(network.mock.callCount(), 1);
    network.mock.restore();
    const delayed = f.app.snapshot().outbox.find(item => item.retryAt)!;
    assert.equal(delayed.state, "approved");
    assert.match(delayed.problem ?? "", status === 429 ? /rate limit/ : /reconnect Gmail/);
    assert.equal(f.app.snapshot().sentToday, 0);
    assert.equal(f.store.suppressed(["first:example.test"]), false);
    f.mail.sendOutreach = send;
    f.advance(1 / 24);
    await f.app.tick();
    assert.equal(f.sent.length, 2);
  }
});

test("repeated delivery delays log once per reason and still advance the retry time", async t => {
  const f = setup(t);
  await f.approve(f.add());
  let reason = "Offline";
  let calls = 0;
  f.mail.sendOutreach = async () => { calls++; throw new MailNotSent(reason, 900_000); };
  for (let i = 0; i < 40; i++) {
    await f.app.tick();
    f.advance(1 / 96);
  }
  reason = "Rate limited";
  await f.app.tick();
  assert.equal(calls, 41);
  const rows = f.app.snapshot().activity.filter(row => row.title === "Email delayed");
  assert.equal(rows.length, 2);
  assert.match(rows[0]!.detail, /Rate limited/);
  assert.equal(f.app.snapshot().outbox[0]?.retryAt, 100 * day + 41 * 900_000);
});

test("the window hears about a claim before the email leaves, and Undo is too late from then on", async t => {
  const f = setup(t);
  const approved = f.add();
  await f.approve(approved);
  let shown = f.app.snapshot().outbox[0]!;
  f.watch(() => { shown = f.app.snapshot().outbox[0]!; });
  const leaving = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<MailReceipt>();
  f.mail.sendOutreach = () => { leaving.resolve(); return receipt.promise; };
  const tick = f.app.tick();
  await leaving.promise;
  assert.ok(shown.pending);
  assert.match((await f.app.act({ type: "undo", id: approved.id })).error ?? "", /can no longer be undone/);
  receipt.resolve({ id: "first", threadId: "abc" });
  await tick;
  assert.deepEqual([shown.state, shown.pending], ["active", undefined]);
});

const minute = 60_000, hour = 60 * minute;
const full = "Held back by the daily outreach limit.";

// The outbox on its own, with ten minutes for Undo and a clock that the test moves. Only hi@client.test has written to Kite.
function timed(t: TestContext) {
  const { store, mail: base, add } = setup(t);
  const mail: MailAdapter = { ...base,
    async sendOutreach() { return { id: "first", threadId: "unanswered" }; },
    async readThread(thread) { return thread === "abc" ? { status: "reply", latest: { id: "inbound", at: 0, from: "hi@client.test", text: "Yes" } } : { status: "none" }; } };
  const clock = { now: 100 * day };
  const outbox = new Outbox({ store, now: () => clock.now, hold: 10 * minute, agents: [], mailbox: () => ({ mail, binding: "emulator" }),
    valid: () => true, async attachments() { return undefined; }, reviewContext: () => ({ task: "", evidence: [] }), event() {}, changed() {} });
  outbox.account = "alex@example.test";
  const slots = () => outbox.slots(store.list("outbox"));
  return { store, mail, clock, outbox, add, slots,
    approve(...items: ReturnType<typeof add>[]) { outbox.approve(items, "alex@example.test"); },
    // Earlier sends on another channel, by their age.
    use(...ages: number[]) { for (const age of ages) store.claimOutreach("group-" + crypto.randomUUID(), "Group", clock.now - age, 99); },
    sent: ({ id }: { id: string }) => store.get("outbox", id)!.sent.map(({ at }) => at),
    show(...items: { id: string }[]) {
      const times = slots();
      return items.map(({ id }) => {
        const { problem, retryAt } = outbox.snapshot(store.get("outbox", id)!, undefined, [], () => true, times.get(id));
        return [retryAt, problem];
      });
    },
    async sendAt(at: number) { clock.now = at; await outbox.sendDue(); } };
}

test("an approved email names the time the daily limit allows, one after the other", t => {
  const f = timed(t);
  const { now } = f.clock;
  const items = Array.from({ length: 7 }, (_, i) => f.add(`hi@company${i}.test`, "pitch", "Company " + i));
  f.approve(...items);
  const sendAt = now + 10 * minute;
  assert.deepEqual(f.show(...items), [...Array(5).fill([undefined, undefined]), ...Array(2).fill([sendAt + day, full])]);

  // Four sends used, one of them runs out before the time for Undo ends.
  f.use(day - 5 * minute, 3 * minute, 2 * minute, minute);
  assert.deepEqual(f.show(...items).map(([retryAt]) => retryAt),
    [undefined, undefined, ...[3, 2, 1].map(ago => now - ago * minute + day), sendAt + day, sendAt + day]);

  // All five used, and the first one runs out in twelve hours.
  f.use(12 * hour, 6 * hour);
  assert.deepEqual(f.show(items[0]!), [[now + day / 2, full]]);
});

test("an approved email counts with a follow-up that takes the last place before it", async t => {
  const f = timed(t);
  const client = f.add("hi@client.test"), email = f.add("hi@company.test");
  f.approve(client);
  await f.sendAt(f.clock.now + 10 * minute);
  f.clock.now += 4 * day - 5 * minute;
  const { now } = f.clock;
  f.use(10 * hour, 3 * hour, 2 * hour, hour);
  f.approve(email);
  assert.deepEqual(f.show(client, email), [[undefined, undefined], [now + 14 * hour, full]]);
  await f.sendAt(now + 5 * minute);
  await f.sendAt(now + 10 * minute);
  assert.deepEqual([f.sent(client).length, f.sent(email)], [2, []]);
  await f.sendAt(now + 14 * hour);
  assert.deepEqual(f.sent(email), [now + 14 * hour]);
});

test("an answer approved after a first email shows the earlier place that it takes", async t => {
  const f = timed(t);
  const { now } = f.clock;
  const email = f.add("hi@company.test"), answer = f.add("hi@client.test", "reply");
  f.use(20 * hour, 15 * hour, 3 * hour, 2 * hour, hour);
  f.approve(email);
  f.clock.now += 9 * minute;
  f.approve(answer);
  assert.deepEqual(f.show(answer, email), [[now + 4 * hour, full], [now + 9 * hour, full]]);
  await f.sendAt(now + 4 * hour);
  assert.deepEqual([f.sent(answer), f.sent(email)], [[now + 4 * hour], []]);
  await f.sendAt(now + 9 * hour);
  assert.deepEqual(f.sent(email), [now + 9 * hour]);
});

test("follow-ups of the same emails push the last ones back by days", t => {
  const f = timed(t);
  const items = Array.from({ length: 30 }, (_, i) => f.add(`hi@company${i}.test`));
  f.approve(...items);
  const first = f.clock.now + 10 * minute;
  const times = f.slots();
  assert.deepEqual(items.map(({ id }) => (times.get(id)! - first) / day), [0, 1, 2, 3, 8, 9].flatMap(days => Array(5).fill(days)));
});

test("only messages with a time of their own get a place", async t => {
  const f = timed(t);
  assert.equal(f.slots().size, 0);
  const done = f.add("hi@client.test", "reply"), email = f.add("hi@company.test");
  f.approve(done, email);
  await f.sendAt(f.clock.now + 10 * minute);
  assert.equal(f.store.get("outbox", done.id)?.state, "done");
  f.add("hi@waiting.test");
  assert.equal(f.slots().size, 0, "Nothing left, a follow-up in four days and an email that waits for approval");
  f.clock.now += 4 * day;
  await f.sendAt(f.clock.now);
  f.clock.now += 9 * day;
  f.store.allow({ paused: true });
  assert.deepEqual([...f.slots()], [[email.id, f.clock.now]], "The last follow-up, even while Kite is paused");
});

test("the times shown for a mixed list are the times at which Kite sends", async t => {
  const f = timed(t);
  const start = f.clock.now;
  const add = (count: number, name: string) => Array.from({ length: count }, (_, i) => f.add(`hi@${name}${i}.test`));
  f.approve(...add(4, "early"));
  await f.sendAt(start + 10 * minute);
  f.clock.now = start + 3 * day;
  f.use(20 * hour, 15 * hour, 2 * hour);
  f.approve(...add(9, "company"));
  f.clock.now += 20 * minute;
  f.approve(...add(3, "late"), f.add("hi@client.test", "reply"));

  const shown: { id: string; index: number; at: number }[] = [];
  for (const end = start + 17 * day; f.clock.now < end; f.clock.now += 10 * minute) {
    if ((f.clock.now - start) % (5 * hour) === 0) {
      for (const [id, at] of f.slots()) shown.push({ id, at, index: f.sent({ id }).length });
    }
    await f.outbox.sendDue();
  }
  assert.ok(shown.length > 50);
  assert.deepEqual(shown, shown.map(({ id, index }) => ({ id, index, at: f.sent({ id })[index] })));
});

test("a paused Kite names no time for an approved email, and the time for Undo stays", async t => {
  const f = timed(t);
  const lost = f.add("hi@lost.test"), client = f.add("hi@client.test"), email = f.add("hi@company.test", "pitch", "Company");
  f.approve(client);
  await f.sendAt(f.clock.now + 10 * minute);
  f.approve(lost);
  f.mail.sendOutreach = async () => { throw new Error("No answer."); };
  await f.sendAt(f.clock.now + 10 * minute);
  const { now } = f.clock;
  f.approve(email);
  const paused = [undefined, "Resume Kite to send this message."];
  const pause = (value?: true) => f.store.allow({ paused: value });

  assert.deepEqual(f.show(email), [[now + hour, "Kite waits an hour after an unconfirmed delivery."]]);
  pause(true);
  assert.deepEqual(f.show(email, client), [paused, paused]);
  pause();
  f.use(20 * hour, 3 * hour, 2 * hour);
  assert.deepEqual(f.show(email), [[now + 4 * hour, full]]);
  pause(true);
  assert.deepEqual(f.show(email), [paused]);
  assert.equal(f.store.get("outbox", email.id)?.approval?.sendAt, now + 10 * minute);

  // A delay that Gmail asked for is no plan either.
  f.store.update("outbox", email.id, item => ({ ...item, retryAt: now + 5 * hour, problem: "Gmail is busy." }));
  assert.deepEqual(f.show(email), [paused]);
  pause();
  assert.deepEqual(f.show(email), [[now + 5 * hour, "Gmail is busy."]]);
});

test("without Gmail an approved email names no time and no way to save it, because a new connection stops it", async t => {
  const f = setup(t);
  await f.approve(f.add());
  for (let i = 0; i < 5; i++) f.store.claimOutreach("group-" + i, "Group", 100 * day - hour, 5);
  const app = new Kite({ store: f.store, now: () => 100 * day, demo: false, agents: [demoAgent()], sources: () => [],
    changed() {}, notify() {}, async open() {} });
  const item = () => app.snapshot().outbox[0]!;
  assert.deepEqual([item().state, item().problem, item().retryAt], ["approved", "Gmail isn’t connected, so Kite can’t send this message.", undefined]);
  app.changeMail({ ...f.mail, mode: "live" }, "me@example.test", "account");
  assert.deepEqual([item().state, item().problem], ["stopped", "Your mailbox changed."]);
});

test("the daily limit does not delay a follow-up scheduled days from now", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  for (let i = 0; i < 4; i++) f.store.claimOutreach("group-" + i, "Group", 100 * day, 5);
  const item = f.app.snapshot().outbox[0]!;
  assert.equal(item.state, "active");
  assert.equal(item.problem, undefined);
  assert.equal(item.retryAt, undefined);
});

test("closing aborts a thread read and prevents subsequent claims even on another tick", async t => {
  const f = setup(t);
  await f.approve(f.add());
  await f.app.tick();
  f.advance(4);
  await f.approve(f.add("next@other.test"));
  const started = Promise.withResolvers<AbortSignal>();
  f.mail.readThread = async (_, signal) => {
    started.resolve(signal);
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
  };
  const tick = f.app.tick();
  const signal = await started.promise;
  await f.app.close();
  assert.ok(signal.aborted);
  await tick;
  await f.app.tick();
  assert.equal(f.sent.length, 1);
});

test("closing stops the question whose mailbox this is and waits until it ended", async t => {
  const f = setup(t);
  const release = Promise.withResolvers<void>();
  let stopped: AbortSignal | undefined;
  f.mail.account = async signal => {
    stopped = signal;
    await release.promise;
    return "late@example.test";
  };
  const ticking = f.app.tick();
  let closed = false;
  const closing = f.app.close().then(() => { closed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([stopped?.aborted, closed], [true, false]);
  release.resolve();
  await Promise.all([ticking, closing]);
  assert.equal(f.app.snapshot().mail.account, undefined);
});

test("Undo, Stop and Pause remain available while closing waits for a receipt", async t => {
  const f = setup(t);
  const first = f.add(), undo = f.add("hi@second.test"), stop = f.add("hi@third.test");
  await f.approve(first, undo, stop);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  f.mail.sendOutreach = async message => {
    f.sent.push(message.to);
    started.resolve();
    await release.promise;
    return { id: "sent", threadId: "abc" };
  };
  const tick = f.app.tick();
  await started.promise;
  const closing = f.app.close();
  assert.deepEqual(await f.app.act({ type: "undo", id: undo.id }), {});
  assert.deepEqual(await f.app.act({ type: "stopOutgoing", id: stop.id }), {});
  assert.deepEqual(await f.app.act({ type: "pause", paused: true }), {});
  release.resolve();
  await Promise.all([tick, closing]);
  assert.ok(f.store.outreach().paused);
  const restarted = new Kite({ store: f.store, now: () => 100 * day, demo: true, agents: [demoAgent()],
    sources: () => [], mail: f.mail, changed() {}, notify() {}, async open() {} });
  await restarted.act({ type: "pause", paused: false });
  await restarted.tick();
  assert.equal(f.store.get("outbox", undo.id)?.state, "waiting");
  assert.equal(f.store.get("outbox", stop.id)?.state, "stopped");
  assert.equal(f.sent.length, 1);
});
