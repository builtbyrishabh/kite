import { test } from "node:test";
import assert from "node:assert/strict";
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

test("a stop from someone Kite never answered outlives the message window and the page", async () => {
  const hour = 3_600_000;
  const stop: GroupMessage = { id: "stop", author: "buyer", at: 1000, text: "Stop" };
  const ask: GroupMessage = { id: "ask", author: "buyer", at: 61_000, text: "Need a paid TypeScript developer" };
  const group = { id: "555555@g.us", account: fingerprint("linked"), since: 1 };
  for (const polls of [[stop.at + hour - 1, stop.at + hour], [stop.at + hour]]) {
    const db = new Store(":memory:");
    try {
      db.configure(initialSettings("demo", true));
      const replies: string[] = [];
      const poll = (messages: GroupMessage[], now: number, target = group, account = "linked") => qualifyGroup({
        async account() { return account; }, async read() { return messages; },
        async reply(to, id) { replies.push(to + "/" + id); return "reply-" + id; },
      }, target, db, ["TypeScript"], now, signal, () => {});
      for (const now of polls) await poll([stop, ask], now);
      assert.deepEqual(replies, []);

      // The stop has scrolled out of the latest messages.
      const at = 48 * hour;
      const later = { ...ask, id: "later", at };
      await poll([later], at);
      assert.deepEqual(replies, []);
      await poll([later, { ...later, id: "other", author: "studio" }], at);
      await poll([later], at, { ...group, id: "666666@g.us" });
      assert.deepEqual(replies, [group.id + "/other", "666666@g.us/later"]);
      await poll([later], at, { ...group, account: fingerprint("second") }, "second");
      assert.equal(replies.length, 3);
      assert.doesNotMatch(JSON.stringify(db.list("conversations")), /buyer|studio/);
    } finally { db.close(); }
  }
});

for (const before of ["no reply", "a reply", "an unconfirmed reply"]) {
  test(`after ${before}, only an explicit opt-out silences an author for good`, async () => {
    const hour = 3_600_000;
    const group = { id: "555555@g.us", account: fingerprint("linked"), since: 1 };
    async function answered(text: string) {
      const db = new Store(":memory:");
      try {
        db.configure(initialSettings("demo", true));
        const replies: string[] = [];
        const poll = (messages: GroupMessage[], now: number) => qualifyGroup({
          async account() { return "linked"; }, async read() { return messages; },
          async reply(_group, id) {
            if (id === "ask" && before === "an unconfirmed reply") throw new Error("Lost receipt");
            replies.push(id);
            return "reply-" + id;
          },
        }, group, db, ["TypeScript"], now, signal, () => {});
        const ask: GroupMessage = { id: "ask", author: "buyer", at: 1000, text: "Need a paid TypeScript developer" };
        if (before !== "no reply") await poll([ask], 1500);
        await poll([ask, { id: "note", author: "buyer", at: 2000, text }], 3000);
        assert.deepEqual(replies, before === "a reply" ? ["ask"] : [], text);
        await poll([{ ...ask, id: "later", at: 48 * hour }], 48 * hour);
        return replies.includes("later");
      } finally { db.close(); }
    }
    for (const text of ["Stop", "STOP!", "Please stop.", "Please stop replying", "Stop sending me messages", "Not for me. Stop, please", "stop 🙏",
      "unsubscribe", "Please unsubscribe me", "No bots please", "Can you stop messaging me", "Please do not contact me", "Don't contact me",
      "Don’t contact me again", "Don't reply to me"]) {
      assert.equal(await answered(text), false, text);
    }
    for (const text of ["Sorted, thanks", "This is closed", "I don't know", "I don’t know", "Found someone", "No thanks", "Not interested",
      "Stop by the office tomorrow", "We had to stop the last build", "It also needs an unsubscribe page"]) {
      assert.equal(await answered(text), true, text);
    }
  });
}

test("a message from before the group was enabled is not a stop", async () => {
  const db = new Store(":memory:");
  try {
    db.configure(initialSettings("demo", true));
    const group = { id: "555555@g.us", account: fingerprint("linked"), since: 5000 };
    let replies = 0;
    await qualifyGroup({
      async account() { return "linked"; },
      async read() {
        return [{ id: "old", author: "buyer", at: 5000, text: "Stop" },
          { id: "ask", author: "buyer", at: 5001, text: "Need a paid TypeScript developer" }];
      },
      async reply() { replies++; return "reply"; },
    }, group, db, ["TypeScript"], 6000, signal, () => {});
    assert.equal(replies, 1);
  } finally { db.close(); }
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
