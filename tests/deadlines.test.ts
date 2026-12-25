import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { createComposio } from "../src/integrations/composio/index.ts";
import { linkedIn } from "../src/integrations/linkedin.ts";
import { publicSource, type GetJson } from "../src/integrations/sources/http.ts";
import { reddit } from "../src/integrations/sources/reddit.ts";
import { firecrawl } from "../src/integrations/sources/web-search.ts";

setFlagsFromString("--expose-gc");
const collect: () => void = runInNewContext("gc");

const mail = createComposio({ userId: "demo", connectedAccountId: "ca_demo", apiKey: "fixture",
  digestRecipient: "demo@example.test" });
const credentials = { clientId: "demo", clientSecret: "fixture", userAgent: "example" };
const feed = { id: "fixture", name: "Fixture", website: "https://example.test",
  async read(get: GetJson) { return [await get("https://example.test")]; },
  async lookup(_id: string, get: GetJson) { return get("https://example.test"); } };
const reads: Record<string, (signal: AbortSignal) => Promise<unknown>> = {
  Gmail: signal => mail.readThread!("abc", signal),
  feed: signal => publicSource(feed, fetch).fetch(signal),
  lookup: signal => publicSource(feed, fetch).verify!("role", signal),
  Firecrawl: signal => firecrawl().search("design", signal),
  "Reddit token": signal => reddit(credentials).read("design", signal),
  "Reddit listing": signal => reddit(credentials, (url, init) => url.includes("access_token")
    ? Promise.resolve(Response.json({ token_type: "bearer", access_token: "fixture", expires_in: 3600 }))
    : fetch(url, init)).read("design", signal),
  LinkedIn: signal => linkedIn("demo", "fixture")!.publish("Hello", signal),
};

for (const [name, read] of Object.entries(reads)) {
  test(name + " respects the deadline and caller cancellation even when the transport ignores abort", { timeout: 5000 }, async t => {
    const server = createServer((_req, res) => {
      res.writeHead(name === "LinkedIn" ? 201 : 200, { "content-type": "application/json", "x-restli-id": "post" });
      res.write('{"data":');
    }).listen(0, "127.0.0.1");
    t.after(() => { server.close(); server.closeAllConnections(); });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const network = fetch;
    const url = "http://127.0.0.1:" + address.port;
    const caller = new AbortController();
    let holdHeaders = false;
    let bodies = 0;
    // Mock call logs would retain the request and its signal during forced GC.
    t.after(() => { globalThis.fetch = network; });
    globalThis.fetch = async () => {
      const response = await network(url);
      if (name !== "LinkedIn" || holdHeaders) setImmediate(() => {
        bodies++;
        collect();
        caller.abort();
      });
      // LinkedIn only needs headers. Also exercise a transport that hasn't returned them yet.
      if (holdHeaders) await response.text();
      return response;
    };
    if (name === "LinkedIn") {
      assert.equal(await read(new AbortController().signal), "post");
      holdHeaders = true;
    }
    await assert.rejects(read(caller.signal), name === "Gmail" ? /unavailable/ : { name: "AbortError" });
    assert.ok(caller.signal.aborted);
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = () => timeout(250);
    t.after(() => { AbortSignal.timeout = timeout; });
    const before = bodies;
    await assert.rejects(read(new AbortController().signal), name === "Gmail" ? /unavailable/ : { name: "TimeoutError" });
    assert.equal(bodies, before + 1);
  });
}
