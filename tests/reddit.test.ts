import assert from "node:assert/strict";
import test from "node:test";
import { SourceError } from "../src/core/ports.ts";
import { reddit } from "../src/integrations/sources/reddit.ts";

const credentials = { clientId: "sample", clientSecret: "fictional", userAgent: "desktop:example.kite:v1 (by /u/example)" };
const signal = new AbortController().signal;
const token = { access_token: "test-token", token_type: "bearer", expires_in: 3600 };
const post = {
  id: "ab12", subreddit: "ExampleJobs", subreddit_type: "public", author: "fictional_buyer",
  title: "[Hiring] React developer", selftext: "Paid project. Write to apply@example.test",
  stickied: false, over_18: false, created_utc: 1800000000,
  url: "https://other.example", permalink: "//other.example/path",
};
function page(...posts: unknown[]) {
  return { kind: "Listing", data: { children: posts.map(data => ({ kind: "t3", data })) } };
}

test("Reddit sends credentials only to OAuth, reuses a token and always rereads public posts", async () => {
  const requests: { url: string; options: RequestInit }[] = [];
  let now = 1800000000000;
  const source = reddit(credentials, async (url, options) => {
    requests.push({ url, options });
    return Response.json(options.method === "POST" ? token : page(post, post));
  }, () => now);
  const rows = await source.read("exampleJobs", signal);
  assert.deepEqual(rows, [{
    id: "ab12", channel: "exampleJobs", title: post.title, text: "Paid project. Write to [contact in original post]",
    url: "https://www.reddit.com/r/exampleJobs/comments/ab12/", publishedAt: new Date(now).toISOString(),
  }]);
  now += 60_000;
  await source.read("second", signal);
  now += 3_600_000;
  await source.read("second", signal);
  assert.deepEqual(requests.map(({ url }) => url), [
    "https://www.reddit.com/api/v1/access_token",
    "https://oauth.reddit.com/r/exampleJobs/new?limit=100&raw_json=1",
    "https://oauth.reddit.com/r/second/new?limit=100&raw_json=1",
    "https://www.reddit.com/api/v1/access_token",
    "https://oauth.reddit.com/r/second/new?limit=100&raw_json=1",
  ]);
  for (const { url, options } of requests) {
    const headers = new Headers(options.headers);
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "omit");
    assert.equal(headers.get("user-agent"), credentials.userAgent);
    assert.ok(options.signal);
    if (url.startsWith("https://www.")) {
      assert.equal(headers.get("authorization"), "Basic " + Buffer.from("sample:fictional").toString("base64"));
      assert.deepEqual(Object.fromEntries(new URLSearchParams(String(options.body))), {
        grant_type: "client_credentials", scope: "read",
      });
    } else {
      assert.equal(headers.get("authorization"), "Bearer test-token");
      assert.equal(options.method, "GET");
      assert.equal(options.body, undefined);
    }
  }
});

test("Reddit skips unavailable posts and rejects malformed listings, unsafe paths and cancelled reads", async () => {
  const excluded = [
    { stickied: true }, { over_18: true }, { pinned: true }, { subreddit: "Other" }, { subreddit_type: "private" },
    { author: "[deleted]" }, { selftext: "[removed]" }, { title: "[deleted]" }, { removed_by_category: "moderator" },
    { created_utc: -1 }, { id: "../" }, { crosspost_parent: "t3_other" }, { promoted: true },
    { locked: true }, { archived: true }, { removed: true }, { quarantine: true },
  ];
  let calls = 0;
  let data: unknown = page(...excluded.map((value, i) => ({ ...post, id: String(i), ...value })), post);
  const source = reddit(credentials, async (_url, options) => {
    calls++;
    return Response.json(options.method === "POST" ? token : data);
  });
  for (const name of ["../all", "foo+bar", "foo?x=1", "a", "x".repeat(22), "All", "popular", "random", " abc "]) {
    await assert.rejects(source.read(name, signal), /community/i);
  }
  await assert.rejects(source.read("ExampleJobs", AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 0);
  assert.deepEqual((await source.read("ExampleJobs", signal)).map(row => row.id), ["ab12"]);
  data = page({ ...post, selftext: "Write to jobs%40example.test or https://example.test/private" });
  assert.equal((await source.read("ExampleJobs", signal))[0]?.text, "Write to [contact in original post] or [contact in original post]");
  data = page();
  assert.deepEqual(await source.read("ExampleJobs", signal), []);
  for (data of [{}, page({ unexpected: true }), { kind: "Listing", data: { children: "bad" } }]) {
    await assert.rejects(source.read("ExampleJobs", signal), /format/i);
  }
});

test("Reddit stops before reading a community when token exchange is cancelled or rate limited", async () => {
  const controller = new AbortController();
  let requests = 0;
  const source = reddit(credentials, async () => {
    requests++;
    if (requests === 1) {
      controller.abort();
      return Response.json(token);
    }
    return new Response("", { status: 503, headers: { "retry-after": new Date(180_000).toUTCString() } });
  }, () => 1000);
  await assert.rejects(source.read("first", controller.signal), { name: "AbortError" });
  await assert.rejects(source.read("second", signal), /503/);
  await assert.rejects(source.read("third", signal), /pause/i);
  assert.equal(requests, 2);
});

test("rate limits cover every selected community, including Retry-After and successful quota exhaustion", async () => {
  let now = 0;
  let reads = 0;
  const source = reddit(credentials, async (_url, options) => {
    if (options.method === "POST") return Response.json(token);
    reads++;
    if (reads === 1) return new Response("private details", { status: 429, headers: { "retry-after": "120" } });
    return Response.json(page(), { headers: { "x-ratelimit-remaining": "0.0", "x-ratelimit-reset": "90" } });
  }, () => now);
  await assert.rejects(source.read("first", signal), /429/);
  now = 119_999;
  await assert.rejects(source.read("second", signal), /pause/i);
  assert.equal(reads, 1);
  now++;
  assert.deepEqual(await source.read("second", signal), []);
  now += 89_999;
  await assert.rejects(source.read("third", signal), /pause/i);
  assert.equal(reads, 2);
  now++;
  assert.deepEqual(await source.read("third", signal), []);
});

test("Reddit errors never echo provider text, credentials, malformed tokens or transport failures", async () => {
  for (const [status, pattern] of [[401, /401/], [403, /403/], [404, /404/], [503, /503/]] as const) {
    let tokens = 0;
    const source = reddit(credentials, async (_url, options) => {
      if (options.method === "POST") { tokens++; return Response.json(token); }
      return new Response("fictional", { status });
    });
    await assert.rejects(source.read("example", signal), (error: Error) =>
      error instanceof SourceError && pattern.test(error.message) && !error.message.includes("fictional"));
    if (status === 401) {
      await assert.rejects(source.read("example", signal), /401/);
      assert.equal(tokens, 2);
    }
  }
  const stuck = new ReadableStream({ cancel() { return new Promise(() => {}); } });
  await assert.rejects(reddit(credentials, async () => new Response(stuck, { status: 401 })).read("example", signal), /401/);
  for (const transport of [
    async () => Response.json({ ...token, access_token: "fictional\nbad" }),
    async () => new Response("fictional", { status: 401 }),
    async () => new Response("fictional", { headers: { "content-type": "application/json" } }),
    async () => { throw new Error("fictional"); },
  ]) {
    await assert.rejects(reddit(credentials, transport).read("example", signal),
      (error: Error) => /Reddit/.test(error.message) && !error.message.includes("fictional"));
  }
});
