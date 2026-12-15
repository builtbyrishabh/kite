# Agent providers

For each task, Kite invokes the selected local CLI once after checking its login. Codex and Claude Code own their reasoning and tool loops. Kite supplies the objective, supporting data and expected result shape. The core validates the answer against the relevant task schema before using it.

## Connect a subscription

Install the official CLI for the provider you want. Sign in through that CLI on the machine running Kite. Both adapters use the default local account. Kite does not ask for a provider token or read a credentials file.

| Provider | Check in a terminal | Accepted sign-in |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/auth/) | `codex login status` | ChatGPT |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude auth status --json` | Claude subscription on the first-party service |

The integration was developed with Codex CLI 0.177.3 and Claude Code 2.1.346 on macOS. Update the CLI if it lacks the required isolation or output flags. The executable needs to be on Kite's `PATH`.

Each task checks the signed-in account before sending input. An API-key-only login, an unknown login type or a missing CLI blocks that provider. Kite does not switch providers or retry a failed model request. Subscription quotas and any optional paid overages still depend on account settings. See [Codex sign-in options](https://developers.openai.com/codex/auth/) and [Claude plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan).

## What crosses the boundary

- A live request shares the task instructions and the selected input with the chosen provider. They enter the CLI on standard input. The model name and output schema are configuration, so keep private information out of them.
- Each task runs in a fresh temporary directory with a small environment allowlist. Parent API keys and tokens are excluded. The adapter removes the directory after completion, cancellation or failure.
- [Codex exec](https://developers.openai.com/codex/noninteractive/) uses a read-only sandbox, ephemeral session, disabled shell and web search, and a temporary schema file. Its final answer is JSON on standard output.
- Claude Code runs in restricted, safe print mode with no built-in tools requested, no session persistence and strict MCP configuration. Only a successful [structured output](https://platform.claude.com/docs/en/agent-sdk/structured-outputs) is accepted.
- These CLI settings limit available capabilities. They do not establish an OS-level sandbox around the provider, override managed policies or change provider retention.
- Prompts over 256 KiB or output schemas over 32 KiB fail locally. Account checks time out after 10 seconds and a model invocation defaults to 120 seconds. The adapter reports short, fixed errors instead of forwarding logs, prompts or account details.

## Verify or extend

Run `node --test tests/agents.test.ts` for offline checks. The tests put executable emulators on a private `PATH`. They exercise the real process boundary and provider response formats without logging in or consuming a model turn.

The [provider adapter](../src/integrations/agents/index.ts) translates the shared [AgentProvider contract](../src/core/ports.ts) into each CLI's arguments and output format. To support another CLI, register its login check, command and result parser in the adapter and add matching wire-format fixtures. Business logic remains independent of CLI flags and provider response envelopes.
