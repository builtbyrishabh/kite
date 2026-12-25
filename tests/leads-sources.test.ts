import assert from "node:assert/strict";
import test from "node:test";
import type { LeadSource } from "../src/core/ports.ts";
import { createLeadSources } from "../src/integrations/leads/index.ts";
import type { Transport } from "../src/integrations/sources/http.ts";

const signal = new AbortController().signal;
const ago = (days: number) => Math.floor(Date.now() / 1000) - days * 86400;
const story = {
  objectID: "41", title: "Launch HN: Leaf Loom (YC X25) – Better maps", points: 6,
  created_at_i: ago(2), story_text: '<a href="http://leafloom.example.test:8080/path?q=a">Maps</a>',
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
  assert.equal(rows[0]?.website, "https://leafloom.example.test");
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
      '<a href="https://jobs.lever.co/map">Apply</a> https://leafloom.example.test/ ' + "maps ".repeat(200),
  };
  const rows = await hiring([post, {}, { ...post, parent_id: 43, text: "Reply | https://reply.example.test" },
    { ...post, text: "Software Engineer | Remote | https://unnamed.example.test" },
    { ...post, text: "https://anon.example.test | Designer" },
    { ...post, text: "Map Co | Designer | https://jobs.lever.co/map" }]).fetch(signal);
  assert.equal(rows.length, 1);
  const [lead] = rows;
  assert.ok(lead);
  assert.equal(lead.website, "https://leafloom.example.test");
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

function employer(text: string) {
  return { type: "comment", id: 43, parent_id: 42, created_at: "2027-01-02T00:00:00Z", text };
}

test("text links must match the employer, including bare domains and actual anchor targets", async () => {
  const header = "Quill Harbor | Designer<p>";
  const unrelated = 'Like https://bigpay.example for boats. <a href="https://press.example">quillharbor.example</a> ' +
    "https://quillharbor.other.example https://other.example/quillharbor.example";
  assert.deepEqual(await hiring([employer(header + unrelated)]).fetch(signal), []);
  const rows = await hiring([employer(header + unrelated + " Visit quillharbor.example/jobs.")]).fetch(signal);
  assert.deepEqual(rows.map(row => row.website), ["https://quillharbor.example"]);
});

test("a story can submit a distinct site but its body cannot nominate unrelated sites", async () => {
  const hit = { ...story, story_text: "https://founder.example" };
  const rows = await source("hn-launch", async () => Response.json({ hits: [
    hit, { ...hit, url: "https://newbrand.example" },
  ] })).fetch(signal);
  assert.deepEqual(rows.map(row => row.website), ["https://newbrand.example"]);
});

test("recruiters, directories and shared hosting never count as submitted company sites", async () => {
  const hosts = ["grnh.se", "join.com", "deel.com", "myworkdaysite.com", "dover.com", "gem.com",
    "welcometothejungle.com", "huggingface.co", "hf.space", "streamlit.app", "railway.app", "itch.io",
    "steampowered.com", "stackexchange.com", "wikipedia.org", "crunchbase.com"];
  const hits = hosts.map(host => ({ ...story, story_text: null, url: "https://leaf." + host }));
  assert.deepEqual(await source("hn-launch", async () => Response.json({ hits })).fetch(signal), []);
});

test("obfuscated contacts stay out of company names and excerpts", async () => {
  for (const contact of ["writer [at] leaf [dot] com", "writer (at) leaf.example", "writer AT leaf DOT org"]) {
    const rows = await hiring([employer(`Leaf Loom ${contact} | Remote<p>https://leafloom.example`)]).fetch(signal);
    assert.equal(rows[0]?.company, "Leaf Loom");
    assert.doesNotMatch(JSON.stringify(rows), /writer/i);
  }
});

test("Show HN uses a short name or the submitted domain for sentence titles", async () => {
  const titles = ["Leaf Loom, make maps", "Quill; maps", "Harbor:maps", "I built maps", "A new map for boats",
    "The fastest way to draw", "Track ships offline", "Dune—Maps"];
  const hits = titles.map((title, i) => ({ ...story, title: "Show HN: " + title, url: `https://www.tide-${i}.example` }));
  const rows = await source("hn-show", async () => Response.json({ hits })).fetch(signal);
  assert.deepEqual(rows.map(row => row.company), ["Leaf Loom", "Quill", "Harbor", "Tide 3", "Tide 4", "Tide 5", "Tide 6", "Dune"]);
});

test("www aliases keep the newest signal", async () => {
  const hits = [{ ...story, url: "https://www.leaf.example" }, { ...story, url: "https://leaf.example", created_at_i: ago(1) }];
  const rows = await source("hn-launch", async () => Response.json({ hits })).fetch(signal);
  assert.deepEqual(rows.map(row => row.website), ["https://leaf.example"]);
});

test("hiring separates locations, formatting, role-like names and closure notices", async () => {
  const rows = await hiring([
    employer("Berlin, Germany | **Quill Harbor** | Designer<p>https://quillharbor.example"),
    employer("Harbor Architects | Engineer | Remote | Full time<p>https://harborarchitects.example"),
    employer("APPLICATIONS CLOSED | Engineer<p>https://applicationsclosed.example"),
  ]).fetch(signal);
  assert.deepEqual(rows.map(row => [row.company, row.location]), [
    ["Quill Harbor", "Berlin, Germany"], ["Harbor Architects", "Remote"],
  ]);
});

test("ambiguous sites and addresses alone are insufficient evidence", async () => {
  const rows = await hiring([
    employer("Quill Harbor | Remote<p>quillharbor.example or https://quillharbor.test"),
    employer("Leaf Loom | Remote<p>writer (at) leafloom.example"),
  ]).fetch(signal);
  assert.deepEqual(rows, []);
});

test("a domain-style employer name must match the whole domain", async () => {
  const rows = await hiring([employer("Quill.example | Engineer | St. Louis<p>https://quillexample.test https://quill.example")]).fetch(signal);
  assert.deepEqual(rows.map(row => [row.website, row.location]), [["https://quill.example", "St. Louis"]]);
});
