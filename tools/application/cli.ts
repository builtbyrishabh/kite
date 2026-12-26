import { agentBriefSchema } from "../../src/core/brief.ts";
import { manualOpening } from "../../src/core/manual.ts";
import { NeedsEvidence, prepareMaterials, reviewMaterials } from "../../src/core/materials.ts";
import { initialSettings } from "../../src/core/model.ts";
import { demoAgent } from "../../src/integrations/agents/demo.ts";
import { AgentError, createAgents } from "../../src/integrations/agents/index.ts";

async function readInput() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 262_144) throw new Error();
    chunks.push(chunk);
  }
  return agentBriefSchema.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

const provider = [demoAgent(), ...createAgents()].find(p => p.id === process.argv[2]);
const code = { pass: 0, revise: 1, error: 2, needs_context: 3 };
function respond(status: keyof typeof code, payload: object) {
  console.log(JSON.stringify({ provider: provider?.id ?? null, simulated: provider?.id === "demo", status, ...payload }));
  process.exitCode = code[status];
}

async function run() {
  if (!provider || process.argv.length !== 3 || process.stdin.isTTY) {
    return respond("error", { error: "Pipe one JSON request to pnpm --silent prepare-application <demo|codex|claude>." });
  }
  const input = await readInput().catch(() => undefined);
  if (!input) return respond("error", { error: "Supply one JSON object of up to 256 KiB." });
  if (!input.success) {
    const field = input.error.issues[0]?.path.join(".") || "input";
    return respond("error", { error: "Check " + field + " against docs/agent-workflow.md." });
  }
  const { candidate, job, request, models } = input.data;
  const { experience, education, ...profile } = candidate;
  const settings = initialSettings(provider.id, false);
  settings.profile = { ...profile, name: "Applicant", resumeName: "", excludedCompanies: [], cv: { contact: "", experience, education } };
  for (const role of ["writer", "cv", "reviewer"] as const) settings.agents[role].model = models?.[role] ?? "";
  const opening = manualOpening({ type: "addOpening", ...job }, [], Date.now());
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  process.once("SIGTERM", () => controller.abort());
  const result = await prepareMaterials(opening, request, settings, [provider], controller.signal, () => {});
  const { quote, ...cv } = result.cv ?? {};
  const materials = {
    letter: result.copy.letter || undefined,
    answers: result.copy.answers.length ? result.copy.answers : undefined,
    cv: result.cv && { ...cv, summary: result.copy.summary },
  };
  const support = { writing: result.letter ?? result.answers, cvQuote: quote };
  try {
    const review = await reviewMaterials(opening, result, settings, [provider], controller.signal);
    respond(review.verdict, { materials, support, review });
  } catch (error) {
    const message = error instanceof AgentError ? error.message : "Could not verify the requested materials.";
    respond("error", { error: message, materials, support, review: null });
  }
}

try {
  await run();
} catch (error) {
  if (error instanceof NeedsEvidence) respond("needs_context", { question: error.message });
  else respond("error", { error: error instanceof AgentError ? error.message : "Could not prepare the requested materials." });
}
