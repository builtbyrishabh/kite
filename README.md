# Kite

[![Desktop checks](https://github.com/builtbyrishabh/kite/actions/workflows/desktop.yml/badge.svg)](https://github.com/builtbyrishabh/kite/actions/workflows/desktop.yml)

Kite is a personal desktop recruiter for software jobs and freelance projects. Give it a résumé, confirm your skills and set your constraints. It scans public job boards, explains its shortlist and can prepare a note using real examples of your work.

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

1. Open **Cirrus Studio** on Today. Compare the matching skills to the quoted requirements.
2. Choose **Prepare application → Prepare draft**. Read the note, supporting example and verdict.
3. Add an invented number to the note, save it and run review. Watch the approval clear and the Gmail simulator lock.
4. Try **Revise with feedback**. Go to **Activity** to see what ran.
5. Quit the demo. Run `pnpm start` for your own workspace. The sample database stays separate.

The [original browser prototype](prototype/index.html) is a standalone design sketch with scripted applications and replies. The desktop app uses the workflow below.

## Use your own profile

- **Profile** reads text-based PDF, DOCX, TXT and Markdown files on device. Check the suggested skills and select individual passages as evidence. Include a public link with a project if you want the Writer to use it.
- **Searches** starts with remote engineering roles and contract work. Tune the titles, skills, focus, exclusions, country and pay floor. The optional public search phrase adds a board query. Other matching rules run locally. Read the [source coverage and limits](docs/sources.md).
- **Today** separates strong matches from openings with questions about eligibility, pay, stack or experience. Each listing has its original link, private notes and an application stage. **Inbox** keeps new shortlists. The Activity view explains rejections and source outages.
- **Specialists** lets you change a role’s instructions, model, provider and access. Sign in with [Codex or Claude Code](docs/providers.md) for analysis, chat, writing and review. Each CLI runs its own agent loop. Discovery needs no subscription. Press **⌘J** to ask about your shortlist and **⌘K** to find a role.
- **Connections** controls local alerts and [Gmail through Composio](docs/composio.md). Mail starts in a simulator. You can opt into digests at your own address. An employer message can only become an unsent Gmail draft after review and an explicit action. Kite does not submit applications or message employers.

## What runs automatically

Kite checks for a due scan at startup, every minute and on wake. The default interval is six hours. Leave the app running. On macOS, closing the window keeps it running and quitting stops it. The sample workspace pauses the personal workspace.

Scans use local rules to rank openings and send one desktop alert for up to five new strong matches. The system controls delivery of desktop notifications. Check the Inbox if notifications are muted. Openings can close quickly. Check the employer’s page before applying.

Automatic drafting starts at **zero**. To enable it, add confirmed work examples, allow automatic writing and review, and choose a limit under **Specialists → Writer**. The limit counts automatic attempts in the previous 24 hours, including failures. Each draft can use one writing request and one separate review. Explicit requests are outside that limit.

If more jobs qualify than you have slots, Kite revisits them in rank order on later scans. A deferred opening must still appear in the results as a new, strong match. Kite checks the listing again where supported and skips withdrawn jobs without spending a slot. An opening gets one alert and at most one automatic writing attempt, even after a restart.

## Data and development

Kite stores your profile, job history, notes, chat and drafts in local SQLite files. These files are private to your workspace and are not encrypted by Kite. Use a protected OS account. Saved Composio credentials use OS-backed encryption. Only use examples you are comfortable sharing with your selected provider. See the [architecture and data boundaries](docs/architecture.md).

| Command | Purpose |
| --- | --- |
| `pnpm check` | Typecheck and run offline tests |
| `pnpm build` | Bundle Electron, preload and React into `dist/` |
| `pnpm e2e` | Exercise the built desktop with Playwright |
| `pnpm gate` | Run all of the above in order |
| `pnpm package` | Build a local desktop bundle under `release/` |

[Desktop CI](.github/workflows/desktop.yml) typechecks, tests and builds on Linux and macOS. The macOS job exercises the desktop on pull requests and main. On main it also runs the sample workflows against the signed app before uploading a macOS arm64 zip for 14 days. To reproduce it locally, run `pnpm package` and then `KITE_TEST_APP="$PWD/release/Kite-darwin-arm64/Kite.app/Contents/MacOS/Kite" pnpm e2e`.

The local build uses an ad-hoc signature without an Apple Developer ID or notarization. Its signing settings let Electron load its bundled framework without a shared Apple team identifier. For development from a checkout use [the contributor guide](AGENTS.md).

## License

[MIT](LICENSE). Public job postings remain subject to their respective sources’ terms.
