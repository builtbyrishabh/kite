# Kite

[![Desktop checks](https://github.com/builtbyrishabh/kite/actions/workflows/desktop.yml/badge.svg)](https://github.com/builtbyrishabh/kite/actions/workflows/desktop.yml)

Kite is a desktop app that helps you find paid work. Give it a résumé or a few sentences about your business. It looks for companies that may need you and for open jobs. Then it prepares emails and applications, and you decide what goes out.

![Today in the sample workspace, with an email to a fictional company waiting for approval](docs/desktop.png)

## How it works

1. **Describe your work.** Drop a résumé, write a few sentences, or both. Correct the summary and tick the examples Kite may quote.
2. **Kite searches.** It reads job boards and public posts from companies that launch something or hire. Rules on your computer pick the matches. No AI model is involved in this step.
3. **Kite writes and checks.** For a company that fits, it reads their website and drafts one email with up to two follow-ups. For a job, it prepares a CV, a cover letter and form answers when you ask. A second specialist checks each text against the facts you confirmed.
4. **You approve.** Emails wait on **Today**. Kite sends the ones you tick from your Gmail account. When a company answers, the follow-ups stop and Kite drafts a reply for you to approve.

## What Kite never does without you

- It sends no email, application or WhatsApp reply before you approve that exact text. You can take back an approved email for ten minutes.
- It never submits a form on a website and never posts on Reddit. You do that yourself.
- It sends your résumé to Claude Code or Codex only when you press the button that names one of them. You see the exact text first. You can also have it read on your computer only. Later tasks share the details you confirmed, such as your skills, your offer and the examples you ticked.
- It never falls back to an API key or to another provider.

Two things go out by themselves, but only after you turn them on: posts on LinkedIn about the examples you tick for it, and your shortlist by email to your own address.

Kite makes at most five sends in 24 hours, on email, WhatsApp and LinkedIn together. The shortlist doesn’t count.

## What you need

- **A Mac with Apple silicon.** The desktop tests run there. Kite also starts on Linux from source.
- **Node.js 24.12 or newer and pnpm 10.20.0.**
- **Claude Code or Codex, signed in with your own subscription.** They write, check and look into companies. Searching for jobs works without them. See [providers](docs/providers.md).
- **To send email:** Gmail, connected [through Composio](docs/composio.md). To email companies you also need a postal address, because every sales email has to show one.

## Start

```sh
git clone https://github.com/builtbyrishabh/kite.git
cd kite
pnpm install --frozen-lockfile
pnpm exec install-electron
pnpm demo
```

`pnpm demo` opens a sample with invented people and companies. It stays offline and only simulates sending. Approve an email on **Today** and watch an answer come in. The [guide](docs/guide.md) has a longer tour.

Run `pnpm start` for your own workspace. The two workspaces share no data.

## Good to know

- Kite works only while it is open. By default it looks for new work every six hours.
- It emails only general addresses, such as hello@, that a company publishes on its own website. The company has to be in the United States, Canada, New Zealand, Ireland, France, Norway or the United Kingdom, where it also has to be Ltd, PLC or LLP. If the address or the country is missing, Kite prepares a short message you send yourself. Companies in other countries it only lists.
- Your data stays in files on your computer. Kite encrypts saved keys, but not your profile, notes and drafts.
- The tests for Gmail, WhatsApp and LinkedIn run offline. After your first send, check that the message arrived as you expect.

## Read more

- [Guide](docs/guide.md): a tour, applications, your profile, searches and what runs automatically
- [Outreach](docs/outreach.md): clients, email, WhatsApp, LinkedIn and all limits
- [Sources](docs/sources.md): where jobs and companies come from
- [Use Kite with another agent](docs/agent-workflow.md)
- [How Kite works](docs/architecture.md): code, data and boundaries

## Development

| Command | Purpose |
| --- | --- |
| `pnpm check` | Check types and run the offline tests |
| `pnpm build` | Bundle the app into `dist/` |
| `pnpm e2e` | Run the built app through Playwright in hidden windows |
| `pnpm gate` | Run all of the above in order |
| `pnpm package` | Package the app for your computer under `release/` |

Start with the [contributor guide](AGENTS.md). [Build and package](docs/architecture.md#build-and-package) explains the signed app.

## License

[MIT](LICENSE). Public job postings remain subject to their sources’ terms.
