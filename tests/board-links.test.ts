import assert from "node:assert/strict";
import { test } from "node:test";
import { boardVacancyKey } from "../src/core/sourcing.ts";

test("a board search hit resolves to the matching provider vacancy across aliases and tracking links", () => {
  const greenhouse = boardVacancyKey("https://boards.greenhouse.io/StudioWorks/jobs/4821?gh_src=test#app");
  assert.ok(greenhouse);
  assert.equal(greenhouse, boardVacancyKey("https://job-boards.greenhouse.io/studioworks/jobs/4821/"));
  assert.notEqual(greenhouse, boardVacancyKey("https://boards.greenhouse.io/other/jobs/4821"));
  assert.notEqual(greenhouse, boardVacancyKey("https://boards.greenhouse.io/StudioWorks/jobs/4812"));
  const ashby = boardVacancyKey("https://jobs.ashbyhq.com/studioworks/role-123/application?utm_source=sample");
  assert.ok(ashby);
  assert.equal(ashby, boardVacancyKey("https://jobs.ashbyhq.com/studioworks/role-123"));
  assert.notEqual(greenhouse, boardVacancyKey("https://jobs.ashbyhq.com/studioworks/4821"));
});

test("board home pages, unfamiliar routes and private URLs never acquire a vacancy key", () => {
  for (const link of [
    "https://jobs.ashbyhq.com/example", "https://jobs.ashbyhq.com/example/application",
    "https://boards.greenhouse.io/example/jobs", "https://jobs.ashbyhq.com/example/role-123/edit",
    "https://boards.greenhouse.io/example/jobs/123?token=private", "https://boards.greenhouse.io:8443/example/jobs/123",
    "https://boards.greenhouse.io.invalid/example/jobs/123", "http://jobs.ashbyhq.com/example/role-123",
  ]) assert.equal(boardVacancyKey(link), undefined, link);
});
