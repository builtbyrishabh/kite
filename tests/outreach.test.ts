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
import { qualifyGroup } from "../src/core/group.ts";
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
const group = { id: "555555@g.us", account: fingerprint("linked"), since: 1 };
const ask: GroupMessage = { id: "ask", author: "buyer", at: 2 * hour, text: "Need a paid TypeScript developer" };

function groupDesk(t: TestContext, reply = async (id: string, _signal: AbortSignal) => "reply-" + id) {
  const dir = mkdtempSync(join(tmpdir(), "kite-group-"));
  const file = join(dir, "test.sqlite");
  let db = new Store(file);
  db.configure(initialSettings("demo", true));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const replies: string[] = [];
  const alerts: string[] = [];
  return {
    replies, alerts, file,
    get db() { return db; },
    get status() { return db.list("conversations").map(c => c.status); },
    restart() { db.close(); db = new Store(file); },
    poll(messages: GroupMessage[], now = Math.max(...messages.map(m => m.at)), target = group, account = "linked") {
      db.allow({ group: target });
      return qualifyGroup({
        async account() { return account; }, async read() { return messages; },
        reply(to, id, _text, signal) { replies.push(to === group.id ? id : to + "/" + id); return reply(id, signal); },
      }, target, db, ["TypeScript"], now, signal, (title, detail) => {
        if (title === "WhatsApp reply needs you") alerts.push(detail);
      });
    },
  };
}

test("Kite writes to a person in a group once, across restarts, later requests, a new account and a new sender ID", async t => {
  const f = groupDesk(t);
  await f.poll([ask]);
  f.restart();
  await f.poll([ask]);
  assert.deepEqual([f.replies, f.alerts, f.status], [["ask"], [], ["scope"]]);
  const later = { ...ask, id: "later", at: 48 * hour };
  await f.poll([later]);
  assert.deepEqual([f.replies, f.alerts.length, f.status], [["ask"], 1, ["handoff"]]);
  await f.poll([{ ...later, id: "again", at: later.at + 1 }], later.at + 1, { ...group, account: fingerprint("second") }, "second");
  assert.deepEqual([f.replies, f.alerts.length], [["ask"], 2]);

  // The first request is still on the page when the sender ID changes, and gone afterwards.
  const renamed = [ask, { ...later, id: "renamed", at: later.at + 2 }].map(m => ({ ...m, author: "buyer-renamed" }));
  await f.poll(renamed);
  await f.poll([{ ...renamed[1]!, id: "last", at: later.at + 3 }]);
  assert.deepEqual([f.replies, f.alerts.length], [["ask"], 4]);

  await f.poll([later, { ...later, id: "other", author: "studio" }]);
  await f.poll([later], later.at, { ...group, id: "666666@g.us" });
  assert.deepEqual(f.replies, ["ask", "other", "666666@g.us/later"]);
  assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /buyer|studio/);
});

for (const gap of [0, 1000]) test(`two requests ${gap} ms apart in one poll get one reply and the second reaches the user`, async t => {
  const f = groupDesk(t);
  const second = { ...ask, id: "second", at: ask.at + gap };
  await f.poll([ask, second]);
  await f.poll([ask, second]);
  assert.deepEqual([f.replies, f.status], [["ask"], ["handoff"]]);
  assert.deepEqual(f.alerts, ["TypeScript · New message. Check the group before responding."]);
});

test("every message after the first reply reaches the user once and is never answered", async t => {
  const f = groupDesk(t);
  await f.poll([ask]);
  const page = [ask];
  for (const [i, text] of ["never contact me again", "leave me alone", "pls stop", "Stop the build", "No thanks", "Sorted, thanks", "Thanks!",
    "Add scheduled exports", "How much will that cost?", "DM me", ask.text].entries()) {
    // Kite was closed for longer than the hour in which it answers requests.
    page.unshift({ id: "note-" + i, author: "buyer", at: ask.at + (i + 1) * 3 * hour, text, quoted: i % 2 ? "reply-ask" : undefined });
    const now = page[0]!.at + 2 * hour;
    await f.poll(page, now);
    f.restart();
    await f.poll(page, now + 1);
    assert.deepEqual([f.replies, f.alerts.length, f.status], [["ask"], i + 1, ["handoff"]], text);
  }
  await f.poll([{ id: "a", author: "buyer", at: 90 * hour, text: "Yes" }, { id: "b", author: "buyer", at: 90 * hour, text: "By May" }]);
  assert.match(f.alerts.at(-1) ?? "", /2 new messages/);
  assert.equal(f.alerts.length, 12);
});

test("a reply without a receipt counts as written, whether the call failed or Kite crashed", async t => {
  for (const crash of [true, false]) {
    const calling = Promise.withResolvers<void>();
    const f = groupDesk(t, () => { calling.resolve(); return crash ? new Promise(() => {}) : Promise.reject(new Error("Lost receipt")); });
    const poll = f.poll([ask]);
    await (crash ? calling.promise : poll);
    f.restart();
    assert.deepEqual([f.status, f.db.deliveries().map(d => d.status)], [["unknown"], ["unknown"]]);
    await f.poll([ask]);
    assert.deepEqual([f.replies, f.alerts, f.status], [["ask"], [], ["unknown"]]);
    await f.poll([{ ...ask, id: "later", at: 48 * hour }]);
    assert.deepEqual([f.replies, f.alerts.length, f.status], [["ask"], 1, ["handoff"]]);
  }
});

test("a claim that cannot be saved with its conversation sends nothing and leaves the request open", async t => {
  const f = groupDesk(t);
  t.mock.method(f.db, "put", () => { throw new Error("Disk full"); }, { times: 1 });
  await assert.rejects(f.poll([ask]), /Disk full/);
  assert.deepEqual([f.replies, f.db.deliveries()], [[], []]);
  await f.poll([ask]);
  assert.deepEqual(f.replies, ["ask"]);
});

test("before the first reply, a refusal within the hour means silence and a private contact request means the user", async t => {
  for (const text of ["Stop", "No bots please", "This is filled", "Not interested", "Please reply privately", "DM me"]) {
    const personal = /privately|DM/.test(text);
    for (const at of [ask.at - hour + 1, ask.at + 1000]) {
      const f = groupDesk(t);
      const page = [{ id: "note", author: "buyer", at, text }, ask, { ...ask, id: "quote", author: "reader", quoted: "ask" }];
      // The refusal can be older than an hour by the time Kite checks.
      for (const now of [ask.at + 1000, ask.at + hour - 1]) await f.poll(page, now);
      assert.deepEqual([f.replies, f.alerts.length], [[], personal ? 1 : 0], text);
      const later = { ...ask, id: "later", at: 5 * hour };
      await f.poll([...page, later]);
      assert.deepEqual([f.replies, f.alerts.length], personal ? [[], 2] : [["later"], 0], text);
    }
  }
});

test("a database from an earlier version keeps its stops, and nobody it knows gets a first reply", async t => {
  for (const status of ["scope", "timing", "handoff", "finished", "stopped", "unknown", "in the stop table"]) {
    const f = groupDesk(t);
    const old = new DatabaseSync(f.file);
    if (status === "in the stop table") {
      old.prepare("INSERT INTO group_stops VALUES(?)").run(fingerprint([group.id, group.account, "buyer"]));
    } else {
      const id = fingerprint([group.id, "old"]);
      old.prepare("INSERT INTO conversations VALUES(?,?)").run(id, JSON.stringify({ id, group: group.id, author: fingerprint([group.id, "buyer"]),
        skill: "TypeScript", at: 10, status, lastReply: "reply-old" }));
    }
    old.close();
    f.restart();
    await f.poll([{ id: "old", author: "buyer", at: 10, text: ask.text }, ask, { ...ask, id: "other", author: "studio" }]);
    assert.deepEqual(f.replies, ["other"], status);
    assert.equal(f.alerts.length, status === "in the stop table" ? 0 : 1, status);
  }
});

test("the sixth person of the day gets no reply and can still get a first one later", async t => {
  const f = groupDesk(t);
  const people = (at: number) => ["a", "b", "c", "d", "e", "f"].map(author => ({ ...ask, author, id: author + at, at }));
  await f.poll(people(hour));
  assert.equal(f.replies.length, 5);
  await f.poll(people(26 * hour));
  assert.deepEqual([f.replies.length, f.replies.at(-1), f.alerts.length], [6, "f" + 26 * hour, 5]);
});

test("a message from before the group was enabled is not a stop", async t => {
  const f = groupDesk(t);
  await f.poll([{ id: "old", author: "buyer", at: ask.at - 1, text: "Stop" }, ask], ask.at, { ...group, since: ask.at - 1 });
  assert.deepEqual(f.replies, ["ask"]);
});

test("group adapter filters other groups, self, deleted and forwarded messages and checks the reply receipt", async () => {
  const group = "555555@g.us";
  const m = { ChatJID: group, MsgID: "abc", SenderJID: "user", Timestamp: new Date().toISOString(),
    FromMe: false, Text: "Need a paid engineer", Revoked: false, DeletedForMe: false, IsForwarded: false, Edited: false, ReactionToID: "" };
  const adapter = whatsapp(async args => {
    assert.ok(args.includes(group));
    if (args.includes("list")) return { success: true, data: { messages: [
      m, { ...m, ChatJID: "other" }, { ...m, FromMe: true }, { ...m, Revoked: true }, { ...m, IsForwarded: true },
    ] } };
    return { success: true, data: { sent: true, to: args.includes("bad") ? "other" : group, id: "confirmed" } };
  });
  assert.equal((await adapter.read(group, signal)).length, 1);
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
