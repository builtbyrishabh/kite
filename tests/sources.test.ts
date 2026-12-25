import assert from "node:assert/strict";
import { test } from "node:test";
import type { JobSource } from "../src/core/ports.ts";
import { ashby } from "../src/integrations/sources/ashby.ts";
import { hackerNews } from "../src/integrations/sources/hacker-news.ts";
import { himalayas } from "../src/integrations/sources/himalayas.ts";
import { jobSource } from "../src/integrations/sources/http.ts";
import { createSources } from "../src/integrations/sources/index.ts";
import { jobicy } from "../src/integrations/sources/jobicy.ts";
import { remotive } from "../src/integrations/sources/remotive.ts";

const signal = new AbortController().signal;
const guid = "https://himalayas.app/companies/fictional/jobs/app-developer";
const job = {
  guid, applicationLink: guid + "?utm_source=api&ref=1", title: "App Developer", companyName: "Fictional",
  description: "<p>Design &amp; build.</p><script>invisible()</script><p>Use <b>TypeScript</b>.</p>",
  employmentType: "Contractor", categories: ["TypeScript"],
  currency: "USD", salaryPeriod: "hourly", minSalary: 45, maxSalary: 65,
  locationRestrictions: ["India", "France", "United Kingdom"], timezoneRestrictions: [5.5, 1, 0],
  pubDate: 1800000000, expiryDate: 1800003600,
};

test("the offline demo exercises real feed parsers and includes both projects and a restricted role", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected request"); });
  const sources = createSources({ demo: true });
  const listings = (await Promise.all(sources.map(source => source.fetch(signal)))).flat();
  assert.equal(network.mock.callCount(), 0);
  assert.ok(listings.some(row => row.kind === "contract" && row.salary?.period === "hour"));
  assert.ok(listings.some(row => row.kind === "full-time" && row.eligibleCountries?.includes("US")));
  assert.ok(listings.every(row => new URL(row.url).hostname === "kite.example"));
});

test("Himalayas uses anonymous contract search, preserves the apply URL and maps restrictions exactly", async () => {
  const feed = himalayas("IN", "TypeScript", "contracts");
  const source = jobSource(feed, async (url, options) => {
    const request = new URL(url);
    assert.equal(request.origin + request.pathname, "https://himalayas.app/jobs/api/search");
    assert.deepEqual(Object.fromEntries(request.searchParams), {
      country: "IN", q: "TypeScript", sort: "recent", employment_type: "Contractor",
    });
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(new Headers(options.headers).has("Authorization"), false);
    return Response.json({ jobs: [
      job, job, { ...job, guid: guid + "-unsafe", applicationLink: "javascript:alert(1)" },
      { ...job, guid: guid + "-other", applicationLink: "https://himalayas.app.invalid/companies/test" },
      { ...job, guid: guid + "-weekly", salaryPeriod: "weekly" },
    ] });
  }, () => job.pubDate * 1000);
  const rows = await source.fetch(signal);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    externalId: guid, company: "Fictional", title: "App Developer", url: guid,
    applyUrl: job.applicationLink, workMode: "remote", kind: "contract",
    location: "India, France, United Kingdom", eligibleCountries: ["IN", "FR", "GB"], utcOffsets: [5.5, 1, 0],
    description: "Design & build.\nUse TypeScript.", skills: ["TypeScript"],
    updatedAt: new Date(job.pubDate * 1000).toISOString(), expiresAt: new Date(job.expiryDate * 1000).toISOString(),
    salary: { currency: "USD", min: 45, max: 65, period: "hour" },
  });
  assert.equal(rows[1]?.salary, undefined);
});

test("the part-time feed includes evaluation contracts without exposing private criteria", async () => {
  const sources = createSources({ country: "IN", transport: async url => {
    assert.deepEqual(Object.fromEntries(new URL(url).searchParams), {
      country: "IN", q: "React", sort: "recent", employment_type: "Part Time",
    });
    return Response.json({ jobs: [{ ...job, employmentType: "Part Time", title: "AI Trainer" }] });
  } });
  const source = sources.find(s => s.id === "himalayas-react-part-time");
  assert.ok(source);
  const [offer] = await source.fetch(signal);
  assert.equal(offer?.kind, "part-time");
});

test("repeated scans share requests, expire cached offers and honor Retry-After without retrying", async () => {
  let now = job.pubDate * 1000 + 1000;
  let calls = 0;
  const source = jobSource(himalayas("IN", "TypeScript"), async () => {
    calls++;
    if (calls === 1) return new Response("private details", { status: 429, headers: { "retry-after": "120" } });
    return Response.json({ jobs: [job] });
  }, () => now);
  await assert.rejects(source.fetch(signal), { message: "Himalayas · TypeScript returned HTTP 429." });
  now += 119_000;
  await assert.rejects(source.fetch(signal), /pause/);
  assert.equal(calls, 1);
  now += 1000;
  const [first, second] = await Promise.all([source.fetch(signal), source.fetch(signal)]);
  assert.equal(first.length, 1);
  first[0]?.skills.push("mutation");
  assert.deepEqual(second[0]?.skills, ["TypeScript"]);
  now = job.expiryDate * 1000;
  assert.deepEqual(await source.fetch(signal), []);
  assert.equal(calls, 2);
  now += 3_600_000;
  await assert.rejects(source.fetch(AbortSignal.abort()), { name: "AbortError" });
  assert.equal(calls, 2);
  await source.fetch(signal);
  assert.equal(calls, 3);
});

test("failed feeds are distinct from empty feeds", async () => {
  const feed = himalayas("IN", "TypeScript");
  await assert.rejects(feed.read(async () => ({ error: "Unavailable" })), /Missing jobs/);
  await assert.rejects(feed.read(async () => ({ success: false, jobs: [] })), /unsuccessful/);
  await assert.rejects(feed.read(async () => ({ jobs: [{ unexpected: true }] })), /feed format/);
  assert.deepEqual(await feed.read(async () => ({ jobs: [] })), []);
  const source = jobSource(feed, async () => new Response("not JSON", { headers: { "content-type": "application/json" } }));
  await assert.rejects(source.fetch(signal), /malformed JSON/);
});

test("Ashby excludes private posts and distinguishes hybrid work and multi-zone salaries", async () => {
  const url = "https://jobs.ashbyhq.com/sample/design";
  const zone = { components: [{ compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 90000 }] };
  const role = {
    title: "Engineer", location: "Pune", secondaryLocations: [{ location: "Mumbai" }],
    jobUrl: url, applyUrl: url + "/application", isListed: true, employmentType: "FullTime",
    isRemote: true, workplaceType: "Hybrid", descriptionPlain: "Product team",
    compensation: { compensationTiers: [zone] },
  };
  const posts = await ashby("sample", "Sample").read(async () => ({ jobs: [
    { ...role, id: "secret", isListed: false }, { ...role, id: "public" },
    { ...role, id: "zones", compensation: { compensationTiers: [zone, zone] } },
  ] }));
  assert.deepEqual(posts.map(p => p.externalId), ["public", "zones"]);
  assert.equal(posts[0]?.workMode, "hybrid");
  assert.equal(posts[0]?.location, "Pune, Mumbai");
  assert.equal(posts[0]?.salary?.min, 90000);
  assert.equal(posts[1]?.salary, undefined);
});

test("Jobicy retains the public listing link and avoids inferring eligibility from the query", async () => {
  const url = "https://jobicy.com/jobs/employee-123";
  const rows = await jobicy("IN").read(async request => {
    assert.equal(new URL(request).searchParams.get("geo"), "india,apac,anywhere");
    return { jobs: [{
      id: 123, url, companyName: "Test", jobTitle: "Product Developer", jobGeo: "Australia",
      jobTypeSlugs: ["full-time"], jobDescription: "<p>Develop AI products.</p>", pubDate: "2026-01-03T14:00:00Z",
    }] };
  });
  assert.equal(rows[0]?.url, url);
  assert.equal(rows[0]?.location, "Australia");
});

test("Remotive parses explicit monthly pay and avoids refetching for six hours", async () => {
  let now = 0;
  let calls = 0;
  const offer = {
    id: 123, title: "Product Developer", company_name: "Test", job_type: "contract",
    description: "<p>Build a workflow.</p>", tags: ["TypeScript "], candidate_required_location: "Worldwide",
    publication_date: "2026-03-02T22:20:00", url: "https://remotive.com/remote-jobs/software-development/test",
    salary: "$3.5k–$5k/month",
  };
  const source = jobSource(remotive, async request => {
    calls++;
    assert.equal(request, "https://remotive.com/api/remote-jobs?limit=300");
    return Response.json({ jobs: [offer, { ...offer, id: 124, salary: "$40,000 - $50,000" }] });
  }, () => now);
  const rows = await source.fetch(signal);
  assert.equal(rows[0]?.kind, "contract");
  assert.deepEqual(rows[0]?.salary, { currency: "USD", min: 3500, max: 5000, period: "month" });
  assert.equal(rows[1]?.salary, undefined);
  now = 5 * 3_600_000;
  await source.fetch(signal);
  assert.equal(calls, 1);
  now = 6 * 3_600_000;
  await source.fetch(signal);
  assert.equal(calls, 2);
});

function thread(freelance: boolean, comments: (string | null)[]) {
  const title = freelance ? "Ask HN: Freelancer? Seeking freelancer? (January 2027)" : "Ask HN: Who is hiring? (January 2027)";
  const author = freelance ? "community" : "whoishiring";
  return hackerNews("IN", freelance).read(async url => {
    if (url.includes("search_by_date")) {
      return { hits: [{ title, author, objectID: "42", created_at_i: Math.floor(Date.now() / 1000) }] };
    }
    assert.equal(url, "https://hn.algolia.com/api/v1/items/42");
    const children = comments.map((text, i) => ({
      text, type: "comment", id: i + 55, parent_id: 42, created_at: "2027-01-01T00:00:00Z",
    }));
    return { id: 42, author, title, children: [...children, { ...children[0], id: 100, parent_id: 55 }] };
  });
}

test("Hacker News distinguishes employer posts from candidates, replies and unrelated chatter", async () => {
  const posts = await thread(true, [
    "SEEKING WORK | Full-stack Engineer | India",
    "SEEKING FREELANCER | AI Developer | Remote (worldwide)<p>Contact hiring@example.test</p>",
    "How should I hire a contractor?",
  ]);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]?.url, "https://news.ycombinator.com/item?id=56");
  assert.equal(posts[0]?.kind, "contract");
  assert.equal(posts[0]?.title, "AI Developer");
  assert.doesNotMatch(posts[0]?.description ?? "", /example\.test/);
});

test("Hacker News extracts only labelled pay for the applicable country", async () => {
  const posts = await thread(false, [
    "Test | Software Engineer | REMOTE (US or India) | US: $20/hr + equity; India: USD 1,500/month",
    "Test | Backend Engineer | REMOTE (India) | ₹12–22 LPA",
    "Test | Product Engineer | NOT REMOTE | $55",
  ]);
  assert.deepEqual(posts[0]?.salary, { currency: "USD", min: 1500, max: 1500, period: "month" });
  assert.deepEqual(posts[1]?.salary, { currency: "INR", min: 1200000, max: 2200000, period: "year" });
  assert.equal(posts[2]?.workMode, "onsite");
  assert.equal(posts[2]?.salary, undefined);
});

test("the individual job endpoint distinguishes a closed post, an outage and a changed posting", async () => {
  const feed = himalayas("IN", "TypeScript");
  const source = jobSource(feed, async url => {
    assert.equal(url, "https://himalayas.app/jobs/api/companies/fictional/jobs/app-developer");
    return Response.json({ job });
  });
  assert.equal((await source.verify!(guid, signal))?.title, job.title);
  const closed = jobSource(feed, async () => new Response("", { status: 410 }));
  assert.equal(await closed.verify!(guid, signal), null);
  const reset = () => new ReadableStream({ start(stream) { stream.error(new Error("Connection reset.")); } });
  assert.equal(await jobSource(feed, async () => new Response(reset(), { status: 404 })).verify!(guid, signal), null);
  await assert.rejects(jobSource(feed, async () => new Response(reset(), { status: 429 })).fetch(signal), /HTTP 429/);
  const down = jobSource(feed, async () => new Response("", { status: 503 }));
  await assert.rejects(down.verify!(guid, signal), /HTTP 503/);
  const changed = jobSource(feed, async () => Response.json({ job: { ...job, guid: guid + "-other" } }));
  await assert.rejects(changed.verify!(guid, signal), /same job/);
  const bad = jobSource(feed, async () => assert.fail("Must not request an untrusted URL"));
  await assert.rejects(bad.verify!("https://elsewhere.test/companies/company/jobs/post", signal));
});

test("an extra public search sends its phrase once and preserves the other feed caches", async () => {
  const urls: URL[] = [];
  const options = {
    country: "IN", cache: new Map<string, JobSource>(),
    transport: async (url: string) => {
      urls.push(new URL(url));
      return Response.json({ jobs: [job] });
    },
  };
  const original = createSources(options);
  const custom = createSources({ ...options, publicQueries: ["TypeScript", "C++", "c++"] });
  assert.equal(custom[0], original[0]);
  assert.equal(custom.length, original.length + 1);
  await custom.at(-1)!.fetch(signal);
  const again = createSources({ ...options, publicQueries: ["C++"] });
  await again.at(-1)!.fetch(signal);
  assert.equal(urls.length, 1);
  assert.deepEqual([...urls[0]!.searchParams], [["country", "IN"], ["q", "C++"], ["sort", "recent"], ["ai_training", "hide"]]);
  assert.deepEqual(createSources(options).map(x => x.id), original.map(x => x.id));
});

test("both Hacker News job feeds skip deleted comments", async () => {
  for (const freelance of [true, false]) assert.deepEqual(await thread(freelance, [null]), []);
});

test("Hacker News job feeds reject malformed search hits even beside a valid thread", async () => {
  for (const freelance of [true, false]) {
    const title = freelance ? "Ask HN: Freelancer? Seeking freelancer? (January 2027)" : "Ask HN: Who is hiring? (January 2027)";
    const author = "whoishiring";
    await assert.rejects(hackerNews("IN", freelance).read(async url => url.includes("search_by_date")
      ? { hits: [null, { title, author, objectID: "42", created_at_i: Math.floor(Date.now() / 1000) }] }
      : { id: 42, title, author, children: [] }));
  }
});
