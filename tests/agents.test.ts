import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentError, createAgents } from "../src/integrations/agents/index.ts";

const request = {
  instructions: "Check the fit.",
  input: { job: "Fictional employer · don't run $(anything)" },
  model: "model-2.1",
  schema: {
    type: "object",
    properties: { fit: { type: "boolean" } },
    required: ["fit"],
    additionalProperties: false,
  },
};
const answer = { fit: true };
const claudeResult = { type: "result", subtype: "success", is_error: false };
const subscription = { loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "max" };

interface Reply {
  stdout?: unknown;
  stderr?: string;
  code?: number;
  hang?: boolean;
}
interface Call {
  args: string[];
  cwd: string;
  input: string;
  env: string[];
  schema?: object;
}

// A child process exercises the real argv, pipes, environment, exit and timeout behavior.
// This PATH has only fake providers and the test's Node executable.
function emulate(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "kite-fake-"));
  const calls = join(dir, "calls");
  writeFileSync(calls, "");
  symlinkSync(process.execPath, join(dir, "node"));
  const previous = process.env;
  process.env = { ...previous, PATH: dir, OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", GH_TOKEN: "fake" };
  t.after(() => {
    process.env = previous;
    rmSync(dir, { recursive: true, force: true });
  });

  function install(id: string, auth: Reply, run: Reply = {}) {
    const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const schema = args.includes("--output-schema") ? JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema")+1])) : undefined;
const call = { args, cwd: process.cwd(), input: fs.readFileSync(0,"utf8"), env: Object.keys(process.env), schema };
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(call)+"\\n");
const reply = args.includes("status") ? ${JSON.stringify(auth)} : ${JSON.stringify(run)};
if (reply.stdout) console.log(typeof reply.stdout === "string" ? reply.stdout : JSON.stringify(reply.stdout));
if (reply.stderr) console.error(reply.stderr);
if (reply.hang) setInterval(() => {}, 1000);
process.exitCode = reply.code || 0;`;
    writeFileSync(join(dir, id), script, { mode: 0o700 });
  }
  return {
    install,
    calls(): Call[] {
      return readFileSync(calls, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

const chatgpt = { stderr: "Logged in using ChatGPT" };
const loggedIn = { stdout: subscription };
const signal = new AbortController().signal;

test("both subscription CLIs receive the same task and yield the same structured result", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { stdout: answer, stderr: "progress" });
  fake.install("claude", loggedIn, { stdout: { ...claudeResult, structured_output: answer } });
  for (const provider of createAgents()) {
    const events: string[] = [];
    assert.deepEqual(await provider.run(request, signal, (event) => events.push(event)), answer);
    assert.deepEqual(events, ["started", "working", "completed"]);
  }

  const calls = fake.calls();
  assert.equal(calls.length, 4);
  const [auth1, codex, auth2, claude] = calls;
  assert.ok(auth1 && codex && auth2 && claude);
  assert.deepEqual(auth1.args.slice(0, 2), ["login", "status"]);
  assert.deepEqual(auth2.args.slice(-3), ["auth", "status", "--json"]);
  for (const call of calls) {
    assert.ok(!existsSync(call.cwd));
    assert.ok(!call.env.some((key) => key.endsWith("_KEY") || key.endsWith("_TOKEN")));
    assert.ok(!call.args.join(" ").includes("Fictional employer"));
  }
  for (const call of [codex, claude]) {
    assert.ok(call.input.startsWith(request.instructions));
    assert.ok(call.input.endsWith(JSON.stringify(request.input)));
    assert.equal(call.args[call.args.indexOf("--model") + 1], request.model);
  }
  assert.deepEqual(codex.schema, request.schema);
  assert.ok(codex.args.includes("--ephemeral") && codex.args.includes("--ignore-user-config"));
  assert.equal(codex.args[codex.args.indexOf("--sandbox") + 1], "read-only");
  assert.ok(codex.args.includes("shell_tool") && codex.args.includes('web_search="disabled"'));
  assert.deepEqual(JSON.parse(claude.args[claude.args.indexOf("--json-schema") + 1]!), request.schema);
  assert.ok(claude.args.includes("--restricted") && claude.args.includes("--strict-mcp-config"));
  assert.equal(claude.args[claude.args.indexOf("--tools") + 1], "");
});

test("missing CLIs and API-key logins cannot launch an agent or leak diagnostics", async (t) => {
  const fake = emulate(t);
  for (const provider of createAgents()) assert.equal((await provider.status()).ready, false);
  fake.install("codex", chatgpt);
  fake.install("claude", loggedIn);
  const providers = createAgents();
  for (const provider of providers) assert.equal((await provider.status()).ready, true);
  // A login can change between opening Settings and a scheduled task.
  fake.install("codex", { stderr: "Logged in using an API key: fake-private" });
  fake.install("claude", { stdout: { ...subscription, authMethod: "api_key" } });
  for (const provider of providers) {
    await assert.rejects(provider.run(request, signal), { code: "authentication" });
  }
  assert.equal(fake.calls().length, 4);
  assert.ok(fake.calls().every((call) => !call.input && call.args.includes("status")));
});

test("a quota failure does not retry, silently switch providers or disclose the raw response", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { stderr: "You've hit your usage limit. fake-private", code: 1 });
  fake.install("claude", loggedIn, { stdout: { ...claudeResult, is_error: true, result: "rate_limit_error fake-private" } });
  for (const provider of createAgents()) {
    await assert.rejects(provider.run(request, signal), (error) =>
      error instanceof AgentError && error.code === "limited" && !error.message.includes("fake-private"));
  }
  assert.equal(fake.calls().length, 4);
});

test("refuse malformed or unstructured answers even on exit zero", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { stdout: "looks fine" });
  fake.install("claude", loggedIn, { stdout: { ...claudeResult, result: JSON.stringify(answer) } });
  for (const provider of createAgents()) {
    await assert.rejects(provider.run(request, signal), { code: "invalid_output" });
  }
});

test("cancel a running CLI, time out a stalled one and clean up both workspaces", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { hang: true });
  const codex = createAgents({ timeoutMs: 400 })[0]!;
  const controller = new AbortController();
  await assert.rejects(codex.run(request, controller.signal, (event) => {
    if (event === "working") setImmediate(() => controller.abort());
  }), { code: "cancelled" });
  await assert.rejects(codex.run(request, signal), { code: "timeout" });
  assert.ok(fake.calls().every((call) => !existsSync(call.cwd)));
});

test("reject unsafe flags, oversized input and cancelled work before starting a process", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt);
  const codex = createAgents()[0]!;
  await assert.rejects(codex.run({ ...request, model: "--cloud" }, signal), { code: "invalid_request" });
  await assert.rejects(codex.run({ ...request, input: "₹".repeat(90_000) }, signal), { code: "invalid_request" });
  await assert.rejects(codex.run(request, AbortSignal.abort()), { code: "cancelled" });
  assert.deepEqual(fake.calls(), []);
});
