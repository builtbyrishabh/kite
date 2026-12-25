import { readJson } from "../body.ts";
import { withDeadline } from "../deadline.ts";
import { z } from "zod";
import { excludedSearchDomains, publicResult } from "../../core/sourcing.ts";
import { SourceError, type WebHit, type WebSearch } from "../../core/ports.ts";
import { retryAfter, type Transport } from "./http.ts";
import { field, plainText } from "./normalize.ts";

const limit = 8;
const page = z.object({ success: z.literal(true), data: z.object({ web: z.array(z.unknown()) }) });
const hit = z.object({ title: field, url: z.string().max(2000), description: z.string().max(5000).nullish() });

function snippet(raw: string) {
  return plainText(raw).replace(/\S+/g, word => /@|%40|https?:|www\.|mailto:/i.test(word) ? "[omitted]" : word);
}

function results(payload: unknown, key?: string): WebHit[] {
  const parsed = page.safeParse(payload).data;
  if (!parsed) throw new SourceError("Firecrawl did not return a web results page.");
  const rows = new Map<string, WebHit>();
  let valid = 0;
  for (const item of parsed.data.web.slice(0, limit)) {
    const row = hit.safeParse(item).data;
    if (!row) continue;
    valid++;
    if (!publicResult(row.url) || rows.has(row.url)) continue;
    const title = snippet(row.title), description = snippet(row.description ?? "");
    if (!title || (key && [title, description, row.url].some(s => s.includes(key)))) continue;
    rows.set(row.url, { title, url: row.url, description });
  }
  if (!valid && parsed.data.web.length) throw new SourceError("Unexpected Firecrawl result format.");
  return [...rows.values()];
}

export function firecrawl(key?: string, transport: Transport = fetch, now = Date.now): WebSearch {
  let retryAt = 0;
  return {
    async search(query, signal) {
      signal.throwIfAborted();
      if (key !== undefined && !/^[!-~]{1,512}$/.test(key)) throw new SourceError("Check your Firecrawl API key.");
      if (!query.trim() || query.length > 500 || /[@\p{Cc}]/u.test(query)) throw new SourceError("Enter a public search phrase.");
      if (retryAt > now()) throw new SourceError("Firecrawl requested a pause. Try again later.");
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      return withDeadline(timeout, async () => {
        let response: Response;
        try {
          response = await transport("https://api.firecrawl.dev/v2/search", {
            method: "POST", signal: timeout, redirect: "error", credentials: "omit", cache: "no-store",
            headers: {
              accept: "application/json", "content-type": "application/json",
              ...(key && { authorization: "Bearer " + key }),
            },
            body: JSON.stringify({
              query, limit, sources: ["web"], lane: "instant", domainTools: false,
              highlights: false, safe: true, excludeDomains: excludedSearchDomains, timeout: 12_000,
            }),
          });
        } catch {
          signal.throwIfAborted();
          throw new SourceError("Could not reach Firecrawl. Check your connection.");
        }
        if (!response.ok) {
          const { status } = response;
          if (status === 429 || status === 503) retryAt = retryAfter(response.headers, now());
          await response.body?.cancel().catch(() => {});
          if (status === 401 || status === 403) throw new SourceError(key
            ? "Firecrawl denied access. Check your API key and permissions."
            : "Firecrawl requires an API key on this network. Add one in Discover → Sources.");
          if (status === 402) throw new SourceError("Check your available Firecrawl credits.");
          if (status === 429) throw new SourceError("Firecrawl rate limit reached. Try again later.");
          throw new SourceError("Firecrawl returned HTTP " + status + ".");
        }
        let payload: unknown;
        try {
          payload = await readJson(response);
        } catch {
          signal.throwIfAborted();
          throw new SourceError("Could not read Firecrawl’s response. Try again later.");
        }
        timeout.throwIfAborted();
        return results(payload, key);
      });
    },
  };
}
