import { Resolver } from "node:dns/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request, type RequestOptions } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { PassThrough, pipeline } from "node:stream";
import { createBrotliDecompress, createGunzip } from "node:zlib";
import { Parser } from "htmlparser2";
import { SourceError } from "../../core/ports.ts";
import { link } from "../sources/normalize.ts";

export interface PublicPage {
  url: string; // After redirects
  type: "text/html" | "text/plain";
  body: string;
}

// The two system calls a test replaces. Every check below runs on what they return.
export interface Network {
  dns(): {
    resolve4(host: string): Promise<string[]>;
    resolve6(host: string): Promise<string[]>;
    cancel(): void;
  };
  request(url: URL, options: RequestOptions, onResponse: (response: IncomingMessage) => void): ClientRequest;
}

const system: Network = { dns: () => new Resolver(), request };
const timeLimit = 10_000;
const byteLimit = 1024 * 1024;
const redirectLimit = 3;

const specialHost = /\.(?:alt|arpa|corp|example|home|internal|invalid|lan|local|localdomain|localhost|onion|test)$/;

const globalUnicast = new BlockList();
globalUnicast.addSubnet("2000::", 3, "ipv6");

// From the IANA special-purpose address registries.
const special = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) special.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["2001::", 23], // Teredo, benchmarking and other protocol assignments
  ["2001:db8::", 32], ["3fff::", 20], // Documentation
  ["2002::", 16], // 6to4
] as const) special.addSubnet(network, prefix, "ipv6");

// Mapped, compatible and NAT64 forms of IPv4 are all outside 2000::/3.
export function publicAddress(address: string) {
  switch (isIP(address)) {
    case 4: return !special.check(address, "ipv4");
    case 6: return globalUnicast.check(address, "ipv6") && !special.check(address, "ipv6");
    default: return false;
  }
}

export function publicUrl(value: string) {
  const url = link.safeParse(value).success ? URL.parse(value) : null;
  if (!url || specialHost.test(url.hostname)) return;
  url.hash = "";
  return url;
}

// Without a public suffix list, a.co.uk and b.co.uk look related. Only the www form of a host is the same site.
function sameSite(a: URL, b: URL) {
  return a.hostname.replace(/^www\./, "") === b.hostname.replace(/^www\./, "");
}

// Where a link or redirect leads, if it stays on the site. Many sites still write http, which Kite never requests.
export function siteUrl(site: URL, target: URL | null) {
  if (target && sameSite(site, target)) return publicUrl(target.href.replace(/^http:/, "https:"));
}

function noRecords(error: NodeJS.ErrnoException): string[] {
  if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
  throw error;
}

async function resolve(network: Network, host: string, signal: AbortSignal) {
  const dns = network.dns();
  const cancel = () => dns.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const addresses = (await Promise.all([
      dns.resolve4(host).catch(noRecords), dns.resolve6(host).catch(noRecords),
    ])).flat();
    signal.throwIfAborted();
    if (!addresses.length) throw new SourceError("This website could not be found.");
    if (!addresses.every(publicAddress)) throw new SourceError("This website is not on the public internet.");
    return addresses;
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

function open(network: Network, url: URL, addresses: string[], signal: AbortSignal) {
  const records = addresses.map(address => ({ address, family: isIP(address) }));
  // The name was resolved and checked already. A second lookup could return a different address.
  const lookup: LookupFunction = (_host, options, done) => {
    if (options.all) done(null, records);
    else done(null, records[0]!.address, records[0]!.family);
  };
  return new Promise<IncomingMessage>((onResponse, reject) => {
    const request = network.request(url, {
      agent: false, // The shared agent may use a proxy from the environment.
      lookup, signal,
      headers: { accept: "text/html, text/plain", "accept-encoding": "gzip, br", "user-agent": "Mozilla/5.0 (compatible)" },
    }, onResponse);
    // The request itself waits for the TLS handshake, so an unexpected server never receives it.
    request.on("socket", socket => socket.once("connect", () => {
      if (!addresses.includes(socket.remoteAddress ?? "")) {
        request.destroy(new SourceError("This website is not on the public internet."));
      }
    }));
    request.on("error", reject);
    request.end();
  });
}

function decompressor(encoding = "identity") {
  switch (encoding.toLowerCase()) {
    case "identity": return new PassThrough();
    case "gzip": return createGunzip();
    case "br": return createBrotliDecompress();
    default: throw new SourceError("This website sent a page Kite cannot read.");
  }
}

const marks = [["\xef\xbb\xbf", "utf-8"], ["\xfe\xff", "utf-16be"], ["\xff\xfe", "utf-16le"]] as const;

// Browsers look for the declaration in the first 1024 bytes.
function declaredCharset(bytes: Buffer) {
  let found: string | undefined;
  new Parser({
    onopentag(tag, { charset, content = "", "http-equiv": header }) {
      if (tag !== "meta") return;
      const typed = header?.toLowerCase() === "content-type" ? /charset\s*=\s*["']?([^\s"';]+)/i.exec(content)?.[1] : undefined;
      found ??= charset ?? typed;
    },
  }).end(bytes.toString("latin1", 0, 1024));
  // The declaration was readable byte by byte, so the page is not UTF-16.
  return found && new TextDecoder(found).encoding.startsWith("utf-16") ? "utf-8" : found;
}

async function readPage(response: IncomingMessage): Promise<Omit<PublicPage, "url">> {
  if (response.statusCode !== 200) throw new SourceError(`This website returned HTTP ${response.statusCode}.`);
  const [type, ...parameters] = (response.headers["content-type"] ?? "").toLowerCase().split(";").map(part => part.trim());
  if (type !== "text/html" && type !== "text/plain") throw new SourceError("This address is not a web page.");
  const charset = parameters.find(part => part.startsWith("charset="))?.slice(8).replaceAll('"', "");
  const chunks: Buffer[] = [];
  let size = 0;
  // A failed or cancelled response ends the loop with its error, so the callback has nothing to add.
  const stream: AsyncIterable<Buffer> = pipeline(response, decompressor(response.headers["content-encoding"]), () => {});
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > byteLimit) throw new SourceError("This page is too large to read.");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const marked = marks.find(([mark]) => bytes.toString("latin1", 0, 3).startsWith(mark))?.[1];
  const encoding = marked ?? charset ?? (type === "text/html" ? declaredCharset(bytes) : undefined);
  // A replacement character could hide the start of an address, so the whole page has to decode.
  return { type, body: new TextDecoder(encoding, { fatal: true }).decode(bytes) };
}

async function follow(network: Network, address: string, signal: AbortSignal): Promise<PublicPage> {
  const start = publicUrl(address);
  if (!start) throw new SourceError("Kite only reads public HTTPS websites.");
  let url = start;
  for (let redirects = 0; redirects <= redirectLimit; redirects++) {
    const addresses = await resolve(network, url.hostname, signal);
    const response = await open(network, url, addresses, signal);
    try {
      if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) {
        return { url: url.href, ...await readPage(response) };
      }
      const next = siteUrl(start, URL.parse(response.headers.location ?? "", url));
      if (!next) throw new SourceError("This website redirects to an address Kite will not follow.");
      url = next;
    } finally {
      response.destroy();
    }
  }
  throw new SourceError("This website redirects too many times.");
}

// Reads one page from an untrusted address without reaching a private network or identifying the user.
export async function fetchPublicPage(url: string, signal: AbortSignal, network = system): Promise<PublicPage> {
  signal.throwIfAborted();
  const timeout = AbortSignal.timeout(timeLimit);
  try {
    return await follow(network, url, AbortSignal.any([signal, timeout]));
  } catch (error) {
    signal.throwIfAborted();
    if (timeout.aborted) throw new SourceError("This website took too long to answer.");
    // System errors name addresses and ports, so they stay here.
    throw error instanceof SourceError ? error : new SourceError("This website could not be read.");
  }
}
