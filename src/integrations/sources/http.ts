import { readJson } from "../body.ts";
import { withDeadline } from "../deadline.ts";
import { SourceError, type JobSource, type Listing } from "../../core/ports.ts";

export type Transport = (url: string, options: RequestInit) => Promise<Response>;
export type GetJson = (url: string) => Promise<unknown>;
export interface PublicFeed<Row> extends Pick<JobSource, "id" | "name" | "website"> {
  cacheHours?: number;
  pollTimeoutMs?: number;
  read(get: GetJson): Promise<Row[]>;
  lookup?(externalId: string, get: GetJson): Promise<Row | null>;
}

export interface Feed extends PublicFeed<Listing>, Pick<JobSource, "complete"> {}

const hour = 60 * 60_000;

export function retryAfter(headers: Headers, now: number) {
  const retry = headers.get("retry-after") ?? "";
  const date = /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry);
  return Number.isFinite(date) && date > now ? date : now + 60_000;
}

// One request to a service that the user set up. Errors name the service and never repeat what it answered.
// "inspect" sees every response first. It can note a pause and say what a failed status means.
export async function ask(name: string, transport: Transport, url: string, options: RequestInit & { signal: AbortSignal },
  inspect: (response: Response) => string | undefined): Promise<unknown> {
  const { signal } = options;
  const response = await transport(url, { ...options, credentials: "omit", redirect: "error", cache: "no-store" }).catch(() => {
    signal.throwIfAborted();
    throw new SourceError(`Could not reach ${name}. Check your connection.`);
  });
  const problem = inspect(response);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new SourceError(problem ?? `${name} returned HTTP ${response.status}.`);
  }
  const data = await readJson(response).catch(() => {
    signal.throwIfAborted();
    throw new SourceError(`Could not read ${name}’s response. Try again later.`);
  });
  signal.throwIfAborted();
  return data;
}

// One instance per feed. A manual refresh reuses the most recent successful poll.
export function jobSource(feed: Feed, transport: Transport, now = Date.now): JobSource {
  return {
    ...publicSource(feed, transport, now, row => !row.expiresAt || Date.parse(row.expiresAt) > now()),
    complete: feed.complete,
  };
}

export function publicSource<Row>(feed: PublicFeed<Row>, transport: Transport, now = Date.now,
  current?: (row: Row) => boolean) {
  let cached: { until: number; rows: Row[] } | undefined;
  let pending: Promise<Row[]> | undefined;
  let retryAt = 0;

  function client(timeout: AbortSignal, single = false): GetJson {
    return async (url) => {
      timeout.throwIfAborted();
      if (retryAt > now()) throw new Error(`${feed.name} requested a pause before the next poll.`);
      const response = await transport(url, {
        signal: timeout,
        redirect: "error",
        credentials: "omit",
        headers: { accept: "application/json" },
      });
      if (!response.ok) {
        if (response.status === 429 || response.status === 503) {
          retryAt = retryAfter(response.headers, now());
        }
        await response.body?.cancel();
        if (single && (response.status === 410 || response.status === 404)) return null;
        throw new Error(`${feed.name} returned HTTP ${response.status}.`);
      }
      return readJson(response);
    };
  }

  async function poll(signal: AbortSignal) {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(feed.pollTimeoutMs ?? 15_000)]);
    const rows = await withDeadline(timeout, () => feed.read(client(timeout)));
    timeout.throwIfAborted();
    cached = { rows, until: now() + (feed.cacheHours ?? 1) * hour };
    return rows;
  }

  const lookup = feed.lookup;
  const checks = new Map<string, { until: number; value: Row | null }>();
  return {
    verify: lookup && (async (id: string, signal: AbortSignal) => {
      signal.throwIfAborted();
      const checked = checks.get(id);
      if (checked && checked.until > now()) return structuredClone(checked.value);
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
      const value = await withDeadline(timeout, () => lookup(id, client(timeout, true)));
      if (checks.size >= 100) checks.clear();
      checks.set(id, { value, until: now() + 15 * 60_000 });
      return structuredClone(value);
    }),
    id: feed.id, name: feed.name, website: feed.website,
    async fetch(signal: AbortSignal) {
      signal.throwIfAborted();
      if (retryAt > now()) throw new Error(`${feed.name} requested a pause before the next poll.`);
      let rows: Row[];
      if (cached && cached.until > now()) {
        rows = cached.rows;
      } else {
        pending ??= poll(signal).finally(() => { pending = undefined; });
        rows = await pending;
      }
      signal.throwIfAborted();
      return structuredClone(current ? rows.filter(current) : rows);
    },
  };
}
