import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentError, createAgents } from "../src/integrations/agents/index.ts";
import { whatsapp } from "../src/integrations/whatsapp.ts";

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
  escape?: string; // Code for a descendant in its own session that holds the output pipes. argv[1] is the CLI's pid.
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
  const escaped = join(dir, "escaped");
  writeFileSync(calls, "");
  writeFileSync(escaped, "");
  symlinkSync(process.execPath, join(dir, "node"));
  const previous = process.env;
  process.env = { ...previous, PATH: dir, OPENAI_API_KEY: "fake", ANTHROPIC_API_KEY: "fake", GH_TOKEN: "fake",
    COMPOSIO_API_KEY: "fake", KITE_LINKEDIN_TOKEN: "fake" };
  const descendants = () => readFileSync(escaped, "utf8").split("\n").filter(Boolean).map(Number);
  t.after(() => {
    process.env = previous;
    const pids = descendants();
    rmSync(dir, { recursive: true, force: true });
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Some descendants end by themselves.
      }
    }
  });

  function install(id: string, auth: Reply, run: Reply = {}) {
    const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const schema = args.includes("--output-schema") ? JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema")+1])) : undefined;
const call = { args, cwd: process.cwd(), input: args[0] === "--json" ? "" : fs.readFileSync(0,"utf8"), env: Object.keys(process.env), schema };
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(call)+"\\n");
const reply = args.includes("status") ? ${JSON.stringify(auth)} : ${JSON.stringify(run)};
if (reply.stdout) console.log(typeof reply.stdout === "string" ? reply.stdout : JSON.stringify(reply.stdout));
if (reply.stderr) console.error(reply.stderr);
// "detached" calls setsid, so killing the CLI's process group misses this process.
if (reply.escape) fs.appendFileSync(${JSON.stringify(escaped)}, require("node:child_process")
  .spawn("node", ["-e", reply.escape, String(process.pid)], { detached: true, stdio: "inherit" }).pid+"\\n");
if (reply.hang) setInterval(() => {}, 1000);
process.exitCode = reply.code || 0;
if (reply.escape && !reply.hang) process.exit();`;
    writeFileSync(join(dir, id), script, { mode: 0o700 });
  }
  return {
    dir,
    install,
    descendants,
    calls(): Call[] {
      return readFileSync(calls, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    },
  };
}

const chatgpt = { stderr: "Logged in using ChatGPT" };
const loggedIn = { stdout: subscription };
const signal = new AbortController().signal;
const silent = "setTimeout(() => {}, 20000)";
const resources = () => process.getActiveResourcesInfo().filter((name) => /Timeout|Pipe|Process/.test(name)).sort();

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
  assert.ok(codex.args.includes("--no-subagents") && codex.args.includes('web_search="disabled"'));
  assert.equal(codex.args[codex.args.indexOf("skills.include_instructions=false") - 1], "-c");
  const disabled = codex.args.filter((_, i) => codex.args[i - 1] === "--disable");
  for (const feature of ["shell_tool", "code_mode_host", "multi_agent_v2", "hooks"]) assert.ok(disabled.includes(feature));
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
  assert.equal(fake.calls().length, 5);
  assert.ok(fake.calls().every((call) => !call.input && (call.args.includes("status") || call.args.includes("--help"))));
});

test("an outdated Codex asks for an update in the login check and in a task", async (t) => {
  const fake = emulate(t);
  const rejected = "error: unexpected argument '--no-subagents' found";
  const outdated = "Codex · This version is too old. Update Codex to 0.179.0 or later.";
  const codex = createAgents()[0]!;
  fake.install("codex", chatgpt, { stderr: `${rejected}\n\n  tip: a similar argument exists: '--no-fake-private'`, code: 2 });
  assert.deepEqual(await codex.status(), { ready: false, message: outdated });
  await assert.rejects(codex.run(request, signal), { code: "outdated", message: outdated });
  // Without a login, the update still comes first.
  fake.install("codex", { stderr: "Not logged in", code: 1 }, { stderr: rejected, code: 2 });
  assert.deepEqual(await codex.status(), { ready: false, message: outdated });
  // Codex echoes the prompt, so a job post can quote the same words.
  fake.install("codex", chatgpt, { stderr: `user\n${JSON.stringify({ job: `\n${rejected}` })}\nstream disconnected`, code: 1 });
  await assert.rejects(codex.run(request, signal), { code: "failed" });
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

test("settle a stopped or timed-out CLI whose descendant left the process group and holds its output", async (t) => {
  const fake = emulate(t);
  const controller = new AbortController();
  const before = resources();

  fake.install("codex", chatgpt, { hang: true, escape: silent });
  await assert.rejects(createAgents()[0]!.run(request, controller.signal, (event) => {
    if (event !== "working") return;
    void t.waitFor(() => assert.equal(fake.descendants().length, 1), { timeout: 10_000 }).then(() => controller.abort());
  }), { code: "cancelled" });
  assert.deepEqual(getEventListeners(controller.signal, "abort"), []);

  // The CLI itself has already exited here, so nothing is left to kill.
  fake.install("codex", chatgpt, { stdout: answer, escape: silent });
  await assert.rejects(createAgents({ timeoutMs: 2_000 })[0]!.run(request, signal), { code: "timeout" });

  assert.equal(fake.descendants().length, 2);
  for (const pid of fake.descendants()) assert.ok(process.kill(pid, 0)); // Still running, so it never released the pipes
  assert.deepEqual(resources(), before);
  assert.ok(fake.calls().every((call) => !existsSync(call.cwd)));
});

test("ignore an answer that arrives after cancellation and leave nothing running", async (t) => {
  const fake = emulate(t);
  const controller = new AbortController();
  const events: string[] = [];
  const written = join(fake.dir, "written");
  const before = resources();
  // Once the CLI is dead, its descendant writes a valid answer and more than the output limit, then closes the pipes.
  fake.install("codex", chatgpt, { hang: true, escape: `const poll = setInterval(() => {
    if (process.ppid === Number(process.argv[1])) return;
    clearInterval(poll);
    console.log(${JSON.stringify(JSON.stringify(answer))});
    console.error("x".repeat(2 ** 21));
    require("node:fs").writeFileSync(${JSON.stringify(written)}, "");
  }, 5)` });
  await assert.rejects(createAgents()[0]!.run(request, controller.signal, (event) => {
    events.push(event);
    if (event !== "working") return;
    void t.waitFor(() => assert.equal(fake.descendants().length, 1), { timeout: 10_000 }).then(() => controller.abort());
  }), { code: "cancelled" });
  assert.ok(existsSync(written)); // Kite read all of it before the run ended
  assert.deepEqual(events, ["started", "working"]);
  assert.deepEqual(getEventListeners(controller.signal, "abort"), []);
  assert.deepEqual(resources(), before); // No timer is left that could settle the run again
});

test("the WhatsApp CLI gets the same environment as the agents and none of Kite's credentials", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt);
  fake.install("wacli", { stdout: { success: true, data: { authenticated: true, linked_jid: "sample@s.whatsapp.net" } } });
  await createAgents()[0]!.status();
  assert.equal(await whatsapp().account(signal), "sample@s.whatsapp.net");
  const calls = fake.calls();
  const agent = calls[0], wacli = calls.at(-1);
  assert.ok(agent && wacli);
  assert.deepEqual(wacli.env.sort(), agent.env.sort());
  assert.ok(!wacli.env.some((key) => key.endsWith("_KEY") || key.endsWith("_TOKEN")));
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
