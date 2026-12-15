import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint, reviewWork, validateVerdict } from "../src/core/review.ts";
import type { AgentProvider } from "../src/core/ports.ts";

const answer = { verdict: "pass", summary: "Supported by the project notes.", findings: [] };
const packet = { task: "Check claims.", work: "I built a dashboard.", evidence: ["Built a dashboard."] };

test("a review is attached to the exact work, objective and evidence supplied to the adapter", async () => {
  let calls = 0;
  const provider: AgentProvider = {
    id: "other", name: "Other", async status() { return { ready: true, message: "Test" }; },
    async run(request) {
      calls++;
      assert.deepEqual(request.input, packet);
      assert.equal(request.schema.additionalProperties, false);
      return answer;
    },
  };
  const signal = new AbortController().signal;
  const result = await reviewWork(packet, provider, signal);
  assert.equal(result.verdict, "pass");
  assert.equal(result.fingerprint, fingerprint(packet));
  assert.notEqual(result.fingerprint, fingerprint({ ...packet, work: packet.work + " " }));
  assert.notEqual(result.fingerprint, fingerprint({ ...packet, evidence: [] }));
  await assert.rejects(reviewWork({ ...packet, task: "" }, provider, signal), /nonempty/);
  assert.equal(calls, 1);
});

test("contradictory, empty or malformed provider results never pass", async () => {
  const finding = { issue: "Unsupported claim", evidence: "No source", fix: "Remove the claim" };
  for (const result of [null, {}, { ...answer, findings: [finding] }, { ...answer, summary: " " },
    { ...answer, verdict: "revise" }, { ...answer, verdict: "approved" }]) {
    assert.throws(() => validateVerdict(result), /unverified/);
  }
  assert.equal(validateVerdict({ ...answer, verdict: "revise", findings: [finding] }).verdict, "revise");
});
