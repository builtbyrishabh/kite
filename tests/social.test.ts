import assert from "node:assert/strict";
import { test } from "node:test";
import { jobSource } from "../src/integrations/sources/http.ts";
import { social } from "../src/integrations/sources/social.ts";

const signal = new AbortController().signal;
const feed = social("hiring");
const post = {
  id: "123", url: "https://mastodon.social/@example/123", uri: "https://mastodon.social/users/example/statuses/123",
  content: "We are hiring a TypeScript engineer", account: { acct: "example" },
  created_at: new Date(Date.now() - 60000).toISOString(), visibility: "public", reblog: null, in_reply_to_id: null,
};

test("Mastodon requires a buyer request even when every post carries the hiring tag", async () => {
  const tag = '<a href="https://mastodon.social/tags/hiring">#<span>hiring</span></a>';
  for (const text of [
    "", "A fascinating update on TypeScript!", "Hiring is broken", "Any companies hiring engineers?",
    "We're hiring!", "Hiring scams are on the rise.", "Hiring engineers should not be this difficult.",
    "<blockquote>We are hiring a TypeScript engineer.</blockquote>",
    "Looking for a TypeScript developer position.", "Need a new job as an engineer.",
    "Hiring manager tips for developers", "We're hiring a designer. Position filled.",
    "Looking for a developer. #ForHire", "We are hiring a writer. Unpaid.",
    "We're hiring a TypeScript developer. Send a deposit to apply.",
  ]) assert.deepEqual(await feed.read(async () => [{ ...post, content: text + " " + tag }]), [], text);
  const content = "🚀 We're " + tag + " a TypeScript engineer. Remote worldwide. Email jobs@example.test or DM @someone. " +
    "https://example.test/form Sample.example/contact +1 (555) 555-0101";
  const source = jobSource(feed, async (url, options) => {
    assert.equal(url, "https://mastodon.social/api/v1/timelines/tag/hiring?limit=40");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    return Response.json([{ ...post, content }]);
  });
  const [hire] = await source.fetch(signal);
  assert.equal(hire?.workMode, "remote");
  assert.match(hire.title, /TypeScript engineer/);
  assert.doesNotMatch([hire.title, hire.description, hire.company].join(" "), /@|example\.test|sample\.example|555/i);
  assert.equal(hire.invitation, undefined);
  const manager = await feed.read(async () => [{ ...post, content: "Our team is looking for a product manager." }]);
  assert.equal(manager[0]?.title, "looking for a product manager.");
});

test("Mastodon accepts a recent federated project only when the post, origin and account agree", async () => {
  const remote = { ...post, account: { acct: "studio@remote.example" },
    url: "https://remote.example/@studio/55", uri: "https://remote.example/users/studio/statuses/55",
    content: "<p>Need someone to fix a Next.js checkout. Paid contract, USD 60/hr.</p>" };
  const rows = await feed.read(async () => [
    remote, { ...remote, uri: "https://remote.example/users/studio/statuses/99" },
    { ...post, url: "https://mastodon.social.example/@example/123" },
    { ...post, url: "https://mastodon.social/@example/124" }, { ...post, url: "https://mastodon.social/@other/123" },
    { ...post, url: "https://mastodon.social/@example/123?next=https://example.test" },
    { ...post, quote: { state: "accepted" } }, { ...post, reblog: {} }, { ...post, in_reply_to_id: "2" },
    { ...post, account: { ...post.account, bot: true } }, { ...post, deleted_at: post.created_at },
    { ...post, visibility: "unlisted" }, { ...post, created_at: new Date(Date.now() - 8 * 86_400_000).toISOString() },
    { ...post, created_at: new Date(Date.now() + 60_000).toISOString() },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.url, remote.url);
  assert.equal(rows[0]?.kind, "contract");
  assert.equal(rows[0]?.salary?.min, 60);
});

test("Mastodon rechecks a public status by its local ID and keeps outages distinct from withdrawals", async () => {
  function verify(response: Response) {
    return jobSource(feed, async url => {
      assert.equal(url, "https://mastodon.social/api/v1/statuses/123");
      return response;
    }).verify!("123", signal);
  }
  assert.equal((await verify(Response.json(post)))?.url, post.url);
  assert.equal(await verify(new Response(null, { status: 404 })), null);
  assert.equal(await verify(Response.json({ ...post, visibility: "private" })), null);
  assert.equal(await verify(Response.json({ ...post, deleted_at: post.created_at })), null);
  await assert.rejects(verify(new Response(null, { status: 429 })), /429/);
  await assert.rejects(verify(Response.json({ ...post, id: "456" })), /confirm/);
  await assert.rejects(verify(Response.json({ id: "123", visibility: "public" })), /confirm/);
  const bad = jobSource(feed, async () => assert.fail("Invalid ID reached the transport"));
  await assert.rejects(bad.verify!("../123", signal), /identifier/);
});
