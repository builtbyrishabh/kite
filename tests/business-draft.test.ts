import assert from "node:assert/strict";
import { test } from "node:test";
import { initialSettings, profileSchema } from "../src/core/model.ts";
import { clientsSchema, defaultClients } from "../src/core/clients/model.ts";
import {
  addEverything, addFound, addReading, addWaiting, blank, changeExample, changeJob, check, fromReading, fromSettings, jobsOnly, leftBehind, merge, somethingWaits, startSettings, waitingAt, waitingIn, whatIsNew, type Business, type Example, type Job,
} from "../src/renderer/business-draft.ts";
import { countries } from "../src/renderer/countries.ts";
import { difference } from "../src/renderer/edits.ts";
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

test("the name comes from the résumé before a description that names the business", () => {
  const about = { name: "Your description", text: "We are Fern & Loop, a small web studio." }, file = { name: "taylor.pdf", text: resume, file: true as const };
  assert.deepEqual([[about, file], [about]].map(sources => fromReading(summarize(resume), sources).name), ["Taylor Lake", "Fern & Loop"]);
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

const proof = (card: Business) => check({ ...card, country: "GB" }).confirmed?.profile.evidence;

// Two employers with the same two lines. Only the number is a ticked example.
const number = "Cut errors by 90%.", ran = "Ran tests.";
const twoRoles: Business = { ...read(), examples: [{ id: number, text: number, use: true }],
  jobs: ["Oak", "Ash"].map(id => ({ id, heading: id, bullets: number + "\n" + ran })) };
// Each text is what the field holds after one key. Without a text the role is removed.
const changed = (card: Business, id: string, ...texts: (string | undefined)[]) => texts.reduce<Business>((form, bullets) =>
  ({ ...form, ...changeJob(form, form.jobs.find(job => job.id === id)!, bullets === undefined ? undefined : { bullets }) }), card);
const left = (card: Business, id?: string) => leftBehind(card, id ? card.jobs.find(job => job.id === id) : undefined).map(row => row.text);

test("whatever happens to the lines of a role, its examples and the other roles stay, and the role says what it lost", () => {
  const nine = number.replace("90", "9");
  for (const [what, lost, ...keys] of [
    ["corrected", [number], nine + "\n" + ran],
    ["corrected, then joined", [number], nine + "\n" + ran, nine + ran],
    ["corrected, then split", [number], nine + "\n" + ran, "Cut errors\nby 9%.\n" + ran],
    ["deleted", [number], ran],
    ["pasted in reverse", [], ran + "\n" + number],
    ["corrected and taken back", [], nine + "\n" + ran, number + "\n" + ran],
  ] as [string, string[], ...string[]][]) {
    const next = changed(twoRoles, "Oak", ...keys);
    assert.deepEqual([proof(next), next.jobs.map(job => job.bullets)], [[number], [keys.at(-1), number + "\n" + ran]], what);
    assert.deepEqual([left(next, "Oak"), left(next, "Ash"), left(next)], [lost, [], []], what);
    assert.equal(JSON.stringify(next.examples) === JSON.stringify(twoRoles.examples), !lost.length, what); // No trace once it is back
  }
  // Correcting the example settles it, in every role. So does unticking it. Then no mark is left either.
  const settled = edited(changed(twoRoles, "Oak", nine + "\n" + ran), number, { text: nine });
  assert.deepEqual([proof(settled), history(settled), left(settled, "Oak")], [[nine], [[nine, ran], [nine, ran]], []]);
  assert.equal(JSON.stringify(edited(settled, nine, { text: number })), JSON.stringify(twoRoles));
  assert.deepEqual(left(edited(changed(twoRoles, "Oak", ran), number, { use: false }), "Oak"), []);
  // The same text read once more does not offer what the person took out of the role.
  const form = changed({ ...twoRoles, seen: [number, ran] }, "Oak", nine + "\n" + ran);
  assert.equal(somethingWaits(addReading(form, { ...blank, jobs: twoRoles.jobs })), false);
});

test("a removed role leaves its examples, and the page asks about each one that no role holds any more", () => {
  const once = changed(twoRoles, "Oak", undefined);
  assert.deepEqual([proof(once), left(once), once.jobs.map(job => job.id)], [[number], [], ["Ash"]]);
  const gone = changed(once, "Ash", undefined);
  assert.deepEqual([proof(gone), left(gone), gone.jobs], [[number], [number], []]);
  const again = { ...gone, jobs: [{ id: "Elm", heading: "Elm", bullets: "" }] };
  assert.deepEqual([left(again), left(changed(again, "Elm", number))], [[number], []]);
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
  // The text stays beside the unsaved form and is not part of what Kite saves.
  assert.deepEqual(merged.sources.map(source => source.text), [resume]);
  assert.doesNotMatch(JSON.stringify(check(merged).confirmed), /I design checkout flows for small online shops/);
  assert.deepEqual(merge(merged, blank, read()), merged);
});

test("an update offers new examples unticked, lets new lines wait at a known role and says what is new", () => {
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
  assert.deepEqual(check(next).confirmed, check(saved).confirmed);
  assert.deepEqual(whatIsNew(saved, next), [
    { text: "2 new examples, 0 ticked. Kite shows only the ones you tick." },
    { text: `New under ${role.heading} (only if you tick the examples)`, lines: [errors, "Moved 40 shops to a faster checkout page."] },
    { text: `New under ${role.heading} (only if you add the lines there)`, lines: [long] },
    { text: "New skills (only if you add them): Sketching" },
    { text: "New words that show a company may need you (only if you add them): Sketching" },
  ]);
  const ticked = edited(edited(next, "Moved 40 shops to a faster checkout page.", { use: true }), errors, { use: true });
  assert.deepEqual(history(ticked), [[tests, errors, "Moved 40 shops to a faster checkout page."]]);
  const full = { ...ticked, jobs: [addWaiting(ticked, ticked.jobs[0]!)], ...addFound(ticked, "skills") };
  assert.deepEqual(history(full), [[tests, errors, "Moved 40 shops to a faster checkout page.", long]]);
  assert.equal(full.skills, saved.skills + ", Sketching");
  assert.deepEqual(whatIsNew(saved, full).slice(1, 3), [
    { text: "New under " + role.heading, lines: [errors, "Moved 40 shops to a faster checkout page.", long] }, { text: "New skills: Sketching" }]);
  assert.deepEqual(whatIsNew(saved, addReading(saved, fromReading(summarize(""), []))), []);
  // The same text once more, before the person saves: the list stays the same.
  assert.deepEqual(whatIsNew(saved, addReading(next, { ...reading, jobs: [role] })), whatIsNew(saved, next));
});

const short = () => fromSettings(check({ ...blank, name: "Taylor Lake", country: "GB", years: "3", headline: "Designer", skills: "Figma", offer: "I redesign checkouts.",
  keywords: "shop", examples: [{ id: "Runs a studio.", text: "Runs a studio.", use: true }, { id: "Old claim.", text: "Old claim.", use: true }] }).confirmed!);

test("one button takes over a full résumé, and single things can still go before saving", () => {
  const saved = short(), long = "Wrote a guide that 12 shops still use.", reading = read(resume.replace("\n\nSkills", "\n\nEducation\nDesign diploma, Oak College\n\nSkills"));
  const role = { ...reading.jobs[0]!, bullets: reading.jobs[0]!.bullets + "\n" + long };
  const form = addReading(edited(saved, "Old claim.", { use: false }), { ...reading, jobs: [role] });
  assert.equal(somethingWaits(form), true);
  const all = addEverything(form);
  assert.equal(somethingWaits(all), false);
  assert.ok(whatIsNew(saved, all).every(row => !row.text.includes("only if")));
  assert.deepEqual(proof(all), ["Runs a studio.", errors, tests]); // What the person unticked themselves stays out
  assert.deepEqual(history(all), [[errors, tests, long]]);
  assert.match(all.skills, /^Figma, .*Webflow/);
  assert.equal(all.education, "Design diploma, Oak College");
  assert.deepEqual(history(edited(all, errors, { use: false })), [[tests, long]]);
});

test("the button adds what the settings have room for and leaves the rest waiting", () => {
  const saved = short(), facts = Array.from({ length: 30 }, (_, i) => `Moved shop number ${i + 1} to a faster page.`);
  const jobs = Array.from({ length: 10 }, (_, i) => ({ id: "Role " + i, heading: "Role " + i,
    bullets: i ? `Kept ledger ${i}.` : Array.from({ length: 12 }, (_, n) => `Fixed till ${n + 1}.`).join("\n") }));
  const skills = Array.from({ length: 70 }, (_, i) => "Skill " + i).join(", ");
  const form = addReading(saved, { ...blank, jobs, skills, education: "A\nB\nC\nD\nE", examples: facts.map(text => ({ id: text, text, use: true })) });
  const all = addEverything(form), { problems, confirmed } = check(all);
  assert.deepEqual(problems, {});
  assert.equal(confirmed?.profile.evidence.length, 25);
  assert.equal(confirmed?.profile.skills.length, 60);
  assert.deepEqual([confirmed?.profile.cv?.education.length, confirmed?.profile.cv?.experience.map(row => row.bullets.length)], [4, [8, 1, 1, 1, 1, 1, 1, 1]]);
  assert.equal(somethingWaits(all), true);
  assert.deepEqual(waitingAt(all, all.jobs[0]!), ["Fixed till 9.", "Fixed till 10.", "Fixed till 11.", "Fixed till 12."]);
  assert.deepEqual(waitingAt(all, all.jobs[9]!), ["Kept ledger 9."]);
  assert.deepEqual(addEverything(all), all);
});

test("the button leaves alone what the person decided, and what was added once is no suggestion any more", () => {
  const typed = { id: "typed", text: "Confidential launch.", use: true }, start = short();
  const mine = edited({ ...start, examples: [...start.examples, typed] }, typed.text, { use: false });
  const line = "Moved 40 shops to a faster checkout page.", role: Job = { id: "Oak", heading: "Oak", bullets: line };
  const form = addReading(mine, { ...blank, skills: "SQL", keywords: "SQL", education: "Diploma", jobs: [role],
    examples: [errors, tests, ran].map(text => ({ id: text, text, use: true })) });
  const decided = edited(edited(edited(form, errors, { use: true }), errors, { use: false }), tests, { text: tests + " Twice." });
  const all = addEverything(decided);
  assert.deepEqual(proof(all), ["Runs a studio.", "Old claim.", ran]);
  assert.deepEqual([all.skills, all.keywords, all.education, history(all)], ["Figma, SQL", "shop, SQL", "Diploma", [[line]]]);
  // Everything added goes out again, added all at once or one by one.
  const single = { ...form, ...addFound(form, "skills"), jobs: form.jobs.map(job => addWaiting(form, job)) };
  assert.deepEqual([waitingIn({ ...single, skills: "Figma" }, "skills"), waitingIn(single, "keywords")], [[], ["SQL"]]);
  assert.deepEqual(waitingAt(single, { ...single.jobs[0]!, bullets: "" }), []);
  const out = { ...changed(all, "Oak", ""), skills: "Figma", keywords: "shop", education: "" };
  assert.equal(somethingWaits(out), false);
  assert.deepEqual(addEverything(out), out);
});

test("a skill the settings refuse does not hide that the list is full", () => {
  const skills = Array.from({ length: 60 }, (_, i) => "Skill " + i).join(", ");
  const form = addReading({ ...short(), skills: "x".repeat(141) }, { ...blank, skills });
  const all = addEverything(form);
  assert.equal(all.skills.split(", ").length, 60);
  assert.deepEqual(waitingIn(all, "skills"), ["Skill 59"]);
});

test("an unsaved update holds only what it changed, so an address saved elsewhere stays", () => {
  const saved = short();
  const update = difference(saved, addReading(saved, { ...read(), skills: "Webflow" }));
  assert.deepEqual(["address", "offer", "years", "country", "skills"].filter(field => field in update), []);
  const later = { ...saved, address: "12 Willow Lane" }, form = { ...later, ...update };
  const all = { ...form, ...difference(form, addEverything(form)) };
  assert.deepEqual(check(all).problems, {});
  assert.equal(check(all).confirmed?.clients.address, "12 Willow Lane");
  assert.match(all.skills, /Webflow/);
});

test("a second text keeps the first one while something on the page comes from it", () => {
  const saved = short(), sources = (form: Business) => form.sources.map(source => source.name);
  const place = (form: Business, text: string) => form.examples.find(row => row.text === text)?.from?.place;
  const other = "Rebuilt the size guide for 40 shoe shops.", second = (name: string) =>
    fromReading(summarize("Taylor Lake\n\nProjects\n- " + other), [{ name, text: "Taylor Lake\n\nProjects\n- " + other, file: true }]);
  const first = addReading(saved, read());
  const both = addReading(first, second("new.pdf"));
  assert.deepEqual(sources(both), ["new.pdf", "taylor.pdf"]);
  assert.deepEqual([place(both, errors), place(both, other)], ["taylor.pdf, line 8", "new.pdf, line 4"]);
  // Two texts can have one name. The older one says so, and so do its examples.
  const same = addReading(first, second("taylor.pdf"));
  assert.deepEqual(sources(same), ["taylor.pdf", "taylor.pdf (earlier)"]);
  assert.deepEqual([place(same, errors), place(same, other)], ["taylor.pdf (earlier), line 8", "taylor.pdf, line 4"]);
  // Nothing on the page needs the first text once the newer one holds the same lines.
  assert.deepEqual(sources(addReading(first, read(resume + "\nWoodwork"))), ["taylor.pdf"]);
  // The first run works the same way for a correction the person made.
  const card = read(), corrected = edited(card, errors, { text: "Cut errors by a third." });
  assert.deepEqual(sources(merge(corrected, card, second("new.pdf"))), ["new.pdf", "taylor.pdf"]);
  assert.deepEqual(sources(merge(card, card, second("new.pdf"))), ["new.pdf"]);
});

test("each line of a new role is listed before an update saves it", () => {
  const saved = fromSettings(check({ ...read(), country: "GB", offer: "I redesign checkouts." }).confirmed!);
  const facts = Array.from({ length: 7 }, (_, i) => `Moved shop number ${i + 1} to a faster checkout page.`);
  const deals = "Handled confidential deals for two investors.";
  const heading = "Designer · Elm Shop · 2019–2021";
  const reading: Business = { ...read(), jobs: [{ id: heading, heading, bullets: [...facts, deals].join("\n") }],
    examples: facts.map(text => ({ id: text, text, use: true })) };
  const form = addReading(saved, reading);
  assert.deepEqual(whatIsNew(saved, form).filter(row => row.lines), [
    { text: `New role: ${heading} (only if you tick the examples)`, lines: facts }, { text: `New role: ${heading} (only if you add the lines there)`, lines: [deals] },
  ]);
  assert.deepEqual(history(form), [[errors, tests]]);
  // Whatever the CV would use is confirmed already or stands in the list, also when a tick brings a line back.
  const added = { ...form, jobs: form.jobs.map(job => addWaiting(form, job)) };
  assert.deepEqual(history(added), [[errors, tests], [deals]]);
  for (const card of [added, edited(added, facts[2]!, { use: true })]) {
    const shown = whatIsNew(saved, card).flatMap(row => row.lines ?? []);
    for (const line of history(card)!.flat()) assert.ok([errors, tests, ...shown].includes(line), line);
  }
});

test("what the person removed and saved never returns by itself when they read the same résumé later", () => {
  const facts = Array.from({ length: 12 }, (_, i) => `Moved shop number ${i + 1} to a faster checkout page.`);
  const text = ["Taylor Lake", "Product Designer", "", "Experience", "Designer · Elm Shop · 2021–2024", ...facts.slice(0, 6).map(fact => "- " + fact),
    "", "Designer · Birch Works · 2018–2021", ...facts.slice(6).map(fact => "- " + fact), "", "Education", "Design diploma, Oak College, 2017", "", "Skills", "Webflow, Sketching"].join("\n");
  const save = (form: Business) => fromSettings(check({ ...form, country: "GB" }).confirmed!);
  const all = save(read(text));
  assert.equal(all.examples.length, 10); // The other two stand only in the work history
  const removed = facts[11]!;
  const saved = save({ ...all, skills: "Webflow", keywords: "Webflow", education: "",
    jobs: all.jobs.map(job => ({ ...job, bullets: job.bullets.replace("\n" + removed, "") })) });
  const again = addReading(saved, read(text));
  assert.deepEqual(save(again), saved);
  assert.deepEqual(whatIsNew(saved, again), [
    { text: "New under Designer · Birch Works · 2018–2021 (only if you add the lines there)", lines: [removed] },
    { text: "New skills (only if you add them): Sketching" },
    { text: "New words that show a company may need you (only if you add them): Sketching" },
    { text: "New under Education (only if you add them): Design diploma, Oak College, 2017" },
  ]);
  const added = { ...again, jobs: again.jobs.map(job => addWaiting(again, job)), ...addFound(again, "education") };
  assert.deepEqual(save(added).jobs, all.jobs);
  assert.equal(save(added).education, all.education);
});

test("a line waits for its own tick or button, whichever way it is known", () => {
  // Confirmed as an example, never as work history: its line waits, and unticking the example takes the offer away.
  const { profile, clients } = check({ ...read(), country: "GB", offer: "I redesign checkouts." }).confirmed!;
  const saved = fromSettings({ profile: { ...profile, cv: undefined }, clients });
  const next = addReading(saved, read());
  assert.equal(history(next), undefined);
  assert.deepEqual(waitingAt(next, next.jobs[0]!), [errors, tests]);
  const without = edited(next, errors, { use: false });
  assert.deepEqual(waitingAt(without, without.jobs[0]!), [tests]);
  assert.deepEqual(history({ ...without, jobs: [addWaiting(without, without.jobs[0]!)] }), [[tests]]);
});

test("a line that stands twice leaves the CV as a whole and returns once", () => {
  const card = read();
  const twice = { ...card, jobs: [{ ...card.jobs[0]!, bullets: [errors, tests, errors + " "].join("\n") }] };
  const without = edited(twice, errors, { use: false });
  assert.equal(without.jobs[0]!.bullets, tests);
  assert.deepEqual(history(without), [[tests]]);
  assert.deepEqual(history(edited(without, errors, { use: true })), [[errors, tests]]);
  // Even a line typed again does not carry the sentence of an unticked example into the CV.
  const again = { ...without, jobs: [{ ...without.jobs[0]!, bullets: tests + "\n" + errors }] };
  assert.deepEqual(history(again), [[tests]]);
});

test("what the person took out stays out when the same résumé is read again under another heading", () => {
  const before = read(), first = merge(blank, blank, before), renamed = resume.replace("Birch Works", "Birch Works Ltd");
  const inHistory = { ...first, examples: first.examples.slice(1), jobs: [{ ...first.jobs[0]!, bullets: tests }] };
  for (const card of [edited(first, errors), inHistory]) {
    const once = merge(card, before, read(renamed));
    const next = merge(once, read(renamed), before);
    for (const { examples, jobs } of [once, next]) {
      assert.doesNotMatch(JSON.stringify([examples, jobs]), /Cut checkout errors/);
    }
    assert.doesNotMatch(JSON.stringify(addReading(card, read(renamed)).jobs), /Cut checkout errors/);
  }
  // Another résumé takes the place of the first one. That is no removal, so the first one can come back.
  const other = read("Taylor Lake\nProduct Designer\n\nExperience\nDesigner · Elm Shop · 2019–2024\n- Rebuilt the size guide for 40 shoes and boots.");
  assert.deepEqual(history(merge(merge(first, before, other), other, before)), [[errors, tests]]);
});

test("each part the settings can refuse has a message under the name of its field", () => {
  const refused: Partial<Record<keyof Business, string>> = {
    name: "", country: "", years: "90", headline: "", skills: "", excludedCompanies: "x".repeat(141), offer: "x".repeat(601),
    keywords: "x".repeat(141), perDay: "9", address: "y".repeat(201), education: "x".repeat(201), contact: "x".repeat(321),
    resumeName: "x".repeat(300),
  };
  const good = { ...read(), country: "GB", offer: "I redesign checkouts." };
  assert.ok(check(good).confirmed);
  for (const [field, text] of Object.entries(refused)) {
    const { problems, confirmed } = check({ ...good, [field]: text });
    assert.deepEqual(Object.keys(problems), [field]);
    assert.ok(problems[field]);
    assert.equal(confirmed, undefined);
  }
  assert.match(check({ ...good, years: "90" }).problems.years!, /0 to 80/);
  const named = new Set(["evidence", "cv", "enabled", "clients", ...Object.keys(refused)]);
  for (const field of [...Object.keys(profileSchema.shape), ...Object.keys(clientsSchema.shape)]) assert.ok(named.has(field), field);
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
