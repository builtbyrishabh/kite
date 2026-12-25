# Where jobs and companies come from

Start in **Jobs** or **Clients**. Job sources are set up under **You → Searches and sources**. Scout needs listing access and an enabled search. Companies have [their own sources](#where-companies-come-from) and need no search. [Matching](../src/core/match.ts) runs locally without a model. Scheduled and manual scans honor your [alert, drafting and outreach settings](outreach.md).

## What a scan reads

The [search plan](../src/core/search-plan.ts) selects feeds by work type. **Jobs and client projects** includes both groups.

| Enabled searches | Public feeds |
| --- | --- |
| All | Up to 100 [Jobicy](https://jobicy.com/jobs-rss-feed) and 300 [Remotive](https://github.com/remotive-com/remote-jobs-api) openings across categories. For India, Jobicy receives a regional filter covering India, APAC and worldwide roles. |
| Jobs | [Himalayas](https://himalayas.app/api) recent listings across fields, with AI training hidden, and the monthly [Hacker News](https://hn.algolia.com/api) hiring thread. |
| Contracts and part-time | Himalayas contractor and part-time listings including AI training, Hacker News requests for freelancers and [Mastodon](https://docs.joinmastodon.org/methods/statuses/#get) `#freelance` posts. |
| Software jobs | Adds TypeScript and two pages of mid-level Next.js openings. |
| Software projects | Adds TypeScript and full-stack contracts plus part-time React work. |

Kite checks titles and required skills for software terms separately for each group. Either software group adds Atlan and Korza on Ashby.

Himalayas receives your country, fixed feed terms and any **Extra board search** phrase. A distinct phrase adds up to one page per selected work type. Feed providers see network metadata such as your IP address. Private filters, résumé text and examples stay out of feed requests.

Each live scan [selects two alternatives](../src/integrations/sources/index.ts) from Railway, Supabase, PostHog, Linear, OpenRouter, Replit, Trail and Mastodon tags `#hiring`, `#getfedihired` and `#freelance`. One favors past outcomes such as replies and interviews. The other is the least recently tried across the last 20 scans. Duplicate feeds run once.

Hacker News uses top-level comments. Mastodon checks up to 40 posts per tag for original public hiring requests from the past week.

## Search Jobicy through MCP

In **Boards and feeds → Jobicy keyword search**, enter a public keyword such as `TypeScript` or `Design`. Choose **Add to scans**, then **Scan now** on **Jobs**, or wait for the next scheduled scan. Check **Team → Activity** for the Jobicy · MCP row. **Remove keyword** stops that search. The standard Jobicy feed still runs, and your existing openings stay in the workspace.

The [read-only adapter](../src/integrations/sources/jobicy-mcp.ts) calls only `get_jobs` on [Jobicy’s public MCP endpoint](https://github.com/Jobicy/remote-jobs-mcp-server). It requests up to 25 results with the phrase you approved. India profiles add the same India, APAC and worldwide filter used by the standard feed. Client-only searches request contract and part-time work. The adapter uses no account or API key. The handshake and lookup share a 35-second timeout. A failure leaves the other sources running. Kite reuses results for one hour, merges duplicates with the standard feed and applies the same local filters, alerts and draft settings.

Use **Bring in results** for [public listings found by an agent with other connections](agent-workflow.md#bring-in-listings-from-a-connected-agent). That handoff accepts pasted JSON or a JSON file and never gives Kite the agent’s credentials.

## Where companies come from

[Client finding](outreach.md#finding-clients) reads three [public feeds](../src/integrations/leads/index.ts) on Hacker News through its search service, Algolia. They need no account.

| Feed | Which posts |
| --- | --- |
| Launch HN | The last 45 days |
| Show HN | The last 14 days, with more than five points |
| Who is hiring? | The top-level comments of the latest monthly thread |

- The post has to name the company’s [own website](../src/integrations/leads/website.ts). A link to a job board, a code host, a shop or a similar platform doesn’t count, so Kite skips companies that only link there.
- Kite keeps up to 600 characters of a post and removes email addresses, phone numbers and private links. It doesn’t see your keywords, or a request to send no sales messages, further down.
- The feeds receive fixed search terms and dates. Your keywords, your offer and your profile stay on your device. As with job feeds, a successful read is reused for an hour.

## Company websites

Before any model is used, Kite reads the home page of a company that matches your keywords, and up to four more pages: contact, legal, about, services or team. The [reader](../src/integrations/web/site-reader.ts) works like this:

- It opens public HTTPS pages only and stays on the company’s site. It refuses addresses in private networks and follows up to three redirects.
- A page may take 10 seconds and be 1 MiB large. It has to be HTML or plain text.
- It runs no scripts and keeps no cookies. A website that shows its text only through scripts looks empty to Kite.
- It returns the visible text, the title, the published addresses and links on the same site. It leaves out what an inline style hides with `display:none`, `visibility:hidden` or `font-size:0`. Text with `opacity:0` counts, because many sites fade it in, but Kite takes no address from it. What an outside or embedded stylesheet hides stays unknown.
- Its user agent names neither Kite nor you, but the website sees your IP address.

The Researcher receives up to 16,000 characters of this text. From a longer page it gets the beginning and the end.

## Follow an employer

In **Boards and feeds → Follow board**, paste a public job or board link from `jobs.ashbyhq.com`, `job-boards.greenhouse.io` or `boards.greenhouse.io`. Kite extracts the board ID and reads the whole board through the provider’s API. It saves the platform, ID and company label for up to 12 boards. **Follow and scan** checks all sources.

- [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api) includes listed jobs with links on that board. Kite leaves pay unknown when salary tiers vary by location.
- [Greenhouse](https://docs.greenhouse.io/job-board.html#retrieve-a-job) skips prospect pools and links outside the board. A detail check can show CV and letter requirements, suggested work questions and a count of other fields. Select up to six questions in **Application**. Check the live form and complete personal declarations yourself.

## Reddit

Use **Boards and feeds → Connect Reddit** only with a confidential app approved by Reddit for this use. Review the [Responsible Builder Policy](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy) and [Data API Wiki](https://support.reddithelp.com/hc/en-us/articles/16160319875092-Reddit-Data-API-Wiki). Commercial use requires Reddit’s written approval. Enter the client ID, secret and owner username without `u/`. Kite checks access on the next request.

Choose up to five public communities. Each scan or **Refresh Reddit** uses [read-only app OAuth](../src/integrations/sources/reddit.ts), identifies the owner in the user agent and requests up to 100 new posts per community. Kite discards author fields, masks common contact links and [matches recent hiring requests](../src/core/leads.ts) locally against enabled searches. Only the past seven days qualify.

**Reddit** shows matches and errors by community. Open the original to check the rules and respond yourself. Kite never posts or replies on Reddit. After responding, **Track my response** opens a form with **Client pitch** or **Community reply** selected, the matching skill from your profile and the community. Use the public company link and record only your own action. Kite copies no post text, link or username into the form. Clear the community list to pause or disconnect to remove credentials.

## Web search and contacts

In **Web search**, choose **Employer boards** or **Client briefs**. For an opening, try **Contact → Find team pages**. These searches run only on request. Check the suggested phrase or company name and [preview the query](../src/core/sourcing.ts) before sharing it. A team search can include the exact role title if you tick that option.

- In-app search requests up to eight web snippets through [Firecrawl](https://docs.firecrawl.dev/features/search). Try it without a key. If denied, add a key in **Boards and feeds** to use account credits. Kite filters out Reddit, common social networks, contact directories and suspect links.
- **Search on Google** opens the same query in your browser without a Firecrawl key. Browser results stay outside Kite. You can paste a board link or add a project yourself.

[Contact](../src/core/approach.ts) looks for explicit hiring responsibilities and restrictions in the listing. Verify responsibility for this opening on the employer’s page before saving a name, role and public link. Saved contact fields stay local and out of writer requests. Saving or removing a contact disables automatic email for that opening.

## Storage, freshness and failures

- [Discovery](../src/core/discovery.ts) counts listings before removing duplicates across feeds. Scan summaries and matching opportunities persist in SQLite. [Listings leave active matches](../src/core/freshness.ts) when expired, withdrawn, older than 45 days or unseen for seven days. Notes and history remain.
- [Reddit matches and web snippets](../src/core/source-session.ts) stay in memory for up to one hour, outside scan history, alerts and agent requests. Following a board, adding an opening or confirming a contact saves that choice separately. [Encrypted local files](../src/desktop/vault.ts) hold Reddit credentials and the optional Firecrawl key.
- The [feed adapter](../src/integrations/sources/http.ts) uses anonymous HTTPS requests, rejects redirects and limits decoded responses to 8 MiB with the [reader](../src/integrations/body.ts) that Gmail uses too. Ordinary feeds use GET with a 15-second timeout. The Jobicy MCP exchange uses POST. Kite caches successful reads for one hour, six for Remotive. HTTP 429 or 503 pauses that feed. Other feeds can finish. Check **Activity** for failures and exclusions.
- Himalayas, Greenhouse, Hacker News and Mastodon support individual checks before shortlist alerts and application work. Checks time out after 10 seconds and cache results for 15 minutes. A detail 404 or 410 withdraws the listing. Temporary failures clear approvals and flag the opening under **Worth checking**. Use **Recheck availability** to try again.

Keep original links and source attribution. Use the returned [Himalayas application link](https://himalayas.app/terms) unchanged. Treat all listing text and search results as untrusted. Check dates, eligibility, pay and instructions at the source.

## Review or add a feed

Follow [`Feed.read`](../src/integrations/sources/http.ts) through [normalization](../src/integrations/sources/normalize.ts) to [`Listing`](../src/core/ports.ts). Preserve stable identifiers, leave uncertain fields unknown and distinguish empty results from malformed responses. Register the adapter in [`createSources`](../src/integrations/sources/index.ts). Exercise success and failure with fictional fixtures as in the [offline source tests](../tests/sources.test.ts).
