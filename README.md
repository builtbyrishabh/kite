# Kite

[![Desktop checks](https://github.com/builtbyrishabh/kite/actions/workflows/desktop.yml/badge.svg)](https://github.com/builtbyrishabh/kite/actions/workflows/desktop.yml)

Kite is a desktop recruiter for jobs and paid client work. Confirm a profile and choose jobs, clients or both. Kite suggests searches, checks public listings, explains the shortlist and helps prepare an application or pitch. It can show a named hiring contact when the listing identifies one. You decide how to approach them and record what happened.

Start with the [workflow and code review guide](docs/architecture.md#review-the-product-in-order) to see how a match gets selected, what stays on the device and when an outside service receives data.

![Kite Today with fictional engineering roles and a seniority warning](docs/desktop.png)

## Take a five-minute tour

Use macOS, Node.js 24.12 or newer, and pnpm 10.20.0. The desktop build is tested on Apple silicon. You need internet access to install dependencies. The sample workspace runs offline.

```sh
git clone https://github.com/builtbyrishabh/kite.git
cd kite
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm demo
```

1. On **Today**, ask `Prepare a CV and cover letter for Cirrus Studio and answer “What similar workflow have you shipped?” within 200 characters.`
2. Choose **Check brief for Cirrus Studio**. Check the question and limit, then **Prepare documents**. Read the letter, CV, answer and review. Download either PDF or both in a ZIP.
3. Ask `Shorten this cover letter.` Check the brief, keep the CV and answers, and confirm the rewrite. Add an invented number to the text, save the edit and run review. The download stays locked until the edited version passes.
4. Try **Northstar Labs → Prepare application → Prepare documents**. When writing pauses, confirm a fictional example of checking an answer against its source. This fact belongs to that opening. You can also save the brief and return through **Jobs → Drafts**.
5. Quit the demo. Run `pnpm start` for your own workspace. The sample database stays separate.

The [original browser prototype](prototype/index.html) is a standalone design sketch with scripted applications and replies. The desktop app uses the workflow below.

## From a search to first contact

Try these paths in the offline sample. The names, openings, documents and replies are fictional.

- **Job** — Ask Kite `Find more jobs for my profile.` Choose **Find openings → Search the web → Follow board → Follow and scan**. Open Cedar Works. Check the hiring manager and application instructions. In **Application**, choose **Add employer questions** and **Also draft an introduction**. Prepare the documents, check the 450-character answer and read the introduction in **Contact**.
- **Client** — Under **Clients → Projects**, choose **Plan pitch** for Cirrus Studio. Check the project owner and requested example. Draft a pitch, edit it, save and review the new version. **Mark pitch sent** records something you already did. A follow-up becomes due after six days without a stage change.
- **Search by keyword** — Under **You → Searches and sources → Boards and feeds**, use the TypeScript suggestion in **Jobicy keyword search**, choose **Add to scans** and **Scan now**. Open **Jobs** to see the Fieldstone Studio contract. The [live Jobicy MCP connection](docs/sources.md#search-jobicy-through-mcp) uses no account or API key.
- **More sources** — Under **You → Searches and sources**, **Reddit** separates buyers from people advertising their services. After you reply on the platform, **Track my response** starts a record without copying anything from the post. **Bring in results → Use sample results** shows how you can bring in public listings from an agent with its own MCP connections. Check the source and choose what to save. See [agent handoffs](docs/agent-workflow.md) and [source setup](docs/sources.md).

Live web searches use Firecrawl on request. A separate Google link opens the same query in your browser without a Firecrawl key. Employers and clients control hiring, replies and payment. Kite cannot guarantee an outcome.

## Prepare a specific application

Open a match or use **Add opening** to paste the company, title, public HTTPS URL and posting. A pasted opening starts saved, outside the ranked feed. Kite does not fetch the link. Confirm the opening and your eligibility yourself. For a submission you already made, use **Track an application** in Pipeline instead.

On **Application**, select the parts you want. For answers alone, clear both document boxes and add the exact questions and character limits. Use **Instructions for this job** for tone and focus. Add a verified fact for this job or save reusable examples under **You → Business**. Keep private data out of free text.

The Writer handles letters and answers. The CV writer selects from confirmed experience, skills and projects. You can choose different subscriptions and model names in **Team**. The Reviewer reads the completed set separately. Review any requested edits, select the feedback you want to share and confirm a rewrite. A focused rewrite can preserve the other parts. A new version always needs a new review.

After a pass, **Download PDF bundle** provides individual PDFs and a combined version in your chosen order. Form answers stay separate for pasting. Check every field, answer personal declarations yourself, submit on the employer’s site and update the stage after confirmation. Preparing documents never submits the form or selects a new attachment for automated email.

Already working in an agent? Choose **Preview brief for another agent**, select the examples to share, then copy the prompt or JSON. The [one-application command](docs/agent-workflow.md) accepts the JSON and returns structured text and review feedback without opening your desktop database.

## Use your own profile

- **The first run** asks what you do. Drop a résumé (PDF, DOCX, TXT or Markdown), describe your business, or both. Kite opens the file on your device. You then choose who reads it: Claude Code or Codex on your own subscription, or Kite on this device. Nothing goes to a subscription before you press the button that names it. The screen shows exactly the text that will be sent, and you can change it. Kite has already removed email addresses, phone numbers and links, and what follows a label such as “Address:”, also in the next column of a table. It can’t recognise a street address without a label, so check for yours. Reading on this device uses your original text. Check the summary card, tick the examples Kite may quote, choose clients, jobs or both, and start.
- **You → Business** holds the same details, your offer, the words that show a company may need you, companies per day and the postal address for sales emails. Without the address, Kite prepares messages you send yourself. **Update from a résumé** lists what is new and leaves what you confirmed. Nothing enters a list by itself: new examples wait until you tick them, and new skills, words, education and lines of work wait at their place until you add them. **Add everything new** does all of it at once, as far as there is room, and you can still take single things out before you save. Only a field that is empty is filled in. **Work history for tailored CVs** takes roles and dates, most recent first, and education. When you untick or correct an example, the same line in your work history follows. When you correct the line, its example follows. When you delete, split or join lines, the example stays and Kite tells you so. The contact line is added locally when exporting the CV. Unsaved changes stay when you open another page.
- **You → Searches and sources** starts with the role and skills you confirm. Suggested searches are remote-only with no pay floor. Adjust titles, skills, focus, exclusions, country and pay. The optional public phrase adds a targeted Himalayas query. A [Jobicy keyword](docs/sources.md#search-jobicy-through-mcp) is a separate opt-in. Later profile changes leave saved filters intact. Use **Suggest from profile** to add new ones. Read the [source coverage and limits](docs/sources.md).
- **Today** shows what waits for you: emails and answers to approve, messages you send yourself and requests to answer. Below that you see what happened since you were away.
- **Jobs** separates strong matches from openings with questions about eligibility, pay, stack or experience. Each listing has its original link, private notes and an application stage. **Clients** lists the companies Kite found and posted projects. **Team → Activity** explains rejections and source outages.
- **Jobs → Pipeline** separates applications, client pitches, talent networks, screenings and payments. Filter by stage to see what needs attention. Change the stage on an existing listing or use **Track an application** for work found elsewhere.
- **Team** lets you change a role’s instructions, model, provider and access. Sign in with [Codex or Claude Code](docs/providers.md) for analysis, chat, writing and review. Each CLI runs its own agent loop. Discovery needs no subscription. Press **⌘J** to ask about your shortlist and **⌘K** to find a role.
- **You → Accounts and limits** shows your subscriptions, your limits and [Gmail through Composio](docs/composio.md). Mail starts in a simulator. Add a résumé PDF here for email applications. Kite adds a cover letter made from the reviewed note. If you turn on **Prepare applications by email**, each one waits for your approval. WhatsApp replies wait for your approval too. LinkedIn posts have a [separate permission](docs/outreach.md) and go out without a prompt for each one. An example that you change or remove loses it. Kite makes at most five sends in 24 hours across all channels, and every attempt counts.

## What runs automatically

Kite checks for a due scan at startup, every minute and on wake. The default interval is six hours. Leave the app running. On macOS, closing the window keeps it running and quitting stops it. The sample workspace pauses the personal workspace.

Scans use local rules to rank openings and send one desktop alert for up to five new strong matches. The system controls delivery of desktop notifications. Check **Today** if notifications are muted. Openings can close quickly. Check the employer’s page before applying.

Automatic drafting starts at **zero**. To enable it, add confirmed work examples, allow automatic writing and review, and choose a limit under **Team → Writer**. The limit counts automatic attempts in the previous 24 hours, including failures. Each draft can use one writing request and one separate review. Explicit requests are outside that limit.

If more jobs qualify than you have slots, Kite revisits them in rank order on later scans. A deferred opening must still appear in the results as a new, strong match. Kite checks the listing again where supported and skips withdrawn jobs without spending a slot. An opening gets one alert and at most one automatic writing attempt, even after a restart. A pending recruiter handoff, a manual brief, work on a message, a confirmed contact or prepared documents keep it out of automatic email, including after cancellation. The CV writer only runs on request.

## Data and development

Kite stores your profile, optional application PDF, job history, notes, chat and drafts in local SQLite files. These files are private to your workspace and are not encrypted by Kite. Use a protected OS account. Saved Composio, Reddit and Firecrawl credentials use OS-backed encryption. Unselected Reddit matches, web searches and results brought in from agents stay in memory for at most an hour. Only use examples you are comfortable sharing with your selected provider. See the [architecture and data boundaries](docs/architecture.md).

| Command | Purpose |
| --- | --- |
| `pnpm check` | Typecheck and run offline tests |
| `pnpm build` | Bundle Electron, preload and React into `dist/` |
| `pnpm e2e` | Exercise the built desktop with Playwright in hidden windows |
| `pnpm gate` | Run all of the above in order |
| `pnpm --silent prepare-application demo` | Read one fictional [JSON brief](docs/agent-workflow.md) on stdin and return draft text and a simulated review |
| `pnpm package` | Build a local desktop bundle under `release/` |

[Desktop CI](.github/workflows/desktop.yml) typechecks, tests and builds on Linux and macOS. The macOS job exercises the desktop on pull requests and main. On main it also runs the sample workflows against the signed app before uploading a macOS arm64 zip for 14 days. To reproduce it locally, run `pnpm build && node tools/package.ts --inspectable` and then `KITE_TEST_APP="$PWD/release/Kite-darwin-arm64/Kite.app/Contents/MacOS/Kite" pnpm e2e`. Playwright cannot attach to a `pnpm package` build. To seal the tested bundle, run `pnpm exec electron-fuses write --app release/Kite-darwin-arm64/Kite.app EnableNodeCliInspectArguments=off` and sign it again with `codesign --sign - --force --deep --preserve-metadata=entitlements,requirements,flags,runtime release/Kite-darwin-arm64/Kite.app`.

The local build uses an ad-hoc signature without an Apple Developer ID or notarization. Its signing settings let Electron load its bundled framework without a shared Apple team identifier. For development from a checkout use [the contributor guide](AGENTS.md).

## License

[MIT](LICENSE). Public job postings remain subject to their respective sources’ terms.
