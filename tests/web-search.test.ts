import assert from "node:assert/strict";
import test from "node:test";
import { SourceError } from "../src/core/ports.ts";
import { firecrawl } from "../src/integrations/sources/web-search.ts";

const signal = new AbortController().signal;
const query = '"Sample Company" (leadership OR "our team") -site:reddit.com';
const sample = { title: "Our team", description: "Meet the engineering group.", url: "https://example.test/team" };
const key = "fc-sample-fictional";
function page(...web: unknown[]) {
  return Response.json({ success: true, data: { web, tools: [{ ignored: true }] } });
}

test("a single keyless or authenticated search returns only standard web snippets", async () => {
  for (const credential of [undefined, key]) {
    const requests: { url: string; options: RequestInit }[] = [];
    const source = firecrawl(credential, async (url, options) => {
      requests.push({ url, options });
      return page({ ...sample, markdown: "untrusted extra content" }, sample, { url: "" });
    });
    assert.deepEqual(await source.search(query, signal), [sample]);
    assert.equal(requests.length, 1);
    const { url, options } = requests[0]!;
    assert.equal(url, "https://api.firecrawl.dev/v2/search");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal);
    assert.equal(new Headers(options.headers).get("authorization"), credential ? "Bearer " + key : null);
    const { excludeDomains, ...body } = JSON.parse(String(options.body));
    assert.ok(excludeDomains.includes("reddit.com") && excludeDomains.includes("linkedin.com"));
    assert.deepEqual(body, {
      query, limit: 8, sources: ["web"], lane: "instant", domainTools: false, highlights: false, safe: true, timeout: 12_000,
    });
  }
  const hits = Array.from({ length: 30 }, (_, i) => ({ ...sample, url: sample.url + "?page=" + i }));
  assert.deepEqual(await firecrawl(undefined, async () => page(...hits)).search(query, signal), hits.slice(0, 8));
});

test("search rejects private routes, malformed or redirected links, social networks and personal directories", async () => {
  const blocked = [
    "http://example.test", "https://localhost", "https://example.test:443/team", "https://example.test:999/team",
    "https://internal.local", "https://127.0.0.1", "https://user@example.test", "https://example.test/auth?token=secret",
    "https://example.test/login", "https://example.test/redir?url=https%3A%2F%2Fother.test", "https://example.test/%zz",
    "https://old.Reddit.com./r/example", "https://i.redd.it/post", "https://test.redditmedia.com", "https://reddit.com",
    "https://zoominfo.com/example", "https://www.linkedin.com/in/test", "https://x.com/example", "https://example.test/u/name",
    "https://example.test/team/individual", "https://example.test/%70rofile/employee", "https://example.test/%40name",
  ];
  for (let i = 0; i < blocked.length; i += 7) {
    const source = firecrawl(undefined, async () => page(...blocked.slice(i, i + 7).map(url => ({ ...sample, url })), sample));
    assert.deepEqual(await source.search(query, signal), [sample]);
  }
  const source = firecrawl(key, async () => page(
    { ...sample, title: "<b>Our team</b> team&#64;example.test", description: "Try https://example.test?token=private" },
    { ...sample, url: "https://example.test/" + key }, { ...sample, url: "https://example.test/careers", title: key },
  ));
  assert.deepEqual(await source.search(query, signal), [{ ...sample, title: "Our team [omitted]", description: "Try [omitted]" }]);
});

test("a missing or rejected key never causes a retry with another credential", async () => {
  let calls = 0;
  const denied = async () => { calls++; return new Response(key, { status: 403 }); };
  for (const invalid of ["", "   ", "key\ninjected"]) {
    await assert.rejects(firecrawl(invalid, denied).search(query, signal), /API key/);
  }
  await assert.rejects(firecrawl(undefined, denied).search(" ", signal), /phrase/);
  await assert.rejects(firecrawl(undefined, denied).search("x".repeat(501), signal), /phrase/);
  await assert.rejects(firecrawl(undefined, denied).search(query, AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 0);
  await assert.rejects(firecrawl(undefined, denied).search(query, signal), /requires an API key/);
  await assert.rejects(firecrawl(key, denied).search(query, signal), /permissions/);
  assert.equal(calls, 2);
});

test("empty web pages differ from malformed, oversized or failed responses and errors never echo private data", async () => {
  assert.deepEqual(await firecrawl(key, async () => page()).search(query, signal), []);
  for (const transport of [
    async () => page({ wrong: true }), async () => Response.json({ success: false, error: key }),
    async () => new Response(key, { status: 401 }), async () => new Response(key, { status: 402 }),
    async () => new Response(key, { headers: { "content-type": "application/json" } }),
    async () => Response.json({ success: true, data: { web: [sample] }, padding: "x".repeat(8 * 1024 * 1024) }),
    async () => { throw new Error(key); },
  ]) {
    await assert.rejects(firecrawl(key, transport).search(query, signal),
      (e: Error) => e instanceof SourceError && !e.message.includes(key));
  }
});

test("a rate limit pauses subsequent web searches until Retry-After elapses", async () => {
  let now = 0, calls = 0;
  const source = firecrawl(key, async () => {
    if (++calls === 1) return new Response("", { status: 429, headers: { "retry-after": "90" } });
    return page(sample);
  }, () => now);
  await assert.rejects(source.search(query, signal), /rate limit/);
  now = 89_999;
  await assert.rejects(source.search("other company", signal), /pause/);
  assert.equal(calls, 1);
  now++;
  assert.deepEqual(await source.search(query, signal), [sample]);
});
