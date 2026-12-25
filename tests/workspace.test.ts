import assert from "node:assert/strict";
import { test } from "node:test";
import { reuse } from "../src/renderer/workspace.ts";

const copy = <T>(value: T): T => structuredClone(value);

test("an unchanged snapshot keeps every object, so nothing is drawn again", () => {
  const before = { busy: "", jobs: [{ id: "a", tags: ["x"] }, { id: "b", tags: [] }] };
  assert.equal(reuse(before, copy(before)), before);
});

test("a change replaces only the record it touched, also when rows move", () => {
  const before = { jobs: [{ id: "a", title: "One" }, { id: "b", title: "Two" }], log: [{ at: 1 }] };
  const after = reuse(before, { jobs: [{ id: "new", title: "Zero" }, { id: "b", title: "Changed" }, { id: "a", title: "One" }], log: [{ at: 1 }] });
  assert.deepEqual(after.jobs, [{ id: "new", title: "Zero" }, { id: "b", title: "Changed" }, { id: "a", title: "One" }]);
  assert.equal(after.jobs[2], before.jobs[0]);
  assert.notEqual(after.jobs[1], before.jobs[1]);
  assert.equal(after.log, before.log);
});

test("removed rows and fields never come back from the earlier snapshot", () => {
  type Row = { id: string; review?: { verdict: string } };
  const before: { rows: Row[]; next?: number } = { rows: [{ id: "a", review: { verdict: "pass" } }, { id: "b" }], next: 4 };
  assert.deepEqual(reuse(before, { rows: [{ id: "a" }] }), { rows: [{ id: "a" }] });
  assert.deepEqual(reuse({ value: [1, 2] }, { value: [2] }), { value: [2] });
  assert.deepEqual(reuse<{ row: object | null }>({ row: { id: 1 } }, { row: null }), { row: null });
});

test("replacing an optional field with an undefined field of another name removes the old value", () => {
  type State = { warning?: string; problem?: string };
  assert.deepEqual(reuse<State>({ warning: "Old warning" }, { problem: undefined }), { problem: undefined });
});
