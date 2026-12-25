import assert from "node:assert/strict";
import { test } from "node:test";
import { initialSettings } from "../src/core/model.ts";
import { blank, check, fromReading, fromSettings, merge } from "../src/renderer/business-draft.ts";
import { countries } from "../src/renderer/countries.ts";
import { summarize } from "../src/renderer/resume.ts";

const resume = [
  "Taylor Lake", "Product Designer", "",
  "I design checkout flows for small online shops.", "",
  "Experience", "Product Designer · Birch Works · 2021–2024",
  "- Cut checkout errors by 30% with a new form", "  for returning customers.",
  "- Ran weekly tests with five shop owners.", "",
  "Skills", "Webflow, Workshops with shop owners",
].join("\n");
const read = (text = resume) => fromReading(summarize(text), [{ name: "taylor.pdf", text, file: true }]);

test("a reading fills the card and says where each example stands", () => {
  const card = read();
  assert.equal(card.name, "Taylor Lake");
  assert.equal(card.years, "3");
  assert.equal(card.country, "");
  assert.deepEqual(card.examples.map(({ text, use, from }) => [text, use, from?.place]), [
    ["Cut checkout errors by 30% with a new form for returning customers.", true, "taylor.pdf, line 8"],
    ["Ran weekly tests with five shop owners.", true, "taylor.pdf, line 10"],
  ]);
});

test("unknown years and a missing country are asked for, never guessed", () => {
  const { problems, confirmed } = check({ ...blank, clients: false, name: "Taylor Lake", headline: "Product designer", skills: "Figma" });
  assert.deepEqual(Object.keys(problems).sort(), ["country", "years"]);
  assert.equal(confirmed, undefined);
});

test("an offer is needed only when Kite looks for clients", () => {
  const card = { ...read(), country: "DE", offer: " " };
  assert.deepEqual(check({ ...card, clients: false }).problems, {});
  assert.deepEqual(Object.keys(check({ ...card, clients: true }).problems), ["offer"]);
});

test("each problem names the row it belongs to", () => {
  const card = read();
  const [first] = card.examples;
  const { problems } = check({ ...card, country: "DE",
    examples: [{ ...first!, text: "x".repeat(1201) }],
    jobs: [...card.jobs, { id: "new", heading: "", bullets: "Wrote the guide." }, { id: "bare", heading: "Editor", bullets: "" }] });
  assert.deepEqual(Object.keys(problems).sort(), ["example " + first!.id, "job bare bullets", "job new heading"].sort());
});

test("unticked examples and empty roles stay out of the profile", () => {
  const card = read();
  const { confirmed } = check({ ...card, country: "GB", jobs: [{ id: "empty", heading: " ", bullets: "" }],
    examples: card.examples.map((row, i) => ({ ...row, use: i === 1, text: row.text + "\n Twice. " })) });
  assert.deepEqual(confirmed?.profile.evidence, ["Ran weekly tests with five shop owners. Twice."]);
  assert.equal(confirmed?.profile.cv, undefined);
});

test("saved settings survive the round trip", () => {
  const { profile, clients } = initialSettings("demo", true);
  assert.deepEqual(check(fromSettings({ profile, clients })).confirmed, { profile, clients });
});

test("a second reading replaces what was read and keeps what the person changed", () => {
  const before = read();
  const mine = { ...before, headline: "Checkout designer", country: "DE", skills: before.skills + ", Woodwork",
    examples: [{ ...before.examples[0]!, text: "Cut checkout errors by a third." }, before.examples[1]!, { id: "own", text: "I run a design club.", use: true }] };
  const next = read("Taylor Lake\nProduct Designer\nFigma\n\nExperience\nDesigner · Elm Shop · 2019–2024\n- Rebuilt the size guide for 40 shoes and boots.");
  const merged = merge(mine, before, next);
  assert.equal(merged.headline, "Checkout designer");
  assert.equal(merged.country, "DE");
  assert.equal(merged.years, "5");
  assert.match(merged.skills, /Woodwork/);
  assert.match(merged.skills, /Figma/);
  assert.doesNotMatch(merged.skills, /Webflow/);
  assert.deepEqual(merged.examples.map(row => row.text),
    ["Cut checkout errors by a third.", "I run a design club.", "Rebuilt the size guide for 40 shoes and boots."]);
  assert.deepEqual(merged.jobs.map(row => row.heading), ["Designer · Elm Shop · 2019–2024"]);
});

test("a reading added to a saved profile only fills gaps and adds what is new", () => {
  const { profile, clients } = initialSettings("demo", true);
  const saved = fromSettings({ profile, clients });
  const merged = merge(saved, blank, read());
  assert.equal(merged.name, saved.name);
  assert.equal(merged.offer, saved.offer);
  assert.equal(merged.resumeName, "taylor.pdf");
  assert.deepEqual(merged.examples.slice(0, 2), saved.examples);
  assert.equal(merged.examples.length, 4);
  // The text stays beside the unsaved form and is not part of what Kite saves.
  assert.deepEqual(merged.sources.map(source => source.text), [resume]);
  assert.doesNotMatch(JSON.stringify(check(merged).confirmed), /I design checkout flows for small online shops/);
  assert.deepEqual(merge(merged, blank, read()), merged);
});

test("the country list has names and codes, and no code that stands for another country", () => {
  assert.equal(countries.find(country => country.name === "Germany")?.code, "DE");
  assert.equal(countries.find(country => country.name === "Georgia")?.code, "GE");
  assert.equal(countries.some(({ code }) => ["UK", "EU", "ZZ", "DD"].includes(code)), false);
});
