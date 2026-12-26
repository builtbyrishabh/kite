import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { Command } from "../src/core/commands.ts";
import { discover, startScan, verifyOpening } from "../src/core/discovery.ts";
import { Kite } from "../src/core/kite.ts";
import { initialSettings, type Snapshot } from "../src/core/model.ts";
import type { JobSource } from "../src/core/ports.ts";
import { fingerprint } from "../src/core/review.ts";
import { applicationPacket } from "../src/core/specialists.ts";
import { complete, Updates, type Update } from "../src/core/update.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { createLeadSources } from "../src/integrations/leads/index.ts";
import { demoSite } from "../src/integrations/web/demo.ts";
import { follow, latest, refresh, reuse } from "../src/renderer/workspace.ts";
import { Store } from "../src/storage/store.ts";

const board: JobSource = {
  id: "orbit", name: "Orbit", website: "https://orbit.example.test",
  async fetch() {
    return ["a", "b"].map(externalId => ({
      externalId, company: "Orbit Workshop", title: "Full-stack AI Engineer", workMode: "remote",
      url: "https://orbit.example.test/" + externalId, location: "India", kind: "full-time",
      description: "Build an AI assistant with Next.js, TypeScript and React for research teams.", skills: ["React"],
    }));
  },
};

async function openings() {
  return (await discover([board], startScan(1), initialSettings("demo", true), [], new AbortController().signal)).jobs;
}

test("withdrawing an opening leaves its previous reviews intact", async () => {
  const job = (await openings())[0]!;
  job.source.checkable = true;
  job.review = { verdict: "pass", findings: [], summary: "OK", reviewer: "Demo", fingerprint: "old" };
  job.introduction = { version: "1", kind: "pitch", review: job.review, draft: { subject: "", body: "", quote: "", proof: "" } };
  const previous = structuredClone(job);
  const next = await verifyOpening(job, [{ ...board, async verify() { return null; } }],
    initialSettings("demo", true), 2, new AbortController().signal);
  assert.equal(next.review, undefined);
  assert.equal(next.introduction?.review, undefined);
  assert.deepEqual(job, previous);
});

test("listed openings share only frozen saved data and follow SQLite order through rollback", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const [first, second] = await openings();
  store.put("opportunities", first!);
  const list = () => store.list("opportunities");
  const saved = list()[0]!;
  first!.skills.push("later");
  assert.equal(list()[0], saved);
  assert.throws(() => saved.skills.push("later"), TypeError);
  assert.throws(() => { saved.source.name = ""; }, TypeError);
  store.put("opportunities", second!);
  const edited = store.update("opportunities", saved.id, job => ({ ...job, notes: "edited" }))!;
  edited.notes = "later";
  const expected = [second!.id, saved.id].map(id => store.get("opportunities", id));
  assert.deepEqual(list(), expected);
  assert.deepEqual(store.list("opportunities", 1), expected.slice(0, 1));
  assert.throws(() => store.atomic(() => {
    store.put("opportunities", { ...saved, id: "lost" });
    store.update("opportunities", saved.id, job => ({ ...job, notes: "lost" }));
    assert.equal(list()[0]?.id, "lost");
    throw new Error("abort");
  }), /abort/);
  assert.deepEqual(list(), expected);
});

function engine(store: Store, now = Date.now) {
  return new Kite({
    store, now, demo: true, sources: () => [board], agents: [demoAgent()], site: demoSite(),
    leads: () => createLeadSources({ demo: true }), mail: createComposio(),
    changed() {}, notify() {}, async open() { assert.fail("browser"); },
  });
}

test("changing the evidence rechecks a pass even when the stored opening stays the same", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const app = engine(store);
  const settings = app.snapshot().settings;
  const job = (await openings())[0]!;
  const proof = settings.profile.evidence[0]!;
  job.draft = { subject: job.title, body: proof, proof, quote: job.description };
  job.review = { verdict: "pass", findings: [], summary: "OK", reviewer: "Demo",
    fingerprint: fingerprint(applicationPacket(job, job.draft, settings)) };
  store.put("opportunities", job);
  const first = app.snapshot().jobs[0]!;
  assert.equal(first.review?.verdict, "pass");
  assert.equal(app.snapshot().jobs[0], first);
  store.configure({ ...settings, profile: { ...settings.profile, evidence: [] } });
  assert.equal(app.snapshot().jobs[0]?.review, undefined);
  assert.equal(first.review?.verdict, "pass");
  store.configure(settings);
  assert.deepEqual(app.snapshot().jobs[0], first);
});

test("only the last version can reuse rows, in the new order and without removed rows", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const app = engine(store);
  for (const job of await openings()) store.put("opportunities", job);
  const updates = new Updates();
  const snapshot = app.snapshot();
  const first = updates.next(snapshot, undefined);
  assert.deepEqual(complete(first), snapshot);
  const jobs = snapshot.jobs.toReversed();
  const next = updates.next({ ...app.snapshot(), jobs }, first.version);
  assert.deepEqual(next.jobs, jobs.map(job => job.id));
  assert.deepEqual(complete(next, snapshot).jobs, jobs);
  assert.throws(() => complete(next));
  const removed = updates.next({ ...snapshot, jobs: jobs.slice(1) }, next.version);
  assert.deepEqual(complete(removed, snapshot).jobs, jobs.slice(1));
  for (const have of [next.version, String(removed.version), null, undefined]) {
    assert.deepEqual(updates.next(snapshot, have).jobs, snapshot.jobs);
  }
});

test("follow coalesces changes, recovers with a full request and ignores replies after cleanup", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const app = engine(store);
  for (const job of await openings()) store.put("opportunities", job);
  const updates = new Updates();
  const calls: (number | undefined)[] = [], failures: boolean[] = [];
  let change: () => void;
  let answer = Promise.withResolvers<Update>();
  const stop = follow({
    onChange(listener) { change = listener; return () => {}; },
    snapshot(have) { calls.push(have); answer = Promise.withResolvers<Update>(); return answer.promise; },
  }, failed => failures.push(failed));
  assert.deepEqual(calls, [undefined]);
  const first = updates.next(app.snapshot(), undefined);
  answer.resolve(structuredClone(first));
  await setImmediate();
  const job = latest().jobs[0];
  change!();
  const saved = refresh();
  change!();
  assert.deepEqual(calls, [undefined, first.version]);
  const interim = updates.next({ ...app.snapshot(), jobs: [] }, first.version);
  answer.resolve(structuredClone(interim));
  await setImmediate();
  assert.equal(latest().jobs[0], job);
  assert.deepEqual(calls, [undefined, first.version, interim.version]);
  answer.reject(Error("lost"));
  await setImmediate();
  assert.deepEqual(calls, [undefined, first.version, interim.version, undefined]);
  answer.resolve(structuredClone(updates.next(app.snapshot(), undefined)));
  await setImmediate();
  assert.equal(latest().jobs[0], job);
  assert.equal(await saved, latest());
  assert.equal(failures.at(-1), false);
  const cancelled = refresh();
  stop();
  answer.resolve(updates.next({ ...app.snapshot(), jobs: [] }, calls.at(-1)));
  assert.equal(await cancelled, undefined);
  assert.equal(latest().jobs[0], job);
});

const seed = 73931;
test(`completed changes agree with a fresh database reader (seed ${seed})`, async t => {
  const dir = mkdtempSync(join(tmpdir(), "kite-update-"));
  let state = seed, now = Date.UTC(2027, 3, 10);
  t.mock.timers.enable({ apis: ["Date"], now });
  const pick = (n: number) => Math.floor(((state = (1664525 * state + 1013904223) >>> 0) / 2 ** 32) * n);
  let workspace = 0;
  const file = () => join(dir, workspace + ".sqlite");
  let store = new Store(file()), app = engine(store, () => now);
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  const updates = new Updates();
  type Window = { held?: Snapshot; version?: number };
  const windows: Window[] = [{}, {}];
  function check() {
    const window = windows[pick(5) ? 0 : 1]!;
    if (!pick(6)) updates.next(app.snapshot(), window.version); // lost answer
    if (!pick(8)) { delete window.version; delete window.held; }
    const update = structuredClone(updates.next(app.snapshot(), window.version));
    const next = complete(update, window.held);
    window.held = window.held ? reuse(window.held, next) : next;
    window.version = update.version;
    const reader = new Store(file());
    try {
      const expected = engine(reader, () => now).snapshot();
      // A mailbox lookup belongs to the running app, not the database.
      expected.mail.account = app.snapshot().mail.account;
      assert.deepEqual(window.held, expected);
    }
    finally { reader.close(); }
  }
  async function act(command: Command) {
    assert.deepEqual(await app.act(command), {});
    check();
  }
  async function tick() {
    now += 60_000;
    await app.tick();
    check();
  }
  async function batch() {
    await act({ type: "findClients" });
    await tick(); // Kite asks Gmail for the sender before anyone can approve
    const items = app.snapshot().outbox.filter(item => item.canApprove).map(({ id, fingerprint }) => ({ id, fingerprint }));
    assert.ok(items.length > 1);
    await act({ type: "approve", sender: app.snapshot().mail.account ?? undefined, items });
    const undone = items[pick(items.length)]!.id;
    await act({ type: "undo", id: undone });
    await tick();
    assert.ok(app.snapshot().outbox.some(item => item.sent.length));
    assert.equal(app.snapshot().outbox.find(item => item.id === undone)?.sent.length, 0);
  }
  await batch();
  for (let i = 0; i < 65; i++) {
    const { jobs, settings } = app.snapshot();
    const job = jobs[pick(jobs.length)];
    switch (pick(9)) {
      case 0:
      case 1:
        await app.close();
        store.close();
        if (pick(2)) workspace = 1 - workspace;
        store = new Store(file());
        app = engine(store, () => now);
        check();
        if (!app.snapshot().clientRun) await batch();
        break;
      case 2: await tick(); break;
      case 3: await act({ type: "configure", settings: { ...settings, notify: !settings.notify } }); break;
      case 4:
        assert.throws(() => store.atomic(() => {
          if (job) store.put("opportunities", { ...job, notes: "rolled back" });
          const prospect = app.snapshot().prospects[0]!;
          store.put("prospects", { ...prospect, stage: "closed" });
          throw Error("abort");
        }), /abort/);
        check();
        break;
      default:
        if (!job || !pick(3)) await act({ type: "scan" });
        else if (pick(2)) await act({ type: "saved", id: job.id, saved: !job.saved });
        else await act({ type: "stage", id: job.id, stage: job.stage === "new" ? "applied" : "new" });
    }
  }
});

test("idle ticks refresh temporary results and the rolling send count without rewriting an opening", async t => {
  const store = new Store(":memory:");
  t.after(() => store.close());
  let now = 100_000_000;
  let change = () => {};
  const app = new Kite({
    store, now: () => now, demo: true, agents: [demoAgent()], sources: () => [],
    connections: { community: { async read() { return []; } } },
    changed() { change(); }, notify() {}, async open() { assert.fail(); },
  });
  store.put("opportunities", (await openings())[0]!);
  store.claimOutreach("example", "Example", now, 1);
  assert.deepEqual(await app.act({ type: "scanCommunities" }), {});
  await app.act({ type: "pause", paused: true });
  const updates = new Updates();
  const stop = follow({
    onChange(listener) { change = listener; return () => {}; },
    async snapshot(have) { return structuredClone(updates.next(app.snapshot(), have)); },
  }, failed => assert.equal(failed, false));
  t.after(stop);
  await setImmediate();
  const opening = latest().jobs[0];
  assert.ok(latest().discovery.community);
  assert.equal(latest().sentToday, 1);
  for (const hours of [1, 23]) {
    now += hours * 3_600_000;
    await app.tick();
    await setImmediate();
    assert.equal(latest().discovery.community, undefined);
    assert.equal(latest().jobs[0], opening);
    assert.deepEqual(latest(), app.snapshot());
  }
});
