import assert from "node:assert/strict";
import test from "node:test";
import type { LeadSource } from "../src/core/ports.ts";
import { createLeadSources } from "../src/integrations/leads/index.ts";
import type { Transport } from "../src/integrations/sources/http.ts";

const signal = new AbortController().signal;
const ago = (days: number) => Math.floor(Date.now() / 1000) - days * 86400;
const story = {
  objectID: "41", title: "Launch HN: Leaf Loom (YC X25) – Better maps", points: 6,
  created_at_i: ago(2), story_text: '<a href="http://leaf.example.test:8080/path?q=a">Maps</a>',
};

function source(id: string, transport: Transport) {
  const feed = createLeadSources({ transport }).find(item => item.id === id);
  assert.ok(feed);
  return feed;
}

test("launches use the latest post per origin, within the window, despite broken neighbours", async () => {
  const feed = source("hn-launch", async url => {
    assert.equal(new URL(url).host, "hn.algolia.com");
    assert.equal(new URL(url).searchParams.get("query"), "Launch HN");
    return Response.json({ hits: [
      null, story, { ...story, objectID: "42", created_at_i: ago(1) }, story,
      { ...story, url: "https://old.example.test", created_at_i: ago(46) },
      { ...story, url: "https://other.example.test", title: "Ask HN: How to launch HN?" },
    ] });
  });
  const rows = await feed.fetch(signal);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.company, "Leaf Loom");
  assert.equal(rows[0]?.website, "https://leaf.example.test");
  assert.equal(rows[0]?.signal.url, "https://news.ycombinator.com/item?id=42");
});

test("Show HN requires traction, recency and an independent domain", async () => {
  const { story_text, ...base } = story;
  const show = { ...base, title: "Show HN: Leaf Loom – Maps", url: "http://maps.example.test/path" };
  const blocked = ["github.com", "apps.apple.com", "x.com", "youtu.be", "docs.google.com", "bit.ly",
    "maps.vercel.app", "maps.github.io", "boards.greenhouse.io", "jobs.ashbyhq.com", "jobs.lever.co",
    "apply.workable.com", "127.0.0.1", "user:password@secret.example.test"];
  const rows = await source("hn-show", async () => Response.json({ hits: [
    ...blocked.map(host => ({ ...show, url: "https://" + host })), show,
    { ...show, points: 5, url: "https://low.example.test" },
    { ...show, created_at_i: ago(15), url: "https://old.example.test" },
  ] })).fetch(signal);
  assert.deepEqual(rows.map(row => row.website), ["https://maps.example.test"]);
});

function hiring(children: unknown[]) {
  const thread = { author: "whoishiring", title: "Ask HN: Who is hiring? (January 2027)" };
  return source("hn-hiring-leads", async url => url.endsWith("/items/42")
    ? Response.json({ ...thread, id: 42, children })
    : Response.json({ hits: [null, { ...thread, objectID: "42", created_at_i: ago(2) }] }));
}

test("only named top-level employers, with no applicant contacts or markup", async () => {
  const post = {
    type: "comment", id: 43, parent_id: 42, created_at: "2027-01-02T00:00:00Z",
    text: 'Leaf Loom | Map designer | Remote<p>jobs@example.test +1 (212) 555-0100 or 555-0123 ' +
      '<a href="https://jobs.lever.co/map">Apply</a> https://leaf.example.test/ ' + "maps ".repeat(200),
  };
  const rows = await hiring([post, {}, { ...post, parent_id: 43, text: "Reply | https://reply.example.test" },
    { ...post, text: "Software Engineer | Remote | https://unnamed.example.test" },
    { ...post, text: "https://anon.example.test | Designer" },
    { ...post, text: "Map Co | Designer | https://jobs.lever.co/map" }]).fetch(signal);
  assert.equal(rows.length, 1);
  const [lead] = rows;
  assert.ok(lead);
  assert.equal(lead.website, "https://leaf.example.test");
  assert.equal(lead.company, "Leaf Loom");
  assert.equal(lead.signal.kind, "hiring");
  assert.match(lead.signal.text, /Map designer/);
  assert.doesNotMatch(JSON.stringify(lead), /@|555|<a/);
  assert.ok(lead.signal.text.length <= 600);
});

test("schema drift is distinct from empty results", async () => {
  await assert.rejects(hiring([{ changed: true }]).fetch(signal));
  for (const body of [{ results: [] }, { hits: [{}] }]) {
    await assert.rejects(source("hn-launch", async () => Response.json(body)).fetch(signal));
  }
  assert.deepEqual(await hiring([]).fetch(signal), []);
});

test("shared polls, cancellation and Retry-After apply across factory calls", async () => {
  let calls = 0;
  const cache = new Map<string, LeadSource>();
  const transport: Transport = async (_, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    return ++calls === 1 ? new Response(null, { status: 429, headers: { "Retry-After": "90" } })
      : Response.json({ hits: [story] });
  };
  const sources = () => createLeadSources({ cache, transport });
  const first = sources()[0]!;
  await assert.rejects(first.fetch(signal), /429/);
  await assert.rejects(sources()[0]!.fetch(signal), /pause/);
  assert.equal(calls, 1);
  const next = sources()[1]!;
  await Promise.all([next.fetch(signal), next.fetch(signal)]);
  await next.fetch(signal);
  await assert.rejects(next.fetch(AbortSignal.abort()), /abort/i);
  assert.equal(calls, 2);
});

test("an interrupted poll is never cached and oversized JSON is rejected", async () => {
  const controller = new AbortController();
  let calls = 0;
  const feed = source("hn-launch", async (_, options) => {
    if (++calls === 1) {
      controller.abort();
      assert.ok(options.signal?.aborted);
      return Response.json({ hits: [] });
    }
    return Response.json({ padding: "x".repeat(8 * 1024 * 1024), hits: [] });
  });
  await assert.rejects(feed.fetch(controller.signal), /abort/i);
  await assert.rejects(feed.fetch(signal), /download limit/);
  assert.equal(calls, 2);
});

test("offline demo returns only fictional websites through all three sources", async () => {
  const feeds = createLeadSources({ demo: true, transport: async () => assert.fail("network") });
  const groups = await Promise.all(feeds.map(feed => feed.fetch(signal)));
  assert.equal(groups.length, 3);
  assert.ok(groups.every(group => group.length));
  const rows = groups.flat();
  assert.ok(rows.length >= 8);
  assert.equal(new Set(rows.map(row => row.website)).size, rows.length);
  for (const row of rows) assert.match(row.website, /^https:\/\/[a-z-]+\.example\.test$/);
});
