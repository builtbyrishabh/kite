import assert from "node:assert/strict";
import { test } from "node:test";
import { initialSettings } from "../src/core/model.ts";
import { defaultClients } from "../src/core/clients/model.ts";
import {
  addReading, blank, changeExample, check, fromReading, fromSettings, jobsOnly, merge, startSettings, type Business, type Example,
} from "../src/renderer/business-draft.ts";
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
const errors = "Cut checkout errors by 30% with a new form for returning customers.", tests = "Ran weekly tests with five shop owners.";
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

// What a tailored CV is made of.
const history = (card: Business) => check({ ...card, country: "GB" }).confirmed?.profile.cv?.experience.map(role => role.bullets);

function edited(card: Business, text: string, change?: Partial<Example>): Business {
  return { ...card, ...changeExample(card, card.examples.find(row => row.text === text)!, change) };
}

test("an unticked or removed example leaves the work history too, and a tick brings it back in place", () => {
  const card = read();
  assert.deepEqual(history(card), [[errors, tests]]);
  const without = edited(card, errors, { use: false });
  assert.deepEqual(history(without), [[tests]]);
  assert.deepEqual(history(edited(without, errors, { use: true })), [[errors, tests]]);
  const neither = edited(without, tests, { use: false });
  assert.equal(history(neither), undefined);
  assert.deepEqual(check({ ...neither, country: "GB" }).problems, {});
  for (const [first, second] of [[errors, tests], [tests, errors]] as const) {
    assert.deepEqual(history(edited(edited(neither, first, { use: true }), second, { use: true })), [[errors, tests]]);
  }
  assert.deepEqual(history(edited(card, tests)), [[errors]]);
  // The line may stand under more than one role.
  const twice = { ...card, jobs: [...card.jobs, { id: "b", heading: "Editor · Elm Shop", bullets: "Wrote the guide.\n" + errors }] };
  assert.deepEqual(history(edited(twice, errors, { use: false })), [[tests], ["Wrote the guide."]]);
});

test("a corrected example corrects the same line in the work history, letter by letter", () => {
  let card = read();
  // Halfway, the text equals another line. That line stays as it is.
  for (const text of ["Ran", "", "Cut", errors, errors + " Twice."]) {
    card = { ...card, ...changeExample(card, card.examples[1]!, { text }) };
  }
  assert.deepEqual(history(card), [[errors, errors + " Twice."]]);
  card = edited(edited(card, errors + " Twice.", { use: false }), errors + " Twice.", { text: "Tested with five shops." });
  assert.deepEqual(history(card), [[errors]]);
  assert.deepEqual(history(edited(card, "Tested with five shops.", { use: true })), [[errors, "Tested with five shops."]]);
});

test("reading again keeps an unticked example out of every role", () => {
  const before = read();
  const card = edited(before, errors, { use: false });
  assert.deepEqual(history(merge(card, before, read())), [[tests]]);
  const renamed = merge(card, before, read(resume.replace("Birch Works", "Birch Works Ltd")));
  assert.doesNotMatch(JSON.stringify(history(renamed)), /Cut checkout errors/);
  assert.equal(history(edited(renamed, errors, { use: true }))?.flat().filter(line => line === errors).length, 2);
});

test("looking only for jobs neither checks nor saves the hidden client fields", () => {
  const card: Business = { ...read(), country: "DE", offer: "x".repeat(601), keywords: "", address: "y".repeat(201), perDay: "9" };
  assert.deepEqual(Object.keys(check(card).problems).sort(), ["address", "keywords", "offer", "perDay"]);
  const { problems, confirmed } = check(jobsOnly(card));
  assert.deepEqual(problems, {});
  assert.deepEqual(startSettings(initialSettings("codex", false), confirmed!, "jobs").clients, defaultClients());
  assert.equal(card.offer.length, 601); // Still there when the person looks for clients again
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
  assert.deepEqual(merged.news, []);
  // The text stays beside the unsaved form and is not part of what Kite saves.
  assert.deepEqual(merged.sources.map(source => source.text), [resume]);
  assert.doesNotMatch(JSON.stringify(check(merged).confirmed), /I design checkout flows for small online shops/);
  assert.deepEqual(merge(merged, blank, read()), merged);
});

test("an update offers new examples unticked, adds new lines to a known role and says what is new", () => {
  const { profile, clients } = check({ ...read(), country: "GB", offer: "I redesign checkouts." }).confirmed!;
  const all = fromSettings({ profile, clients });
  // The person took one example out earlier and saved. Kite keeps no list of what left.
  const saved = fromSettings({ profile: check(edited(all, errors)).confirmed!.profile, clients });
  const reading = read(resume.replace("\n\nSkills", "\n- Moved 40 shops to a faster checkout page.\n\nSkills") + ", Sketching");
  const long = "Wrote a guide that 12 shops still use.";
  const role = { ...reading.jobs[0]!, bullets: reading.jobs[0]!.bullets + "\n" + long }; // A line the reader did not offer as an example
  const next = addReading(saved, { ...reading, jobs: [role] });
  assert.deepEqual(next.examples.map(row => [row.text, row.use]),
    [[tests, true], [errors, false], ["Moved 40 shops to a faster checkout page.", false]]);
  assert.deepEqual(history(next), [[tests, long]]);
  assert.deepEqual(next.news, [
    "2 new examples. Tick what Kite may show.",
    `New under ${role.heading}: “${long}”`,
    "New skills: Sketching",
    "New words that show a company may need you: Sketching",
  ]);
  assert.deepEqual(history(edited(edited(next, "Moved 40 shops to a faster checkout page.", { use: true }), errors, { use: true })),
    [[tests, errors, "Moved 40 shops to a faster checkout page.", long]]);
  assert.doesNotMatch(JSON.stringify(check(next).confirmed), /new example/);
  assert.deepEqual(addReading(saved, fromReading(summarize(""), [])).news, ["Kite found nothing new in this text."]);
});

test("an update keeps confirmed work history and an unsaved correction", () => {
  const { profile } = check({ ...read(), country: "GB", offer: "I redesign checkouts.", keywords: "checkout" }).confirmed!;
  const clients = defaultClients();
  const saved = fromSettings({ profile: { ...profile, evidence: [tests] }, clients }); // Confirmed as history, never as an example
  assert.deepEqual(history(addReading(saved, read())), [[errors, tests]]);
  assert.deepEqual(addReading(saved, read()).examples.map(row => row.text), [tests]);
  const card = edited(fromSettings({ profile, clients }), errors, { text: "Cut checkout errors by a third." });
  const next = addReading(card, read());
  assert.deepEqual(history(next), [["Cut checkout errors by a third.", tests]]);
  assert.deepEqual(next.examples.map(row => row.text), ["Cut checkout errors by a third.", tests]);
});

test("the country list has names and codes, and no code that stands for another country", () => {
  assert.equal(countries.find(country => country.name === "Germany")?.code, "DE");
  assert.equal(countries.find(country => country.name === "Georgia")?.code, "GE");
  assert.equal(countries.some(({ code }) => ["UK", "EU", "ZZ", "DD"].includes(code)), false);
});
