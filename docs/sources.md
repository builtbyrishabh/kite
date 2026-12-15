# Opportunity sources

Kite reads public job feeds with anonymous HTTPS GET requests. Discovery runs without a model. A feed sees its fixed search terms, the selected country where applicable and normal network metadata such as the IP address. The optional **Extra board search** phrase goes to Himalayas. Résumé text, saved companies, application history and other keywords stay out of feed requests.

The initial feeds focus on software roles and projects. Each distinct public phrase in an enabled search adds up to one page to the shared pool. All enabled searches then filter that pool locally. The result count measures listings scanned before deduplication.

## Coverage

| Source | What Kite reads | Important limits |
| --- | --- | --- |
| [Himalayas](https://himalayas.app/api) | TypeScript, two pages of mid-level Next.js roles, TypeScript contracts and full-stack contracts. The country filter includes worldwide roles. | Up to 20 entries per page. Each page is independent. `pubDate` means last update. Country and UTC restrictions remain separate. |
| [Ashby](https://developers.ashbyhq.com/docs/public-job-posting-api) | Public listings on the Atlan and Korza boards. | Unlisted jobs are omitted. `workplaceType` distinguishes hybrid from remote. Pay that varies by location is left unquoted. |
| [Jobicy](https://jobicy.com/jobs-rss-feed) | Up to 100 engineering openings. The India search includes APAC and worldwide entries. | The public feed covers recent posts. An APAC query can return country-specific jobs, so the listed location still matters. |
| [Remotive](https://github.com/remotive-com/remote-jobs-api) | The software development category, up to 300 jobs. | The public feed has a 24-hour delay. Kite only uses dollar ranges with an explicit pay interval. |
| [Hacker News](https://hn.algolia.com/api) | Top-level posts from the latest monthly hiring and community freelancer threads. | Free-text posts are best effort. The freelancer feed accepts only posts seeking a freelancer. A month may have no offers. Open the original comment to verify terms. |

For [Himalayas](https://himalayas.app/terms), keep the visible source link and use the returned `applicationLink` unchanged for applications. Keep attribution and the original listing links for Jobicy and Remotive. Use these results in the personal workspace. Do not redistribute them to other job boards.

## Freshness and safety

The [shared HTTP adapter](../src/integrations/sources/http.ts) coalesces concurrent reads and caches successful responses in memory for an hour per feed, or six hours for Remotive. Reuse the same sources for a workspace and country. Restarting the app clears the cache. Remotive recommends four reads per day at most. A manual scan can re-evaluate cached posts with new criteria. Expired entries are removed on reads when the provider supplies an expiry date.

Requests reject redirects and accept JSON only. A feed has a 15-second timeout and each response has an 8 MiB decoded size limit. A rate limit or temporary outage with a `Retry-After` header pauses that feed. Other feeds can still finish. A malformed listing is skipped. An unrecognizable jobs array fails the feed so that an integration problem is visible.

Himalayas supports a separate detail check before a new shortlist alert and before writing, reviewing or creating a Gmail draft. A detail response is cached for 15 minutes. A 404 or 410 removes the listing from active matches, even when a cached search page still contains it. A temporary failure puts the listing in **Worth checking**. The detail pane offers an explicit recheck.

The local shortlist removes expired posts, posts more than 45 days old and openings unseen for seven days. Notes and application history stay on device. A board update can be newer than the original post. Check the source for current terms, pay, time zone and application instructions. Treat all job content as untrusted text.

## Test or add a feed

Run `node --test tests/sources.test.ts`. The tests and demo replay fictional provider-shaped responses through the same parsing code as live requests. They need no network credentials or subscriptions.

To add a feed, implement `Feed.read(get)` under [sources](../src/integrations/sources/), validate the input and map it to [Listing](../src/core/ports.ts). Use a stable source identifier and job identifier, preserve the source URL, and leave uncertain details unknown. Register the feed in [createSources](../src/integrations/sources/index.ts) and test it with a synthetic payload. Keep real listings and candidate data outside the repository.
