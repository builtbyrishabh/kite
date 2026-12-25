import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { proposalSchema } from "../src/core/setup.ts";
import { historyYears } from "../src/core/work-years.ts";
import { readResume } from "../src/renderer/files.ts";
import { suggestExamples, suggestName, suggestSkills, summarize } from "../src/renderer/resume.ts";

test("plain résumé import preserves Unicode, line structure and inert text", async () => {
  const input = "\uFEFFRésumé • 東京  \r\n\r\n\r\nTypeScript\tand Node.js\r\n<plain text>\n";
  assert.equal(await readResume(new File([input], "my.cv.MD")), "Résumé • 東京\n\nTypeScript\tand Node.js\n<plain text>");
});

test("unsupported, binary, blank and oversized files return actionable errors", async () => {
  await assert.rejects(readResume(new File(["old"], "old.doc")), /PDF, DOCX/);
  await assert.rejects(readResume(new File(["\0binary"], "binary.txt")), /Save it as PDF again/);
  await assert.rejects(readResume(new File(["\n\n"], "empty.txt")), /no text in this file/);
  await assert.rejects(readResume(new File(["x".repeat(30_001)], "long.txt")), /30,000/);
  await assert.rejects(readResume(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.pdf")), /5 MiB/);
});

test("DOCX import rejects oversized XML and external references before parsing", async () => {
  function wordFile(xml: string) {
    return new File([zipSync({ "word/document.xml": strToU8(xml) })], "example.docx");
  }
  await assert.rejects(readResume(wordFile("x".repeat(2 * 1024 * 1024 + 1))), /2 MiB/);
  await assert.rejects(readResume(wordFile('<!DOCTYPE document SYSTEM "https://example.org/test">')), /Unsupported DOCX/);
});

test("skill suggestions preserve order, merge aliases and skip partial word matches", () => {
  assert.deepEqual(
    suggestSkills("JavaScript • React Native, Postgres / PostgreSQL, NextJS, react.js, C++, C# .NET, MySQL, GoLang"),
    ["JavaScript", "React Native", "PostgreSQL", "Next.js", "React", "C++", "C#", ".NET", "MySQL", "Go"],
  );
  assert.deepEqual(
    suggestSkills("Customer success, salesforce and Google\nAnalytics. MS Excel, SEO and search engine optimization."),
    ["Customer success", "Salesforce", "Google Analytics", "Excel", "SEO"],
  );
  assert.deepEqual(suggestSkills("I go hiking. Excelling at navigation. GitHub sales@example.org https://example.org/react"), []);
});

test("a résumé becomes a complete summary on the device, with wrapped lines joined and each result under its role", () => {
  const summary = summarize([
    "Taylor Lake", "User Experience Designer", "taylor@example.test · +44 20 7946 0000", "",
    "SUMMARY", "I help independent shops sell more online. I have worked with grocers since 2016.", "",
    "Work experience", "Lead Designer", "Harbour Studio · Jan 2021 – Mar 2024",
    "• Cut abandoned baskets by a fifth after testing the checkout with 30 shop",
    "owners across three towns", "• Mentored two designers", "",
    "Pine Works", "2018 – 2021", "Product Designer", "- Replaced a paper order form used by 40 grocers every day.", "",
    "Education", "BA Design, Lakeside College, 2015–2018", "",
    "Skills", "Figma, Webflow, Service blueprints", "", "Interests", "Long walks along the river every single weekend",
  ].join("\n"));
  const basket = "Cut abandoned baskets by a fifth after testing the checkout with 30 shop owners across three towns";
  const form = "Replaced a paper order form used by 40 grocers every day.";
  assert.deepEqual(summary.cv, {
    experience: [
      { heading: "Lead Designer · Harbour Studio · Jan 2021 – Mar 2024", bullets: [basket] },
      { heading: "Pine Works · 2018 – 2021 · Product Designer", bullets: [form] },
    ],
    education: ["BA Design, Lakeside College, 2015–2018"],
  });
  assert.deepEqual(summary.evidence, [basket, form]);
  assert.equal(summary.headline, "User Experience Designer");
  assert.equal(summary.years, 6);
  assert.equal(summary.offer, "I help independent shops sell more online. I have worked with grocers since 2016.");
  assert.deepEqual(summary.skills, ["Figma", "Webflow", "Service blueprints"]);
  assert.ok(proposalSchema.safeParse({ ...summary, dropped: 0 }).success);
});

test("the reading on the device and the check of a specialist’s answer count years alike", () => {
  for (const [dates, years] of [["Dec 2019 – Jan 2020", 0], ["03/2017 – 12/2019", 2], ["2017 bis 2020", 3]] as const) {
    const { cv, years: counted } = summarize(`Experience\nDesigner · Elm Shop · ${dates}\n- Rebuilt the size guide for 40 shoes and boots.`);
    assert.equal(counted, years, dates);
    assert.equal(historyYears(cv.experience), years, dates);
  }
});

test("a short business description fills the offer and leaves out what it does not say", () => {
  const summary = summarize("We’re a Webflow studio for independent clinics. Last year we moved 12 clinics off paper forms.\n\nWe like tea.");
  assert.equal(summary.headline, "Webflow studio");
  assert.match(summary.offer, /^We’re a Webflow studio/);
  assert.deepEqual(summary.evidence, ["Last year we moved 12 clinics off paper forms."]);
  assert.equal(summary.years, 0);
  assert.deepEqual(summary.cv, { experience: [], education: [] });
  assert.deepEqual(summarize("Hello"), {
    headline: "", skills: [], keywords: [], evidence: [], years: 0, offer: "", cv: { experience: [], education: [] },
  });
});

test("a name in the first sentence is no role, so an email is not signed with it twice", () => {
  for (const [line, headline, name] of [
    ["We are Fern & Loop, a small web studio in Leeds. We build shops.", "Small web studio", "Fern & Loop"],
    ["I’m Taylor Lake, a product designer for clinics.", "Product designer", "Taylor Lake"],
    ["We're Studio 12 and Sons, an animation team.", "Animation team", "Studio 12 and Sons"],
    ["I am German, a copywriter.", "Copywriter", undefined], // One word can be anything
    ["I am a designer.", "Designer", undefined],
    ["I am a designer, a teacher and a father.", "Designer", undefined],
    ["I am Senior Designer, a teacher at heart.", "Senior Designer", undefined],
    ["We are Webflow experts, a team of three.", "Webflow experts", undefined],
  ] as const) assert.deepEqual([summarize(line).headline, suggestName(line)], [headline, name], line);
});

test("examples do not depend on the first word and never carry contact details or lists", () => {
  assert.deepEqual(suggestExamples([
    "Northwind Labs 2022–present", "Search answers now link to the page they came from.",
    "Call +44 20 7946 0000 for the full story about this launch.", "Tools: Figma, Webflow, Framer, Sketch, Miro",
    "Figma, Webflow, Framer, Sketch, Miro, Notion", "Wrote docs.",
  ].join("\n")), ["Search answers now link to the page they came from."]);
});

test("a name is only taken from a first line that looks like one", () => {
  assert.equal(suggestName("Taylor Lake\nDesigner"), "Taylor Lake");
  assert.equal(suggestName("Mary-Jane O’Neil"), "Mary-Jane O’Neil");
  for (const line of ["Product Designer", "Curriculum Vitae", "taylor lake", "Résumé Taylor Lake"]) assert.equal(suggestName(line), undefined);
});
