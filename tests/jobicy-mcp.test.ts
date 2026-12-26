import assert from "node:assert/strict";
import { test } from "node:test";
import { jobicyMcp } from "../src/integrations/sources/jobicy-mcp.ts";
import { parseJobicy } from "../src/integrations/sources/jobicy.ts";

const signal = new AbortController().signal;
const protocolVersion = "2025-06-18";
const start = {
  jsonrpc: "2.0", id: 1,
  result: { protocolVersion, serverInfo: { name: "Jobicy Remote Jobs" }, capabilities: { tools: {} } },
};
const ready = () => new Response(null, { status: 202 });
const job = {
  id: 42, url: "https://jobicy.com/jobs/42", companyName: "Fictional Studio", jobTitle: "QA Engineer",
  jobGeo: "Worldwide", jobTypeSlugs: ["contract"], jobDescription: "<p>Test the checkout flow.</p>",
  pubDate: "2026-09-01T10:00:00Z", expiryDate: "2026-09-01T10:30:00Z",
};
function page(jobs: unknown[]) {
  return { jsonrpc: "2.0", id: 2, result: {
    content: [{ type: "text", text: "Untrusted alternative content" }],
    structuredContent: { jobs, jobCount: jobs.length, hasMore: true, nextCursor: "ignored" },
  } };
}

function stream(message: unknown) {
  const data = JSON.stringify(message, null, 2).split("\n").map(line => "data: " + line).join("\r\n");
  return new Response(": heartbeat\r\n\r\nevent: message\r\n" + data + "\r\n\r\n",
    { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

test("one anonymous Jobicy MCP handshake and read-only call handles JSON and streamed jobs", async t => {
  const deadlines = t.mock.method(AbortSignal, "timeout");
  for (const reply of [stream, (payload: unknown) => Response.json(payload)]) {
    const requests: RequestInit[] = [];
    let now = Date.parse(job.pubDate);
    const source = jobicyMcp({ term: "  C++ & QA  " }, async (url, options) => {
      assert.equal(url, "https://jobicy.com/mcp");
      assert.equal(options.method, "POST");
      assert.equal(options.credentials, "omit");
      assert.equal(options.redirect, "error");
      assert.equal(options.cache, "no-store");
      const headers = new Headers(options.headers);
      assert.equal(headers.get("accept"), "application/json, text/event-stream");
      assert.equal(headers.get("content-type"), "application/json");
      assert.equal(headers.get("mcp-protocol-version"), protocolVersion);
      assert.equal(headers.has("authorization"), false);
      assert.ok(options.signal);
      requests.push(options);
      const step = requests.length % 3;
      if (step === 1) return reply(start);
      if (step === 2) return ready();
      return reply(page([job, job, { ...job, url: "https://jobicy.com.invalid/jobs/42" }]));
    }, () => now);
    assert.equal(source.id, "jobicy-mcp");
    assert.equal(source.name, "Jobicy · MCP");
    assert.equal(source.website, "https://jobicy.com");
    const [first, second] = await Promise.all([source.fetch(signal), source.fetch(signal)]);
    assert.deepEqual(first, parseJobicy({ jobs: [job] }));
    assert.equal(first[0]?.externalId, "42");
    assert.equal(first[0]?.description, "Test the checkout flow.");
    first[0]!.skills.push("modified");
    assert.deepEqual(second[0]?.skills, []);
    assert.deepEqual(requests.map(r => JSON.parse(String(r.body))), [
      { jsonrpc: "2.0", method: "initialize", id: 1, params: {
        protocolVersion, capabilities: {}, clientInfo: { name: "Kite", version: "0.1.0" },
      } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "tools/call", id: 2, params: { name: "get_jobs", arguments: { count: 25, tag: "C++ & QA" } } },
    ]);
    assert.equal(new Set(requests.map(r => r.signal)).size, 1);
    now = Date.parse(job.expiryDate);
    assert.deepEqual(await source.fetch(signal), []);
    assert.equal(requests.length, 3);
    now += 1_800_000;
    await source.fetch(signal);
    assert.equal(requests.length, 6);
  }
  assert.deepEqual(deadlines.mock.calls.map(call => call.arguments[0]), [35_000, 35_000, 35_000, 35_000]);
});

test("a client search in India uses coarse region and employment filters in addition to the public phrase", async () => {
  const source = jobicyMcp({ term: "Design", country: "IN", projectsOnly: true }, async (_, options) => {
    const message = JSON.parse(String(options.body));
    if (message.method === "initialize") return stream(start);
    if (message.method === "notifications/initialized") return ready();
    assert.deepEqual(message.params, {
      name: "get_jobs", arguments: { count: 25, tag: "Design", geo: "india,apac,anywhere", type: "contract,part-time" },
    });
    return stream(page([]));
  });
  assert.deepEqual(await source.fetch(signal), []);
});

test("invalid phrases and unsuccessful handshakes never reach get_jobs", async () => {
  for (const tag of ["", "x", "a".repeat(81), "https://example.test", "test@example.test", "555 123 4567"]) {
    assert.throws(() => jobicyMcp({ term: tag }, async () => assert.fail()), /public/);
  }
  for (const invalid of [
    { ...start, id: 2 }, { ...start, result: { ...start.result, capabilities: {} } },
    { ...start, result: { ...start.result, protocolVersion: "unsupported" } },
    { ...start, result: { ...start.result, serverInfo: { name: "Other" } } },
  ]) {
    let calls = 0;
    const source = jobicyMcp({ term: "Design" }, async () => { calls++; return stream(invalid); });
    await assert.rejects(source.fetch(signal), /capabilities/);
    assert.equal(calls, 1);
  }
  const session = Response.json(start, { headers: { "mcp-session-id": "unsupported" } });
  await assert.rejects(jobicyMcp({ term: "Design" }, async () => session).fetch(signal), /Unsupported/);
  let calls = 0;
  const source = jobicyMcp({ term: "Design" }, async () => ++calls === 1 ? stream(start) : Response.json({}));
  await assert.rejects(source.fetch(signal), /initialization/);
  assert.equal(calls, 2);
});

test("an empty jobs page succeeds while malformed, oversized and failed responses stay out of the feed", async () => {
  const read = (response: Response, confirmed = ready()) => {
    const replies = [stream(start), confirmed, response];
    return jobicyMcp({ term: "Design" }, async () => replies.shift()!).fetch(signal);
  };
  assert.deepEqual(await read(stream(page([]))), []);
  const reset = new ReadableStream({ start(controller) { controller.error(new Error("Connection reset.")); } });
  assert.deepEqual(await read(stream(page([])), new Response(reset, { status: 202 })), []);
  for (const response of [
    stream({ ...page([]), id: 3 }), stream({ ...page([]), result: { ...page([]).result, isError: true } }),
    Response.json({ jsonrpc: "2.0", id: 2, error: { message: "sensitive" } }),
    stream({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "sensitive" }] } }),
    stream(page([{ unexpected: true }])), stream(page(Array(26).fill(job))),
    new Response("data: sensitive\n\n", { headers: { "content-type": "text/event-stream" } }),
    new Response("sensitive", { headers: { "content-type": "text/html" } }),
  ]) await assert.rejects(read(response), (error: Error) => !error.message.includes("sensitive"));
  const body = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); } });
  await assert.rejects(read(new Response(body, { headers: { "content-type": "text/event-stream" } })), /download limit/);
});

test("cancellation stops the handshake and a 429 or 503 pauses the entire exchange", async () => {
  const controller = new AbortController();
  let calls = 0;
  const cancelled = jobicyMcp({ term: "QA" }, async () => { calls++; controller.abort(); return stream(start); });
  await assert.rejects(cancelled.fetch(AbortSignal.abort()), { name: "AbortError" });
  await assert.rejects(cancelled.fetch(controller.signal), { name: "AbortError" });
  assert.equal(calls, 1);

  for (const [status, phase] of [[429, 1], [503, 2], [429, 3]] as const) {
    let now = 0, attempt = 0;
    const recovery = [stream(start), ready(), stream(page([]))];
    const source = jobicyMcp({ term: "QA" }, async () => {
      if (++attempt === phase) return new Response(null, { status, headers: { "retry-after": "60" } });
      if (attempt > phase) return recovery.shift()!;
      return attempt === 1 ? stream(start) : ready();
    }, () => now);
    await assert.rejects(source.fetch(signal), new RegExp("HTTP " + status));
    now = 59_999;
    await assert.rejects(source.fetch(signal), /pause/);
    assert.equal(attempt, phase);
    now = 60_000;
    assert.deepEqual(await source.fetch(signal), []);
    assert.equal(attempt, phase + 3);
  }
});
