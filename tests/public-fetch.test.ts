import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { createSocket } from "node:dgram";
import { Resolver } from "node:dns/promises";
import { once } from "node:events";
import type { IncomingMessage, RequestListener } from "node:http";
import https from "node:https";
import { createServer, type AddressInfo } from "node:net";
import test, { after, type TestContext } from "node:test";
import type { TLSSocket } from "node:tls";
import { brotliCompressSync, deflateSync, gzipSync } from "node:zlib";
import { SourceError } from "../src/core/ports.ts";
import { fetchPublicPage, publicAddress, publicUrl, type Network } from "../src/integrations/web/public-fetch.ts";

const signal = new AbortController().signal;
const home = "https://example.org/";
const address = "93.184.215.14";
const html = { "content-type": "text/html; charset=utf-8" };

// A throwaway certificate for example.org and www.example.org, so no key is stored in the repository.
function certificate() {
  const der = (tag: number, ...parts: Uint8Array[]) => {
    const body = Buffer.concat(parts);
    const size = body.length < 128 ? [body.length] : [0x82, body.length >> 8, body.length & 255];
    return Buffer.concat([Buffer.from([tag, ...size]), body]);
  };
  const hex = (value: string) => Buffer.from(value, "hex");
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const algorithm = der(0x30, der(6, hex("2a8648ce3d040302")));
  const name = der(0x30, der(0x31, der(0x30, der(6, hex("550403")), der(12, Buffer.from("example.org")))));
  const hosts = der(0x30, ...["example.org", "www.example.org"].map(host => der(0x82, Buffer.from(host))));
  const body = der(0x30, der(0xa0, der(2, hex("02"))), der(2, hex("01")), algorithm, name,
    der(0x30, ...["200101000000Z", "491231235959Z"].map(date => der(0x17, Buffer.from(date)))), name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, der(0x30, der(0x30, der(6, hex("551d11")), der(4, hosts)))));
  const cert = der(0x30, body, algorithm, der(3, hex("00"), sign("sha256", body, privateKey)));
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: `-----BEGIN CERTIFICATE-----\n${cert.toString("base64")}\n-----END CERTIFICATE-----\n`,
  };
}

const identity = certificate();
let handle: RequestListener = () => {};
const server = https.createServer(identity, (request, response) => handle(request, response));
server.listen(0, "127.0.0.1");
await once(server, "listening");
const { port } = server.address() as AddressInfo;
after(() => { server.closeAllConnections(); server.close(); });

function names(...records: string[]): ReturnType<Network["dns"]> {
  return {
    resolve4: async () => records.filter(record => !record.includes(":")),
    resolve6: async () => records.filter(record => record.includes(":")),
    cancel() {},
  };
}

// Real TLS and HTTP over loopback. Only the route changes: a checked address leads to the local server.
function site(respond: RequestListener, options: { dns?: Network["dns"]; arrivesAt?: string } = {}) {
  const requests: IncomingMessage[] = [];
  const routes: unknown[] = [];
  handle = (request, response) => { requests.push(request); respond(request, response); };
  const network: Network = {
    dns: options.dns ?? (() => names(address)),
    request(url, settings, onResponse) {
      const request = https.request(url, {
        ...settings, port, ca: identity.cert,
        lookup(host, query, done) {
          settings.lookup!(host, query, (error, found) => {
            routes.push(found);
            done(error, query.all ? [{ address: "127.0.0.1", family: 4 }] : "127.0.0.1", 4);
          });
        },
      }, onResponse);
      return request.once("socket", socket =>
        Object.defineProperty(socket, "remoteAddress", { value: options.arrivesAt ?? address }));
    },
  };
  return { requests, routes, read: (url = home, stop = signal) => fetchPublicPage(url, stop, network) };
}

async function idle() {
  const count = () => new Promise<number>((resolve, reject) =>
    server.getConnections((error, open) => error ? reject(error) : resolve(open)));
  for (let i = 0; i < 100 && await count(); i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(await count(), 0, "a socket stayed open");
}

test("only globally routable addresses are public, including IPv4 written inside IPv6", () => {
  for (const good of ["93.184.215.14", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.32.0.1", "192.0.1.1", "223.255.255.255",
    "2606:4700::1111", "2a00:1450:4001::1", "2001:200::1", "2001:4860:4860::8888", "2003::1"]) assert.equal(publicAddress(good), true, good);
  for (const bad of [
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.9.9.9", "169.254.169.254", "172.16.0.1", "172.31.255.255",
    "192.0.0.8", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.1",
    "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    "::", "::1", "fe80::1", "fec0::1", "fc00::1", "fd12::1", "ff02::1", "100::1", "4000::1", "5f00::1",
    "2001:db8::1", "3fff::1", "2001:2::1", "2001:10::1", "2001:20::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:93.184.215.14", "::10.0.0.1", "::ffff:0:10.0.0.1", "64:ff9b::10.0.0.1", "64:ff9b:1::a00:1",
    "2002:7f00:1::", "2002:a00:1::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "", "localhost", "127.1", "0x7f000001", "010.0.0.1",
  ]) assert.equal(publicAddress(bad), false, bad);
});

test("unsafe addresses are refused before any lookup", async () => {
  let lookups = 0;
  const page = site(() => {}, { dns: () => { lookups++; return names(address); } });
  for (const url of [
    "http://example.org/", "ftp://example.org/", "file:///etc/passwd", "data:text/html,hi", "javascript:alert(1)", "//example.org", "", "example.org",
    "https://example.org:8443/", "https://example.org:80/", "https://user@example.org/", "https://user:pass@example.org/", "https://:pass@example.org/",
    "https://93.184.215.14/", "https://127.1/", "https://2130706433/", "https://0x7f.0.0.1/", "https://017700000001/", "https://%31%32%37.0.0.1/",
    "https://[::1]/", "https://[2606:4700::1111]/", "https://[::ffff:127.0.0.1]/",
    "https://localhost/", "https://intranet/", "https://example.org./", "https://app.localhost/", "https://printer.local/", "https://db.internal/",
    "https://router.lan/", "https://nas.home/", "https://wiki.corp/", "https://router.home.arpa/", "https://site.test/", "https://site.example/",
    "https://site.invalid/", "https://site.onion/", "https://site.alt/", "https://PRINTER.LOCAL/", "https://example.org\\@site.test/",
    "https://example.org/" + "a".repeat(2048),
  ]) await assert.rejects(page.read(url), { message: "Kite only reads public HTTPS websites." }, url);
  assert.equal(lookups, 0);
  assert.equal(publicUrl("https://EXAMPLE.org:443/team?a=1#people")?.href, "https://example.org/team?a=1");
});

test("one private record among public ones refuses the site without connecting", async () => {
  for (const records of [[address, "10.0.0.1"], ["10.0.0.1", address], [address, "::1"], [address, "2606:4700::1111", "::ffff:10.0.0.1"], ["169.254.169.254"]]) {
    const page = site(() => {}, { dns: () => names(...records) });
    await assert.rejects(page.read(), { message: "This website is not on the public internet." });
    assert.equal(page.routes.length, 0);
  }
});

test("a missing record type is normal, but a failed lookup never counts as checked", async () => {
  const fail = (code: string) => async (): Promise<string[]> => { throw Object.assign(new Error("query " + code + " 10.0.0.53"), { code }); };
  const ok: RequestListener = (_request, response) => response.writeHead(200, html).end("Hello");
  assert.equal((await site(ok, { dns: () => ({ ...names(address), resolve6: fail("ENODATA") }) }).read()).body, "Hello");
  await assert.rejects(site(ok, { dns: () => ({ ...names(), resolve4: fail("ENOTFOUND"), resolve6: fail("ENOTFOUND") }) }).read(),
    { message: "This website could not be found." });
  for (const code of ["ESERVFAIL", "ETIMEOUT", "EREFUSED"]) {
    let cancelled = 0;
    const page = site(ok, { dns: () => ({ ...names(address), resolve6: fail(code), cancel() { cancelled++; } }) });
    await assert.rejects(page.read(), { message: "This website could not be read." });
    assert.equal(page.routes.length, 0);
    assert.equal(cancelled, 1);
  }
});

test("a page is read over verified TLS from a checked address, without identifying headers", async () => {
  const page = site((_request, response) => response.writeHead(200, { ...html, "set-cookie": "id=1" }).end("<p>Zażółć</p>"), {
    dns: () => names(address, "2606:4700::1111"),
  });
  assert.deepEqual(await page.read("https://example.org/team?a=1#people"), { url: "https://example.org/team?a=1", type: "text/html", body: "<p>Zażółć</p>" });
  await page.read();
  const [request, second] = page.requests;
  assert.equal(request!.method, "GET");
  assert.equal(request!.url, "/team?a=1");
  assert.equal((request!.socket as TLSSocket).servername, "example.org");
  for (const { headers } of [request!, second!]) {
    assert.deepEqual({ ...headers, host: undefined }, {
      accept: "text/html, text/plain", "accept-encoding": "gzip, br", "user-agent": "Mozilla/5.0 (compatible)", connection: "close", host: undefined,
    });
    assert.match(headers.host!, /^example\.org\b/);
  }
  assert.deepEqual(page.routes[0], [{ address, family: 4 }, { address: "2606:4700::1111", family: 6 }]);
  await idle();
});

test("a connection that lands on another address is dropped before the request is sent", async () => {
  for (const arrivesAt of ["127.0.0.1", "10.0.0.1", "93.184.215.15", "::ffff:127.0.0.1"]) {
    const page = site((_request, response) => response.writeHead(200, html).end("internal"), { arrivesAt });
    await assert.rejects(page.read(), { message: "This website is not on the public internet." });
    assert.equal(page.requests.length, 0);
  }
  await idle();
});

test("a certificate for another host is refused", async () => {
  const page = site((_request, response) => response.writeHead(200, html).end("wrong"));
  await assert.rejects(page.read("https://shop.example.org/"), { message: "This website could not be read." });
  assert.equal(page.requests.length, 0);
});

test("a proxy configured for the process is ignored", async () => {
  let proxied = 0;
  const proxy = createServer(socket => { proxied++; socket.destroy(); }).listen(0, "127.0.0.1");
  await once(proxy, "listening");
  const original = https.globalAgent;
  const proxyUrl = "http://127.0.0.1:" + (proxy.address() as AddressInfo).port;
  https.globalAgent = new https.Agent({ proxyEnv: { HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl } });
  try {
    assert.equal((await site((_request, response) => response.writeHead(200, html).end("direct")).read()).body, "direct");
    assert.equal(proxied, 0);
  } finally {
    https.globalAgent = original;
    proxy.close();
  }
});

test("redirects stay on the site, stop after three and check every hop again", async () => {
  const redirect = (path: string): RequestListener => (request, response) => {
    const step = Number(new URL(request.url!, home).searchParams.get("step"));
    if (step === 3) response.writeHead(200, html).end("done");
    else response.writeHead([301, 302, 307][step]!, { location: `https://${step % 2 ? "" : "www."}example.org${path}?step=${step + 1}#top` }).end();
  };
  let lookups: string[] = [];
  const dns = (): ReturnType<Network["dns"]> => ({ ...names(), resolve4: async host => { lookups.push(host); return [address]; } });
  assert.deepEqual(await site(redirect("/about"), { dns }).read(), { url: "https://www.example.org/about?step=3", type: "text/html", body: "done" });
  assert.deepEqual(lookups, ["example.org", "www.example.org", "example.org", "www.example.org"]);

  const loop = site((_request, response) => response.writeHead(308, { location: "/again" }).end());
  await assert.rejects(loop.read(), { message: "This website redirects too many times." });
  assert.equal(loop.requests.length, 4);

  let calls = 0;
  const rebound = site(redirect("/"), { dns: () => names(calls++ ? "10.0.0.1" : address) });
  await assert.rejects(rebound.read(), { message: "This website is not on the public internet." });
  assert.equal(rebound.requests.length, 1);

  for (const location of [
    "https://other.org/", "https://shop.example.org/", "https://org/", "https://example.org.evil.org/", "https://notexample.org/", "http://other.org/",
    "http://localhost/", "http://example.org:8080/", "http://user@example.org/", "https://example.org:8443/",
    "https://user@example.org/", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "//other.org/", "file:///etc/passwd", "https://",
  ]) {
    const page = site((_request, response) => response.writeHead(302, { location }).end());
    await assert.rejects(page.read(), { message: "This website redirects to an address Kite will not follow." }, location);
    assert.equal(page.requests.length, 1);
  }
  await idle();
});

test("a redirect through plain http continues over https and is checked again", async () => {
  const respond: RequestListener = (request, response) => {
    if (request.headers.host!.startsWith("www.")) response.writeHead(301, { location: "http://example.org:80/about#team" }).end();
    else response.writeHead(200, html).end("done");
  };
  const lookups: string[] = [];
  const page = site(respond, { dns: () => ({ ...names(), resolve4: async host => { lookups.push(host); return [address]; } }) });
  assert.deepEqual(await page.read("https://www.example.org/about"), { url: "https://example.org/about", type: "text/html", body: "done" });
  assert.deepEqual(lookups, ["www.example.org", "example.org"]);
  assert.deepEqual(page.requests.map(request => (request.socket as TLSSocket).encrypted), [true, true]);

  let calls = 0;
  const rebound = site(respond, { dns: () => names(calls++ ? "10.0.0.1" : address) });
  await assert.rejects(rebound.read("https://www.example.org/"), { message: "This website is not on the public internet." });
  assert.equal(rebound.requests.length, 1);

  const insecure = site((_request, response) => response.writeHead(302, { location: "http://example.org/" }).end());
  await assert.rejects(insecure.read(), { message: "This website redirects too many times." });
  await idle();
});

test("cancelling works during lookup, connection, headers and body, and closes the socket", async () => {
  const early = site(() => {}, { dns: () => assert.fail("looked up after cancelling") });
  await assert.rejects(early.read(home, AbortSignal.abort()), { name: "AbortError" });

  const lookup = new AbortController();
  const silent = createSocket("udp4", () => lookup.abort()).bind(0, "127.0.0.1");
  await once(silent, "listening");
  const waiting = site(() => {}, { dns: () => {
    const resolver = new Resolver();
    resolver.setServers(["127.0.0.1:" + silent.address().port]);
    return resolver;
  } });
  await assert.rejects(waiting.read(home, lookup.signal), { name: "AbortError" });
  assert.equal(waiting.routes.length, 0);
  silent.close();

  const connecting = new AbortController();
  const arriving = site(() => assert.fail("sent a request after cancelling"));
  server.once("connection", () => connecting.abort());
  await assert.rejects(arriving.read(home, connecting.signal), { name: "AbortError" });

  for (const respond of [
    () => {},
    (_request, response) => response.writeHead(200, html).write("<p>Half"),
    (_request, response) => response.writeHead(200, { ...html, "content-encoding": "gzip" }).write(gzipSync("x".repeat(5000)).subarray(0, 20)),
  ] satisfies RequestListener[]) {
    const reading = new AbortController();
    const page = site((request, response) => { respond(request, response); setTimeout(() => reading.abort(), 10); });
    await assert.rejects(page.read(home, reading.signal), { name: "AbortError" });
  }
  await idle();
});

test("one ten-second limit covers the whole read", async (t: TestContext) => {
  const limit = new AbortController();
  const timer = t.mock.method(AbortSignal, "timeout", () => limit.signal);
  const slow = site((request, response) => {
    if (request.url === "/") return void response.writeHead(302, { location: "/slow" }).end();
    response.writeHead(200, html).write("drip");
    setTimeout(() => limit.abort(), 10);
  });
  await assert.rejects(slow.read(), { message: "This website took too long to answer." });
  assert.deepEqual(timer.mock.calls.map(call => call.arguments), [[10_000]]);
  await idle();
});

test("the size limit counts decompressed bytes and stops while the page is still arriving", async () => {
  const mebibyte = 1024 * 1024;
  const send = (body: Buffer, encoding: string, end = true) => site((_request, response) => {
    response.writeHead(200, { ...html, "content-encoding": encoding });
    if (end) response.end(body);
    else response.write(body);
  }).read();
  for (const [encoding, compress] of [["identity", (body: Buffer) => body], ["gzip", gzipSync], ["br", brotliCompressSync]] as const) {
    assert.equal((await send(compress(Buffer.alloc(mebibyte, "a")), encoding)).body.length, mebibyte);
    // The server never finishes, so only a limit applied while streaming can reject.
    await assert.rejects(send(compress(Buffer.alloc(3 * mebibyte, "a")), encoding, false), { message: "This page is too large to read." });
  }
  await idle();
});

test("only complete HTML and plain text pages are accepted", async () => {
  const reply = (headers: Record<string, string>, body: string | Buffer = "x", status = 200) =>
    site((_request, response) => response.writeHead(status, headers).end(body)).read();
  assert.deepEqual(await reply({ "content-type": "Text/Plain" }, "Hi"), { url: home, type: "text/plain", body: "Hi" });
  assert.equal((await reply({ "content-type": 'text/html;charset="windows-1252"' }, Buffer.from([0x63, 0x61, 0x66, 0xe9]))).body, "café");
  for (const type of ["application/json", "application/xhtml+xml", "text/htmlx", "text/html, application/json", "text/css", "image/svg+xml", "text", ""]) {
    await assert.rejects(reply({ "content-type": type }), { message: "This address is not a web page." }, type);
  }
  await assert.rejects(reply({}), { message: "This address is not a web page." });
  for (const encoding of ["deflate", "gzip, gzip", "zstd", "x-gzip"]) {
    await assert.rejects(reply({ ...html, "content-encoding": encoding }, deflateSync("x")), { message: "This website sent a page Kite cannot read." });
  }
  for (const body of ["not gzip", gzipSync("Hello there").subarray(0, 12)]) {
    await assert.rejects(reply({ ...html, "content-encoding": "gzip" }, body), { message: "This website could not be read." });
  }
  await assert.rejects(reply({ "content-type": "text/html; charset=nonsense" }), { message: "This website could not be read." });
  for (const status of [204, 206, 304, 403, 404, 500]) await assert.rejects(reply(html, undefined, status), { message: `This website returned HTTP ${status}.` });
  await idle();
});

test("the page is decoded with the charset a browser would use, or refused", async () => {
  const reply = (body: string | Buffer, type = "text/html") => site((_request, response) => response.writeHead(200, { "content-type": type }).end(body)).read();
  const latin = (html: string) => Buffer.from(html, "latin1");
  const old = '<meta http-equiv=Content-Type content="text/html; charset=windows-1252">';
  for (const [body, type, expected] of [
    [latin("<meta charset=windows-1252>Müller"), "text/html", "Müller"],
    [latin(old + "Müller"), "text/html", "Müller"],
    [latin("<META CHARSET='ISO-8859-1'>Müller"), "text/html", "Müller"],
    [Buffer.from("Müller"), "text/html", "Müller"],
    [old + "Müller", "text/html; charset=utf-8", "Müller"],
    ["\ufeff" + old + "Müller", "text/html; charset=windows-1252", "Müller"],
    [Buffer.from("\ufeffMüller", "utf16le"), "text/html; charset=windows-1252", "Müller"],
    [Buffer.from("\ufeffMüller", "utf16le").swap16(), "text/html; charset=utf-8", "Müller"],
    ["<!-- <meta charset=windows-1252> --><script>'<meta charset=windows-1252>'</script>Müller", "text/html", "Müller"],
    ["<meta name=description content='text/html; charset=windows-1252'>Müller", "text/html", "Müller"],
    ["<meta charset=utf-16>Müller", "text/html", "Müller"],
    ["<meta charset=windows-1252>Müller", "text/plain", "Müller"],
  ] as const) assert.ok((await reply(body, type)).body.endsWith(expected), body.toString("latin1"));
  for (const [body, type] of [
    [latin("Müller"), "text/html"], [latin("Müller"), "text/html; charset=utf-8"], [latin("Müller"), "text/plain"],
    [latin("<meta charset=utf-8>Müller"), "text/html"], [latin("<meta charset=nonsense>Müller"), "text/html"],
    [latin(" ".repeat(1024) + "<meta charset=windows-1252>Müller"), "text/html"],
  ] as const) await assert.rejects(reply(body, type), { message: "This website could not be read." }, body.toString("latin1").trim());
  await idle();
});

test("a body longer than its declared length is cut there and closes the socket", async () => {
  const page = site((_request, response) => response.writeHead(200, { ...html, "content-length": 3 }).end("hello"));
  assert.equal((await page.read()).body, "hel");
  await idle();
});

test("a refused or redirected response that never ends is closed", async () => {
  for (const [status, headers] of [[404, html], [200, { "content-type": "video/mp4" }], [302, { location: "https://other.org/" }]] as const) {
    await assert.rejects(site((_request, response) => response.writeHead(status, headers).write("more")).read(), SourceError);
    await idle();
  }
});

test("connection failures reach the user without addresses, headers or page content", async () => {
  const cut: RequestListener = (_request, response) => {
    response.writeHead(200, { ...html, "x-secret": "header", "content-length": "500" }).write("private body");
    setTimeout(() => response.destroy(), 5);
  };
  for (const respond of [cut, (request => request.socket.destroy()) satisfies RequestListener]) {
    await assert.rejects(site(respond).read(), (error: unknown) => {
      assert.ok(error instanceof SourceError);
      assert.equal(error.message, "This website could not be read.");
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  await idle();
});
