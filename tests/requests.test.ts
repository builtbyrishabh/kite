import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRequest, interruptedBrief } from "../src/renderer/requests.ts";

test("a stopped or failed review leaves the new documents visible, but a failed write restores the brief", () => {
  const request = { ...defaultRequest, brief: "Lead with a result." };
  assert.equal(interruptedBrief(request, undefined, "first"), undefined);
  assert.equal(interruptedBrief(request, "first", "revision"), undefined);
  assert.equal(interruptedBrief(request, "first", "first"), request);
  assert.equal(interruptedBrief(request, undefined, undefined), request);
});
