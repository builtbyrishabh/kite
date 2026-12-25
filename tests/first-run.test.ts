import assert from "node:assert/strict";
import { test } from "node:test";
import { initialSettings, settingsSchema } from "../src/core/model.ts";
import { blank, check, startSettings } from "../src/renderer/business-draft.ts";

test("starting uses the confirmed card, the chosen kind of work and one subscription for every role", () => {
  const base = initialSettings("codex", false);
  const card = { ...blank, name: "Taylor Lake", headline: "Product designer", country: "DE", years: "3", skills: "Figma, Webflow",
    offer: "I redesign checkouts for small shops.", keywords: "checkout" };
  const { confirmed } = check(card);
  const both = startSettings(base, confirmed!, "both", "claude");
  assert.deepEqual(settingsSchema.parse(both), both);
  assert.deepEqual(both.searches.map(search => search.kind), ["jobs", "projects"]);
  assert.deepEqual([...new Set(Object.values(both.agents).map(agent => agent.provider))], ["claude"]);
  assert.equal(both.clients.enabled, true);
  const jobs = startSettings(base, check({ ...card, clients: false }).confirmed!, "jobs");
  assert.deepEqual(jobs.searches.map(search => search.kind), ["jobs"]);
  assert.equal(jobs.clients.enabled, false);
  assert.deepEqual(jobs.agents, base.agents);
});
