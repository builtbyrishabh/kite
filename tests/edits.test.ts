import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Kite } from "../src/core/kite.ts";
import { Updates } from "../src/core/update.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { drafts } from "../src/renderer/edits.ts";
import { somethingUnsaved } from "../src/renderer/unsaved.ts";
import { follow } from "../src/renderer/workspace.ts";
import { Store } from "../src/storage/store.ts";

const saved = { name: "Taylor Lake", tags: ["Figma"], address: "" };
const key = "business";

// A window that reads the workspace again after each save.
function open(t: TestContext) {
  const store = new Store(":memory:"), updates = new Updates();
  const app = new Kite({ store, now: () => 0, demo: true, agents: [demoAgent()], sources: () => [], changed() {}, notify() {}, async open() {} });
  const window = { offline: false };
  const stop = follow({ onChange: () => () => {}, async snapshot(have) {
    if (window.offline) throw new Error("Offline");
    return updates.next(app.snapshot(), have);
  } }, () => {});
  t.after(() => { stop(); store.close(); });
  return window;
}

test("a field typed back to its saved value is no edit any more, and nothing is left to ask about", () => {
  const form = drafts<typeof saved>();
  form.edit(key, saved, { name: "Taylor" });
  form.edit(key, saved, { tags: ["Figma", "SQL"] });
  assert.equal(somethingUnsaved(), true);
  form.edit(key, saved, { name: "Taylor Lake" });
  assert.deepEqual(form.peek(key), { tags: ["Figma", "SQL"] });
  form.edit(key, saved, { tags: ["Figma"] });
  assert.equal(form.peek(key), undefined);
  assert.equal(somethingUnsaved(), false);
  // Another page saves what someone typed here. The next edit lets go of it.
  form.edit(key, saved, { address: "12 Willow Lane" });
  form.edit(key, { ...saved, address: "12 Willow Lane" }, { name: "Taylor" });
  assert.deepEqual(form.peek(key), { name: "Taylor" });
  form.hold(key, undefined);
});

test("a save lets go of what it sent, and whatever is typed meanwhile stays, even the old value", async t => {
  open(t);
  const form = drafts<typeof saved>();
  const first = Promise.withResolvers<boolean>(), second = Promise.withResolvers<boolean>();
  form.edit(key, saved, { name: "Taylor", address: "12 Willow Lane" });
  const one = form.save(key, () => first.promise);
  form.edit(key, saved, { name: "Taylor Lake" });
  form.edit(key, saved, { tags: [] });
  const two = form.save(key, () => second.promise); // Two saves at once
  form.edit(key, saved, { tags: ["Figma"] });
  first.resolve(true);
  assert.equal(await one, true);
  const between = { ...saved, name: "Taylor", address: "12 Willow Lane" };
  assert.deepEqual(form.peek(key), { name: "Taylor Lake", tags: ["Figma"] });
  form.edit(key, between, { address: "" });
  form.edit(key, between, { address: "12 Willow Lane" });
  second.resolve(true);
  assert.equal(await two, true);
  const after = { ...saved, tags: [], address: "12 Willow Lane" };
  assert.deepEqual(form.peek(key), { tags: ["Figma"] });
  form.edit(key, after, { tags: [] });
  assert.equal(form.peek(key), undefined);
});

test("a save that fails keeps every edit, also when only the answer is lost", async t => {
  const window = open(t), form = drafts<typeof saved>();
  form.edit(key, saved, { name: "Taylor" });
  assert.equal(await form.save(key, async () => false), false);
  await assert.rejects(form.save(key, async () => { throw new Error("Refused"); }));
  window.offline = true;
  assert.equal(await form.save(key, async () => { form.edit(key, saved, { name: "Taylor Lake" }); return true; }), false);
  assert.deepEqual(form.peek(key), { name: "Taylor Lake" }); // The workspace may hold "Taylor" by now
  form.edit(key, saved, { address: "" });
  assert.equal(form.peek(key), undefined);
});
