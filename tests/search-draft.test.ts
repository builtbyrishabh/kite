import assert from "node:assert/strict";
import { test } from "node:test";
import { initialSettings } from "../src/core/model.ts";
import { checkSearch, fromSearch, newSearch } from "../src/renderer/search-draft.ts";

test("a saved search survives its form unchanged", () => {
  for (const search of initialSettings("demo", true).searches) {
    assert.deepEqual(checkSearch(fromSearch(search), search.id), { problems: {}, search });
  }
});

test("each wrong entry is explained at its own field", () => {
  const { problems, search } = checkSearch({ ...newSearch, publicQuery: "me@example.test", minHourly: "", minScore: "120" }, "new");
  assert.equal(search, undefined);
  assert.deepEqual(Object.keys(problems).sort(), ["minHourly", "minScore", "name", "publicQuery", "titles"]);
});
