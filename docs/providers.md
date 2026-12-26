# Agent providers

For each task, Kite invokes the selected local CLI once after checking its login. Codex and Claude Code own their reasoning and tool loops. Kite supplies the objective, supporting data and expected result shape. The core validates the answer against the relevant task schema before using it.

## Connect a subscription

Install the official CLI for the provider you want. Sign in through that CLI on the machine running Kite. Both adapters use the default local account. Kite does not ask for a provider token or read a credentials file.

| Provider | Check in a terminal | Accepted sign-in |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/auth/) | `codex login status` | ChatGPT |
| [Claude Code](https://code.claude.com/docs/en/cli-reference) | `claude auth status --json` | Claude subscription on the first-party service |

The integration was developed with Codex CLI 0.179.0 and Claude Code 2.1.346. The executable needs to be on Kite's `PATH`. Kite does not read the version number. The login check tries the flags that a task uses, without calling a model. If the CLI rejects one, **You → Accounts and limits** and each task ask you to update it before any input is sent.

Each task checks the signed-in account before sending input. An API-key-only login, an unknown login type or a missing CLI blocks that provider. Kite does not switch providers or retry a failed model request. Subscription quotas and any optional paid overages still depend on account settings. See [Codex sign-in options](https://developers.openai.com/codex/auth/) and [Claude plan usage](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan).

## What crosses the boundary

- For a document request, **Writer** receives the listing, brief, questions, confirmed examples and permitted profile summary. **CV writer** receives the listing, brief, profile summary, examples and confirmed work history. When rewriting, each can see its own previous text if access allows. **Reviewer** receives the requested text, including any parts kept unchanged, and supporting facts. This includes selected employment and education for a CV. A separate chat request goes to **Recruiter**.
- For a client email, **Researcher** receives your offer, the company’s public post and text from its website. **Writer** receives the quoted need, your offer, headline and one confirmed example. **Reviewer** receives the texts with the quoted need, the public post, your offer and that example. Kite adds your name and postal address afterwards. If you edit an email, the new check covers the whole text except your postal address. For an answer, Writer and Reviewer receive the company’s reply and the earlier emails without your signature. Kite removes email addresses and phone numbers from posts, pages and replies first. It also removes your postal address and the contact line of your CV from replies.
- When you have a résumé or a description read, **Recruiter** receives exactly the text on the screen, after you press the button that names the subscription. In the first run you choose the subscription. Later it is the one set for Recruiter. Kite first takes out the email addresses, phone numbers and links it recognises. It doesn’t find all of them, so check the text. Your name, profile names and an address without a label stay in it unless you delete them. Reading on this device calls no subscription.
- Otherwise the name, CV contact field, résumé file, excluded employers and private notes stay out of these task inputs. Anything you put directly in a brief, question, evidence or edited copy can reach the chosen providers. Removing a question from the brief does not remove the original chat exchange. Use fictional data in the sample workspace.
- Choose a model independently for each role in **Team**. For example, select a smaller supported model for CV selection and a separate reader for verification. Each role uses the chosen subscription. The CV writer runs only on request. A letter and form answers share one call. A fresh CV adds one call and independent review adds one more. The [agent command](agent-workflow.md) uses one explicitly selected subscription and optional per-role models.
- A live request shares the task instructions and the selected input with the chosen provider. They enter the CLI on standard input. The model name and output schema are configuration, so keep private information out of them.
- Each task runs in a fresh temporary directory with a small environment allowlist. Parent API keys and tokens are excluded. The adapter removes the directory after completion, cancellation or failure.
- The optional [WhatsApp CLI](outreach.md#whatsapp) gets the same allowlist. Settings such as `WACLI_STORE_DIR` do not reach it, so it uses its default store and account file.
- [Codex exec](https://developers.openai.com/codex/noninteractive/) uses a read-only sandbox, ephemeral session and a temporary schema file. It reports events as JSON on standard output. Kite takes the last message as the answer and reads quota and sign-in problems only from the event for a failed turn.
- Kite turns off Codex's shell, web search, subagents, code mode host, apps, plugins, hooks, goals, image and sleep tools. Codex 0.179.0 still lists `exec` for current models, but every call to it fails. That covers patches and MCP resources. A model can still post a progress note or question, which Kite discards.
- Codex gets no list of your installed skills. It would also load a skill for each `$name` in its input, so Kite escapes every `$` in the task data and a job post cannot trigger one. A `$name` that you write in a specialist’s **Custom instructions** under **Team** still loads that skill.
- Codex still adds your global `AGENTS.md` to each task. No Codex setting leaves that file out: `--ignore-user-config` skips only `config.toml`, and `project_doc_max_bytes` limits only project files. Keep private details and conflicting rules out of `~/.codex/AGENTS.md`.
- Claude Code runs in restricted, safe print mode with no built-in tools requested, no session persistence, strict MCP configuration and artifacts turned off. Hooks and policies that an administrator manages still apply, and no flag turns them off. With a `managed-mcp.json` on the computer, Claude Code refuses these flags, so tasks stop with a message about it. Only a successful [structured output](https://platform.claude.com/docs/en/agent-sdk/structured-outputs) is accepted.
- These CLI settings limit available capabilities. They do not establish an OS-level sandbox around the provider, override managed policies or change provider retention.
- Prompts over 256 KiB or output schemas over 32 KiB fail locally. Account checks time out after 10 seconds and a model invocation defaults to 120 seconds. The adapter reports short, fixed errors instead of forwarding logs, prompts or account details.
- Stop and timeout kill the CLI and its process group. This also covers the WhatsApp CLI, which gets at most 25 seconds. A process that moved to its own session can survive, but Kite closes its pipes after one second and ends the task.

## Verify or extend

Run `node --test tests/agents.test.ts` for offline checks. The tests put executable emulators on a private `PATH`. They exercise the real process boundary and provider response formats without logging in or consuming a model turn.

The [provider adapter](../src/integrations/agents/index.ts) translates the shared [AgentProvider contract](../src/core/ports.ts) into each CLI's arguments and output format. To support another CLI, register its login check, command and result parser in the adapter and add matching wire-format fixtures. Business logic remains independent of CLI flags and provider response envelopes.
