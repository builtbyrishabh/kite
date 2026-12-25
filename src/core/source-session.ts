import { screenAgentLeads } from "./agent-leads.ts";
import { qualifyPosts } from "./leads.ts";
import type { Settings, Snapshot } from "./model.ts";
import { publicOpeningUrl } from "./opening-key.ts";
import { SourceError, type CommunityPost, type CommunitySource, type WebSearch } from "./ports.ts";
import { webQuery, type CommunityReview, type WebReview } from "./sourcing.ts";

export type SourceConnections = {
  community?: CommunitySource | "locked";
  web?: WebSearch | "locked";
  keyed?: boolean;
};

// Review public posts and search snippets locally. Deliberately excluded from
// opportunities, durable scan history, alert digests and all agent requests.
export class SourceSession {
  #connections: SourceConnections;
  #found: Omit<Snapshot["discovery"], "reddit" | "web"> = {};

  constructor(connections: SourceConnections = {}) {
    this.#connections = connections;
  }

  get connected() { return typeof this.#connections.community === "object"; }

  clear() { this.#found = {}; }

  expire(now: number) {
    let changed = false;
    for (const key of ["community", "results", "team", "agent"] as const) {
      const result = this.#found[key];
      if (result && result.at <= now - 3_600_000) {
        delete this.#found[key];
        changed = true;
      }
    }
    return changed;
  }

  snapshot(now: number): Snapshot["discovery"] {
    this.expire(now);
    const { community, web, keyed } = this.#connections;
    return {
      reddit: community === "locked" ? "locked" : community ? "configured" : "off",
      web: web === "locked" ? "locked" : keyed ? "configured" : "public",
      ...this.#found,
    };
  }

  screen(json: string | null, settings: Settings, now: number) {
    delete this.#found.agent;
    if (json !== null) this.#found.agent = screenAgentLeads(json, settings, now);
  }

  async read(settings: Settings, now: number, signal: AbortSignal) {
    delete this.#found.community;
    const source = this.#connections.community;
    if (!source || source === "locked") throw new Error("Connect an approved Reddit app under Boards and feeds first.");
    if (!settings.communities.length) throw new Error("Choose at least one community to scan.");
    const posts: CommunityPost[] = [];
    const channels: CommunityReview["channels"] = [];
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(35_000)]);
    // A rate limit on a shared credential must take effect before the next read.
    for (const name of settings.communities) {
      try {
        timeout.throwIfAborted();
        const rows = await source.read(name, timeout);
        timeout.throwIfAborted();
        channels.push({ name, count: rows.length });
        posts.push(...rows);
      } catch (error) {
        signal.throwIfAborted();
        channels.push({ name, count: 0, error: error instanceof SourceError ? error.message : "Could not read this community. Try again later." });
      }
    }
    signal.throwIfAborted();
    this.#found.community = { id: crypto.randomUUID(), at: now, channels, leads: qualifyPosts(posts, settings, now) };
  }

  async search(query: Pick<WebReview, "intent" | "term" | "role" | "jobId">, now: number, signal: AbortSignal) {
    const { intent, term, role } = query;
    const web = this.#connections.web;
    if (!web || web === "locked") throw new Error("Check the web search connection under Boards and feeds.");
    const key = intent === "team" ? "team" : "results";
    delete this.#found[key];
    try {
      const hits = await web.search(webQuery(term, intent, role), signal);
      signal.throwIfAborted();
      this.#found[key] = { id: crypto.randomUUID(), at: now, ...query, hits };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof SourceError) throw error;
      throw new Error("Web search unavailable. Check your connection or try again later.");
    }
  }

  link(id: string, index: number, now: number) {
    this.expire(now);
    const { community, agent, team, results } = this.#found;
    const list = community?.id === id ? community.leads : agent?.id === id ? agent.leads
      : [team, results].find(result => result?.id === id)?.hits;
    const url = list?.[index]?.url;
    if (!url || !publicOpeningUrl(url) || new URL(url).port) throw new Error("This result is unavailable. Refresh the search.");
    return url;
  }
}
