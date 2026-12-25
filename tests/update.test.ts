import assert from "node:assert/strict";
import { test } from "node:test";
import { discover, startScan, verifyOpening } from "../src/core/discovery.ts";
import { initialSettings } from "../src/core/model.ts";
import type { JobSource } from "../src/core/ports.ts";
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
