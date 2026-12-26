# How Kite works

Kite has one local workspace, six configurable roles and no background service. The desktop decides when a specific task is due. The selected CLI decides how to perform that task. Each role has its own provider, optional model, instructions, skills and access settings. Existing workspaces inherit the Writer’s selected provider, model and access for the CV writer. It starts in manual mode or stays off if the Writer was off.

## The parts

| Part | Code | What it does |
| --- | --- | --- |
| Commands and schedule | [Kite](../src/core/kite.ts), [commands](../src/core/commands.ts) | Checks every command from the window, runs one longer task at a time and decides what is due. |
| Job search | [Discovery](../src/core/discovery.ts), [matching](../src/core/match.ts), [search plan](../src/core/search-plan.ts) | Reads the feeds, removes duplicates and ranks openings without a model. |
| Résumé reading | [Setup](../src/core/setup.ts), [contacts](../src/core/contacts.ts), [on-device reader](../src/renderer/resume.ts) | The Recruiter proposes a profile from the text the person has seen. Examples, roles, education and skills count only if they stand in that text. Where the layout shows whose work a line is, it counts only for that employer. Kite says how many lines it dropped, and works out the years itself. The headline, offer and keywords can be the model’s own words, so the person has to check them. The on-device reader needs no model and goes by the layout. |
| Client pipeline | [Pass](../src/core/clients/run.ts), [local rules](../src/core/clients/qualify.ts), [specialist tasks](../src/core/clients/tasks.ts), [records](../src/core/clients/model.ts) | Takes companies from public posts to a checked message. Rules decide which companies come first, which address and country count, and whether Kite or the person sends the message. Models judge whether the offer fits, describe the need, write and check. |
| Outbox | [Outbox](../src/core/outbox.ts), [conversations](../src/core/mail-threads.ts), [text rules](../src/core/outgoing-text.ts) | The only way an email leaves for someone else. It binds an approval to the exact text, recipient, connection and sender address, waits ten minutes, keeps the daily limit, plans follow-ups and ends them when anything comes back. |
| Applications | [Brief](../src/core/brief.ts), [materials](../src/core/materials.ts), [introduction](../src/core/introduction.ts), [review](../src/core/review.ts) | Writes and checks documents, form answers and messages for one opening. |
| WhatsApp group | [Group](../src/core/group.ts) | Finds requests with local rules, prepares a fixed reply and sends it after a click. |
| Lead sources | [Leads](../src/integrations/leads/index.ts), [company website](../src/integrations/leads/website.ts) | Turn launch and hiring posts into a company, its own website and up to 600 characters of the post. |
| Website reader | [Site reader](../src/integrations/web/site-reader.ts), [public fetch](../src/integrations/web/public-fetch.ts) | Reads the visible text of one public page without running its scripts. It refuses private networks and other sites. |
| Store | [Store](../src/storage/store.ts) | Keeps everything in one SQLite file per workspace. |

The window lives in [`src/renderer/`](../src/renderer/), with one file for each page or part of a page. [`main.tsx`](../src/renderer/main.tsx) holds the frame, the search and the Recruiter chat. It loads every page except Today only when someone opens it.

| Page | Files |
| --- | --- |
| Today | [today](../src/renderer/today.tsx), [status](../src/renderer/status.tsx), [approvals](../src/renderer/approvals.tsx), [messages to send yourself](../src/renderer/yourself.tsx). [queue](../src/renderer/queue.ts) decides what waits for the person and in which order. |
| Clients and Jobs | [clients](../src/renderer/clients.tsx), [jobs](../src/renderer/jobs.tsx), and what both share in [openings](../src/renderer/openings.tsx). One opening: [opportunity](../src/renderer/opportunity.tsx), [contact](../src/renderer/contact.tsx), [documents](../src/renderer/documents.tsx). |
| Team | [team](../src/renderer/team.tsx), [log](../src/renderer/log.tsx) |
| First run and You | [first-run](../src/renderer/first-run.tsx), [you](../src/renderer/you.tsx). Both use [intake](../src/renderer/intake.tsx) to read a text and [business](../src/renderer/business.tsx) for the form. The other tabs of You: [searches](../src/renderer/searches.tsx), [source settings](../src/renderer/source-settings.tsx), [accounts](../src/renderer/accounts.tsx). |
| Everywhere | [workspace](../src/renderer/workspace.ts) keeps the last snapshot and lets each part read only what it shows. [unsaved](../src/renderer/unsaved.ts) and [edits](../src/renderer/edits.ts) keep typed text when someone leaves a page. It lives in the window only, so Kite asks before it switches between the sample and your workspace. Closing the window or quitting drops it. |

## Review the product in order

Run `pnpm demo` to use the fictional workspace. For an empty demo, launch with `KITE_DATA_DIR="$(mktemp -d)" pnpm demo`. No subscription or platform login is needed. The offline [desktop journeys](../tests/e2e/desktop.test.ts) exercise the same renderer, validated commands, store and adapter parsers.

| What to try | Where to read | Decision to check |
| --- | --- | --- |
| Confirm a role, skills and work examples | [First run](../src/renderer/first-run.tsx), [business form](../src/renderer/business-draft.ts), [on-device reader](../src/renderer/resume.ts), [reading by a specialist](../src/core/setup.ts), [search plan](../src/core/search-plan.ts) | Take out once what has the [shape of a contact detail](../src/core/contacts.ts), and keep what could be work. The person checks that text, and Kite sends exactly what they leave there. Show every proposed detail before saving. Only the optional public phrase goes to the board as a custom query. A narrower query can find more relevant posts but discloses that term. |
| Ask for jobs, follow Cedar Works, then check Today and Activity | [Source adapters](../src/integrations/sources/index.ts), [discovery](../src/core/discovery.ts), [matching](../src/core/match.ts) | Board-specific adapters isolate failures. Deterministic filters make exclusions inspectable. The [shared skill spellings](../src/core/skill-terms.ts) keep recognized terms such as SEO and search engine optimization linked. An unusual title or missing skill can still hide a relevant role. Individual checks add requests and protect against closed listings. |
| Add a Jobicy keyword and scan | [Jobicy MCP](../src/integrations/sources/jobicy-mcp.ts), [Jobicy listings](../src/integrations/sources/jobicy.ts), [contract tests](../tests/jobicy-mcp.test.ts) | One fixed read-only tool accepts one confirmed phrase. A narrow integration keeps secrets, tool selection and untrusted instructions out of the request. Other MCP tools need their own integration or a user-reviewed import. |
| Compare a client brief, a Reddit request and an agent result | [Source session](../src/core/source-session.ts), [buyer requests](../src/core/leads.ts), [agent listings](../src/core/agent-leads.ts) | Short-lived results are separate from persistent opportunities. Raw community content is kept out of the writers. A user can save a public employer or project listing after checking the original. |
| Open **Contact** for Cirrus Studio | [Approach](../src/core/approach.ts), [contact panel](../src/renderer/contact.tsx), [introduction](../src/core/introduction.ts) | A person needs a named responsibility or an explicit user confirmation with a public source. There may be no name. A direct-contact restriction blocks drafting. The listed application channel still governs. |
| Prepare Cedar Works documents and an introduction | [Greenhouse](../src/integrations/sources/greenhouse.ts), [brief](../src/renderer/documents.tsx), [materials](../src/core/materials.ts) | An explicit choice can request both. The specialist calls are separate. A known character cap can be imported. Unusual or sensitive questions stay on the form. A changed form invalidates the review. A removed question or an excessive limit stops both writers until you update the brief. |
| Edit a reviewed draft, stop a rewrite and run a scan | [Commands](../src/core/commands.ts), [Kite](../src/core/kite.ts), [review](../src/core/review.ts), [manual outreach tests](../tests/manual-outreach.test.ts) | The current version needs its own pass. Manual work protects the opening and recognizable reposts against automatic email even after cancellation. No review grants permission to send. |
| Record a pitch, then inspect the pipeline | [Follow-up rule](../src/core/freshness.ts), [store](../src/storage/store.ts), [contact tests](../tests/contact-workflow.test.ts) | Applied and pitch stages prompt one follow-up after six days. Recording an action is separate from performing it. Manually recorded work relies on the user to update replies and outcomes. |
| Find clients in the sample, approve an email and wait for the reply | [Client pass](../src/core/clients/run.ts), [local rules](../src/core/clients/qualify.ts), [specialist tasks](../src/core/clients/tasks.ts), [client tests](../tests/clients.test.ts), [sample websites](../tests/clients-companies.test.ts) | Local rules decide whom Kite may write to. A model never supplies an address, and its quotes must appear on the website. After an interruption, research counts only if its quotes are still on the website. Every step writes only if the company is still at the stage where the step found it, so a reply or your decision during a pass wins. An unusual address or an unclear country leaves the sending to the user, even if an email would have been fine. |

## Follow one opening

1. The React [renderer](../src/renderer/main.tsx) submits a typed command through the isolated [preload](../src/desktop/preload.ts). The [desktop process](../src/desktop/main.ts) checks the sender, then [Kite](../src/core/kite.ts) validates the command, serializes work and propagates cancellation. The live and sample databases use separate adapters.
2. Scout runs a deterministic [discovery pass](../src/core/discovery.ts). Public feeds normalize postings to [Listing](../src/core/ports.ts). Local rules compare the openings with the active searches. An origin and a provider ID identify a posting. Separate posts with the same title keep separate histories. Cross-posts with different identifiers may remain.
3. Eligibility checks run before scoring. A high score cannot override a hiring restriction. Remote uncertainty, experience gaps and other risks go to **Worth checking**. A missing salary remains visible as undisclosed. The score is a sorting aid, never a probability of getting hired.
4. Kite announces new strong matches in batches of at most five, on Today and under **Team → Activity**. Boards that support individual checks must confirm those listings first. SQLite saves the scan, changes and notice together. System notifications and optional email digests follow the commit.
5. Scout and Researcher can make separate, requested fit and research checks. Recruiter receives a specific opening or up to eight relevant openings and up to three exchanges in the same context. General chat only includes a pasted posting on a recognized company reference such as “for Arc” at the end of a question. Single-word names require matching capitalization. For ambiguous names or instructions, open the specific role first. Changing the recruiter, permissions or profile context isolates prior exchanges. The Recruiter can propose a brief for a supplied opening or a link to a fixed discovery or contact screen. A suggestion cannot supply a URL, run a search, write a pitch or authorize outreach.
6. For [application documents](#review-the-application-workflow), the applicant chooses which parts to write. For a short email, Writer selects one profile example and returns a subject, body and an exact quote from the listing. The core checks the quote and resolves example indexes. Local checks flag missing evidence, unmatched numbers, placeholders and unapproved links. Reviewer receives the actual work, task and supporting facts in a fresh call. There is no retry loop.
7. A pass belongs to the SHA-256 fingerprint of the review packet. Editing the draft or changing relevant evidence invalidates it. Creating a Gmail draft requires a current pass, active opening, recipient and explicit action. Email digests have separate consent bound to the connected account and recipient. A delivery claim is persisted before the external call. An interrupted attempt becomes **unknown** and is never replayed automatically.
8. [Outreach](outreach.md) has its own grants. An application by email requires a matching account, an eligible invitation, a fresh review, explicit approval and a durable delivery claim. The [outbox](../src/core/outbox.ts) waits ten minutes after approval, checks the current opening or company and only releases a claim if the adapter confirms that no send took place. Local rules find requests in the WhatsApp group. A reply needs its own command for exactly that card. LinkedIn uses a separate approved set of public facts.
9. Email attachments use a reviewed note and the separately selected résumé PDF version. Application documents have their own version and review fingerprint. The renderer receives PDF bytes on a requested download. PDF.js assembles combined files in a worker. Exporting files never advances the application stage.
10. The pipeline accepts outside applications with public HTTPS links. These entries stay outside search scoring, writing and email polling. An existing company and title match prevents a second manual record or automatic outreach. Distinct source IDs keep their own notes and stages.

## Review the application workflow

Follow a request such as “Shorten this cover letter” from the UI through the stored result.

1. [Recruiter](../src/core/specialists.ts) selects a position in the supplied list. The core resolves the ID and retains only question text present in the user message. The [brief editor](../src/renderer/documents.tsx) exposes the choices, questions, limits, writing direction and optional confirmed fact. A pasted [manual opening](../src/core/manual.ts) remains unranked. Its public link is for the applicant to verify.
2. [Kite](../src/core/kite.ts) saves a pending brief on a new handoff or when starting manual preparation. It records the request before any cancellable verification or writing call. The scan excludes manual work and matching reposts by public link or normalized company and title. A cancelled or incomplete run leaves the previous set usable and the new brief resumable. A writing failure can never schedule a replacement email.
3. [Materials](../src/core/materials.ts) checks role access and stops on explicit personal declarations it recognizes. Writer handles a letter and up to six form answers in one request. CV writer handles a CV in another. Its result can select facts and order bullet indexes within each confirmed role. Headings, dates and education come from the confirmed work history. The model writes the summary. A narrower rewrite can carry forward untouched text and its original supporting facts. Only selected parts are rewritten.
4. [Review](../src/core/review.ts) runs separately on the resulting set. It gets the posting, requested work, permitted profile summary and selected evidence, without writer reasoning. Local checks enforce the question lengths and test quotes, links, numbers and provenance. These checks cannot establish that a plausible claim is true. The applicant must still verify the text. A failed review leaves editable drafts. A saved edit changes the version and removes the verdict.
5. The [desktop PDF renderer](../src/desktop/letter.ts) adds the current name and contact line locally. The contact line only appears on the CV. The main process checks the active opening, source, version and review fingerprint before exporting. The [renderer](../src/renderer/files.ts) downloads single files or a ZIP with a combined copy. No application command uploads to an employer.

The [standalone command](agent-workflow.md) reuses the same preparation and review functions using the caller's approved input. It has no desktop database, mail adapter or submission command. See the [evidence tests](../tests/materials.test.ts), [outreach scenarios](../tests/manual-outreach.test.ts) and [desktop tests](../tests/e2e/desktop.test.ts).

## Integration boundaries

| Port | Implementation | Data leaving the machine |
| --- | --- | --- |
| [JobSource](../src/core/ports.ts) | [Public sources](sources.md) | Public query, country or region where supported, work type, lookup identifiers and network metadata. Jobicy MCP uses a separately confirmed phrase. |
| LeadSource | [Hacker News](sources.md#where-companies-come-from) through the Algolia API | Fixed search terms and dates, and network metadata. Nothing about the user. |
| SiteReader | [Company websites](sources.md#company-websites) | The page address, network metadata and a user agent that names neither Kite nor the user. |
| CommunitySource | [Reddit](../src/integrations/sources/reddit.ts) | Configured communities, approved OAuth app credentials at the token endpoint, read token and identifying app user agent. No résumé or search phrases. |
| WebSearch | [Firecrawl](../src/integrations/sources/web-search.ts) | A query the user can inspect and an optional API key. Team lookup uses the public company name and, if selected, the exact job title. A separate Google action opens the query directly in the default browser. |
| AgentProvider | [Codex and Claude Code](providers.md) | Task instructions, schema, selected listing fields and permitted evidence. Chat includes the question and scoped history. |
| MailAdapter | [Composio](composio.md) | Account, recipient and text for live mail, plus two PDFs for applications and drafts. Thread IDs of emails that Kite sent and scoped delivery failure searches. |
| GroupChat | [Local wacli](../src/integrations/whatsapp.ts) | The fixed reply to one group. Kite reads that group from wacli’s copy on this device. Raw messages remain outside agent prompts. |
| Publisher | [LinkedIn](../src/integrations/linkedin.ts) | Public post text and authorized member ID |
| Host callbacks | [Electron](../src/desktop/main.ts) | System notifications and HTTPS listings opened in the default browser at the user's request |

Add new transport code under [integrations](../src/integrations/). Adapt provider-specific schemas, authentication, errors and receipts there. Keep provider names and wire formats out of matching, review and scheduling. A new specialist can reuse an existing task contract. A genuinely different task needs its own input permissions, output schema and acceptance test.

## Local state

The data directory is `~/Library/Application Support/Kite` on macOS and `~/.config/Kite` on Linux. A source launch or a demo-only launch can use `KITE_DATA_DIR` to isolate a test workspace. Packaged personal workspaces always use the application data directory. Quit Kite before copying or restoring a database, including any adjacent WAL files.

The [SQLite store](../src/storage/store.ts) uses WAL and full synchronous commits. Most rows contain an identifier and a typed JSON document. Indexed fields used for write reservations stay in dedicated SQL columns.

The store shares deeply frozen openings and prospects between reads. A write replaces the saved record, and a rollback clears both lists. Review checks run again when an opening or the settings change.

The window asks for one [update](../src/core/update.ts) at a time. If it has the last version, the desktop sends unchanged openings and prospects as IDs in their current order. Missing IDs drop out of the list. A reload, missed answer or workspace switch gets full records again. The window finishes assembling the snapshot before showing it.

| Table | Purpose |
| --- | --- |
| `settings` | Confirmed profile, optional CV contact line, work history and education, searches, followed boards, optional Jobicy keyword and community names, specialist settings and alert preferences |
| `opportunities` | Listing or outside application, source, dates, fit, stage, bookmarks, notes, analysis, email draft and verdict. Also a pending brief or clarification, job-specific evidence, latest document text, selected facts, version and review. Can include the public form checklist, invited application address, manually verified contact and source, introduction, follow-up, review state, timestamps and manual outreach hold. No generated PDF bytes. |
| `scans` | Per-feed status, listing counts, exclusion counts, start and finish times |
| `notices` | Shortlists with the matching opportunity IDs, and messages about prepared client emails, each with a read state |
| `activity` | Task summaries and short errors |
| `chat` | User questions and replies, context fingerprint, optional opening ID, suggested brief or navigation choice |
| `automatic_drafts` | A reservation per opening and attempt time for the rolling daily limit |
| `email_consent` | Account and digest recipient binding |
| `application_resume` | One optional PDF selected for employers, filename and version ID. Only the name and ID enter workspace snapshots. |
| `outreach` | Channel permissions and account bindings |
| `conversations` | One row per WhatsApp request: hashed message and person, skill, time and state. The request text, what the person wrote since, the sender ID and the prepared reply stay only while the user decides. Kite removes them from the workspace after a day, or at the next start if it was closed. |
| `group_stops` | Hashed group, account and author of everyone who asked an earlier version for no replies. Kite only reads it, for every account that was ever allowed. |
| `prospects` | Companies, public buying signals, research, contact evidence, messages to send yourself, the text of their latest reply and current stage |
| `client_runs` | Client searches, source results and counts of new, ready and held prospects |
| `outbox` | Versioned messages, recipients, reviews, approvals, delivery claims and thread checks. A pending send at restart stops with an unknown outcome. |
| `suppressions` | Keys blocked from future outreach, with the reason and time |
| `deliveries` | Idempotency key, timestamp, action label, state and provider receipt |

The app uses separate records for alerts and writing attempts. A scan announces an opening once. It can later prepare a draft for a previously announced opening if that job still appears in the scan, remains a strong match in the new stage, and has no manual preparation, draft or automatic attempt. The app checks budget availability before refreshing a deferred listing and reserves the slot atomically just before writing.

The sample database is `sample.sqlite`. Personal data lives in `kite.sqlite`. OS-backed [credential storage](../src/desktop/vault.ts) keeps Composio in `mail.enc`, Reddit in `reddit.enc` and Firecrawl in `web.enc`. These files are separate from SQLite, which Kite does not encrypt. Executables, subscription credentials and provider logs stay out of SQLite. The profile importer saves confirmed fields and a filename. **You → Accounts and limits** separately saves the selected application PDF in the unencrypted workspace. Changing the applicant name clears that PDF. Removing or replacing the file revokes permission to prepare applications by email. On Linux, saving a connection needs a system keyring. Kite refuses Electron’s plain-text fallback.

The [source session](../src/core/source-session.ts) holds Reddit matches, explicit web and team searches and unsaved agent results in process memory for up to an hour. Replacement, relevant settings changes, connection changes and closing the workspace can clear them sooner. The store has no table for them. Saving a board, confirmed contact or opening is an explicit transition into SQLite. A copied prompt also exists in the system clipboard, and browser searches may remain in browser history.

## Build and package

`pnpm package` builds the app for this computer under `release/`. On macOS it gets an ad-hoc signature, without an Apple Developer ID or notarization. Its signing settings let Electron load its bundled framework without a shared Apple team identifier. Playwright cannot attach to this build.

[Desktop CI](../.github/workflows/desktop.yml) checks types, tests and builds on Linux and macOS. The macOS job also runs the desktop tests, on pull requests and on main. On main, and for a branch when someone starts the workflow by hand, it then runs them against the packaged app, seals exactly that app and uploads it as a macOS arm64 zip for 14 days. To do the same on your Mac:

```sh
pnpm build && node tools/package.ts --inspectable
app="release/Kite-darwin-arm64/Kite.app"
KITE_TEST_APP="$PWD/$app/Contents/MacOS/Kite" pnpm e2e
pnpm exec electron-fuses write --app "$app" EnableNodeCliInspectArguments=off
codesign --sign - --force --deep --preserve-metadata=entitlements,requirements,flags,runtime "$app"
```

## Review another piece of work

The same [review function](../src/core/review.ts) powers a CLI. Supply a JSON object with a task, proposed work and evidence via stdin. Only use material you intend to send to the selected subscription.

```sh
printf '%s\n' '{"task":"Check the claim against the notes.","work":"I shipped a dashboard to 500 users.","evidence":["I built a dashboard. No usage metrics were collected."]}' \
  | pnpm --silent self-review codex
```

Use `claude` to select Claude Code. The example contains an unsupported number. A reviewer should flag it. Exit status 0 means pass, 1 means revise or missing context, and 2 means an invalid request or unavailable review. A review grants no permission to perform a separate action.
