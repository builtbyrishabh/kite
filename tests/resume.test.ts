import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { readResume, suggestSkills } from "../src/renderer/resume.ts";

test("plain résumé import preserves Unicode, line structure and inert text", async () => {
  const input = "\uFEFFRésumé • 東京  \r\n\r\n\r\nTypeScript\tand Node.js\r\n<plain text>\n";
  assert.equal(await readResume(new File([input], "my.cv.MD")), "Résumé • 東京\n\nTypeScript\tand Node.js\n<plain text>");
});

test("unsupported, binary, blank and oversized files return actionable errors", async () => {
  await assert.rejects(readResume(new File(["old"], "old.doc")), /PDF, DOCX/);
  await assert.rejects(readResume(new File(["\0binary"], "binary.txt")), /UTF-8/);
  await assert.rejects(readResume(new File(["\n\n"], "empty.txt")), /No selectable text/);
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
