import { readJson } from "../body.ts";
import { withDeadline } from "../deadline.ts";
import { z } from "zod";
import { SourceError, type CommunityPost, type CommunitySource } from "../../core/ports.ts";
import { communityName } from "../../core/sourcing.ts";
import { retryAfter, type Transport } from "./http.ts";
import { field, plainText } from "./normalize.ts";

const oauth = z.object({
  access_token: z.string().regex(/^[a-zA-Z0-9._~+\/=-]{1,4096}$/),
  token_type: z.string().regex(/^bearer$/i), expires_in: z.number().int().positive(),
});
const listing = z.object({
  kind: z.literal("Listing"), data: z.object({ children: z.array(z.unknown()).max(100) }),
});
const post = z.object({
  kind: z.literal("t3"),
  data: z.object({
    id: z.string().regex(/^[a-z0-9]{1,16}$/), subreddit: field, subreddit_type: field,
    title: field, selftext: z.string().max(40_000), created_utc: z.number().positive().max(10_000_000_000),
    author: field.nullable(), over_18: z.boolean(), stickied: z.boolean(),
    pinned: z.boolean().optional(), promoted: z.boolean().nullish(), quarantine: z.boolean().optional(),
    removed: z.boolean().optional(), locked: z.boolean().optional(), archived: z.boolean().optional(),
    removed_by_category: z.string().nullish(), crosspost_parent: z.string().nullish(),
  }),
});

function visibleText(value: string) {
  return plainText(value).replace(/\S+/g, word =>
    /@|%40|https?:|www\.|\b(?:u|user)\/[\w-]+/i.test(word) ? "[contact in original post]" : word);
}

function posts(payload: unknown, channel: string): CommunityPost[] {
  const page = listing.safeParse(payload).data;
  if (!page) throw new SourceError("Unexpected Reddit listing format.");
  const rows = new Map<string, CommunityPost>();
  let valid = 0;
  const deleted = /^\[(?:removed|deleted)(?: by reddit)?\]$/i;
  for (const child of page.data.children) {
    const item = post.safeParse(child).data;
    if (!item) continue;
    const row = item.data;
    valid++;
    if (row.subreddit.toLowerCase() !== channel.toLowerCase() || row.subreddit_type !== "public"
      || row.over_18 || row.stickied || row.pinned || row.promoted || row.quarantine || row.crosspost_parent
      || row.removed || row.removed_by_category || row.locked || row.archived
      || !row.author || deleted.test(row.author) || deleted.test(row.title) || deleted.test(row.selftext.trim())) continue;
    const title = visibleText(row.title);
    if (!title) continue;
    rows.set(row.id, {
      id: row.id, channel, title, text: visibleText(row.selftext),
      url: "https://www.reddit.com/r/" + channel + "/comments/" + row.id + "/",
      publishedAt: new Date(row.created_utc * 1000).toISOString(),
    });
  }
  if (!valid && page.data.children.length) throw new SourceError("Unexpected Reddit post format.");
  return [...rows.values()];
}

type Credentials = { clientId: string; clientSecret: string; userAgent: string };

// Only the app token and rate-limit window are reused across community reads.
export function reddit(credentials: Credentials, transport: Transport = fetch, now = Date.now): CommunitySource {
  const { clientId, clientSecret, userAgent } = credentials;
  let token: { value: string; until: number } | undefined;
  let retryAt = 0;

  async function request(signal: AbortSignal, feed?: { channel: string; bearer: string }) {
    signal.throwIfAborted();
    if (retryAt > now()) throw new SourceError("Reddit requested a pause. Try again later.");
    const url = feed ? "https://oauth.reddit.com/r/" + feed.channel + "/new?limit=100&raw_json=1"
      : "https://www.reddit.com/api/v1/access_token";
    let response: Response;
    try {
      response = await transport(url, {
        signal, credentials: "omit", redirect: "error", cache: "no-store", method: feed ? "GET" : "POST",
        headers: {
          accept: "application/json", "user-agent": userAgent,
          authorization: feed ? "Bearer " + feed.bearer : "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64"),
          ...(!feed && { "content-type": "application/x-www-form-urlencoded" }),
        },
        body: feed ? undefined : "grant_type=client_credentials&scope=read",
      });
    } catch {
      signal.throwIfAborted();
      throw new SourceError("Could not reach Reddit. Check your connection.");
    }
    const { status, headers } = response;
    const exhausted = Number(headers.get("x-ratelimit-remaining") ?? 1) < 1;
    if (exhausted || status === 429 || status === 503) {
      const reset = now() + Number(headers.get("x-ratelimit-reset")) * 1000;
      retryAt = Number.isFinite(reset) && reset > now() ? reset : 0;
      if (!retryAt || headers.has("retry-after")) retryAt = Math.max(retryAt, retryAfter(headers, now()));
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (status === 401) {
        token = undefined;
        throw new SourceError("Reddit rejected authentication (401). Check the app credentials.");
      }
      if (status === 403) throw new SourceError("Reddit denied access (403). Check app approval and community visibility.");
      if (status === 404) throw new SourceError("Reddit community not found (404). Check its name.");
      if (status === 429) throw new SourceError("Reddit rate limit reached (429). Try again later.");
      throw new SourceError("Reddit returned HTTP " + status + ".");
    }
    try {
      const data = await readJson(response);
      signal.throwIfAborted();
      return data;
    } catch {
      signal.throwIfAborted();
      throw new SourceError("Could not read Reddit’s response. Try again later.");
    }
  }

  return {
    async read(channel, signal) {
      if (communityName.safeParse(channel).data !== channel) {
        throw new SourceError("Choose a specific Reddit community by name.");
      }
      if (!clientId || !clientSecret || !userAgent.trim()) throw new SourceError("Check your Reddit app credentials.");
      const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      return withDeadline(timeout, async () => {
        if (!token || token.until <= now()) {
          const result = await request(timeout);
          const access = oauth.safeParse(result).data;
          if (!access) throw new SourceError("Reddit could not authorize this app. Check the app credentials.");
          token = { value: access.access_token, until: now() + (access.expires_in - 30) * 1000 };
        }
        return posts(await request(timeout, { channel, bearer: token.value }), channel);
      });
    },
  };
}
