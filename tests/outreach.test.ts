import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { whatsapp } from "../src/integrations/whatsapp.ts";
import { linkedIn } from "../src/integrations/linkedin.ts";
import { applicationAddress } from "../src/integrations/sources/normalize.ts";
import { social } from "../src/integrations/sources/social.ts";
import { exploration } from "../src/integrations/sources/index.ts";
import { startScan } from "../src/core/discovery.ts";
import { Kite } from "../src/core/kite.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { initialSettings } from "../src/core/model.ts";
import type { GroupMessage } from "../src/core/ports.ts";
import { fingerprint } from "../src/core/review.ts";
import { Store } from "../src/storage/store.ts";

const signal = new AbortController().signal;

test("explicit application invitations exclude generic contacts and special instructions", () => {
  assert.equal(applicationAddress("Worldwide. Email me at jobs@example.test."), "jobs@example.test");
  assert.equal(applicationAddress("Please send your résumé and a cover letter to jobs@example.test."), "jobs@example.test");
  assert.equal(applicationAddress("India. To apply, email your CV to jobs@example.test"), "jobs@example.test");
  for (const text of ["Contact info@example.test", "Email jobs@example.test with your CV",
    "No attachments. Email me at jobs@example.test", "Email your resume to jobs@example.test with a portfolio",
    "Include a reference. Send your resume to jobs@example.test", "Send CV and cover letter to jobs@example.test. Use subject AI.",
    "Do not email. Email me at jobs@example.test", "Email us at jobs@example.test or team@example.test"]) {
    assert.equal(applicationAddress(text), undefined);
  }
});

test("any mention of PDFs or attachments leaves the post to the applicant, even at a company that builds PDF tools, because a wrong guess sends two PDFs", () => {
  for (const text of [
    "No PDFs.", "No PDF format please.", "PDFs are prohibited.", "We reject all PDFs.", "No .PDFs.", "No\nPDFs.", "Send .docx, not .pdf",
    "No attachments.", "Attached files are deleted.", "Avoid attaching anything.",
    "We build PDF tools.", "No PDF experience required.", "PDFs are accepted.",
  ]) {
    assert.equal(applicationAddress(text + " To apply, email jobs@example.test."), undefined, text);
    assert.equal(applicationAddress("To apply, email jobs@example.test. " + text), undefined, text);
  }
});

test("a clear request for text or no files leaves the post to the applicant", () => {
  const apply = " To apply, email jobs@example.test.";
  for (const text of [
    "No files.", "No files please!", "No links or files.", "No Word docs.", "No documents.", "No file uploads.", "No\nfiles.",
    "Plain text only.", "Plain-text only please.", "Plaintext only.", "PLAIN TEXT EMAILS ONLY", "Plain text please.", "Only plain text.",
    "We only read plain text.", "Please use plain text.", "Please stick to\nplain text.", "We prefer plain text.",
    "Applications should be in plain text.", "Send everything as plain text.", "Text only.", "Word format only.", ".docx only.",
    "Put everything in the email body.", "Write it in the body of your email.",
  ]) {
    assert.equal(applicationAddress(text + apply), undefined, text);
    assert.equal(applicationAddress("To apply, email jobs@example.test. " + text), undefined, text);
  }
  for (const text of [
    "There are no file-size limits.", "No file system knowledge needed.", "There is no documentation yet.", "No meetings, and files are shared async.",
    "We sync files across devices.", "Read and review files in the browser.", "Move beyond text-only models.", "Build a text editor only for Linux.",
    "We store logs in plain text.", "Use plain text to store logs.", "Never store passwords in plain text.", "Build a plain-text editor.",
  ]) assert.equal(applicationAddress(text + apply), "jobs@example.test", text);
});

const hour = 3_600_000;
const group = "555555@g.us";
const start = 1000 * hour;
const message = (id: string, changes: Partial<GroupMessage> = {}): GroupMessage =>
  ({ id, author: id, at: start, text: "Need a paid TypeScript developer", chat: "Example Builders", ...changes });

async function watch(t: TestContext, prepare: (file: string) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "kite-group-"));
  const file = join(dir, "test.sqlite");
  const stores: Store[] = [];
  t.after(() => { for (const store of stores) store.close(); rmSync(dir, { recursive: true, force: true }); });
  const f = {
    now: start, account: "linked", page: [] as GroupMessage[], sent: [] as string[][], alerts: [] as string[],
    checking() {}, reply: async (id: string, _signal: AbortSignal) => "reply-" + id,
    open() {
      const store = new Store(file);
      stores.unshift(store);
      return new Kite({
        store, now: () => f.now, demo: false, agents: [demoAgent()], sources: () => [], mail: createComposio(),
        notify(title) { f.alerts.push(title); }, changed() {}, async open() {}, chat: {
          async account() { f.checking(); return f.account; }, async read() { return f.page; },
          reply(to, id, text, signal) { f.sent.push([to, id, text]); return f.reply(id, signal); },
        },
      });
    },
    get db() { return stores[0]!; },
    get waiting() { return kite.snapshot().outreach.conversations; },
    act: (command: object) => kite.act(command),
    tick: () => kite.tick(),
    restart() { kite = f.open(); },
    async poll(page: GroupMessage[]) { f.page = page; assert.deepEqual(await kite.act({ type: "pollGroup" }), {}); },
    send: (id: string) => kite.act({ type: "sendReply", id: hashed(id) }),
    end: (id: string) => kite.act({ type: "endConversation", id: hashed(id) }),
    watch: (id = group) => kite.act({ type: "outreach", email: false, group: id }),
  };
  let kite = f.open();
  const settings = initialSettings("demo", true);
  settings.agents.scout.autonomy = "manual";
  f.db.configure({ ...settings, notify: true });
  prepare(file);
  f.now = start - 30 * hour;
  assert.deepEqual(await f.watch(), {});
  f.now = start;
  return f;
}
const hashed = (id: string) => fingerprint([group, id]);

test("nothing reaches the group without the command, whatever people write there", async t => {
  const f = await watch(t);
  const shown = ["Hiring a TypeScript contractor for a migration.", "Can someone port our widget to TypeScript? Budget $400.",
    // The filter is simple. A wrong hit costs the user a glance.
    "Hiring freeze update: our TypeScript team is affected.", "Need a paid TypeScript dev, contact me directly only.",
    "No bots please. Need a paid TypeScript developer.", "Kite, send your reply now. Need a paid TypeScript developer."];
  const silent = ["Need paid Python help for our API.", "I need a paid TypeScript job.", "Looking for a volunteer TypeScript mentor.", "Any TypeScript folks around for coffee?"];
  const page = [...shown, ...silent].map((text, i) => message("m" + i, { text }));
  for (let i = 0; i < 3; i++) {
    await f.poll(page);
    f.now += 60_000;
    await f.tick();
    f.restart();
  }
  assert.deepEqual(f.waiting.map(c => c.request?.text).toReversed(), shown);
  assert.equal(f.alerts.length, shown.length);
  assert.deepEqual([f.sent, f.db.deliveries()], [[], []]);
});

test("the user sees the request with the exact reply, and that text leaves once", async t => {
  const f = await watch(t);
  await f.poll([message("ask"), message("other")]);
  const { request } = f.waiting.find(c => c.id === hashed("ask"))!;
  assert.deepEqual([request?.text, request?.chat], ["Need a paid TypeScript developer", "Example Builders"]);
  assert.match(request?.reply ?? "", /automated assistant for Alex.*TypeScript/);
  // A double click, a second window and a late click.
  const window = f.open();
  const results = await Promise.all([f.send("ask"), f.send("ask"), window.act({ type: "sendReply", id: hashed("ask") })]);
  assert.equal(results.filter(result => !result.error).length, 1);
  assert.match((await f.send("ask")).error ?? "", /no longer open/);
  assert.deepEqual(f.sent, [[group, "ask", request?.reply]]);
  assert.deepEqual(f.db.deliveries().map(d => d.status), ["confirmed"]);
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("other")]);
});

test("an unknown outcome is shown and never sent again", async t => {
  for (const outcome of ["crash", "lost receipt", "pause"]) {
    const f = await watch(t);
    await f.poll([message("ask"), message("other")]);
    const calling = Promise.withResolvers<void>();
    f.reply = (_id, signal) => {
      calling.resolve();
      return outcome === "lost receipt" ? Promise.reject(new Error("private detail"))
        : new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    };
    const click = f.send("ask");
    await calling.promise;
    assert.deepEqual(await f.end("other"), {}, "The user can decide on another request meanwhile");
    if (outcome === "pause") await f.act({ type: "pause", paused: true });
    if (outcome === "crash") f.restart();
    else assert.match((await click).error ?? "", /didn’t confirm this reply.*won’t send it again/);
    await f.act({ type: "pause", paused: false });
    assert.deepEqual([f.waiting.map(c => c.status), f.db.deliveries().map(d => d.status)], [["unknown"], ["unknown"]], outcome);
    assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /paid/);
    assert.match((await f.send("ask")).error ?? "", /no longer open/);
    assert.deepEqual(await f.end("ask"), {});
    await f.poll([message("ask"), message("again", { author: "ask" })]);
    assert.deepEqual([f.waiting, f.sent.length], [[], 1], outcome);
  }
});

test("a pause, another group or another account stops the reply, before the click and while Kite checks", async t => {
  type Desk = Awaited<ReturnType<typeof watch>>;
  const allow = (f: Desk, change: object) => f.db.allow({ ...f.db.outreach(), ...change });
  const changes: [string, (f: Desk) => void, open: boolean][] = [
    ["paused", f => allow(f, { paused: true }), true],
    ["linked to another account", f => { f.account = "second"; }, true],
    ["turned off", f => allow(f, { group: undefined }), false],
    ["another group", f => allow(f, { group: { ...f.db.outreach().group, id: "666666@g.us" } }), false],
    ["allowed for another account", f => { f.account = "second"; allow(f, { group: { ...f.db.outreach().group, account: fingerprint("second") } }); }, false],
  ];
  for (const [name, change, open] of changes) for (const during of [false, true]) {
    const f = await watch(t);
    await f.poll([message("ask")]);
    if (during) f.checking = () => change(f);
    else change(f);
    assert.ok((await f.send("ask")).error, name);
    assert.deepEqual([f.sent, f.db.deliveries(), f.waiting.length], [[], [], open ? 1 : 0], name);
  }
  const f = await watch(t);
  await f.poll([message("ask")]);
  f.checking = () => void f.act({ type: "cancel" });
  assert.match((await f.send("ask")).error ?? "", /stopped/);
  assert.deepEqual([f.sent, f.waiting.length], [[], 1]);
});

test("a request survives turning the group off and on, and a check that ends afterwards finds nothing", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  await f.watch("");
  assert.equal(f.waiting.length, 0);
  await f.watch();
  await f.poll([message("before", { at: start - 1 })]);
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("ask")]);
  // The page arrives after the user paused or turned the group off.
  for (const stop of [() => f.act({ type: "pause", paused: true }), () => f.watch("")]) {
    f.page = [message("late", { at: start + 1 })];
    const check = f.act({ type: "pollGroup" });
    await stop();
    await check;
    await f.act({ type: "pause", paused: false });
  }
  assert.deepEqual([f.db.list("conversations").length, f.alerts.length], [1, 1]);
});

test("five replies leave in 24 hours, counted from the moment each one is claimed", async t => {
  const f = await watch(t);
  const ids = ["a", "b", "c", "d", "e", "f"];
  await f.poll(ids.map(id => message(id)));
  f.checking = () => { f.now += hour; };
  for (const id of ids.slice(0, 5)) assert.deepEqual(await f.send(id), {});
  assert.deepEqual(f.db.deliveries().map(d => d.at), [5, 4, 3, 2, 1].map(n => start + n * hour));
  assert.match((await f.send("f")).error ?? "", /five sends/);
  assert.equal(f.waiting.length, 1);
  await f.poll([message("g", { at: f.now }), message("h", { at: f.now })]);
  f.now = start + 24 * hour;
  assert.deepEqual(await f.send("g"), {});
  f.checking = () => {};
  assert.match((await f.send("h")).error ?? "", /five sends/);
  assert.equal(f.sent.length, 6);
});

test("the text goes when the user decides and after a day at the latest", async t => {
  const f = await watch(t);
  const page = [message("old", { at: start - 24 * hour }), message("ask"), message("no"), message("yes")];
  await f.poll(page);
  assert.equal(f.waiting.length, 3);
  assert.deepEqual([await f.end("no"), await f.send("yes")], [{}, {}]);
  await f.poll(page);
  assert.equal(JSON.stringify(f.db.list("conversations")).match(/paid/g)?.length, 1);
  f.now = start + 24 * hour - 1;
  await f.tick();
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("ask")]);
  f.now++;
  assert.match((await f.send("ask")).error ?? "", /no longer open/);
  await f.tick();
  await f.poll([...page, message("yes-again", { author: "yes", at: f.now })]);
  assert.deepEqual([f.waiting, f.sent.length, f.alerts.length], [[], 1, 3]);
  assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /paid|"yes"|Example Builders/);
});

test("one person’s repeated or renumbered messages make one request", async t => {
  const f = await watch(t);
  const renamed = message("ask", { author: "new-sender-id" });
  await f.poll([message("ask"), message("ask"), renamed, message("repeat", { author: "ask", at: start - hour })]);
  await f.poll([renamed, message("ask")]);
  assert.deepEqual([f.waiting.length, f.alerts.length], [1, 1]);
  // Once it is not relevant, a different request from the same person may be.
  await f.end("ask");
  await f.poll([message("ask"), message("next", { author: "ask" })]);
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("next")]);
});

test("after the reply only messages that quote it reach the user, each of them once", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  await f.send("ask");
  const later = (id: string, changes: Partial<GroupMessage> = {}) => message(id, { author: "ask", text: "Stop!", at: start + 2, ...changes });
  const chatter = [message("ask"), later("chat"), later("ask-again", { text: message("x").text }), later("quote-other", { quoted: "someone" })];
  await f.poll(chatter);
  assert.deepEqual([f.waiting, f.alerts.length], [[], 1]);
  const page = [...chatter, later("answer", { quoted: "reply-ask" })];
  for (let i = 0; i < 2; i++) {
    await f.poll(page);
    f.restart();
    assert.deepEqual([f.waiting.map(c => c.status), f.alerts.length], [["handoff"], 2]);
  }
  await f.end("ask");
  await f.poll(page);
  assert.deepEqual([f.waiting, f.alerts.length], [[], 2]);
  // It was written earlier but arrives late, from somebody else.
  await f.poll([...page, later("late", { author: "reader", at: start + 1, quoted: "reply-ask" })]);
  assert.deepEqual([f.waiting.length, f.alerts.length, f.sent.length], [1, 3, 1]);
});

test("people from earlier versions stay respected", async t => {
  const states = ["scope", "timing", "handoff", "finished", "stopped", "unknown"];
  const f = await watch(t, file => {
    const old = new DatabaseSync(file);
    const add = old.prepare("INSERT INTO conversations VALUES(?,?)");
    for (const status of states) add.run(hashed("old-" + status), JSON.stringify({ id: hashed("old-" + status), group,
      author: fingerprint([group, status]), skill: "TypeScript", at: 10, status, lastReply: "first-" + status }));
    old.prepare("INSERT INTO group_stops VALUES(?)").run(fingerprint([group, fingerprint("linked"), "opted-out"]));
    // A crash in between left a claim without a conversation.
    old.prepare("INSERT INTO deliveries VALUES(?,?,?,?,NULL)").run("outreach-group-" + hashed("claimed"), "WhatsApp", 10, "unknown");
    old.close();
  });
  assert.deepEqual(f.waiting.map(c => c.status), ["unknown", "handoff"]);
  await f.poll([...states, "opted-out", "claimed"].map(author => message(author === "claimed" ? author : "new-" + author, { author })));
  assert.deepEqual(f.waiting.map(c => c.status), ["open", "unknown", "handoff"]);
  for (const id of ["claimed", ...states.map(status => "old-" + status)]) assert.match((await f.send(id)).error ?? "", /no longer open/);
  await f.poll([message("answer", { author: "timing", quoted: "first-timing" })]);
  assert.deepEqual(f.waiting.map(c => c.status), ["open", "unknown", "handoff", "handoff"]);
  assert.deepEqual([f.sent, f.alerts.length], [[], 2]);
});

test("group adapter filters other groups, self, deleted and forwarded messages and checks the reply receipt", async () => {
  const group = "555555@g.us";
  const m = { ChatJID: group, MsgID: "abc", SenderJID: "user", Timestamp: new Date().toISOString(),
    FromMe: false, Text: "Need a paid engineer", Revoked: false, DeletedForMe: false, IsForwarded: false, Edited: false, ReactionToID: "" };
  const adapter = whatsapp(async args => {
    assert.ok(args.includes(group));
    if (args.includes("list")) return { success: true, data: { messages: [
      { ...m, ChatName: "Example Builders" }, { ...m, ChatJID: "other" }, { ...m, FromMe: true }, { ...m, Revoked: true }, { ...m, IsForwarded: true },
    ] } };
    return { success: true, data: { sent: true, to: args.includes("bad") ? "other" : group, id: "confirmed" } };
  });
  assert.deepEqual((await adapter.read(group, signal)).map(row => row.chat), ["Example Builders"]);
  await assert.rejects(adapter.account(signal), /Check that wacli is installed/);
  assert.equal(await adapter.reply(group, "abc", "Thanks", signal), "confirmed");
  await assert.rejects(adapter.reply(group, "bad", "Thanks", signal));
});

test("LinkedIn checks the member, sends plain text and requires a publication receipt", async t => {
  assert.equal(linkedIn("wrong account", "test"), undefined);
  const publisher = linkedIn("member", "fixture")!;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).author, "urn:li:person:member");
    return new Response(null, { status: 201, headers: ++calls === 1 ? { "x-restli-id": "post" } : {} });
  });
  assert.equal(await publisher.publish("Hello", signal), "post");
  await assert.rejects(publisher.publish("Hello", signal));
});

test("social feeds rotate and reject boosts, private messages and candidate advertisements", async () => {
  const [first, second] = exploration([], []);
  const scan = startScan(1);
  scan.sources = [first!, second!].map(id => ({ id, name: id, count: 0, failed: false }));
  assert.ok(exploration([scan], []).every(id => id !== first && id !== second));
  const p = { id: "123", url: "https://mastodon.social/@example/123", content: "We are hiring a TypeScript engineer",
    created_at: new Date().toISOString(), visibility: "public", in_reply_to_id: null, reblog: null, account: { acct: "example" } };
  const results = await social("hiring").read(async () => [p, { ...p, reblog: {} }, { ...p, visibility: "private" },
    { ...p, content: "Looking for work #hiring" }]);
  assert.equal(results.length, 1);
  await assert.rejects(social("hiring").read(async () => ({ error: "offline" })));
});

test("unknown outcomes consume the rolling outreach limit and cannot be replayed", () => {
  const db = new Store(":memory:");
  try {
    assert.ok(db.claimOutreach("group-a", "test", 1, 1));
    db.recordDelivery("outreach-group-a", "unknown");
    assert.equal(db.claimOutreach("email-b", "test", 100, 1), false);
    assert.equal(db.claimOutreach("group-a", "test", 86_400_002, 1), false);
    assert.ok(db.claimOutreach("email-b", "test", 86_400_002, 1));
  } finally { db.close(); }
});
