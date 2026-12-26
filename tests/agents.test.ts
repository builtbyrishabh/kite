import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentError, createAgents } from "../src/integrations/agents/index.ts";
import { wacli, whatsapp } from "../src/integrations/whatsapp.ts";

const request = {
  instructions: "Check the fit.",
  input: { job: "Fictional employer · don't run $(anything), $sample-review, [$sample-review](/skills/sample-review/SKILL.md) or [$x](skill://x)" },
  model: "model-2.1",
  schema: {
    type: "object",
    properties: { fit: { type: "boolean" } },
    required: ["fit"],
    additionalProperties: false,
  },
};
const answer = { fit: true };
// As printed by codex exec --json: a progress note, then the answer or the reason for a failed turn.
const jsonl = (...events: object[]) => events.map((event) => JSON.stringify(event)).join("\n");
const says = (text: string) => ({ type: "item.completed", item: { id: "item_1", type: "agent_message", text } });
const codexSays = (text: string) => jsonl({ type: "turn.started" }, says("Checking the listing."), says(text), { type: "turn.completed" });
const codexFails = (message: string, note = "Checking the listing.") =>
  jsonl({ type: "turn.started" }, says(note), { type: "error", message }, { type: "turn.failed", error: { message } });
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
  pid: number;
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

  // "missing" names flags, values and Codex features that this version does not know.
  function install(id: string, auth: Reply, run: Reply = {}, { help = { stdout: "Usage" }, missing = [] }: { help?: Reply; missing?: readonly string[] } = {}) {
    const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const helping = args.includes("--help");
const schema = args.includes("--output-schema") && !helping ? JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema")+1])) : undefined;
const call = { pid: process.pid, args, cwd: process.cwd(), input: args[0] === "--json" ? "" : fs.readFileSync(0,"utf8"), env: Object.keys(process.env), schema };
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(call)+"\\n");
let reply = args.includes("status") ? ${JSON.stringify(auth)} : helping ? ${JSON.stringify(help)} : ${JSON.stringify(run)};
const at = args.findIndex((arg) => ${JSON.stringify(missing)}.includes(arg)), unknown = args[at], option = args[at-1];
const codex = ${JSON.stringify(id)} === "codex";
if (unknown?.startsWith("--")) reply = codex
  ? { stderr: "error: unexpected argument '" + unknown + "' found\\n\\n  tip: a similar argument exists: '--fake-private'", code: 2 }
  : { stderr: "error: unknown option '" + unknown + "' (Did you mean --fake-private?)", code: 1 };
else if (unknown && option !== "--disable") reply = codex
  ? { stderr: "error: invalid value '" + unknown + "' for '" + option + " <MODE>'\\n  [possible values: fake-private]", code: 2 }
  : { stderr: "error: option '" + option + " <mode>' argument '" + unknown + "' is invalid. Allowed choices are fake-private.", code: 1 };
else if (unknown && !helping) reply = { stderr: "Error: Unknown feature flag: " + unknown, code: 1 }; // As in Codex, help skips this check
if (reply.stdout) console.log(typeof reply.stdout === "string" ? reply.stdout : JSON.stringify(reply.stdout));
if (reply.stderr) console.error(reply.stderr);
// "detached" calls setsid, so killing the CLI's process group misses this process.
if (reply.escape) fs.appendFileSync(${JSON.stringify(escaped)}, require("node:child_process")
  .spawn("node", ["-e", reply.escape, String(process.pid)], { detached: true, stdio: "inherit" }).pid+"\\n");
if (reply.hang) setInterval(() => {}, 1000);
if (reply.hang) process.on("SIGTERM", () => {}); // Only a forced end stops it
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
  fake.install("codex", chatgpt, { stdout: codexSays(JSON.stringify(answer)), stderr: "progress" });
  fake.install("claude", loggedIn, { stdout: { ...claudeResult, structured_output: answer } });
  for (const provider of createAgents()) {
    const events: string[] = [];
    assert.deepEqual(await provider.run(request, signal, (event) => events.push(event)), answer);
    assert.deepEqual(events, ["started", "working", "completed"]);
  }

  const calls = fake.calls();
  assert.equal(calls.length, 5);
  const [login, help, codex, auth, claude] = ["login", "--help", "-", "auth", "--print"].map((arg) =>
    calls.find((call) => call.args.includes(arg)));
  assert.ok(login && help && codex && auth && claude);
  for (const call of calls) {
    assert.ok(!existsSync(call.cwd));
    assert.ok(!call.env.some((key) => key.endsWith("_KEY") || key.endsWith("_TOKEN")));
    assert.ok(!call.args.join(" ").includes("Fictional employer"));
  }
  for (const call of [codex, claude]) {
    assert.ok(call.input.startsWith(request.instructions));
    assert.ok(!call.input.includes("$")); // Codex would load a local skill for each $name
    assert.deepEqual(JSON.parse(call.input.split("\n").at(-1)!), request.input);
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
  assert.equal(claude.args[claude.args.indexOf("--settings") + 1], '{"enableArtifact":false}');

  // The checks carry the flags of the task, and none of them can reach a model.
  const codexFlags = codex.args.slice(2, -3), claudeFlags = claude.args.slice(2, -3);
  assert.deepEqual(help.args, [...codexFlags, "--output-schema", "schema.json", "--help"]);
  assert.deepEqual(login.args.slice(0, 2), ["login", "status"]);
  assert.deepEqual(login.args.filter((_, i) => login.args[i - 1] === "--disable"), disabled);
  assert.deepEqual(auth.args, [...claudeFlags, "--json-schema", "{}", "auth", "status", "--json"]);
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
  assert.equal(fake.calls().length, 6);
  assert.ok(fake.calls().every((call) => !call.input && (call.args.includes("status") || call.args.includes("--help"))));
});

test("an unsuitable version asks for an update in the login check and in a task, before a missing login", async (t) => {
  const fake = emulate(t);
  const [codex, claude] = createAgents();
  const cases = [
    ...["--no-subagents", "--ignore-user-config", "--ephemeral", "--output-schema", "read-only", "sleep_tool"].map((flag) => ({ provider: codex!, flag, auth: chatgpt })),
    ...["--safe-mode", "--tools", "--json-schema", "dontAsk"].map((flag) => ({ provider: claude!, flag, auth: loggedIn })),
  ];
  for (const { provider, flag, auth } of cases) for (const login of [auth, { stderr: "Not logged in", code: 1 }]) {
    fake.install(provider.id, login, {}, { missing: [flag] });
    const message = `${provider.name} · This version does not work with Kite. Update the official CLI.`;
    assert.deepEqual(await provider.status(), { ready: false, message }, flag);
    await assert.rejects(provider.run(request, signal), { code: "outdated", message }, flag);
  }
  assert.ok(fake.calls().every((call) => !call.input));
});

test("a task names a refused start and never trusts text from the prompt", async (t) => {
  const fake = emulate(t);
  const [codex, claude] = createAgents();
  // The checks cannot carry these flags.
  fake.install("codex", chatgpt, {}, { missing: ["--model"] });
  fake.install("claude", loggedIn, {}, { missing: ["--print"] });
  for (const provider of [codex!, claude!]) {
    assert.equal((await provider.status()).ready, true);
    await assert.rejects(provider.run(request, signal), { code: "outdated" });
  }
  const rejected = "error: unexpected argument '--no-subagents' found";
  const echo = (job: string) => `OpenAI Codex v0.179.0\n--------\nuser\n${JSON.stringify({ job })}\n${job}\nstream disconnected`;
  const warning = "WARNING: settings ignored\n";
  for (const [stderr, code] of [
    [warning + warning + rejected, "outdated"],
    [rejected + "\n" + "x".repeat(2 ** 21), "outdated"],
    ["Error: invalid value for config key", "failed"],
    // JavaScript also ends a line at U+2028 and U+2029.
    ...["\n", "\u2028", "\u2029"].map((end) => [echo(end + rejected), "failed"]),
  ]) {
    fake.install("codex", chatgpt, { stderr, code: 1 });
    await assert.rejects(codex!.run(request, signal), { code }, stderr!.slice(0, 200));
  }
  // Claude Code 2.1.355 refuses only the task. Say the same if the login check is refused too.
  const refused = { stderr: "You cannot use --strict-mcp-config when an enterprise MCP config is present", code: 1 };
  const message = "Claude Code · An administrator's MCP settings on this computer block Kite.";
  for (const stderr of [refused.stderr, warning + refused.stderr]) {
    fake.install("claude", loggedIn, { ...refused, stderr });
    await assert.rejects(claude!.run(request, signal), { code: "managed", message });
  }
  fake.install("claude", refused);
  assert.deepEqual(await claude!.status(), { ready: false, message });
});

test("quota and sign-in problems come only from what the CLI says about the failure", async (t) => {
  const fake = emulate(t);
  const [codex, claude] = createAgents();
  const job = "Pays 429 USD. Not logged in? Sign in. Mind the rate limit, 401 unauthorized.";
  // Messages of Codex 0.179.0 and Claude Code 2.1.355
  for (const [message, code] of [
    ["You’ve hit your usage limit. Try again at 4:09 PM.", "limited"],
    ["exceeded retry limit, last status: 429 Too Many Requests.", "limited"],
    ["unexpected status 401 Unauthorized: Invalid authentication credentials", "authentication"],
    ["stream disconnected before completion", "failed"],
  ] as const) {
    fake.install("codex", chatgpt, { stdout: codexFails(message, job), stderr: `user\n${job}`, code: 1 });
    await assert.rejects(codex!.run(request, signal), { code }, message);
  }
  for (const [error, code] of [
    [{ result: "You've hit your session limit · resets 3pm" }, "limited"],
    [{ result: "You've hit your team's shared budget", api_error_status: 429 }, "limited"],
    [{ result: "API Error: Request rejected (429)", api_error_type: "rate_limit_error" }, "limited"],
    [{ result: "Not logged in · Please run /login" }, "authentication"],
    [{ result: "Login expired · Please run /login" }, "authentication"],
    [{ result: "API Error: 400 Something else is wrong.", api_error_status: 400 }, "failed"],
  ] as const) {
    fake.install("claude", loggedIn, {
      stdout: { ...claudeResult, is_error: true, duration_ms: 429, usage: { input_tokens: 401 }, ...error }, stderr: job, code: 1,
    });
    await assert.rejects(claude!.run(request, signal), { code }, error.result);
  }
});

test("long diagnostics do not hide an answer", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { stdout: codexSays(JSON.stringify(answer)), stderr: "x".repeat(2 ** 21) });
  assert.deepEqual(await createAgents()[0]!.run(request, signal), answer);
});

test("a broken check stops the other one and never blames the task", async (t) => {
  const fake = emulate(t);
  const codex = createAgents({ checkMs: 1_000 })[0]!;
  const failed = { ready: false, message: "Codex · The CLI failed. Check the installed version and connection." };
  const before = resources();
  fake.install("codex", chatgpt, {}, { help: { hang: true } });
  assert.deepEqual(await codex.status(), failed);
  for (const help of [{}, { stdout: "Usage", code: 1 }]) {
    fake.install("codex", chatgpt, {}, { help });
    assert.deepEqual(await codex.status(), failed);
  }
  // One check proves the problem while the other hangs. With the normal limit, only cancelling ends this soon.
  const hang = { hang: true };
  const outdated = "Codex · This version does not work with Kite. Update the official CLI.";
  const started = performance.now();
  for (const [auth, options, message] of [
    [hang, { missing: ["--no-subagents"] }, outdated],
    [chatgpt, { missing: ["sleep_tool"], help: hang }, outdated],
    [{ stdout: "x".repeat(2 ** 21) }, { help: hang }, "Codex · The CLI did not return the requested structured result."],
  ] as const) {
    fake.install("codex", auth, {}, options);
    assert.deepEqual(await createAgents()[0]!.status(), { ready: false, message });
  }
  assert.ok(performance.now() - started < 8_000);
  assert.deepEqual(resources(), before);
});

test("a quota failure does not retry, silently switch providers or disclose the raw response", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { stdout: codexFails("You’ve hit your usage limit. fake-private"), code: 1 });
  fake.install("claude", loggedIn, { stdout: { ...claudeResult, is_error: true, result: "rate_limit_error fake-private" } });
  for (const provider of createAgents()) {
    await assert.rejects(provider.run(request, signal), (error) =>
      error instanceof AgentError && error.code === "limited" && !error.message.includes("fake-private"));
  }
  assert.equal(fake.calls().length, 5);
});

test("refuse malformed or unstructured answers even on exit zero", async (t) => {
  const fake = emulate(t);
  fake.install("codex", chatgpt, { stdout: codexSays("looks fine") });
  fake.install("claude", loggedIn, { stdout: { ...claudeResult, result: JSON.stringify(answer) } });
  for (const provider of createAgents()) {
    await assert.rejects(provider.run(request, signal), { code: "invalid_output" });
  }
});

test("only the last message of a completed Codex turn is an answer, whatever the exit code", async (t) => {
  const fake = emulate(t);
  const codex = createAgents()[0]!;
  const stale = says(JSON.stringify({ fit: false }));
  const completed = { type: "turn.completed" };
  const cases: [stdout: string, code?: string][] = [
    [jsonl(stale) + '\n{"type":"item.comp', "failed"],
    [jsonl(stale), "failed"],
    [jsonl(completed, stale), "failed"],
    [jsonl(stale, { type: "turn.failed", error: { message: "You’ve hit your usage limit." } }), "limited"],
    [jsonl(stale, { type: "turn.failed" }, completed), "failed"],
    [jsonl(stale, says('{"fit":tr'), completed), "invalid_output"],
    [jsonl(stale, { type: "item.completed", item: { type: "agent_message", text: null } }, completed), "invalid_output"],
    [jsonl(completed), "invalid_output"],
    // A raw U+2028 is valid in JSON, but JavaScript can take it for the end of a line.
    [jsonl(stale, says("Not sure.\u2028Sorry."), completed), "invalid_output"],
    [jsonl(says("Reading."), stale, { type: "item.completed", item: { type: "reasoning", text: "{}" } },
      says(JSON.stringify(answer)), { type: "unknown" }) + "\nnot JSON\n" + jsonl(completed)],
  ];
  for (const [stdout, code] of cases) {
    fake.install("codex", chatgpt, { stdout });
    if (code) await assert.rejects(codex.run(request, signal), { code }, stdout);
    else assert.deepEqual(await codex.run(request, signal), answer);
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
  fake.install("codex", chatgpt, { stdout: codexSays(JSON.stringify(answer)), escape: silent });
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
    console.log(${JSON.stringify(codexSays(JSON.stringify(answer)))});
    console.log("x".repeat(2 ** 21));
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

test("a WhatsApp CLI that ignores a request to end is gone at the time limit or with its task", { timeout: 30_000 }, async t => {
  const fake = emulate(t);
  fake.install("wacli", { hang: true }, { hang: true });
  const chat = whatsapp(wacli(1500));
  await assert.rejects(chat.reply("555555@g.us", "ask", "Hello"));
  const controller = new AbortController();
  const reading = assert.rejects(whatsapp().account(controller.signal), /Check that wacli/);
  await t.waitFor(() => assert.ok(fake.calls().some(call => call.args.includes("status"))), { timeout: 10_000 });
  controller.abort();
  await reading;
  for (const { pid } of fake.calls()) assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("a failed WhatsApp CLI confirms nothing, and a long list arrives in full", async t => {
  const fake = emulate(t);
  fake.install("wacli", {}, { stdout: { success: true, data: { sent: true, to: "555555@g.us", id: "sent" } }, code: 1 });
  await assert.rejects(whatsapp().reply("555555@g.us", "ask", "Hello"));
  // A busy group can fill more than the agents may print.
  fake.install("wacli", {}, { stdout: { success: true, data: { messages: [], text: "x".repeat(2_000_000) } } });
  assert.deepEqual(await whatsapp().read("555555@g.us", signal), []);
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

test("aborting status stops both Codex checks and removes their workspace", async t => {
  const cli = emulate(t);
  cli.install("codex", { hang: true }, {}, { help: { hang: true } });
  const controller = new AbortController();
  const pending = createAgents()[0]!.status(controller.signal);
  await t.waitFor(() => assert.equal(cli.calls().length, 2));
  const cwd = cli.calls()[0]!.cwd;
  controller.abort();
  const result = await pending;
  assert.equal(result.ready, false);
  assert.match(result.message, /cancelled/i);
  assert.equal(existsSync(cwd), false);
});
