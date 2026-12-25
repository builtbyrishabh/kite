import assert from "node:assert/strict";
import { test } from "node:test";
import { safeOutgoingText } from "../src/core/outgoing-text.ts";

const ordinary = [
  "Hi Jules, I can move the account view to Nuxt.js. Could we start with sign-in?",
  "I traced a similar hang to the worker in Deno. Would a short trace help?",
  "My last UI used Svelte.js for the booking calendar. Is that still your stack?",
  "Could you share the package.json from the failing build? I can check the versions.",
  "I can explain the model in a notebook. Is a .ipynb file useful?",
  "Thanks for the mockups. I have shipped charts with D3.js and can adapt those here.",
  "The job mentions C# and .NET 8. I maintain two services on that runtime.",
  "I used React Native 0.74 for offline maps. Are your drivers often out of coverage?",
  "Would you like a sample Dockerfile? I can include the local compose.yaml too.",
  "I would start with the tests in checkout.spec.ts. Which payment method fails most?",
  "Can you reproduce this on Android 14? My test phone runs build 24501038.",
  "Thanks, I found ticket 827134692 in the export. Was that the last failed import?",
  "I helped a library index 2 400 000 records. What is the size of your catalog?",
  "We moved 15.600.000 entries in batches. How many rows change daily?",
  "Can I confirm the invoice amount? I see 12,450.00 on the statement.",
  "My availability starts 2027-03-12. Would that suit your release plan?",
  "I worked on logistics from 2018–2022. Is routing the first milestone?",
  "Thanks for the brief. I have 4.5 years of experience maintaining Rails apps.",
  "The fix reduced p95 to 0.32 seconds. What latency do your visitors see?",
  "My team reached 99.95% uptime. Would you like to hear about our rollout?",
  "I can check the query plan in PostgreSQL 16.2. Is a staging copy available?",
  "I used pandas.DataFrame to reconcile the monthly totals. Can you share a sample?",
  "I suspect the issue is in JSON.parse. Could you send a redacted payload?",
  "Could I show your team how I handle retries with Promise.allSettled?",
  "I built an importer with csv.DictReader. How are multiline fields handled?",
  "I can move the scheduler to Python 3.11.9. Does your host support it?",
  "Would a migration from v1.8.0 to v2.0.1 help with the sync issue?",
  "The client expects an archive named output.tar.gz. Can that name change?",
  "My last project used AWS Lambda with Node 20. Is cold start time a concern?",
  "Could we pair on the user flow? I can meet at 10:30 a.m. on Tuesday.",
  "I shipped a bilingual help desk for a small retailer. Which locales come first?",
  "Thanks for reaching out. I can send a short overview of my billing work.",
  "I tested the demo on a 13-inch display. Are tablet layouts in scope?",
  "I can prepare the chart in R. Would a PDF report fit the review process?",
  "I built a theme around Tailwind CSS 3.4. Is the existing design system documented?",
  "I can check the schema in schema.graphql. Are subscriptions enabled?",
  "The sync failed on 03/04/2026. Could you confirm the timezone on the server?",
  "I wrote a Rust parser for large CSV files. Would a benchmark help?",
  "I can cover the US afternoon shift. How often are weekend releases needed?",
  "Thanks, I can walk you through the prototype. Does Thursday work for you?",
];

test("ordinary technical and business emails pass the local contact check", () => {
  assert.deepEqual(ordinary.filter(body => !safeOutgoingText(body)), []);
});

const contacts = [
  "See my work at studio.dev", "I can help. https://cv.invalid", "Meet me at www.portfolio.invalid",
  "Details at app.internal/team", "Reach me at developer@example.invalid", "My page is **studio**.com",
  "Visit design .co", "Message @design on Telegram", "Here is my number +44 20 7946 0123",
  "Please call (212) 555-0123", "My cell is 212/555/0123", "Try 020 7946 0123",
  "My résumé is on studio.\u034fcom", "Visit 127.0.0.1", "My calendar is at Cal.com",
  "Here is my contact mailto:me@example.org", "I work at design.io", "See samples at tiny.ly",
  "My page is design.fr", "Visit example.NET/resume",
];

test("contact-shaped text needs an exact source even in otherwise ordinary prose", () => {
  assert.deepEqual(contacts.filter(body => safeOutgoingText(body)), []);
  assert.ok(safeOutgoingText("I use Cal.com", "Cal.com"));
  assert.ok(safeOutgoingText("I use ASP.NET and asyncio.TaskGroup."));
  assert.ok(safeOutgoingText("I maintain README.md, server.py, app.rs and deploy.sh."));
});

test("parenthesized dates, grouped counts, code references and decimals are not contacts", () => {
  for (const text of ["(2024-2025)", "(2026-12-01)", "Node.js/Express", "Next.js:", "main.py:120",
    "0.0000012", "(10.000.000 rows)"]) assert.ok(safeOutgoingText(text), text);
  for (const text of ["+49 (0)30 1234567", "acme.io/contact", "https://example.js/demo", "test@acme.io",
    "020 7946 0123", "(212) 555-0123"]) assert.equal(safeOutgoingText(text), false, text);
  for (const skill of ["socket.io", "java.io"]) assert.ok(safeOutgoingText(skill, skill));
});

test("file extensions that are also country domains still count as links with a path", () => {
  const links = ["acme.sh/contact", "acme.rs/contact", "acme.py/abc"];
  assert.deepEqual(links.filter(link => safeOutgoingText(link)), []);
});

test("domestic phone numbers with spaced prefixes are distinct from decimals and grouped counts", () => {
  const phones = ["0 800 12 34 56", "0 20 7946 0958", "0 170 1234567", "(030 123 456)"];
  assert.deepEqual(phones.filter(text => safeOutgoingText(text)), []);
  assert.ok(safeOutgoingText("0.0000012 and (10.000.000 rows)"));
});
