# How Kite works

Kite has one local workspace, five configurable roles and no background service. The desktop decides when a specific task is due. The selected CLI decides how to perform that task. Each role has its own provider, optional model, instructions, skills and access settings.

## Follow one opening

1. The React [renderer](../src/renderer/main.tsx) submits a typed command through the isolated [preload](../src/desktop/preload.ts). The [desktop process](../src/desktop/main.ts) checks the sender, then [Kite](../src/core/kite.ts) validates the command, serializes work and propagates cancellation. The live and sample databases use separate adapters.
2. Scout runs a deterministic [discovery pass](../src/core/discovery.ts). Public feeds normalize postings to [Listing](../src/core/ports.ts). Local rules compare the openings with the active searches. An origin and a provider ID identify a posting. Separate posts with the same title keep separate histories. Cross-posts with different identifiers may remain.
3. Eligibility checks run before scoring. A high score cannot override a hiring restriction. Remote uncertainty, experience gaps and other risks go to **Worth checking**. A missing salary remains visible as undisclosed. The score is a sorting aid, never a probability of getting hired.
4. New strong matches enter the Inbox in batches of at most five. Boards that support individual checks must confirm those listings first. SQLite saves the scan, changes and Inbox notice together. System notifications and optional email digests follow the commit.
5. Scout and Researcher can make separate, requested fit and research checks. Recruiter answers questions using up to eight openings and the last three exchanges in the same context. Changing the recruiter, permissions or profile context isolates prior exchanges. None of these tasks requires writing a draft.
6. Writer selects one profile example and returns a subject, body and an exact quote from the listing. The core checks that the quote exists and resolves the example by index. Reviewer receives the actual work, brief and evidence in a fresh call. Local checks catch missing evidence, invented numbers, placeholders and unapproved links. A user can request one revision with the current findings. There is no retry loop.
7. A pass belongs to the SHA-256 fingerprint of the review packet. Editing the draft or changing relevant evidence invalidates it. Creating a Gmail draft requires a current pass, active opening, recipient and explicit action. Email digests have separate consent bound to the connected account and recipient. A delivery claim is persisted before the external call. An interrupted attempt becomes **unknown** and is never replayed automatically.

## Integration boundaries

| Port | Implementation | Data leaving the machine |
| --- | --- | --- |
| [JobSource](../src/core/ports.ts) | [Public sources](sources.md) | Public query, country where supported, lookup identifiers and normal network metadata |
| AgentProvider | [Codex and Claude Code](providers.md) | Task instructions, schema, selected listing fields and permitted evidence. Chat includes the question and scoped history. |
| MailAdapter | [Composio](composio.md) | Configured account identifiers and plain-text message only for a live mail action |
| Host callbacks | [Electron](../src/desktop/main.ts) | System notifications and HTTPS listings opened in the default browser at the user's request |

Add new transport code under [integrations](../src/integrations/). Adapt provider-specific schemas, authentication, errors and receipts there. Keep provider names and wire formats out of matching, review and scheduling. A new specialist can reuse an existing task contract. A genuinely different task needs its own input permissions, output schema and acceptance test.

## Local state

On macOS the data directory is `~/Library/Application Support/Kite`. A source launch or a demo-only launch can use `KITE_DATA_DIR` to isolate a test workspace. Packaged personal workspaces always use the application data directory. Quit Kite before copying or restoring a database, including any adjacent WAL files.

The [SQLite store](../src/storage/store.ts) uses WAL and full synchronous commits. Most rows contain an identifier and a typed JSON document. Indexed fields used for write reservations stay in dedicated SQL columns.

| Table | Purpose |
| --- | --- |
| `settings` | Singleton containing the confirmed profile, searches, specialist settings and alert preferences |
| `opportunities` | Listing, source, dates, current fit, application stage, bookmarks, notes, analysis, draft and review |
| `scans` | Per-feed status, listing counts, exclusion counts, start and finish times |
| `notices` | Shortlists with the matching opportunity IDs and read state |
| `activity` | Task summaries and short errors |
| `chat` | Question and answer pairs with a context fingerprint |
| `automatic_drafts` | A reservation per opening and attempt time for the rolling daily limit |
| `email_consent` | Account and digest recipient binding |
| `deliveries` | Idempotency key, timestamp, action label, state and provider receipt |

The app uses separate records for alerts and writing attempts. A scan announces an opening once. It can later prepare a draft for a previously announced opening if that job still appears in the scan, remains a strong match in the new stage, and has neither a draft nor an automatic attempt. The app checks budget availability before refreshing a deferred listing and reserves the slot atomically just before writing.

The sample database is `sample.sqlite`. Personal data lives in `kite.sqlite`. The optional encrypted Composio connection lives in `mail.enc`. Executables, subscription credentials, raw résumé files and provider logs stay out of SQLite. Text selected and confirmed as evidence becomes part of the profile.

## Review another piece of work

The same [review function](../src/core/review.ts) powers a CLI. Supply a JSON object with a task, proposed work and evidence via stdin. Only use material you intend to send to the selected subscription.

```sh
printf '%s\n' '{"task":"Check the claim against the notes.","work":"I shipped a dashboard to 500 users.","evidence":["I built a dashboard. No usage metrics were collected."]}' \
  | pnpm --silent self-review codex
```

Use `claude` to select Claude Code. The example contains an unsupported number. A reviewer should flag it. Exit status 0 means pass, 1 means revise or missing context, and 2 means an invalid request or unavailable review. A review grants no permission to perform a separate action.
