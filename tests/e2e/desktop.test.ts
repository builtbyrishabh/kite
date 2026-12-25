import { samplePDF } from "../pdf.ts";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { _electron as electron, type Page } from "playwright";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { initialSettings } from "../../src/core/model.ts";
import { Store } from "../../src/storage/store.ts";
import { agentBriefSchema } from "../../src/core/brief.ts";

const executablePath = process.env.KITE_TEST_APP;

function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "kite-desktop-"));
  const errors: string[] = [];
  const env: Record<string, string> = { KITE_HIDDEN_TEST: "1", KITE_DATA_DIR: directory };
  for (const key of ["HOME", "USER", "PATH", "LANG", "TEMP", "TMPDIR", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  t.after(() => {
    const leaked = existsSync(join(directory, "kite.sqlite"));
    rmSync(directory, { recursive: true, force: true });
    assert.equal(leaked, false, "The demo touched the live database");
    assert.deepEqual(errors, []);
  });
  return async (use: (page: Page, archive: string) => Promise<void>) => {
    const args = executablePath ? ["--demo"] : [".", "--demo"];
    const app = await electron.launch({ executablePath, args, env, timeout: 30_000 });
    try {
      const page = await app.firstWindow();
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
      page.setDefaultTimeout(12000);
      if (executablePath) assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (/^https?:/.test(request.url())) errors.push("Unexpected network request");
      });
      await page.getByRole("heading", { name: "Top matches" }).waitFor();
      const archive = join(directory, "application.zip");
      await app.evaluate(({ session }, path) => {
        session.defaultSession.on("will-download", (_event, item) => item.setSavePath(path));
      }, archive);
      await use(page, archive);
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
    } finally {
      await app.close();
    }
  };
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

// Paragraphs, and tables as rows of cells.
function docx(...blocks: (string | string[][])[]) {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = blocks.map(block => typeof block === "string" ? paragraph(block) :
    `<w:tbl>${block.map(row => `<w:tr>${row.map(cell => `<w:tc><w:tcPr/>${paragraph(cell)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`);
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}</w:body></w:document>`;
  return { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from(zipSync({ "word/document.xml": strToU8(xml) })) };
}

async function openSources(page: Page, place: string) {
  await button(page, "Alex").click();
  await button(page, "Searches and sources").click();
  await button(page, place).click();
}

async function openAccounts(page: Page) {
  await button(page, "Alex").click();
  await button(page, "Accounts and limits").click();
}

test("reading a business description returns a preview without changing the sample profile", async t => {
  await workspace(t)(async page => {
    const before = await page.evaluate(() => window.kite.snapshot());
    const result = await page.evaluate(() => window.kite.act({ type: "readBrief", provider: "demo", text: "We provide SEO for publishers." }));
    assert.deepEqual(result.proposal?.skills, ["SEO"]);
    assert.deepEqual(result.proposal?.cv.experience, []);
    const after = await page.evaluate(() => window.kite.snapshot());
    assert.deepEqual(after.settings, before.settings);
    assert.deepEqual(after.activity, before.activity);
  });
});

test("a confirmed Jobicy keyword adds a contract to the usual scan and can be removed", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await openSources(page, "Boards and feeds");
    const keyword = page.getByLabel("Public keyword or role");
    await keyword.fill("do-not-share@example.test");
    assert.equal(await button(page, "Add to scans").isEnabled(), false);
    await keyword.fill("TypeScript");
    await button(page, "Add to scans").click();
    await button(page, "Remove keyword").waitFor();
    const last = () => page.evaluate(async () => (await window.kite.snapshot()).scans[0]?.sources.find(s => s.id === "demo-jobicy-mcp"));
    assert.equal(await last(), undefined);
    await button(page, "Scan now").click();
    await button(page, "Jobs").click();
    await page.getByText("Fieldstone Studio", { exact: true }).waitFor();
    assert.equal((await last())?.count, 1);
    await openSources(page, "Boards and feeds");
    await button(page, "Remove keyword").click();
    await button(page, "Add to scans").waitFor();
    await button(page, "Scan now").click();
    await page.waitForFunction(async () => !(await window.kite.snapshot()).scans[0]?.sources.some(s => s.id === "demo-jobicy-mcp"));
    assert.equal(await last(), undefined);
  });
});

test("a connected agent’s results need a separate save before a project can be pitched", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await openSources(page, "Bring in results");
    await page.getByLabel("Agent results file").setInputFiles({
      name: "listings.json", mimeType: "application/json", buffer: Buffer.from('[{"unsupported":true}]'),
    });
    await button(page, "Check results").click();
    await page.getByText(/Row 1 · Check the five fields/).waitFor();
    await button(page, "Check another set").click();
    await button(page, "Use sample results").click();
    await button(page, "Check results").click();
    await button(page, "Review opening").waitFor();
    const saved = async () => page.evaluate(async () => (await window.kite.snapshot()).jobs.filter(j => j.company === "Finch Studio"));
    assert.deepEqual(await saved(), []);
    await button(page, "Review opening").click();
    assert.equal(await page.getByLabel("Client project or contract").isChecked(), true);
    await button(page, "Save opening").click();
    await button(page, "Contact").click();
    await page.getByRole("heading", { name: "Drew Chen" }).waitFor();
    await button(page, "Draft pitch").click();
    await button(page, "Copy message").waitFor();
    await button(page, "Back").click();
    await button(page, "Open existing").waitFor();
    await button(page, "Clear results").click();
    assert.equal((await saved()).length, 1);
  });
});

test("a recruiter search becomes a verified board application with a separate introduction", async t => {
  const launch = workspace(t);
  await launch(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await page.getByLabel("Ask Kite").fill("Find more jobs for my profile.");
    await button(page, "Send question").click();
    await button(page, "Find openings").click();
    assert.equal(await button(page, "Follow board").count(), 0);
    await button(page, "Search the web").click();
    await button(page, "Follow board").waitFor();
    await button(page, "Client briefs").click();
    assert.equal(await button(page, "Follow board").count(), 0);
    await button(page, "Employer boards").click();
    await button(page, "Follow board").click();
    await button(page, "Follow and scan").click();
    await page.getByText("Cedar Works", { exact: true }).waitFor();
    await openSources(page, "Web search");
    await button(page, "Search the web").click();
    await button(page, "Open existing").click();
    await button(page, "Prepare application").click();
    await page.getByText("CV required · Cover letter optional").waitFor();
    await page.getByText(/Complete 2 other fields/).waitFor();
    await page.getByLabel("Also draft an introduction").check();
    await button(page, "Add employer questions").click();
    assert.equal(await page.getByLabel("Character limit").inputValue(), "450");
    assert.match(await page.getByLabel("Question 1").inputValue(), /helped operators recover/);
    assert.equal(await page.getByLabel("Question 2").count(), 0);
    await page.getByLabel("Character limit").fill("500");
    assert.equal(await button(page, "Prepare documents").isEnabled(), false);
    await button(page, "Update employer questions").click();
    assert.equal(await page.getByLabel("Character limit").inputValue(), "450");
    await button(page, "Prepare documents").click();
    await button(page, "View introduction").waitFor();
    assert.equal(await button(page, "Download PDF bundle").isEnabled(), true);
    await button(page, "Form answers").click();
    await page.getByText(/\/ 450 characters/).waitFor();
    await button(page, "View introduction").click();
    await button(page, "Copy message").waitFor();
    await page.getByRole("heading", { name: "Mira Vale" }).waitFor();
    assert.equal(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= document.querySelector("main")!.clientWidth), true);
  });
  await launch(async page => {
    const { jobs, deliveries, discovery } = await page.evaluate(() => window.kite.snapshot());
    assert.equal(discovery.results, undefined);
    const [cedar, duplicate] = jobs.filter(job => job.company === "Cedar Works");
    assert.equal(duplicate, undefined);
    assert.equal(cedar?.materials?.review?.verdict, "pass");
    assert.equal(cedar?.introduction?.review?.verdict, "pass");
    assert.equal(cedar?.stage, "new");
    assert.deepEqual(deliveries, []);
  });
});

test("a recruiter handoff stays editable, then exports only the reviewed CV and letter", async t => {
  await workspace(t)(async (page, archive) => {
    await page.setViewportSize({ width: 820, height: 620 });
    const question = "What similar workflow have you shipped?";
    const message = 'Prepare a cover letter and CV for Cirrus Studio and answer "' + question + '" within 200 characters.';
    await page.getByLabel("Ask Kite").fill(message);
    await button(page, "Send question").click();
    await button(page, "Check brief for Cirrus Studio").click();
    assert.doesNotMatch(await page.getByLabel("Instructions for this job").inputValue(), /similar workflow/);
    assert.equal(await page.getByLabel("Character limit").inputValue(), "200");
    assert.equal(await page.getByLabel("Question 1").inputValue(), question);
    await page.getByLabel("Character limit").fill("175");
    await button(page, "Overview").click();
    await button(page, "Application").click();
    assert.equal(await page.getByLabel("Character limit").inputValue(), "175");
    assert.equal(await button(page, "Download PDF bundle").count(), 0);
    const prepare = button(page, "Prepare documents");
    const box = await prepare.boundingBox();
    assert.ok(box && box.y >= 0 && box.y + box.height <= 620);
    await prepare.click();
    await page.getByText("Documents reviewed", { exact: true }).waitFor();
    assert.match(await page.getByLabel("Letter body").inputValue(), /retry individual tasks/);
    await page.setViewportSize({ width: 1320, height: 890 });
    await button(page, "CV").click();
    await page.getByText("Software Engineer · Northwind Labs · 2024–present").waitFor();
    await button(page, "Form answers").click();
    await page.getByText(/\/ 175 characters/).waitFor();
    assert.match(await page.getByLabel(question).inputValue(), /Next.js dashboard/);
    await page.getByLabel("Combined PDF order").selectOption("letter");
    await button(page, "Download PDF bundle").click();
    const files = await t.waitFor(() => unzipSync(readFileSync(archive)), { timeout: 5000 });
    assert.deepEqual(Object.keys(files).sort(), ["Alex-CV.pdf", "Alex-Cirrus-Studio.pdf", "Alex-Cover-Letter.pdf"]);
    const task = getDocument({ data: files["Alex-Cirrus-Studio.pdf"]!, verbosity: 0 });
    try {
      const doc = await task.promise;
      assert.equal(doc.numPages, 2);
      const text = async (n: number) => (await (await doc.getPage(n)).getTextContent()).items
        .map(item => "str" in item ? item.str : "").join(" ");
      const first = await text(1);
      const second = await text(2);
      assert.match(first, /Cirrus Studio/);
      assert.doesNotMatch(first, /alex@example|Northwind|What similar|Prepare a cover/);
      assert.match(second, /alex@example.test/);
      assert.match(second, /Northwind Labs/);
      assert.doesNotMatch(second, /What similar|Prepare a cover/);
      assert.ok((await (await doc.getPage(2)).getAnnotations()).some(item => item.url === "https://example.test/work"));
    } finally { await task.destroy(); }
    rmSync(archive);
    await button(page, "Download CV").click();
    const standalone = await t.waitFor(() => readFileSync(archive), { timeout: 5000 });
    const cv = getDocument({ data: new Uint8Array(standalone), verbosity: 0 });
    try {
      const doc = await cv.promise;
      assert.equal(doc.numPages, 1);
      const content = await (await doc.getPage(1)).getTextContent();
      assert.ok(content.items.some(item => "str" in item && item.str.includes("Northwind Labs")));
    } finally { await cv.destroy(); }
    await page.getByLabel(question).fill("I did this for 220 customers.");
    await button(page, "Save edits").click();
    await button(page, "Review documents").click();
    await page.getByText("Needs edits", { exact: true }).waitFor();
    assert.equal(await button(page, "Download CV").count(), 0);
    assert.equal(await page.getByLabel("Application stage").inputValue(), "new");
  });
});

test("resume a paused brief after relaunch and keep the clarification out of Profile", async t => {
  const launch = workspace(t);
  await launch(async page => {
    await button(page, "Open Northstar Labs opportunity").click();
    await button(page, "Prepare application").click();
    await button(page, "Prepare documents").click();
    await page.getByText("Writing paused").waitFor();
    assert.ok(await button(page, "Prepare documents").isDisabled());
  });
  await launch(async page => {
    await button(page, "Resume your application for Northstar Labs").click();
    const fact = "I checked the answer against its source and found a missing exception.";
    await page.getByLabel("Confirmed fact for this opening").fill(fact);
    await button(page, "Prepare documents").click();
    await page.getByText("Documents reviewed", { exact: true }).waitFor();
    assert.ok((await page.getByLabel("Letter body").inputValue()).includes(fact));
    await button(page, "Today").click();
    assert.equal(await button(page, "Resume your application for Northstar Labs").count(), 0);
    await button(page, "Alex").click();
    assert.equal(await page.evaluate(() => [...document.querySelectorAll("textarea")].some(row => row.value.includes("missing exception"))), false);
  });
});

test("a letter-only chat follow-up preserves the current CV, form limits and job-specific confirmation", async t => {
  await workspace(t)(async page => {
    await button(page, "Open Cirrus Studio opportunity").click();
    await button(page, "Prepare application").click();
    await button(page, "Add a fact for this job").click();
    const fact = "I tested timeouts before release.";
    await page.getByLabel("Confirmed fact for this opening").fill(fact);
    await button(page, "Add a form question").click();
    await page.getByLabel("Question 1").fill("What workflow did you ship?");
    await page.getByLabel("Character limit").fill("210");
    await button(page, "Save brief").click();
    await page.getByText("Brief saved in Opportunities → Drafts").waitFor();
    await button(page, "Today").click();
    await button(page, "Resume your application for Cirrus Studio").click();
    await button(page, "Prepare documents").click();
    await button(page, "Download CV").waitFor();
    const original = await page.getByLabel("Letter body").inputValue();
    await button(page, "CV").click();
    const summary = await page.getByLabel("CV summary").inputValue();
    await page.getByLabel("Ask Kite").fill("Shorten this cover letter.");
    await button(page, "Send question").click();
    await button(page, "Check brief for Cirrus Studio").click();
    assert.equal(await page.getByLabel("Confirmed fact for this opening").inputValue(), fact);
    assert.equal(await page.getByLabel("Keep my current CV and form answers unchanged").isChecked(), true);
    await button(page, "Rewrite documents").click();
    await button(page, "Confirm rewrite").click();
    await button(page, "Download PDF bundle").waitFor();
    assert.ok((await page.getByLabel("Letter body").inputValue()).length < original.length);
    await button(page, "CV").click();
    assert.equal(await page.getByLabel("CV summary").inputValue(), summary);
    await button(page, "Form answers").click();
    await page.getByText(/\/ 210 characters/).waitFor();
  });
});

test("a pasted opening supports a CV on its own and resolves a duplicate to the original", async t => {
  await workspace(t)(async page => {
    const url = "https://example.org/jobs/approvals";
    await button(page, "Add opening").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Company").fill("Tern Studio");
    await dialog.getByLabel("Job title").fill("Workflow developer");
    await dialog.getByLabel("Public listing URL").fill(url);
    await dialog.getByLabel("Job description").fill("Build a dashboard for operators to retry a failed approval.");
    await button(page, "Save opening").click();
    await page.getByLabel("Cover letter", { exact: true }).uncheck();
    await button(page, "Prepare CV").click();
    await button(page, "Download CV").waitFor();
    assert.equal(await button(page, "Download cover letter").count(), 0);
    assert.equal(await button(page, "Prepare draft").count(), 0);
    await button(page, "Opportunities").click();
    await button(page, "Add opening").click();
    await dialog.getByLabel("Public listing URL").fill(url + "?utm_source=feed");
    await button(page, "Open existing").click();
    await button(page, "View application").click();
    await button(page, "Download CV").waitFor();
    assert.equal(await page.getByLabel("Application stage").inputValue(), "new");
  });
});

test("the agent brief shares only selected examples and the exact preview can be used by the CLI", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Open Cirrus Studio opportunity").click();
    await button(page, "Prepare application").click();
    await button(page, "Preview brief for another agent").click();
    const dialog = page.getByRole("dialog");
    const preview = dialog.getByLabel("Copy preview");
    assert.match(await preview.inputValue(), /Never send/);
    assert.doesNotMatch(await preview.inputValue(), /Alex|alex@example|Northwind|search assistant|I shipped/);
    await dialog.getByLabel(/I shipped a Next.js/).check();
    await dialog.getByLabel("Include work history and education").check();
    await dialog.getByLabel("Format").selectOption("json");
    const text = await preview.inputValue();
    const input = agentBriefSchema.parse(JSON.parse(text));
    assert.equal(input.job.company, "Cirrus Studio");
    assert.equal(input.candidate.evidence.length, 1);
    assert.match(input.candidate.evidence[0]!, /Next.js/);
    assert.match(input.candidate.experience[0]!.heading, /Northwind/);
    assert.doesNotMatch(text, /Alex|alex@example|search assistant|resumeName|excludedCompanies/);
    // Exercise the copy action without changing the machine's clipboard.
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (value: string) => { document.body.dataset.copied = value; } },
    }));
    await button(page, "Copy JSON").click();
    assert.equal(await page.evaluate(() => document.body.dataset.copied), text);
    await button(page, "Close preview").click();
    const snapshot = await page.evaluate(() => window.kite.snapshot());
    assert.ok(snapshot.jobs.every(j => !j.materials && !j.draft));
    assert.deepEqual(snapshot.deliveries, []);
  });
});

test("scan, assess, draft, review, simulate Gmail, and resume the same application after quitting", async t => {
  const launch = workspace(t);
  await launch(async (page, archive) => {
    await openAccounts(page);
    await page.getByLabel("Application résumé PDF").setInputFiles({
      name: "candidate.pdf", mimeType: "application/pdf", buffer: samplePDF(),
    });
    await page.getByText("candidate.pdf", { exact: true }).waitFor();
    await button(page, "Today").click();
    await button(page, "Scan now").click();
    await page.getByText("Scan finished", { exact: true }).waitFor();
    await button(page, "Open Cirrus Studio opportunity").click();
    await button(page, "Save opportunity").click();
    await button(page, "Remove from saved").waitFor();
    await button(page, "Research this role").click();
    await page.getByRole("heading", { name: "Research brief" }).waitFor();
    await button(page, "Prepare application").click();
    await button(page, "Prepare draft").click();
    await page.getByRole("heading", { name: "Review passed" }).waitFor();
    const text = page.getByLabel("Your message");
    assert.match(await text.inputValue(), /Cirrus Studio/);
    await button(page, "Download application PDFs").click();
    const files = await t.waitFor(() => unzipSync(readFileSync(archive)), { timeout: 5000 });
    assert.equal(Object.keys(files).length, 3);
    const attachment = (suffix: string) => files[Object.keys(files).find(name => name.endsWith(suffix))!]!;
    assert.deepEqual(attachment("-Resume.pdf"), new Uint8Array(samplePDF()));
    assert.ok(attachment("-Cover-Letter.pdf").length);
    const task = getDocument({ data: attachment("-Cirrus-Studio.pdf"), verbosity: 0 });
    try {
      const doc = await task.promise;
      assert.equal(doc.numPages, 2);
      for (const [pageNo, expected] of [[1, "Kite PDF fixture"], [2, "Cirrus Studio"]] as const) {
        const content = await (await doc.getPage(pageNo)).getTextContent();
        assert.ok(content.items.some(item => "str" in item && item.str.includes(expected)));
      }
    } finally { await task.destroy(); }
    await page.getByText("candidate.pdf and a PDF cover letter", { exact: false }).waitFor();
    await page.getByLabel("Recipient email").fill("person@example.test");
    await button(page, "Simulate draft").click();
    await page.getByText("Draft simulated. Nothing sent.").waitFor();
    const workspace = await page.evaluate(() => window.kite.snapshot());
    assert.ok(!workspace.outbox.some(item => item.kind === "application"));
    assert.ok(!workspace.deliveries.some(delivery => delivery.key.startsWith("outreach-email-")));
    await text.fill("I built this for 70 clients. Can I send an example?");
    await button(page, "Save changes").click();
    await page.getByRole("heading", { name: "Review required" }).waitFor();
    assert.equal(await button(page, "Simulate draft").isDisabled(), true);
    await button(page, "Run review").click();
    await page.getByRole("heading", { name: "Needs edits" }).waitFor();
    await page.getByLabel("Application stage").selectOption("applied");
    await page.getByText("Stage updated", { exact: true }).waitFor();
  });
  await launch(async page => {
    await button(page, "Saved").click();
    const job = page.getByRole("button", { name: /Cirrus Studio.*Applied/ });
    await job.click();
    await button(page, "Application").click();
    assert.match(await page.getByLabel("Your message").inputValue(), /70 clients/);
    await openAccounts(page);
    assert.equal(await page.getByText("simulated", { exact: true }).count(), 1);
    await page.getByRole("button", { name: /^Inbox/ }).click();
    assert.equal(await button(page, "Simulate email digest").count(), 1);
    await button(page, "Simulate email digest").click();
    await page.getByText("Digest simulated. No email sent.").waitFor();
  });
});

test("pause scheduled scans, customize the scout and speak to the recruiter", async t => {
  const launch = workspace(t);
  await launch(async page => {
    await button(page, "Team").click();
    await button(page, "Scout active").click();
    await button(page, "Pause scheduled scans").click();
    await button(page, "Scout paused").waitFor();
    await page.getByLabel("Custom instructions").fill("Check for timezone overlap.");
    await page.getByRole("button", { name: /^Today/ }).click();
    await button(page, "Team").click();
    assert.equal(await page.getByLabel("Custom instructions").inputValue(), "Check for timezone overlap.");
    await button(page, "Save Scout").click();
    await page.getByText("Scout updated").waitFor();
    await button(page, "Scout paused").waitFor();
    await page.getByRole("button", { name: /^Today/ }).click();
    await page.getByLabel("Ask Kite").fill("Which job should I look at first?");
    await button(page, "Send question").click();
    await page.getByRole("dialog").getByText(/I’d start with/).waitFor();
    await page.keyboard.press("Escape");
    await button(page, "Find an opportunity").click();
    await page.getByLabel("Find by name").fill("Northstar");
    await page.getByRole("dialog").getByRole("button", { name: /Northstar Labs/ }).click();
    await page.getByRole("heading", { name: "Full-stack AI Engineer" }).waitFor();
  });
});

// A tiny real, text-selectable PDF exercises the bundled worker under the desktop CSP.
test("import real PDF and DOCX containers offline and keep their raw text out of the workspace", async t => {
  const launch = workspace(t);
  await launch(async page => {
    await button(page, "Alex").click();
    await page.getByLabel("What you do").fill("Checkout engineer");
    await button(page, "Accounts and limits").click();
    await page.getByRole("button", { name: /^Today/ }).click();
    await button(page, "Alex").click();
    assert.equal(await page.getByLabel("What you do").inputValue(), "Checkout engineer");
    await button(page, "Update from a résumé").click();
    const sheet = page.getByRole("dialog");
    const upload = sheet.getByLabel("Résumé", { exact: true });
    await upload.setInputFiles({ name: "sample.pdf", mimeType: "application/pdf", buffer: samplePDF() });
    await sheet.getByText("sample.pdf", { exact: true }).waitFor();
    await button(page, "Continue").click();
    assert.match(await sheet.getByLabel("Text from sample.pdf").inputValue(), /Kite PDF fixture TypeScript/);
    await button(page, "Back").click();
    const sample = { name: "sample.docx", ...docx("Kite local-only fixture", "Experience", "Engineer · Elm Works · 2019–2021",
      "Moved 40 shops to a faster React checkout.", "Education", "Design diploma, Oak College, 2017") };
    await upload.setInputFiles(sample);
    await sheet.getByText("sample.docx", { exact: true }).waitFor();
    await button(page, "Continue").click();
    assert.match(await sheet.getByLabel("Text from sample.docx").inputValue(), /local-only fixture/);
    await button(page, "Read on this device").click();
    await page.getByText("1 new example, 0 ticked. Kite shows only the ones you tick.").waitFor();
    // Each line of a new role is listed before the person saves it.
    await page.getByRole("listitem").filter({ hasText: "New role: Engineer · Elm Works · 2019–2021 (only if you tick the examples)" })
      .getByText("Moved 40 shops to a faster React checkout.", { exact: true }).waitFor();
    // Education waits in the open work history until the person adds it.
    const education = page.getByLabel("Education", { exact: true });
    const waiting = page.locator(".found", { hasText: "Design diploma, Oak College, 2017" });
    await waiting.waitFor();
    const confirmed = await education.inputValue();
    // What is new waits for the person, also after a look at another page.
    await page.getByRole("button", { name: /^Today/ }).click();
    await button(page, "Alex").click();
    await page.getByText("Check what is new, then save.").waitFor();
    const example = page.getByLabel(/^Use this example: Moved 40 shops/);
    assert.equal(await example.isChecked(), false);
    await example.check();
    await page.getByText("1 new example, 1 ticked. Kite shows only the ones you tick.").waitFor();
    // A refused part in a closed fold is said beside Save, opened and focused.
    await page.getByText(/^Companies to skip/).click();
    const skipped = page.getByLabel("One company per line");
    await skipped.fill("Elm ".repeat(40));
    await page.getByText(/^Companies to skip/).click();
    await button(page, "Save").click();
    await page.getByRole("alert").getByText("Keep each company on its own line of up to 140 characters.").waitFor();
    assert.equal(await skipped.evaluate(node => node === document.activeElement), true);
    await skipped.fill("Elm Shop");
    await button(page, "Save").click();
    await page.getByText("Your details are saved", { exact: true }).waitFor();
    const snapshot = await page.evaluate(() => window.kite.snapshot());
    const { profile } = snapshot.settings;
    assert.equal(profile.headline, "Checkout engineer");
    assert.deepEqual(profile.excludedCompanies, ["Elm Shop"]);
    assert.equal(profile.evidence.at(-1), "Moved 40 shops to a faster React checkout.");
    assert.equal(profile.cv?.experience.at(-1)?.heading, "Engineer · Elm Works · 2019–2021");
    assert.equal(profile.resumeName, "sample.docx");
    assert.doesNotMatch(JSON.stringify(snapshot), /local-only fixture|PDF fixture|Oak College/);
    await button(page, "Update from a résumé").click();
    await upload.setInputFiles(sample);
    await button(page, "Continue").click();
    await button(page, "Read on this device").click();
    await page.getByText(/^New under Education \(only if you add them\): Design diploma/).waitFor();
    assert.equal(await education.inputValue(), confirmed);
    await waiting.getByRole("button", { name: "Add this line" }).click();
    assert.equal(await education.inputValue(), [confirmed, "Design diploma, Oak College, 2017"].filter(Boolean).join("\n"));
    assert.equal(await education.evaluate(node => node === document.activeElement), true);
    await button(page, "Save").click();
    await page.waitForFunction(async () => (await window.kite.snapshot()).settings.profile.cv?.education.at(-1)?.includes("Oak College"));
  });
});

function isolatedEnvironment(directory: string) {
  const env: Record<string, string> = { HOME: directory, KITE_HIDDEN_TEST: "1", KITE_DATA_DIR: directory, PATH: directory + ":/usr/bin:/bin" };
  for (const key of ["USER", "TMPDIR", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

function dueScan(directory: string) {
  const store = new Store(join(directory, "kite.sqlite"));
  store.configure(initialSettings("codex", true));
  store.close();
  const offline = join(directory, "offline.cjs");
  writeFileSync(offline, 'globalThis.fetch = async () => Response.json({ jobs: [], hits: [] });');
  return offline;
}

test("a pending CLI leaves the window usable but holds the due scan, even on wake", { skip: !!executablePath }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "kite-start-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const offline = dueScan(directory);
  writeFileSync(join(directory, "claude"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(directory, "codex"), `#!/bin/sh
while [ ! -f "$HOME/ready" ]; do sleep 0.05; done
echo "Logged in using ChatGPT"
`, { mode: 0o700 });
  const env = isolatedEnvironment(directory);
  const app = await electron.launch({ args: ["-r", offline, "."], env, timeout: 20_000 });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.kite);
    await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("resume"); });
    const pending = await page.evaluate(() => window.kite.snapshot());
    assert.deepEqual(pending.providers.map(p => [p.ready, p.checking]), [[false, true], [false, true]]);
    await openAccounts(page);
    await page.getByText("Checking…", { exact: true }).first().waitFor({ timeout: 3000 });
    for (const [width, height] of [[820, 620], [1320, 890]] as const) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.getByText("Checking…", { exact: true }).count(), 2);
      assert.equal(await page.getByText("Not signed in", { exact: true }).count(), 0);
    }
    assert.deepEqual(pending.scans, []);
    writeFileSync(join(directory, "ready"), "");
    const checked = await t.waitFor(async () => {
      const snapshot = await page.evaluate(() => window.kite.snapshot());
      assert.ok(snapshot.scans[0]?.finished);
      return snapshot;
    }, { timeout: 5000 });
    assert.deepEqual(checked.providers.map(p => [p.ready, p.checking]), [[true, false], [false, false]]);
    assert.match(checked.providers[1]!.message, /Claude Code · Sign in/);
    assert.equal(checked.scans.length, 1);
    assert.notEqual(checked.scans[0]?.state, "failed");
  } finally {
    writeFileSync(join(directory, "ready"), "");
    await app.close();
  }
});

test("quitting during startup stops the CLI and removes its temporary workspace", { skip: !!executablePath }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "kite-quit-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "codex"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(directory, "claude"), `#!/bin/sh
pwd > "$HOME/cwd"
echo $$ > "$HOME/pid"
exec sleep 30
`, { mode: 0o700 });
  const env = { ...isolatedEnvironment(directory), TMPDIR: directory };
  const app = await electron.launch({ args: ["-r", dueScan(directory), "."], env, timeout: 20_000 });
  let pid: number;
  try {
    await app.firstWindow();
    pid = await t.waitFor(() => {
      const value = Number(readFileSync(join(directory, "pid"), "utf8"));
      assert.ok(value > 1);
      process.kill(value, 0);
      return value;
    }, { timeout: 5000 });
    assert.ok(existsSync(readFileSync(join(directory, "cwd"), "utf8").trim()));
  } finally { await app.close(); }
  try {
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    assert.equal(existsSync(readFileSync(join(directory, "cwd"), "utf8").trim()), false);
  } catch (error) {
    try { process.kill(pid, "SIGKILL"); } catch { /* Already stopped. */ }
    throw error;
  }
  const store = new Store(join(directory, "kite.sqlite"));
  try { assert.deepEqual(store.list("scans"), []); } finally { store.close(); }
});

const signedOut = "#!/bin/sh\nexit 1\n";

function newcomer(t: TestContext, claude = signedOut) {
  const directory = mkdtempSync(join(tmpdir(), "kite-first-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, script] of [["claude", claude], ["codex", signedOut]] as const) {
    writeFileSync(join(directory, name), script, { mode: 0o700 });
  }
  const env = isolatedEnvironment(directory);
  return { directory, launch: () => electron.launch({ args: ["."], env, timeout: 20_000 }) };
}

test("contacts in a résumé never reach the subscription and a corrected line arrives as typed", { skip: !!executablePath }, async t => {
  // Stands in for a signed-in CLI and keeps what it was sent.
  const { directory, launch } = newcomer(t, `#!${process.execPath}
const { readFileSync, writeFileSync } = require("node:fs");
if (process.argv.includes("auth")) {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "pro" }));
} else {
  writeFileSync(__dirname + "/sent.txt", readFileSync(0));
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: {
    headline: "Checkout designer", skills: ["Figma"], offer: "I redesign checkouts.", keywords: ["checkout"],
    evidence: ["Cut checkout errors by 45% for a bike shop."], cv: {
      experience: [{ heading: "Designer · Birch Works", bullets: ["Cut checkout errors by 45% for a bike shop."] }], education: ["Design diploma, Oak College"] } } }));
}
`);
  const app = await launch();
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(12_000);
    await page.setViewportSize({ width: 820, height: 620 });
    const about = page.getByLabel("Describe your business");
    await about.focus();
    await page.keyboard.insertText("x".repeat(31_000));
    await page.getByText("This text has 31,000 characters. Shorten it to 30,000.").waitFor();
    await button(page, "Continue").click();
    assert.equal((await about.inputValue()).length, 31_000); // Nothing is cut off
    assert.equal(await about.evaluate(node => node === document.activeElement), true);
    await about.fill("I redesign checkouts. Write to shop@example.test.");
    await page.getByLabel("Résumé", { exact: true }).setInputFiles({ name: "taylor.docx", ...docx(
      "Taylor Lake", "Product Designer", "taylor@example.test | +1 202 555 0123 | https://example.test/taylor",
      [["Mobile:", "5125550198"], ["GitHub", "willow_fern"], ["Portfolio:", "willow.test"], ["Address:", "44 Fiction Way"]],
      "Projects", "Designer · Birch Works", "- Cut checkout errors by 30% for a bike shop.", "Education", "Design diploma, Oak College", "Skills", "Figma, UX research",
    ) });
    await page.getByText("taylor.docx", { exact: true }).waitFor();
    await button(page, "Continue").click();
    const read = button(page, "Read with Claude Code");
    await read.waitFor();
    const box = page.getByLabel("Text from taylor.docx");
    const contacts = /example\.test|555|willow|Fiction/;
    assert.doesNotMatch(await box.inputValue() + await page.getByLabel("Your description").inputValue(), contacts);
    await box.fill((await box.inputValue()).replace("30%", "45%") + "\nAsk for me at the desk: 202 555 0199");
    // Leaving the step keeps the correction, and Kite does not filter what the person typed.
    await button(page, "Back").click();
    await button(page, "Continue").click();
    const shown = await box.inputValue();
    assert.match(shown, /by 45% for a bike shop\.[^]*202 555 0199$/);
    assert.equal(existsSync(join(directory, "sent.txt")), false);
    await read.click();
    await page.getByRole("heading", { name: "Is this right?" }).waitFor();
    const sent = readFileSync(join(directory, "sent.txt"), "utf8");
    assert.ok(sent.includes(JSON.stringify(shown).slice(1, -1)));
    assert.doesNotMatch(sent, /example\.test|555 0123|5125550198|willow|Fiction/);
    assert.equal(await page.getByLabel("What you do").inputValue(), "Checkout designer");
    // Everything Start would save stands in the open, also when each line of the work history is an example.
    for (const [label, text] of [["Education", "Design diploma, Oak College"], ["Role, employer and dates", "Designer · Birch Works"]] as const) {
      const field = page.getByLabel(label, { exact: true });
      assert.equal(await field.isVisible(), true);
      assert.equal(await field.inputValue(), text);
    }
    await page.getByText("Last résumé read: taylor.docx.").waitFor();
    await page.getByText("Compare with your text").click();
    await page.getByRole("list", { name: "taylor.docx" }).getByText("- Cut checkout errors by 30% for a bike shop.").waitFor();

    await button(page, "Back").click();
    await button(page, "Read on this device").click();
    await page.getByLabel(/^Use this example: Cut checkout errors by 30%/).waitFor();
    assert.equal(await page.getByLabel(/^Use this example/).count(), 1);
    assert.equal(await page.getByLabel("What you do").inputValue(), "Product Designer");
  } finally { await app.close(); }
});

test("a new user can leave the sample, confirm a résumé and find a first client without accounts", { skip: !!executablePath }, async t => {
  const app = await newcomer(t).launch();
  try {
    const page = await app.firstWindow();
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
    page.setDefaultTimeout(7000);
    const about = page.getByLabel("Describe your business");
    await button(page, "Continue").click();
    await page.getByText("Add a résumé or write a few sentences first.").waitFor();
    await about.fill("I redesign checkouts for small online shops.");
    page.once("dialog", dialog => void dialog.accept());
    await button(page, "Explore with sample data").click();
    await page.getByRole("heading", { name: "Top matches" }).waitFor();
    await button(page, "Open Cirrus Studio opportunity").click();
    await button(page, "Prepare application").waitFor();
    await button(page, "Save opportunity").click();
    await button(page, "Remove from saved").waitFor();
    await button(page, "Sample workspace").click();
    await about.waitFor();
    const state = await page.evaluate(() => window.kite.snapshot());
    assert.equal(state.demo, false);
    assert.equal(state.configured, false);
    assert.equal(state.jobs.length, 0);
    assert.equal(state.inbox.length, 0);
    assert.equal(state.mail.mode, "emulator");
    assert.ok(state.providers.every(p => !p.ready));

    // Exercise the real first-run scan with fictional responses for every network request.
    await app.evaluate(() => {
      globalThis.fetch = async resource => {
        const url = new URL(resource instanceof Request ? resource.url : String(resource));
        if (url.host === "jobicy.com" && url.pathname === "/api/jobs") return Response.json({ jobs: [{
          id: 42, url: "https://jobicy.com/jobs/example-42", companyName: "Bluebird Studio", jobGeo: "Worldwide",
          jobTitle: "Freelance Product Designer", jobTypeSlugs: ["contract"], pubDate: new Date().toISOString(),
          jobDescription: "Prototype the checkout in Figma and test it with UX research. Project owner: Ada Lane.",
        }] });
        return Response.json(url.host === "mastodon.social" ? [] : { jobs: [], hits: [] });
      };
    });
    await about.fill("I redesign checkouts for small online shops.");
    await page.getByLabel("Résumé", { exact: true }).setInputFiles({ name: "taylor.md", mimeType: "text/markdown", buffer: Buffer.from([
      "Taylor Lake", "User Experience Designer", "Figma, UX research", "", "Projects",
      "- Rebuilt the order form of a bike shop with Figma.", "- Ran a private workshop for 12 board members.",
    ].join("\n")) });
    await page.getByText("taylor.md", { exact: true }).waitFor();
    await button(page, "Continue").click();
    // Neither subscription is signed in, so Kite says how to sign in and still reads on the device.
    await page.getByText("claude auth login").waitFor();
    assert.equal(await page.getByRole("button", { name: /^Read with/ }).count(), 0);
    await button(page, "Read on this device").click();
    assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Taylor Lake");
    assert.equal(await page.getByLabel("What you do").inputValue(), "User Experience Designer");
    await page.getByText("Kite still needs your country and your years of experience.").waitFor();
    await page.getByLabel(/^Use this example: Ran a private workshop/).uncheck();
    await button(page, "Start").click();
    assert.equal(await page.getByLabel("Country").evaluate(control => control === document.activeElement), true);
    await page.getByLabel("Country").selectOption({ label: "United Kingdom" });
    await page.getByLabel("Years of experience").fill("3");
    // A choice for jobs hides the client fields. They do not get in the way, and nothing typed there is lost.
    await page.getByLabel("Postal address").fill("12 Example Street, Leeds");
    await page.getByRole("radio", { name: "Jobs" }).check();
    assert.equal(await page.getByLabel("Postal address").count(), 0);
    await page.getByRole("radio", { name: "Clients" }).check();
    assert.equal(await page.getByLabel("Postal address").inputValue(), "12 Example Street, Leeds");
    await button(page, "Back").click();
    await button(page, "Read on this device").click();
    assert.equal(await page.getByLabel("Country").inputValue(), "GB");
    await button(page, "Start").click();
    await button(page, "Clients").click();
    await page.getByRole("button", { name: /Bluebird Studio.*Plan pitch/ }).click();
    await page.getByRole("heading", { name: "Ada Lane" }).waitFor();
    const live = await page.evaluate(() => window.kite.snapshot());
    assert.equal(live.settings.profile.country, "GB");
    assert.equal(live.settings.dailyDrafts, 0);
    assert.equal(live.settings.clients.enabled, true);
    assert.match(live.settings.clients.offer, /checkouts/);
    assert.deepEqual(live.settings.profile.evidence, ["Rebuilt the order form of a bike shop with Figma."]);
    assert.deepEqual(live.settings.searches.map(s => s.kind), ["projects"]);
    assert.deepEqual(live.jobs.map(j => j.company), ["Bluebird Studio"]);
    assert.doesNotMatch(JSON.stringify(live), /private workshop/);
    assert.deepEqual(live.deliveries, []);
  } finally { await app.close(); }
});

test("LinkedIn choices and a prepared résumé survive leaving the page, and the update works at 200 % zoom", { skip: !!executablePath }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "kite-kept-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of ["claude", "codex"]) writeFileSync(join(directory, name), signedOut, { mode: 0o700 });
  const env = { ...isolatedEnvironment(directory), KITE_LINKEDIN_MEMBER: "demo", KITE_LINKEDIN_TOKEN: "fictional" };
  const app = await electron.launch({ args: ["-r", dueScan(directory), "."], env, timeout: 20_000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await openAccounts(page);
    const { evidence } = (await page.evaluate(() => window.kite.snapshot())).settings.profile;
    const post = page.getByLabel(evidence[0]!);
    await post.check();
    await button(page, "Business").click();
    await button(page, "Accounts and limits").click();
    assert.equal(await post.isChecked(), true);
    assert.deepEqual((await page.evaluate(() => window.kite.snapshot())).outreach.publicExamples, []);

    await page.setViewportSize({ width: 410, height: 310 }); // 820 × 620 at 200 %
    await button(page, "Business").click();
    const [name, years] = await Promise.all(["Name", "Years of experience"].map(label => page.getByLabel(label, { exact: true }).boundingBox()));
    assert.ok(years!.y >= name!.y + name!.height);
    await button(page, "Update from a résumé").click();
    const about = page.getByLabel("Describe your business");
    await about.fill("I redesign checkouts for small online shops.");
    await button(page, "Continue").click();
    assert.equal(await focused(), "Who should read it?");
    await button(page, "Back").click();
    assert.equal(await focused(), "What is new?");
    await button(page, "Close").click();
    await button(page, "Searches and sources").click();
    await button(page, "Business").click();
    await button(page, "Update from a résumé").click();
    assert.equal(await about.inputValue(), "I redesign checkouts for small online shops.");
    await button(page, "Continue").click();
    await button(page, "Read on this device").click();
    await page.getByText("Kite found nothing new in this text.").waitFor();
    assert.match(await focused() ?? "", /^Kite found nothing new/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await app.close(); }
});

test("sample outreach is isolated at minimum and desktop window sizes", async t => {
  await workspace(t)(async page => {
    await openAccounts(page);
    for (const [width, height] of [[820,620], [1320,890]] as const) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.getByLabel("Prepare applications by email for my approval").isDisabled(), true);
      assert.equal(await page.getByLabel("Group ID").isDisabled(), true);
      assert.equal(await button(page, "Save group").isDisabled(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await button(page, "Team").click();
    await button(page, "Activity").click();
    await page.getByText("Outreach by source", { exact: true }).waitFor();
  });
});

test("outside applications stay in the pipeline without offering to apply again", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Opportunities").click();
    await button(page, "Pipeline").click();
    await button(page, "Track an application").click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Company").fill("Sample Agency");
    await form.getByLabel("Role").fill("Product Engineer");
    await form.getByLabel("Public listing or employer link").fill("https://example.org/careers");
    await form.getByLabel("Applied through").selectOption("Freelance network");
    await form.getByLabel("Notes").fill("Waiting for a project");
    await button(page, "Add to pipeline").click();
    await page.getByRole("button", { name: /Sample Agency.*Talent network/ }).click();
    await page.setViewportSize({ width: 1320, height: 890 });
    await page.getByText("Waiting for a project").waitFor();
    assert.equal(await button(page, "Prepare application").count(), 0);
    await page.getByLabel("Application stage").selectOption("screening");
    await page.getByText("Stage updated", { exact: true }).waitFor();
    await button(page, "Today").click();
    await page.getByRole("button", { name: /Sample Agency.*Review screening/ }).waitFor();
  });
});

test("a client pitch stays distinct from a payment until manually updated", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Opportunities").click();
    await button(page, "Pipeline").click();
    await button(page, "Track an application").click();
    const form = page.getByRole("dialog");
    await form.getByLabel("Company").fill("Sample Press");
    await form.getByLabel("Role or project").fill("Search evaluation");
    await form.getByLabel("Public listing or employer link").fill("https://example.org/contact");
    await form.getByLabel("Applied through").selectOption("Client pitch");
    await button(page, "Add to pipeline").click();
    const stages = page.getByLabel("Filter by stage");
    await page.getByRole("button", { name: /Sample Press.*Pitch sent/ }).waitFor();
    await stages.selectOption("paid");
    await page.getByText("No matching records").waitFor();
    await stages.selectOption("pitch");
    await page.getByRole("button", { name: /Sample Press.*Pitch sent/ }).click();
    await page.getByLabel("Application stage").selectOption("paid");
    await page.getByText("Stage updated", { exact: true }).waitFor();
    await button(page, "Back").click();
    await button(page, "Pipeline").click();
    await stages.selectOption("paid");
    await page.getByRole("button", { name: /Sample Press.*Payment received/ }).waitFor();
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  });
});

test("You separates Reddit requests and keeps a reviewed client pitch manual", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await openSources(page, "Reddit");
    await button(page, "Refresh Reddit").click();
    await page.getByText("3 public posts checked").waitFor();
    const requests = page.getByRole("article");
    assert.equal(await requests.count(), 2);
    await requests.filter({ hasText: "Client request" }).getByText("r/forhire", { exact: true }).waitFor();
    await requests.filter({ hasText: "Job opening" }).getByText("r/remotejobs", { exact: true }).waitFor();
    assert.ok(await button(page, "Open original post").first().isDisabled());
    for (const [kind, channel] of [["Client request", "Client pitch"], ["Job opening", "Community reply"]] as const) {
      await requests.filter({ hasText: kind }).getByRole("button", { name: "Track my response" }).click();
      const sheet = page.getByRole("dialog");
      assert.equal(await sheet.getByLabel("Applied through").inputValue(), channel);
      // Kite knows the skill and the community. It copies nothing from the post itself.
      assert.match(await sheet.getByLabel("Role or project").inputValue(), channel === "Client pitch" ? / project$/ : / role$/);
      assert.match(await sheet.getByLabel("Notes").inputValue(), /^Found in r\/(?:forhire|remotejobs)$/);
      for (const field of ["Company", "Public listing or employer link"]) {
        assert.equal(await sheet.getByLabel(field, { exact: true }).inputValue(), "");
      }
      await sheet.getByRole("button", { name: "Close" }).click();
    }

    await button(page, "Clients").click();
    await page.getByRole("button", { name: /Cirrus Studio.*Plan pitch/ }).click();
    await page.getByLabel(/Include “AI Workflow Developer” in the public search/).check();
    await button(page, "Find team pages").click();
    await page.getByText("Verify Jo Silva").waitFor();
    await button(page, "Confirm a contact").click();
    const form = page.getByRole("dialog");
    assert.equal(await form.getByLabel("Public source link").inputValue(), "https://studio.example.org/team");
    assert.equal(await form.getByLabel("Name", { exact: true }).inputValue(), "Jo Silva");
    assert.equal(await form.getByLabel("Role at Cirrus Studio").inputValue(), "Project owner");
    assert.ok(await button(page, "Save contact").isDisabled());
    await form.getByRole("checkbox").check();
    await form.getByLabel("Role at Cirrus Studio").fill("Project owner for the dashboard");
    assert.ok(await button(page, "Save contact").isDisabled());
    await form.getByRole("checkbox").check();
    await button(page, "Save contact").click();
    await page.getByText("Project owner for the dashboard", { exact: true }).waitFor();

    await page.setViewportSize({ width: 1320, height: 890 });
    await button(page, "Draft pitch").click();
    await button(page, "Copy message").waitFor();
    const body = page.getByLabel("Message body");
    await body.fill((await body.inputValue()).replace("first demo", "first prototype"));
    assert.equal(await button(page, "Copy message").count(), 0);
    await button(page, "Save message").click();
    await button(page, "Review message").waitFor();
    assert.equal(await button(page, "Mark pitch sent").count(), 0);
    await button(page, "Review message").click();
    await button(page, "Mark pitch sent").click();
    await page.getByText(/Check for a reply before following up/).waitFor();
    assert.equal(await page.getByLabel("Application stage").inputValue(), "pitch");
    assert.deepEqual(await page.evaluate(async () => (await window.kite.snapshot()).deliveries), []);
  });
});
