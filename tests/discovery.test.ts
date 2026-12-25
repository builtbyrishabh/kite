import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { discover, startScan } from "../src/core/discovery.ts";
import { initialSettings } from "../src/core/model.ts";
import type { JobSource, Listing } from "../src/core/ports.ts";

const settings = initialSettings("demo", true);

function opening(externalId: string): Listing {
  return {
    externalId, company: "Orbit Workshop", title: "Full-stack AI Engineer", workMode: "remote",
    url: "https://jobs.example.org/" + externalId, location: "India", kind: "full-time",
    description: "Build an AI assistant with Next.js, TypeScript and React for research teams.",
    skills: ["Next.js", "TypeScript", "React"],
  };
}

function board(id: string, verify: JobSource["verify"]): JobSource {
  return { id, name: id, website: "https://" + id + ".example.org",
    async fetch() { return [opening(id + "1"), opening(id + "2")]; }, verify };
}

test("boards check independently, one opening at a time, and merge in rank order", async () => {
  const slow = Promise.withResolvers<void>();
  const calls: string[] = [];
  const scan = startScan(Date.now());
  const result = discover(["a", "b", "c"].map(name => board(name, async id => {
    calls.push(id);
    if (id === "a1") await slow.promise;
    if (id === "b1") throw new Error("Offline");
    if (id === "a1" || id === "c1") return null;
    return opening(id);
  })), scan, settings, [], new AbortController().signal);
  await setImmediate();
  assert.deepEqual(calls, ["a1", "b1", "c1", "b2"]);
  slow.resolve();
  const { jobs, retired, strong } = await result;
  assert.deepEqual(calls, ["a1", "b1", "c1", "b2", "a2"]);
  assert.deepEqual(retired.map(job => job.externalId), ["a1", "c1"]);
  assert.deepEqual(strong.map(job => job.externalId), ["a2", "b2"]);
  assert.deepEqual(jobs.filter(job => job.verificationFailed).map(job => job.externalId), ["b1"]);
  assert.equal(scan.excluded["Closed or changed"], 2);
});

test("cancelling aborts active checks and skips queued openings on every board", async () => {
  const controller = new AbortController();
  const calls: string[] = [], stopped: string[] = [];
  const result = discover(["a", "b"].map(name => board(name, async (id, signal) => {
    calls.push(id);
    signal.throwIfAborted();
    await new Promise(resolve => signal.addEventListener("abort", resolve));
    stopped.push(id);
    return opening(id);
  })), startScan(Date.now()), settings, [], controller.signal);
  await setImmediate();
  controller.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.deepEqual(calls, ["a1", "b1"]);
  assert.deepEqual(stopped, calls);
});

test("different searches of one board share its detail request queue", async () => {
  const slow = Promise.withResolvers<void>();
  const calls: string[] = [];
  const verify = async (id: string) => {
    calls.push(id);
    if (id === "a1") await slow.promise;
    return opening(id);
  };
  const first = board("a", verify);
  const second = { ...board("b", verify), website: first.website };
  const result = discover([first, second], startScan(Date.now()), settings, [], new AbortController().signal);
  await setImmediate();
  assert.deepEqual(calls, ["a1"]);
  slow.resolve();
  await result;
  assert.deepEqual(calls, ["a1", "a2", "b1", "b2"]);
});
