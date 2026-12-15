import { readFileSync } from "node:fs";
import { createAgents } from "../../src/integrations/agents/index.ts";
import { reviewWork } from "../../src/core/review.ts";

const providers = createAgents();
const provider = providers.find(p => p.id === process.argv[2]);
try {
  if (!provider || process.stdin.isTTY) {
    throw new Error(`Usage: pnpm --silent self-review <${providers.map(p => p.id).join("|")}> < work.json`);
  }
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const raw = readFileSync(0, "utf8");
  let packet: unknown;
  try {
    packet = JSON.parse(raw);
  } catch {
    throw new Error("Expected a JSON packet with task, work and evidence.");
  }
  const verdict = await reviewWork(packet, provider, controller.signal);
  console.log(JSON.stringify(verdict, null, 2));
  process.exitCode = verdict.verdict === "pass" ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Review failed.");
  process.exitCode = 2;
}
