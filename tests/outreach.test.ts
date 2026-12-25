import { test } from "node:test";
import assert from "node:assert/strict";
import { whatsapp } from "../src/integrations/whatsapp.ts";
import { linkedIn } from "../src/integrations/linkedin.ts";
import { applicationAddress } from "../src/integrations/sources/normalize.ts";
import { social } from "../src/integrations/sources/social.ts";
import { exploration } from "../src/integrations/sources/index.ts";
import { startScan } from "../src/core/discovery.ts";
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
