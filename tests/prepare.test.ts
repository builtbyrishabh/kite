import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const example = {
  job: {
    company: "Cirrus Studio", title: "AI Workflow Developer", url: "https://jobs.example.org/cirrus",
    description: "Design a dashboard that shows which AI workflows failed and lets operators retry them.",
  },
  candidate: {
    headline: "Full-stack engineer", years: 3, country: "IN", skills: ["TypeScript", "Next.js"],
    evidence: ["I built a search assistant.", "I shipped a Next.js dashboard that let operators find failed AI workflows and retry individual tasks."],
    experience: [{ heading: "Developer · Pine Studio", bullets: ["Built workflow tools in TypeScript."] }],
  },
  request: { letter: true, cv: true, brief: "", questions: [{ text: "What have you shipped?", limit: 500 }] },
};

function run(input: unknown, provider = "demo", path = "") {
  const result = spawnSync(process.execPath, ["tools/application/cli.ts", provider], {
    input: JSON.stringify(input), encoding: "utf8", timeout: 10_000, env: { PATH: path },
  });
  assert.ifError(result.error);
  assert.equal(result.stderr, "");
  const output: unknown = JSON.parse(result.stdout);
  return { exit: result.status, output };
}

test("agents get separate simulated documents, ordered answers and a review", () => {
  const result = run(example);
  assert.partialDeepStrictEqual(result, {
    exit: 0, output: {
      simulated: true, status: "pass", provider: "demo", review: { verdict: "pass" },
      materials: { cv: { experience: example.candidate.experience } },
    },
  });
  assert.match(JSON.stringify(result.output), /"letter":".+?"/);
  assert.match(JSON.stringify(result.output), /"answers":\[".+?"\]/);
  const short = run({ ...example, request: { ...example.request, questions: [{ text: "Tell us more", limit: 1 }] } });
  assert.partialDeepStrictEqual(short, { exit: 1, output: { status: "revise", review: { reviewer: "Local checks" } } });
});

test("invalid requests and missing facts stop before a subscription call without echoing input", () => {
  for (const input of [
    { ...example, candidate: { ...example.candidate, contact: "do-not-echo" } },
    { ...example, request: { ...example.request, fact: "do-not-echo".repeat(125) } },
  ]) {
    const invalid = run(input, "codex");
    assert.partialDeepStrictEqual(invalid, { exit: 2, output: { status: "error" } });
    assert.doesNotMatch(JSON.stringify(invalid.output), /do-not-echo|Cirrus/);
  }
  const missing = run({ ...example, candidate: { ...example.candidate, evidence: [] } }, "claude");
  assert.partialDeepStrictEqual(missing, { exit: 3, output: { status: "needs_context" } });
  assert.match(JSON.stringify(missing.output), /"question"/);
});

test("a job-specific fact can supply proof but cannot answer a personal declaration", () => {
  const fact = "I shipped a retry panel for operators.";
  const input = {
    ...example, candidate: { ...example.candidate, evidence: [] },
    request: { ...example.request, cv: false, fact },
  };
  assert.partialDeepStrictEqual(run(input), {
    exit: 0, output: { status: "pass", support: { writing: { proofs: [fact] } } },
  });
  const questions = [...example.request.questions, { text: "Do you consent to the retention of your data?", limit: 50 }];
  const held = run({ ...input, request: { ...input.request, questions } }, "codex");
  assert.partialDeepStrictEqual(held, { exit: 3, output: { status: "needs_context" } });
  assert.match(JSON.stringify(held.output), /question 2/i);
  assert.doesNotMatch(JSON.stringify(held.output), /retry panel|Cirrus|"materials"/);
});

test("the selected subscription receives each model override and can stop on missing proof", t => {
  const dir = mkdtempSync(join(tmpdir(), "kite-prepare-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(process.execPath, join(dir, "node"));
  writeFileSync(join(dir, "codex"), `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("status")) console.log("Logged in using ChatGPT");
else if (process.argv.includes("--help")) console.log("Usage");
else {
  const input = JSON.parse(fs.readFileSync(0, "utf8").trim().split("\\n").at(-1));
  const model = process.argv[process.argv.indexOf("--model") + 1];
  const quote = input.listing?.description.slice(0, 40);
  const say = (value) => console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(value) } }) + '\\n{"type":"turn.completed"}');
  if (input.role === "letter" && model === "small")
    say({ result: { quote, letter: input.evidence[0], answers: [], proofIndexes: [0] } });
  else if (input.role === "cv" && model === "medium")
    say({ result: { question: "Which dashboard shipped?" } });
  else if (input.work && model === "large")
    say({ verdict: "pass", findings: [], summary: "Supported." });
  else if (model === "invalid") console.log("PRIVATE UNSTRUCTURED PROVIDER OUTPUT");
  else { console.error("PRIVATE CLI LOG"); process.exitCode = 1; }
}`, { mode: 0o700 });
  const input = {
    ...example, request: { ...example.request, cv: false, questions: [] },
    models: { writer: "small", cv: "medium", reviewer: "large" },
  };
  assert.partialDeepStrictEqual(run(input, "codex", dir), {
    exit: 0, output: { status: "pass", simulated: false, materials: { letter: example.candidate.evidence[0] } },
  });
  assert.deepEqual(run({ ...input, request: { ...input.request, cv: true } }, "codex", dir), {
    exit: 3, output: { provider: "codex", simulated: false, status: "needs_context", question: "Which dashboard shipped?" },
  });
  const unverified = run({ ...input, models: { ...input.models, reviewer: "unavailable" } }, "codex", dir);
  assert.partialDeepStrictEqual(unverified, {
    exit: 2, output: { status: "error", review: null, materials: { letter: example.candidate.evidence[0] } },
  });
  assert.doesNotMatch(JSON.stringify(unverified), /PRIVATE CLI LOG/);
  const invalid = run({ ...input, models: { writer: "invalid" } }, "codex", dir);
  assert.partialDeepStrictEqual(invalid, { exit: 2, output: { status: "error" } });
  assert.doesNotMatch(JSON.stringify(invalid.output), /PRIVATE|Cirrus|"materials"/);
});
