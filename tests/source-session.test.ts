import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Kite, type Dependencies } from "../src/core/kite.ts";
import { initialSettings } from "../src/core/model.ts";
import { SourceError, type CommunityPost, type JobSource, type WebHit } from "../src/core/ports.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { Store } from "../src/storage/store.ts";

const start = Date.parse("2026-05-01T12:00:00Z");
const board = { platform: "greenhouse", slug: "fern", company: "Fern Systems" } as const;
const listing: JobSource = {
  id: "greenhouse-fern", name: "Fern Systems · Greenhouse", website: "https://job-boards.greenhouse.io/fern",
  async fetch() {
    return [{
      externalId: "12", title: "Full-stack AI Engineer", company: board.company, url: this.website + "/jobs/12",
      description: "Build an AI search engine with TypeScript, React and Next.js.",
      workMode: "remote", location: "India", kind: "full-time", skills: [],
    }];
  },
};
const post: CommunityPost = {
  id: "ab12", channel: "sample", url: "https://posts.example.test/ab12", publishedAt: new Date(start).toISOString(),
  title: "Need someone to fix a Next.js checkout",
  text: "A TypeScript project for our AI assistant, remote worldwide. CommunityMarker75.",
};
const hit: WebHit = { title: "WebMarker32", description: "Public page", url: "https://research.example.test/team" };
const search = { type: "searchWeb", term: "Next.js", intent: "jobs" };
const link = (session: string, index = 0) => ({ type: "openResult", session, index });

function setup(t: TestContext, overrides: Partial<Dependencies> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "kite-discovery-"));
  const store = new Store(join(dir, "sample.sqlite"));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const settings = initialSettings("demo", true);
  settings.boards = [board];
  settings.communities = ["sample"];
  store.configure(settings);
  let clock = start;
  const agent = demoAgent();
  const prompts: string[] = [], queries: string[] = [], opened: string[] = [], channels: string[] = [];
  const app = new Kite({
    store, demo: false, now: () => clock, async open(url) { opened.push(url); }, notify() {}, changed() {},
    sources: () => [listing],
    agents: [{ ...agent, async run(request, signal) {
      prompts.push(JSON.stringify(request));
      return agent.run(request, signal);
    } }],
    connections: {
      community: { async read(channel) { channels.push(channel); return [post]; } },
      web: { async search(query: string) { queries.push(query); return [hit]; } },
    },
    ...overrides,
  });
  return {
    app, queries, channels, opened, prompts,
    get state() { return app.snapshot(); },
    advance(ms: number) { clock += ms; },
    async act(input: unknown) { assert.deepEqual(await app.act(input), {}); },
    checkPrivate() {
      // Include uncheckpointed SQLite writes as well as agent request bodies.
      const files = readdirSync(dir).map(name => readFileSync(join(dir, name)).toString());
      for (const value of [...files, ...prompts]) {
        assert.doesNotMatch(value, /CommunityMarker75|WebMarker32|AgentMarker18|posts\.example|research\.example|PrivateFailure12/);
      }
    },
  };
}

test("scheduled scans pass followed boards, isolate partial outages and draft only for a ranked job", async t => {
  const boardsSeen: string[] = [];
  const f = setup(t, {
    sources({ boards }) {
      boardsSeen.push(...boards.map(b => b.slug));
      return [listing, { ...listing, id: "unavailable", async fetch() { throw new Error("PrivateFailure12"); } }];
    },
    connections: { community: { async read(channel) {
      if (channel === "limited") throw new SourceError("Rate limited.");
      if (channel === "offline") throw new Error("PrivateFailure12");
      return [post];
    } } },
  });
  await f.act({ type: "configure", settings: { ...f.state.settings, dailyDrafts: 1, communities: ["sample", "limited", "offline"] } });
  await f.app.tick();
  await f.app.tick();
  assert.deepEqual(boardsSeen, [board.slug]);
  assert.equal(f.state.scans[0]?.state, "partial");
  assert.equal(f.state.discovery.community?.leads[0]?.id, post.id);
  assert.equal(f.state.discovery.community?.channels[1]?.error, "Rate limited.");
  assert.ok(f.state.discovery.community?.channels[2]?.error);
  assert.doesNotMatch(JSON.stringify(f.state), /PrivateFailure12/);
  assert.deepEqual(f.state.jobs.map(job => job.company), [board.company]);
  assert.ok(f.state.jobs[0]?.draft);
  assert.ok(f.prompts.length >= 2);
  assert.deepEqual(f.state.inbox[0]?.opportunityIds, [f.state.jobs[0]?.id]);
  assert.deepEqual(f.opened, []);
  f.checkPrivate();
});

test("manual community reads bypass boards, clear stale results on failure, and stay out of recruiter context", async t => {
  const f = setup(t);
  await f.act({ type: "scanCommunities" });
  assert.equal(f.state.scans.length, 0);
  assert.equal(f.state.jobs.length, 0);
  assert.deepEqual(f.channels, ["sample"]);
  const session = f.state.discovery.community!.id;
  await f.act(search);
  await f.act({ type: "chat", question: "Which roles should I consider?" });
  assert.equal(f.prompts.length, 1);
  await f.act(link(session));
  assert.deepEqual(f.opened, [post.url]);
  f.app.changeSources({
    community: { async read() { throw new Error("PrivateFailure12"); } },
    web: { async search() { throw new Error("PrivateFailure12"); } },
  });
  await f.act({ type: "scan" });
  assert.equal(f.state.scans[0]?.state, "completed");
  assert.deepEqual(f.state.discovery.community?.leads, []);
  assert.ok(f.state.discovery.community?.channels[0]?.error);
  assert.ok((await f.app.act(link(session))).error);
  assert.ok((await f.app.act(search)).error);
  assert.equal(f.state.discovery.results, undefined);
  assert.doesNotMatch(JSON.stringify(f.state), /PrivateFailure12/);
  f.checkPrivate();
});

test("a board outage leaves community review available and cancellation discards an unfinished scan", async t => {
  const f = setup(t, { sources: () => [{ ...listing, async fetch() { throw new Error("PrivateFailure12"); } }] });
  assert.ok((await f.app.act({ type: "scan" })).error);
  assert.equal(f.state.scans[0]?.state, "failed");
  assert.equal(f.state.discovery.community?.leads.length, 1);
  const stopped = setup(t);
  stopped.app.changeSources({
    community: { async read() { stopped.app.cancel(); return [post]; } },
    web: { async search() { stopped.app.cancel(); return [hit]; } },
  });
  await stopped.app.tick();
  assert.equal(stopped.state.scans[0]?.state, "cancelled");
  assert.equal(stopped.state.discovery.community, undefined);
  assert.deepEqual(stopped.state.jobs, []);
  assert.deepEqual(stopped.state.inbox, []);
  assert.match((await stopped.app.act(search)).error ?? "", /stopped/i);
  assert.equal(stopped.state.discovery.results, undefined);
  stopped.checkPrivate();
});

test("agent listings stay out of storage and recruiter prompts until saved, and expire like web results", async t => {
  const f = setup(t);
  const row = { company: "Maple Yard", title: "Full-stack AI Engineer", project: false,
    url: "https://maple.example.org/job/9", description: "AgentMarker18. Build AI services with TypeScript and React. Remote worldwide." };
  const check = { type: "screenLeads", json: JSON.stringify([row]) };
  await f.act(check);
  const review = f.state.discovery.agent!;
  assert.equal(review.leads.length, 1);
  assert.deepEqual(f.state.jobs, []);
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.prompts, []);
  await f.act({ type: "chat", question: "Which role should I prioritize?" });
  await f.act(link(review.id));
  assert.deepEqual(f.opened, [row.url]);
  assert.ok((await f.app.act({ ...check, json: "AgentMarker18" })).error);
  assert.equal(f.state.discovery.agent, undefined);
  assert.ok((await f.app.act(link(review.id))).error);
  await f.act(check);
  f.advance(3_600_000);
  assert.equal(f.state.discovery.agent, undefined);
  f.checkPrivate();
});

test("a browser search needs an explicit click and never retries or queries the web adapter", async t => {
  const f = setup(t);
  const command = { ...search, term: "C++ & Node.js", browser: true };
  assert.ok((await f.app.act({ ...command, term: "+1 555-555-0111" })).error);
  assert.ok((await f.app.act({ ...command, url: "https://other.example.test" })).error);
  assert.deepEqual(f.opened, []);
  await f.act(command);
  assert.equal(f.opened.length, 1);
  const link = new URL(f.opened[0]!);
  assert.equal(link.origin, "https://www.google.com");
  assert.deepEqual([...link.searchParams.keys()], ["q"]);
  assert.ok(link.searchParams.get("q")?.startsWith("C++ & Node.js hiring "));
  assert.deepEqual(f.queries, []);
  assert.equal(f.state.discovery.results, undefined);
  const sample = setup(t, { demo: true });
  assert.ok((await sample.app.act(command)).error);
  assert.deepEqual(sample.opened, []);
});

test("web and team queries are explicit, scoped and only open current result indices", async t => {
  const f = setup(t);
  await f.act({ type: "scan" });
  const id = f.state.jobs[0]!.id;
  const team = { ...search, intent: "team", term: board.company, id };
  assert.ok((await f.app.act({ ...team, role: "Another role" })).error);
  assert.ok((await f.app.act({ ...search, role: "Another role" })).error);
  for (const input of [{ ...search, id }, { ...team, id: undefined }, { ...team, id: "unknown" },
    { ...search, term: "private@example.test" }, { ...search, term: "site:reddit.com" }]) {
    assert.ok((await f.app.act(input)).error);
  }
  assert.deepEqual(f.queries, []);
  await f.act(search);
  const original = f.state.discovery.results!;
  await f.act(team);
  const research = f.state.discovery.team!;
  assert.equal(research.jobId, id);
  assert.equal(research.role, undefined);
  assert.equal(f.state.discovery.results?.id, original.id);
  await f.act({ ...search, intent: "projects" });
  assert.deepEqual(f.queries, [
    "Next.js hiring (site:jobs.ashbyhq.com OR site:job-boards.greenhouse.io OR site:boards.greenhouse.io)",
    '"Fern Systems" (leadership OR "our team" OR "hiring manager") -site:linkedin.com -site:reddit.com',
    'Next.js ("looking for a contractor" OR "seeking a freelancer" OR "request for proposals") -site:reddit.com',
  ]);
  assert.ok((await f.app.act(link(original.id))).error);
  assert.ok((await f.app.act(link(research.id, 1))).error);
  assert.ok((await f.app.act({ ...link(research.id), url: "https://other.example.test" })).error);
  await f.act(link(research.id));
  await f.act({ ...team, role: f.state.jobs[0]!.title });
  assert.match(f.queries.at(-1)!, /"Fern Systems" "Full-stack AI Engineer"/);
  f.advance(3_600_000);
  assert.ok((await f.app.act(link(research.id))).error);
  assert.equal(f.state.discovery.results, undefined);
  assert.equal(f.state.discovery.community, undefined);
  assert.deepEqual(f.opened, [hit.url]);
  f.checkPrivate();
});

test("changing the search, disabling Scout, locked credentials and the demo invalidate access correctly", async t => {
  const f = setup(t);
  await f.act({ type: "scanCommunities" });
  await f.act(search);
  const session = f.state.discovery.results!.id;
  const settings = f.state.settings;
  settings.agents.scout.autonomy = "off";
  await f.act({ type: "configure", settings });
  assert.equal(f.state.discovery.community, undefined);
  for (const cmd of [link(session), { type: "scanCommunities" }, search, { type: "scan" }]) {
    assert.ok((await f.app.act(cmd)).error);
  }
  await f.app.tick();
  assert.equal(f.state.scans.length, 0);
  assert.equal(f.queries.length, 1);
  assert.equal(f.channels.length, 1);
  settings.agents.scout.autonomy = "manual";
  await f.act({ type: "configure", settings });
  await f.act(search);
  f.app.changeSources({ community: "locked", web: "locked" });
  assert.equal(f.state.discovery.results, undefined);
  assert.equal(f.state.discovery.reddit, "locked");
  assert.ok((await f.app.act(search)).error);
  assert.ok((await f.app.act({ type: "scanCommunities" })).error);
  f.app.changeSources({});
  assert.equal(f.state.discovery.reddit, "off");
  await f.act({ type: "scan" });
  assert.equal(f.state.jobs.length, 1);
  const demo = setup(t, { demo: true });
  await demo.act(search);
  assert.ok((await demo.app.act(link(demo.state.discovery.results!.id))).error);
  assert.deepEqual(demo.opened, []);
});
