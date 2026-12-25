import { z } from "zod";
import type { JobSource } from "../../core/ports.ts";
import { discoveryTerm } from "../../core/sourcing.ts";
import { readBoundedText, readJson } from "../body.ts";
import { jobSource, type Transport } from "./http.ts";
import { indiaRegion, parseJobicy } from "./jobicy.ts";

const website = "https://jobicy.com";
const version = "2025-06-18";
const count = 25;
const initialized = z.strictObject({
  jsonrpc: z.literal("2.0"), id: z.literal(1),
  result: z.object({
    protocolVersion: z.literal(version), serverInfo: z.object({ name: z.literal("Jobicy Remote Jobs") }),
    capabilities: z.object({ tools: z.object({}) }),
  }),
});
const page = z.strictObject({
  jsonrpc: z.literal("2.0"), id: z.literal(2),
  result: z.object({
    isError: z.literal(false).optional(),
    structuredContent: z.object({ jobs: z.array(z.unknown()).max(count), success: z.literal(true).optional() }),
  }),
});

// Jobicy sends a single RPC reply as JSON or as one SSE message. Ignore
// heartbeat comments and never follow server instructions or session links.
async function jsonReply(response: Response) {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (response.status !== 200 || response.headers.has("mcp-session-id") || !response.body ||
      (type !== "application/json" && type !== "text/event-stream")) {
    await response.body?.cancel();
    throw new Error("Unsupported Jobicy MCP response.");
  }
  if (type === "application/json") return response;
  const text = await readBoundedText(response.body);
  const messages = text.replace(/\r\n?/g, "\n").split(/\n\n+/).map(event => event.split("\n")
    .filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n")).filter(Boolean);
  if (messages.length !== 1) throw new Error("Expected one Jobicy MCP reply.");
  return new Response(messages[0], { headers: { "content-type": "application/json" } });
}

interface Search { term: string; country?: string; projectsOnly?: boolean }

export function jobicyMcp({ term, country, projectsOnly }: Search, transport: Transport = fetch, now = Date.now): JobSource {
  const tag = discoveryTerm.safeParse(term).data;
  if (!tag) throw new Error("Enter a short public Jobicy search phrase.");
  return jobSource({
    id: "jobicy-mcp", name: "Jobicy · MCP", website, pollTimeoutMs: 35_000,
    async read(get) {
      const reply = page.safeParse(await get(website + "/mcp")).data;
      if (!reply) throw new Error("Jobicy MCP did not return a structured jobs page.");
      return parseJobicy(reply.result.structuredContent);
    },
  }, async (url, options) => {
    // All steps share the feed timeout. Return HTTP failures to jobSource so
    // even a rate limit during initialization pauses the next poll.
    const post = (message: object) => {
      options.signal?.throwIfAborted();
      return transport(url, {
        ...options, method: "POST", cache: "no-store",
        headers: { accept: "application/json, text/event-stream", "content-type": "application/json",
          "mcp-protocol-version": version },
        body: JSON.stringify({ jsonrpc: "2.0", ...message }),
      });
    };
    const start = await post({ method: "initialize", id: 1,
      params: { protocolVersion: version, capabilities: {}, clientInfo: { name: "Kite", version: "0.1.0" } } });
    if (!start.ok) return start;
    if (!initialized.safeParse(await readJson(await jsonReply(start))).success) {
      throw new Error("Could not confirm Jobicy MCP capabilities.");
    }
    const ready = await post({ method: "notifications/initialized" });
    if (!ready.ok) return ready;
    await ready.body?.cancel();
    if (ready.status !== 202) throw new Error("Jobicy MCP did not accept initialization.");
    const result = await post({ method: "tools/call", id: 2, params: { name: "get_jobs", arguments: {
      count, tag, geo: country === "IN" ? indiaRegion : undefined, type: projectsOnly ? "contract,part-time" : undefined,
    } } });
    return result.ok ? jsonReply(result) : result;
  }, now);
}
