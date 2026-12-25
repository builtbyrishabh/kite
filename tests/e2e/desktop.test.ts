import { samplePDF } from "../pdf.ts";
import assert from "node:assert/strict";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { _electron as electron, type Dialog, type Locator, type Page } from "playwright";
import { unzipSync, zipSync, strToU8 } from "fflate";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { Command } from "../../src/core/commands.ts";
import { initialSettings } from "../../src/core/model.ts";
import { manualOpening } from "../../src/core/manual.ts";
import { outgoingFingerprint, type Outgoing } from "../../src/core/outbox.ts";
import { optOutLine } from "../../src/core/outgoing-text.ts";
import { Store } from "../../src/storage/store.ts";
import { agentBriefSchema } from "../../src/core/brief.ts";

const executablePath = process.env.KITE_TEST_APP;
// How long a journey waits for something that should happen. Generous, because a wait ends as soon as it does.
const timeout = 12_000;

function workspace(t: TestContext, seed?: (store: Store) => void) {
  const directory = mkdtempSync(join(tmpdir(), "kite-desktop-"));
  if (seed) {
    const store = new Store(join(directory, "sample.sqlite"));
    try { seed(store); } finally { store.close(); }
  }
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
  return async (use: (page: Page, archive: string, readClipboard: () => Promise<string>) => Promise<void>) => {
    const requests = join(directory, "requests.json");
    const args = [...executablePath ? [] : ["."], "--demo", "--log-net-log=" + requests];
    const app = await electron.launch({ executablePath, args, env, timeout: 30_000 });
    try {
      const page = await app.firstWindow();
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
      page.setDefaultTimeout(timeout);
      if (executablePath) assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (/^https?:/.test(request.url())) errors.push("Unexpected network request");
      });
      await page.getByRole("heading", { name: "Needs you", exact: true }).waitFor();
      const archive = join(directory, "application.zip");
      await app.evaluate(({ session }, path) => {
        session.defaultSession.on("will-download", (_event, item) => item.setSavePath(path));
      }, archive);
      await use(page, archive, () => app.evaluate(({ clipboard }) => clipboard.readText()));
      // On macOS a confirm() is a sheet, and macOS shows the hidden window that it belongs to.
      if (process.platform !== "darwin") assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible())), false);
    } finally {
      await app.close();
    }
    // Everything Electron asked the network for since it started, not only the page. A fetch by Kite's own code is not in it.
    const { events }: { events: { params?: { url?: string } }[] } = JSON.parse(readFileSync(requests, "utf8"));
    for (const { params } of events) if (/^(http|ws)s?:/.test(params?.url ?? "")) errors.push("Unexpected network request to " + params?.url);
  };
}

const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });

// Only emails that are there when Today opens start ticked. The sample is still writing them during its first start.
async function reopenWithEmails(page: Page) {
  await page.getByRole("checkbox").nth(2).waitFor();
  await page.getByRole("button", { name: "Scan now", disabled: false }).waitFor();
  await page.reload();
  await page.getByRole("heading", { name: "Emails to approve" }).waitFor();
}

async function openJob(page: Page, company: string) {
  await button(page, "Jobs").click();
  await page.getByRole("button", { name: new RegExp(`^${company} `) }).click();
  await button(page, "Back").waitFor();
}

async function openProject(page: Page) {
  await button(page, "Clients").click();
  await page.getByRole("button", { name: /Cirrus Studio.*Posted project/ }).click();
  await button(page, "Overview").click();
}

async function ask(page: Page, question: string) {
  await button(page, "Talk to your recruiter").click();
  const recruiter = page.getByRole("dialog");
  await recruiter.getByLabel("Ask Kite").fill(question);
  await button(recruiter, "Send question").click();
}

// No key does this on both macOS and Linux.
async function cursorToStart(field: Locator) {
  await field.evaluate((element: HTMLTextAreaElement) => { element.focus(); element.setSelectionRange(0, 0); });
}

// Puts text into a field in the moment its form is saving, before Kite can answer.
async function typeWhileSaving(field: Locator, text: string) {
  await field.evaluate(async (element, value) => {
    if (!(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)) throw new Error("Not a text field");
    element.form?.requestSubmit();
    await Promise.resolve();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
}

// Your own pages: Business, Searches and sources, Accounts and limits.
async function openYou(page: Page, ...tabs: string[]) {
  await button(page, "Alex").click();
  for (const tab of tabs) await button(page, tab).click();
}

// Paragraphs, and tables as rows of cells.
function docx(...blocks: (string | string[][])[]) {
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const body = blocks.map(block => typeof block === "string" ? paragraph(block) :
    `<w:tbl>${block.map(row => `<w:tr>${row.map(cell => `<w:tc><w:tcPr/>${paragraph(cell)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`);
  const xml = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}</w:body></w:document>`;
  return { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from(zipSync({ "word/document.xml": strToU8(xml) })) };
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
    await openYou(page, "Searches and sources", "Boards and feeds");
    const keyword = page.getByLabel("Public keyword or role");
    await keyword.fill("do-not-share@example.test");
    assert.equal(await button(page, "Add to scans").isEnabled(), false);
    await keyword.fill("TypeScript");
    await button(page, "Add to scans").click();
    await button(page, "Remove keyword").waitFor();
    const last = () => page.evaluate(async () => (await window.kite.snapshot()).scans[0]?.sources.find(s => s.id === "demo-jobicy-mcp"));
    assert.equal(await last(), undefined);
    await button(page, "Jobs").click();
    await button(page, "Scan now").click();
    await button(page, "Clients").click();
    await page.getByText("Fieldstone Studio", { exact: true }).waitFor();
    assert.equal((await last())?.count, 1);
    await openYou(page, "Searches and sources", "Boards and feeds");
    await button(page, "Remove keyword").click();
    await button(page, "Add to scans").waitFor();
    await button(page, "Jobs").click();
    await button(page, "Scan now").click();
    await page.getByText("Scan finished").waitFor();
    assert.equal(await last(), undefined);
  });
});

test("a connected agent’s results need a separate save before a project can be pitched", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await openYou(page, "Searches and sources", "Bring in results");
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
    await ask(page, "Find more jobs for my profile.");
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
    await openYou(page, "Searches and sources", "Web search");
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
    await page.getByRole("heading", { level: 1 }).and(page.locator(":focus")).waitFor();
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
    await ask(page, message);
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
    const files = await t.waitFor(() => unzipSync(readFileSync(archive)), { timeout });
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
    const standalone = await t.waitFor(() => readFileSync(archive), { timeout });
    const cv = getDocument({ data: new Uint8Array(standalone), verbosity: 0 });
    try {
      const doc = await cv.promise;
      assert.equal(doc.numPages, 1);
      const content = await (await doc.getPage(1)).getTextContent();
      assert.ok(content.items.some(item => "str" in item && item.str.includes("Northwind Labs")));
    } finally { await cv.destroy(); }
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Cover letter").press("Enter");
    const letter = page.getByLabel("Letter body");
    const revised = (await letter.inputValue()) + " Thank you.";
    await letter.fill(revised);
    const discard = button(page, "Discard edits");
    await discard.focus();
    const scroll = () => page.locator("main").evaluate(el => el.scrollTop);
    const before = await scroll();
    assert.ok(before > 0);
    async function stayedPut() {
      assert.equal(await scroll(), before);
      assert.equal(await button(page, "Change brief").and(page.locator(":focus")).count(), 0);
    }
    await discard.press("Enter");
    await discard.waitFor({ state: "detached" });
    await stayedPut();
    const saved = await page.evaluate(async () => {
      const job = (await window.kite.snapshot()).jobs.find(j => j.company === "Cirrus Studio")!;
      await window.kite.act({ type: "saved", id: job.id, saved: !job.saved });
      return !job.saved;
    });
    await button(page, saved ? "Remove from saved" : "Save opportunity").waitFor();
    await stayedPut();
    await letter.fill(revised);
    await button(page, "Save edits").press("Enter");
    await button(page, "Review documents").press("Enter");
    const verdict = page.getByText("Documents reviewed", { exact: true });
    await verdict.waitFor();
    await page.locator("main h1:focus").waitFor();
    assert.ok(await verdict.evaluate(el => {
      const box = el.getBoundingClientRect(), main = el.closest("main")!.getBoundingClientRect();
      return box.top >= main.top && box.bottom <= main.bottom;
    }));
    await button(page, "Form answers").press("Enter");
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
    await openJob(page, "Northstar Labs");
    await button(page, "Prepare application").click();
    await button(page, "Prepare documents").click();
    await page.getByText("Writing paused").waitFor();
    assert.ok(await button(page, "Prepare documents").isDisabled());
  });
  await launch(async page => {
    const question = page.getByRole("button", { name: /A question about Northstar Labs/ });
    await question.click();
    const fact = "I checked the answer against its source and found a missing exception.";
    await page.getByLabel("Confirmed fact for this opening").fill(fact);
    await button(page, "Prepare documents").click();
    await page.getByText("Documents reviewed", { exact: true }).waitFor();
    assert.ok((await page.getByLabel("Letter body").inputValue()).includes(fact));
    await page.getByRole("button", { name: /^Today/ }).click();
    await page.getByRole("heading", { name: "Needs you", exact: true }).waitFor();
    assert.equal(await question.count(), 0);
    await button(page, "Alex").click();
    assert.equal(await page.evaluate(() => [...document.querySelectorAll("textarea")].some(row => row.value.includes("missing exception"))), false);
  });
});

test("a letter-only chat follow-up preserves the current CV, form limits and job-specific confirmation", async t => {
  await workspace(t)(async page => {
    await openProject(page);
    await button(page, "Application").click();
    await button(page, "Add a fact for this job").click();
    const fact = "I tested timeouts before release.";
    await page.getByLabel("Confirmed fact for this opening").fill(fact);
    await button(page, "Add a form question").click();
    await page.getByLabel("Question 1").fill("What workflow did you ship?");
    await page.getByLabel("Character limit").fill("210");
    await button(page, "Save brief").click();
    await page.getByText("Brief saved in Jobs → Drafts").waitFor();
    await page.getByRole("button", { name: /^Today/ }).click();
    await page.getByRole("button", { name: /application for Cirrus Studio isn’t finished/ }).click();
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
    // The same key pressed again doesn't answer the question.
    const question = page.getByRole("heading", { name: "Replace the selected parts?" }).and(page.locator(":focus"));
    await button(page, "Rewrite documents").press("Enter");
    await question.waitFor();
    await page.keyboard.press("Enter");
    await button(page, "Cancel").press("Enter");
    await button(page, "Rewrite documents").and(page.locator(":focus")).press("Enter");
    await question.press("Tab");
    await button(page, "Confirm rewrite").and(page.locator(":focus")).press("Enter");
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
    await button(page, "Jobs").click();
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
    await button(page, "Jobs").click();
    await button(page, "Add opening").click();
    await dialog.getByLabel("Public listing URL").fill(url + "?utm_source=feed");
    await button(page, "Open existing").click();
    await button(page, "View application").click();
    await button(page, "Download CV").waitFor();
    assert.equal(await page.getByLabel("Application stage").inputValue(), "new");
  });
});

test("the agent brief shares only selected examples and the exact preview can be used by the CLI", async t => {
  await workspace(t)(async (page, _archive, readClipboard) => {
    await page.setViewportSize({ width: 820, height: 620 });
    await openProject(page);
    await button(page, "Application").click();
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
    await button(page, "Copy JSON").click();
    await page.getByText("Copied to your clipboard. Nothing was sent.").waitFor();
    assert.equal(await readClipboard(), text);
    await button(page, "Close preview").click();
    const snapshot = await page.evaluate(() => window.kite.snapshot());
    assert.ok(snapshot.jobs.every(j => !j.materials && !j.draft));
    assert.deepEqual(snapshot.deliveries, []);
  });
});

test("scan, assess, draft, review, simulate Gmail, and resume the same application after quitting", async t => {
  const launch = workspace(t);
  await launch(async (page, archive) => {
    await openYou(page, "Accounts and limits");
    await page.getByLabel("Application résumé PDF").setInputFiles({
      name: "candidate.pdf", mimeType: "application/pdf", buffer: samplePDF(),
    });
    await page.getByText("candidate.pdf", { exact: true }).waitFor();
    await button(page, "Jobs").click();
    await button(page, "Scan now").click();
    await page.getByText("Scan finished", { exact: true }).waitFor();
    await openProject(page);
    await button(page, "Save opportunity").click();
    await button(page, "Remove from saved").waitFor();
    await button(page, "Research this role").click();
    await page.getByRole("heading", { name: "Research brief" }).waitFor();
    await button(page, "Application").click();
    await button(page, "Prepare draft").click();
    await page.getByText("Checked", { exact: true }).waitFor();
    const text = page.getByLabel("Your message");
    assert.match(await text.inputValue(), /Cirrus Studio/);
    await button(page, "Download application PDFs").click();
    const files = await t.waitFor(() => unzipSync(readFileSync(archive)), { timeout });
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
    await page.getByText("Not checked yet", { exact: true }).waitFor();
    assert.equal(await button(page, "Simulate draft").isDisabled(), true);
    await button(page, "Run review").click();
    await page.getByText("Needs changes", { exact: true }).waitFor();
    await text.fill("Unsent edits");
    await page.getByLabel("Application stage").selectOption("applied");
    await button(page, "Update stage").click();
    await page.getByText("Stage updated", { exact: true }).waitFor();
    await page.getByText(/I built this for 70 clients/).waitFor();
    assert.equal(await page.getByText("Unsent edits").count(), 0);
  });
  await launch(async page => {
    await button(page, "Jobs").click();
    await button(page, "Saved").click();
    const job = page.getByRole("button", { name: /Cirrus Studio.*Applied/ });
    await job.click();
    await button(page, "Application").click();
    await page.getByText(/I built this for 70 clients/).waitFor();
    await openYou(page, "Accounts and limits");
    await page.getByText("simulated", { exact: true }).waitFor();
    await button(page, "Team").click();
    await button(page, "Activity").click();
    await button(page, "Simulate email digest").waitFor();
    assert.equal(await button(page, "Simulate email digest").count(), 1);
    await button(page, "Simulate email digest").click();
    await page.getByText("Digest simulated. No email sent.").waitFor();
  });
});

test("Today sends only the emails that were ticked, keeps an unsaved edit and offers an answer to the reply", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    const sent = () => page.evaluate(async () => (await window.kite.snapshot()).outbox.filter(item => item.sent.length).map(item => `${item.kind} ${item.label}`).sort());
    const card = (company: string) => page.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: company, exact: true }) });
    await reopenWithEmails(page);
    // The button comes after the last email, so nobody meets it before the texts it sends.
    const emails = page.locator(".approvals").filter({ has: button(page, "Approve and send 3 emails") });
    const [last, approve] = [await emails.getByRole("listitem").last().boundingBox(), await button(emails, "Approve and send 3 emails").boundingBox()];
    assert.ok(last && approve && last.y > 620 && approve.y > last.y + last.height);
    const trellis = card("Trellis Bay");
    await trellis.getByText("hello@trellisbay.example.test", { exact: true }).waitFor();
    await trellis.getByText("trellisbay.example.test/contact").waitFor();

    await button(trellis, "Edit email to Trellis Bay").click();
    const body = trellis.getByLabel("First email");
    const edited = "Congratulations on the launch.\n\n" + await body.inputValue();
    await body.fill(edited);
    assert.equal(await page.getByRole("checkbox", { name: "Trellis Bay" }).isDisabled(), true);
    await page.getByRole("checkbox", { name: "Juniper Weave" }).uncheck();
    const strong = /(\d+) strong job match/.exec(await page.getByRole("main").innerText())?.[1];
    await button(page, "Jobs").click();
    await button(page, "Strong").click();
    await page.getByRole("heading", { name: "Strong", exact: true }).waitFor();
    assert.equal(String(await page.locator("main .job-row").count()), strong);
    await page.getByRole("button", { name: /^Today/ }).click();
    assert.equal(await body.inputValue(), edited);
    assert.equal(await page.getByRole("checkbox", { name: "Juniper Weave" }).isChecked(), false);

    await button(page, "Approve and send 1 email").click();
    await page.getByRole("heading", { name: "An answer to approve" }).waitFor();
    assert.deepEqual(await sent(), ["pitch Pine Relay"]);
    await page.getByRole("checkbox", { name: "Pine Relay" }).check();
    await button(page, "Approve and send 1 answer").click();
    await page.getByText("2 of 5 sends used in the last 24 hours").waitFor();
    assert.deepEqual(await sent(), ["pitch Pine Relay", "reply Pine Relay"]);
    assert.equal(await body.inputValue(), edited);
    assert.equal(await page.evaluate(() => document.querySelector("main")!.scrollWidth <= document.querySelector("main")!.clientWidth), true);
  });
});

test("the approval works by keyboard, and what is typed during a save stays", async t => {
  await workspace(t, store => {
    // Approved before the clock went back, so it stands below everything that is approved now.
    const at = Date.now() + 3_600_000;
    store.put("outbox", { id: "earlier", kind: "pitch", owner: { type: "prospect", id: "harbor.example.test" }, label: "Harbor Tools",
      to: "hello@harbor.example.test", source: "https://harbor.example.test/contact", version: "v1", attachments: false, proof: "",
      messages: [{ subject: "Studio plans", body: "Hello", after: 0 }], state: "approved", sender: "alex@example.test", approval: { at, sendAt: at, fingerprint: "" }, sent: [], createdAt: at });
  })(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    page.on("dialog", dialog => void dialog.accept());
    await reopenWithEmails(page);
    // Paused, so that an approved email waits instead of going out.
    await button(page, "Pause everything").press("Enter");
    await button(page, "Resume").waitFor();
    const card = (company: string) => page.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: company, exact: true }) });
    const focused = (target: Locator) => target.and(page.locator(":focus")).waitFor();

    const edit = button(page, "Edit email to Trellis Bay");
    await edit.press("Enter");
    const body = card("Trellis Bay").getByLabel("First email");
    await focused(body);
    const original = await body.inputValue();
    await cursorToStart(body);
    await page.keyboard.type("Good morning. ");
    await typeWhileSaving(body, "Dear team. " + original);
    await page.getByText("Saved. Check it again before you approve it.").waitFor();
    const saved = await page.evaluate(async () => (await window.kite.snapshot()).outbox.find(item => item.label === "Trellis Bay")?.messages[0]?.body);
    assert.equal(saved, "Good morning. " + original);
    assert.equal(await body.inputValue(), "Dear team. " + original);
    assert.equal(await page.getByText("This email changed while you were editing").count(), 0);
    await button(page, "Discard edits").press("Enter");
    await focused(edit);

    const companies = await page.locator(".approval h3").allInnerTexts();
    await button(page, "Skip email to Juniper Weave").press("Enter");
    await page.locator(".approval").nth(Math.min(companies.indexOf("Juniper Weave"), companies.length - 2)).locator(":focus").waitFor();
    // Trellis Bay stays in the list. The focus still goes to the Undo of this approval, not to the next card or another Undo.
    const pine = page.getByRole("checkbox", { name: "Pine Relay" });
    await pine.press("Space");
    await button(page, "Approve and send").waitFor();
    await pine.press("Space");
    await button(page, "Approve and send 1 email").press("Enter");
    await focused(button(page, "Undo sending to Pine Relay"));
    await page.keyboard.press("Enter");
    await page.getByText("Not sent. The email waits for you again.").waitFor();
    const heading = page.getByRole("heading", { name: "Needs you", exact: true });
    await focused(heading);
    const [main, box] = [await page.locator("main").boundingBox(), await heading.boundingBox()];
    assert.ok(main && box && box.y >= main.y && box.y + box.height <= main.y + main.height, "The focused heading is in view");
    assert.equal(await button(page, "Undo sending to Harbor Tools").count(), 1);
    assert.equal(await pine.isChecked(), false);
  });
});

test("a message to send yourself is copied, marked as sent, taken back and dismissed on Today", async t => {
  await workspace(t)(async (page, _archive, readClipboard) => {
    await page.setViewportSize({ width: 820, height: 620 });
    page.on("dialog", dialog => void dialog.accept());
    const client = () => page.evaluate(async () => (await window.kite.snapshot()).prospects.find(row => row.company === "Dune Ledger"));
    const waiting = async () => Number(await page.locator("nav .badge").innerText());
    await page.getByRole("heading", { name: "Ready to send yourself" }).waitFor();
    const before = await waiting();
    const card = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Dune Ledger" }) });
    await card.getByText("duneledger.example.test/contact").waitFor();
    await button(card, "Copy message to Dune Ledger").click();
    await page.getByText("Message copied").waitFor();
    assert.equal(await readClipboard(), (await client())?.draft?.body);

    await button(card, "I sent it to Dune Ledger").press("Enter");
    const undo = button(card, "Undo: I didn’t send it to Dune Ledger");
    await undo.and(page.locator(":focus")).waitFor();
    assert.equal((await client())?.stage, "contacted");
    assert.equal(await waiting(), before - 1);
    assert.equal(await page.evaluate(async () => (await window.kite.snapshot()).sentToday), 0);
    await undo.press("Enter");
    await button(card, "Copy message to Dune Ledger").and(page.locator(":focus")).waitFor();
    assert.equal((await client())?.stage, "ready");
    await button(card, "Not a fit: Dune Ledger").click();
    await page.getByText("Marked as not a fit").waitFor();
    assert.equal(await card.count(), 0);
    assert.equal((await client())?.stage, "closed");
  });
});

test("pause everything, keep unsaved instructions for the scout and speak to the recruiter", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    const state = () => page.evaluate(() => window.kite.snapshot());
    await button(page, "Pause everything").click();
    await button(page, "Resume").waitFor();
    assert.equal((await state()).paused, true);
    assert.equal(await button(page, "Scan now").isDisabled(), true);
    assert.equal(await button(page, "Resume").evaluate(element => element === document.activeElement), true);
    await button(page, "Resume").click();
    await button(page, "Pause everything").waitFor();
    assert.equal((await state()).paused, false);

    const scout = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Scout" }) });
    const instructions = scout.getByLabel("Custom instructions");
    await page.getByRole("button", { name: /Scout found/ }).click();
    await instructions.fill("Check for timezone overlap.");
    await scout.getByLabel("Autonomy").selectOption("manual");
    await page.getByRole("button", { name: /^Today/ }).click();
    await page.getByRole("heading", { name: "Needs you", exact: true }).waitFor();
    assert.notEqual((await state()).nextScan, null);
    await button(page, "Team").click();
    await scout.getByText("Scout settings").click();
    assert.equal(await instructions.inputValue(), "Check for timezone overlap.");
    await typeWhileSaving(instructions, "Check for timezone overlap. Prefer mornings.");
    await page.getByText("Scout updated").waitFor();
    assert.equal(await instructions.inputValue(), "Check for timezone overlap. Prefer mornings.");
    const saved = await state();
    assert.equal(saved.settings.agents.scout.instructions, "Check for timezone overlap.");
    assert.equal(saved.nextScan, null);
    await page.getByText("Scheduled scans are off").waitFor();

    await page.getByRole("button", { name: /^Today/ }).click();
    await ask(page, "Which job should I look at first?");
    const recruiter = page.getByRole("dialog");
    const question = recruiter.getByLabel("Ask Kite");
    await recruiter.getByText(/I’d start with/).waitFor();
    await t.waitFor(async () => assert.equal(await question.inputValue(), ""), { timeout });
    await question.fill("Which client should I pitch first?");
    await typeWhileSaving(question, "And who is the contact?");
    await recruiter.locator(".question").filter({ hasText: "Which client should I pitch first?" }).waitFor();
    await button(recruiter, "Send question").and(page.locator(":enabled")).waitFor();
    assert.equal(await question.inputValue(), "And who is the contact?");
    await page.keyboard.press("Escape");
    await button(page, "Find a job or client").click();
    await page.getByLabel("Find by name").fill("Northstar");
    await page.getByRole("dialog").getByRole("button", { name: /Northstar Labs/ }).click();
    await page.getByRole("heading", { name: "Full-stack AI Engineer" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), "H1");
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

test("one button takes over a full résumé, and an earlier text stays beside its examples", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    const missing = await page.evaluate(async () => {
      const { settings } = await window.kite.snapshot();
      settings.clients.address = "";
      return window.kite.act({ type: "configure", settings });
    });
    assert.equal(missing.error, undefined);
    await openYou(page);
    const sheet = page.getByRole("dialog");
    async function update(name: string, ...lines: string[]) {
      await button(page, "Update from a résumé").click();
      await sheet.getByLabel("Résumé", { exact: true }).setInputFiles({ name, mimeType: "text/markdown", buffer: Buffer.from(lines.join("\n")) });
      await sheet.getByText(name, { exact: true }).waitFor();
      await button(page, "Continue").click();
      await button(page, "Read on this device").click();
      await page.getByText("Check what is new, then save.").waitFor();
    }
    await update("first.md", "Experience", "Engineer · Elm Works · 2019–2021", "- Moved 40 shops to a faster React checkout.", "- Rebuilt the search of a museum shop.");
    await update("second.md", "Projects", "- Built a booking tool for 12 climbing gyms.", "Education", "Design diploma, Oak College, 2017", "Skills", "Webflow, Figma");
    await page.getByText("Compare with your text").click();
    for (const [name, line] of [["first.md", "- Rebuilt the search of a museum shop."], ["second.md", "- Built a booking tool for 12 climbing gyms."]] as const) {
      await page.getByRole("list", { name, exact: true }).getByText(line, { exact: true }).waitFor();
    }
    // An address saved on Today meanwhile is not lost to the unsaved form.
    await page.getByRole("button", { name: /^Today/ }).click();
    await page.getByLabel("Your postal address").fill("12 Willow Lane");
    await button(page, "Save address").click();
    await page.getByText("Address saved").waitFor();
    await openYou(page);
    assert.equal(await page.getByLabel("Postal address (optional)").inputValue(), "12 Willow Lane");
    const profile = async () => (await page.evaluate(() => window.kite.snapshot())).settings.profile;
    const before = await profile();
    await button(page, "Add everything new").press("Enter");
    await page.getByText("3 new examples, 3 ticked. Kite shows only the ones you tick.").waitFor();
    assert.equal(await page.locator(".hint").evaluateAll(cards => cards.some(card => card === document.activeElement)), true);
    assert.equal(await button(page, "Add everything new").count(), 0);
    assert.equal(await page.locator(".found").count(), 0);
    assert.deepEqual(await profile(), before);
    await button(page, "Remove filename").press("Enter");
    assert.equal(await page.getByLabel("Skills", { exact: true }).evaluate(node => node === document.activeElement), true);
    // One thing goes again before the person saves.
    await page.getByLabel(/^Use this example: Rebuilt the search/).uncheck();
    await button(page, "Save").click();
    await page.getByText("Your details are saved", { exact: true }).waitFor();
    const after = await profile();
    assert.deepEqual(after.evidence, [...before.evidence, "Moved 40 shops to a faster React checkout.", "Built a booking tool for 12 climbing gyms."]);
    assert.deepEqual(after.cv?.experience.at(-1), { heading: "Engineer · Elm Works · 2019–2021", bullets: ["Moved 40 shops to a faster React checkout."] });
    assert.ok(["Webflow", "Figma"].every(skill => after.skills.includes(skill)));
    assert.equal(after.cv?.education.at(-1), "Design diploma, Oak College, 2017");
    assert.equal((await page.evaluate(() => window.kite.snapshot())).settings.clients.address, "12 Willow Lane");
    // A role that goes leaves its example, and the page asks about it.
    await button(page, `Remove role ${after.cv?.experience.length}`).click();
    await page.getByText(/^No longer in your work history, but still an example above.*“Moved 40 shops to a faster React checkout\.”$/).waitFor();
    await button(page, "Untick this example: Moved 40 shops to a faster React checkout.").press("Enter");
    assert.equal(await page.getByLabel(/^Use this example: Moved 40 shops/).isChecked(), false);
    assert.equal(await page.getByText(/^No longer in your work history/).count(), 0);
    assert.match(await page.evaluate(() => document.activeElement?.textContent) ?? "", /^Work history for tailored CVs/);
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
    await page.getByText(/^Checking Codex…$/).waitFor();
    await openYou(page, "Accounts and limits");
    await page.getByText("Checking…", { exact: true }).first().waitFor();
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
    }, { timeout });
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
    }, { timeout });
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

test("a résumé reaches the subscription without the contacts Kite recognised, and as the person left it", { skip: !!executablePath }, async t => {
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
    page.setDefaultTimeout(timeout);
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
    assert.doesNotMatch(await box.inputValue() + await page.getByLabel("Your description").inputValue(), /example\.test|555|willow\.test/);
    // A profile name and an address in a table look like any other words. The page says so, and the person deletes them.
    await page.getByText(/^Kite took out .* it recognised\. Check the text for others/).waitFor();
    await box.fill((await box.inputValue()).replace("willow_fern", "").replace("44 Fiction Way", "").replace("30%", "45%") +
      "\nAsk for me at the desk: 202 555 0199");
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
    // A number corrected in the work history leaves the example alone, and the page says so until the two agree.
    const work = page.getByLabel("What you did", { exact: true });
    const example = page.getByLabel("Example 1", { exact: true });
    const lost = page.getByText(/^No longer in this role, but still an example above/);
    await cursorToStart(work);
    for (let i = 0; i < "Cut checkout errors by 45".length; i++) await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("1");
    assert.equal(await work.inputValue(), "Cut checkout errors by 41% for a bike shop.");
    assert.equal(await example.inputValue(), "Cut checkout errors by 45% for a bike shop.");
    await lost.waitFor();
    await example.fill("Cut checkout errors by 41% for a bike shop.");
    assert.equal(await lost.count(), 0);
    await example.fill("Cut checkout errors by 45% for a bike shop.");
    assert.equal(await work.inputValue(), "Cut checkout errors by 45% for a bike shop.");
    await page.getByText("Last résumé read: taylor.docx.").waitFor();
    await page.getByText("Compare with your text").click();
    await page.getByRole("list", { name: "taylor.docx" }).getByText("- Cut checkout errors by 30% for a bike shop.").waitFor();
    await button(page, "Remove filename").press("Enter");
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Compare with your text");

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
    page.setDefaultTimeout(timeout);
    const about = page.getByLabel("Describe your business");
    await button(page, "Continue").click();
    await page.getByText("Add a résumé or write a few sentences first.").waitFor();
    await about.fill("I redesign checkouts for small online shops.");
    page.once("dialog", dialog => void dialog.accept());
    await button(page, "Explore with sample data").click();
    await page.getByRole("heading", { name: "Needs you", exact: true }).waitFor();
    await openProject(page);
    await button(page, "Save opportunity").click();
    await button(page, "Remove from saved").waitFor();
    // Going back loads the window again, so Kite asks while anything on any page is not saved.
    const questions: string[] = [];
    const stay = (dialog: Dialog) => { questions.push(dialog.message()); void dialog.dismiss(); };
    page.on("dialog", stay);
    const notes = page.getByLabel("Private notes");
    await button(page, "Notes").click();
    await notes.fill("Call them on Monday");
    await button(page, "Team").click();
    await button(page, "Sample workspace").click();
    await openProject(page);
    await button(page, "Notes").click();
    assert.equal(await notes.inputValue(), "Call them on Monday");
    await button(page, "Save notes").click();
    await page.getByText("Notes saved").waitFor();
    await openYou(page);
    await page.getByLabel("Name", { exact: true }).fill("Alex Unsaved");
    await button(page, "Accounts and limits").click();
    await button(page, "Open my workspace").click();
    await button(page, "Business").click();
    assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Alex Unsaved");
    assert.deepEqual(questions, Array(2).fill("Open your workspace? What you have not saved yet will be lost."));
    page.off("dialog", stay);
    page.once("dialog", dialog => void dialog.accept());
    await button(page, "Discard").click();
    // Nothing is unsaved now, also after a change undone by hand, so there is nothing to ask. The row that was opened in a list does not count.
    await page.getByLabel("Name", { exact: true }).fill("Alexa");
    await button(page, "Discard").waitFor();
    await page.getByLabel("Name", { exact: true }).press("Backspace");
    assert.equal(await page.getByLabel("Name", { exact: true }).inputValue(), "Alex");
    assert.equal(await button(page, "Discard").count(), 0);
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
    const copyCommand = page.getByRole("button", { name: /Copy the Claude.* command/ });
    await copyCommand.click();
    await page.getByText("Command copied").waitFor();
    await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("Denied"); }; });
    await copyCommand.click();
    await page.getByText("Couldn’t copy. Select the text manually.").waitFor();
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
    await button(page, "See 1 client project").click();
    assert.equal(await button(page, "Projects").getAttribute("aria-pressed"), "true");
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

    // Without a subscription nobody can answer, so the question stays where it was typed.
    await ask(page, "Is this project worth a pitch?");
    await page.getByRole("dialog").getByRole("alert").waitFor();
    assert.equal(await page.getByRole("dialog").getByLabel("Ask Kite").inputValue(), "Is this project worth a pitch?");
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
    page.setDefaultTimeout(timeout);
    const focused = () => page.evaluate(() => document.activeElement?.textContent);
    await openYou(page, "Accounts and limits");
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

// Stands in for a linked wacli: reads the group from a file, newest first, and keeps the arguments of every send.
const wacli = `#!${process.execPath}
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const group = __dirname + "/group.jsonl";
const args = process.argv.slice(2).filter(arg => arg !== "--json" && arg !== "--read-only");
const option = name => args[args.indexOf(name) + 1];
const rows = existsSync(group) ? readFileSync(group, "utf8").trim().split("\\n").map(line => JSON.parse(line)) : [];
let data;
switch (args.slice(0, 2).join(" ")) {
  case "auth status": data = { authenticated: true, linked_jid: "15550100@s.whatsapp.net" }; break;
  case "messages list": data = { messages: rows.filter(row => row.ChatJID === option("--chat") &&
    (!args.includes("--sender") || row.SenderJID === option("--sender") && row.Timestamp > option("--after"))).reverse().slice(0, option("--limit")) }; break;
  case "send text":
    appendFileSync(__dirname + "/sent.jsonl", JSON.stringify(args.slice(2)) + "\\n");
    data = { sent: true, to: option("--to"), id: "KITE1" };
}
console.log(JSON.stringify(data ? { success: true, data } : { success: false }));
`;

test("a WhatsApp request gets one reply, and only after the user has seen all they wrote", { skip: !!executablePath }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "kite-group-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [name, script] of [["claude", signedOut], ["codex", signedOut], ["wacli", wacli]] as const) {
    writeFileSync(join(directory, name), script, { mode: 0o700 });
  }
  const settings = initialSettings("codex", true);
  settings.agents.scout.autonomy = "manual"; // Only the group is checked on the timer.
  settings.clients.enabled = false;
  const store = new Store(join(directory, "kite.sqlite"));
  store.configure(settings);
  store.close();
  const group = "120363000000000001@g.us";
  const write = (MsgID: string, Text: string, quoted?: string) => appendFileSync(join(directory, "group.jsonl"), JSON.stringify({
    ChatJID: group, ChatName: "Studio Founders", MsgID, SenderJID: "15550101@s.whatsapp.net", Timestamp: new Date().toISOString(), FromMe: false, Text,
    quoted_msg_id: quoted, IsForwarded: false, ReactionToID: "", MediaType: "", Revoked: false, DeletedForMe: false,
  }) + "\n");
  const sends = () => existsSync(join(directory, "sent.jsonl")) ? readFileSync(join(directory, "sent.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
  const app = await electron.launch({ args: ["."], env: isolatedEnvironment(directory), timeout: 20_000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(timeout);
    await page.setViewportSize({ width: 820, height: 620 });
    // Kite checks the group every minute, and also when the computer wakes up.
    const wakeUntil = (shown: Locator) => t.waitFor(async () => {
      await app.evaluate(({ powerMonitor }) => { powerMonitor.emit("resume"); });
      await shown.waitFor({ timeout: 2000 });
    }, { timeout });

    await openYou(page, "Accounts and limits");
    await page.getByLabel("Group ID").fill(group);
    page.once("dialog", dialog => void dialog.accept());
    await page.keyboard.press("Enter");
    await page.getByText("Kite now watches this group").waitFor();
    await button(page, "Today").click();

    write("ASK1", "We need a React developer for a paid project: a booking page for three studios.");
    const card = page.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "React request in Studio Founders" }) });
    await wakeUntil(card);
    await card.getByText("We need a React developer for a paid project: a booking page for three studios.").waitFor();
    const reply = "Hi, I’m Kite, an automated assistant for Alex. This looks relevant to their React work. What would you like the first version to do?";
    await card.getByText(reply).waitFor();

    // When the text changes under the focus, the next press must not act on it unread.
    const reads = card.getByRole("heading").and(page.locator(":focus"));
    for (const [id, name, text] of [["NEW1", "Send reply", "It should be online by March."], ["NEW2", "Not relevant", "The studios are in two cities."]] as const) {
      await button(card, name).focus();
      write(id, text);
      await wakeUntil(card.getByText(text));
      await reads.waitFor();
    }

    write("ASK2", "One more thing: it has to work in French too.");
    const send = button(card, "Send reply");
    await send.click();
    await page.getByRole("alert").getByText("They wrote something new, so nothing was sent.").waitFor();
    await card.getByText("One more thing: it has to work in French too.").waitFor();
    assert.deepEqual(sends(), []);

    // The text changed, so the keyboard starts from the heading of the card.
    await reads.waitFor();
    await page.keyboard.press("Tab");
    assert.equal(await send.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press("Enter");
    await page.getByText("Reply sent", { exact: true }).waitFor();
    await card.waitFor({ state: "detached" });
    assert.deepEqual(sends(), [["--to", group, "--reply-to", "ASK1", "--message", reply, "--no-preview"]]);

    write("ASK3", "Customers should pick a room and pay a deposit.", "KITE1");
    const answered = page.getByRole("listitem").filter({ hasText: "Someone answered Kite’s reply. Read it in the group and answer there." });
    await wakeUntil(answered);
    await button(answered, "Done").click();
    await answered.waitFor({ state: "detached" });
    await page.getByRole("heading", { name: /^Nothing (else )?needs you right now\.$/ }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(sends().length, 1);
  } finally { await app.close(); }
});

const scrolled = (page: Page) => page.locator("main").evaluate(main => main.scrollTop);

test("a check that ends later leaves the page where the person reads on", { skip: !!executablePath }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "kite-check-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "codex"), signedOut, { mode: 0o700 });
  // Stands in for a signed-in CLI whose review ends when the test says so.
  writeFileSync(join(directory, "claude"), `#!${process.execPath}
const { existsSync, writeFileSync } = require("node:fs");
if (process.argv.includes("auth")) {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty", subscriptionType: "pro" }));
} else {
  writeFileSync(__dirname + "/asked", "");
  const wait = setInterval(() => {
    if (!existsSync(__dirname + "/done")) return;
    clearInterval(wait);
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { verdict: "pass", summary: "The text matches the facts.", findings: [] } }));
  }, 50);
}
`, { mode: 0o700 });
  const settings = initialSettings("claude", true);
  // Nothing starts by itself. A scan would ask the real job boards and hold the button until they answer.
  settings.agents.scout.autonomy = settings.agents.reviewer.autonomy = "manual";
  const [proof = ""] = settings.profile.evidence;
  const store = new Store(join(directory, "kite.sqlite"));
  store.configure(settings);
  for (let i = 1; i <= 6; i++) {
    const id = `mill${i}.example.test`, source = "https://" + id, at = Date.now() - 60_000 + i, mail = crypto.randomUUID();
    store.put("prospects", { id, company: "Mill " + i, website: source, source: { id: "demo", name: "Launches" }, reasons: [], score: 70, firstSeen: at, lastSeen: at,
      signal: { kind: "launch", text: "Launched a planner", url: source, at: "" }, stage: "ready", outgoing: mail });
    store.put("outbox", { id: mail, version: crypto.randomUUID(), kind: "pitch", owner: { type: "prospect", id }, label: "Mill " + i, to: "hello@" + id, source, attachments: false, proof,
      messages: [{ subject: "Planner search", body: ["Hello,", "Your planners leaf through guide after guide.", proof, settings.clients.address, optOutLine].join("\n\n"), after: 0 }],
      state: "waiting", sent: [], createdAt: at });
  }
  store.close();
  const app = await electron.launch({ args: ["."], env: isolatedEnvironment(directory), timeout: 20_000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(timeout);
    await page.setViewportSize({ width: 820, height: 620 });
    const check = button(page, "Check again: email to Mill 2");
    await check.waitFor();
    // The email moves up when the line about the subscription goes.
    await page.getByText(/^Checking Claude/).waitFor({ state: "detached" });
    await check.click();
    await t.waitFor(() => assert.ok(existsSync(join(directory, "asked"))), { timeout });
    const pressed = await scrolled(page);
    await page.mouse.move(500, 300);
    await page.mouse.wheel(0, 900);
    await t.waitFor(async () => assert.ok(await scrolled(page) > pressed + 800), { timeout });
    const reading = await scrolled(page);
    writeFileSync(join(directory, "done"), "");
    await check.waitFor({ state: "detached" });
    // The keyboard goes on in that email, and the page stays.
    await button(page, "Edit email to Mill 2").and(page.locator(":focus")).waitFor();
    assert.ok(Math.abs(await scrolled(page) - reading) < 100, `The page went from ${reading} to ${await scrolled(page)}`);
    // A task that starts by itself leaves someone at the button they are about to press.
    rmSync(join(directory, "done"));
    await button(page, "Edit email to Mill 3").click();
    const text = page.locator(".mail-edit textarea");
    await text.fill("A shorter text");
    await button(page, "Save changes").focus();
    const editing = await scrolled(page);
    await page.evaluate(() => void window.kite.act({ type: "readBrief", provider: "claude", text: "I build planners." }));
    const wait = page.getByText("You can save when Kite finishes the current task.");
    await wait.waitFor();
    await page.keyboard.press("Enter");
    await button(page, "Save changes").and(page.locator(":focus")).waitFor();
    assert.deepEqual([await text.inputValue(), await scrolled(page)], ["A shorter text", editing]);
    writeFileSync(join(directory, "done"), "");
    await wait.waitFor({ state: "detached" });
    await page.keyboard.press("Enter");
    await page.getByText("A shorter text", { exact: true }).and(page.locator(".mail-body")).waitFor();
  } finally {
    writeFileSync(join(directory, "done"), "");
    await app.close();
  }
});

test("dismissing a WhatsApp request hands over to the next one and keeps the page there", async t => {
  await workspace(t, store => {
    const group = "group@example.test", account = "account";
    store.allow({ ...store.outreach(), group: { id: group, account, since: Date.now() } });
    for (const [i, skill] of ["React", "Next.js", "Node.js", "TypeScript", "Vue.js", "Svelte", "Python"].entries()) store.put("conversations", { id: "request" + i, group, author: "person" + i, at: Date.now() - i, skill, status: "open",
      request: { id: "message" + i, author: "person" + i, account, chat: "Studio Founders", text: "We need a developer for a paid project.", reply: "Hi, what should the first version do?", fingerprint: String(i).repeat(64) } });
  })(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    const cards = page.getByRole("listitem").filter({ has: button(page, "Not relevant") });
    const names = await cards.getByRole("heading").allInnerTexts();
    assert.equal(names.length, 7);
    const reads = (name: string) => page.getByRole("heading", { name, exact: true }).and(page.locator(":focus")).waitFor();
    // Someone else's action, while the focus is on another card.
    async function elsewhere(command: Command) { assert.equal((await page.evaluate(command => window.kite.act(command), command)).error, undefined); }
    async function expire(row: number) {
      const { conversations } = (await page.evaluate(() => window.kite.snapshot())).outreach;
      const card = conversations.find(card => names[row]!.startsWith(card.skill + " "))!;
      const [name = ""] = names.splice(row, 1);
      await elsewhere({ type: "endConversation", id: card.id, fingerprint: card.request!.fingerprint });
      await page.getByRole("heading", { name, exact: true }).waitFor({ state: "detached" });
    }
    // The card above goes first, so this one and the next stand elsewhere by now.
    await button(cards.nth(1), "Send reply").focus();
    await expire(0);
    await elsewhere({ type: "pause", paused: true });
    await reads(names[0]!);
    await elsewhere({ type: "pause", paused: false });
    await button(cards.nth(1), "Not relevant").focus();
    await expire(0);
    await expire(0);
    await reads(names[0]!);
    // A click on text is a move too, although nothing there takes the focus.
    await button(cards.nth(1), "Not relevant").focus();
    await cards.nth(1).locator("blockquote").first().click();
    const place = await scrolled(page);
    await expire(1);
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true);
    assert.equal(await scrolled(page), place);
    // One in the middle goes, then the last one.
    for (const row of [1, 1]) {
      const dismiss = button(cards.nth(row), "Not relevant");
      await dismiss.scrollIntoViewIfNeeded();
      const before = await scrolled(page);
      await dismiss.click();
      const [gone] = names.splice(row, 1);
      await page.getByRole("heading", { name: gone, exact: true }).waitFor({ state: "detached" });
      const next = Math.min(row, names.length - 1);
      await reads(names[next]!);
      assert.ok(Math.abs(await scrolled(page) - before) < 310, `The page went from ${before} to ${await scrolled(page)}`);
      await page.keyboard.press("Tab");
      await button(cards.nth(next), "Send reply").and(page.locator(":focus")).waitFor();
    }
  });
});

test("sample outreach is isolated at minimum and desktop window sizes", async t => {
  await workspace(t)(async page => {
    await openYou(page, "Accounts and limits");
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

test("every page fits the smallest window at 200 % zoom and its rows stay readable", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 410, height: 310 }); // 820 × 620 at 200 %
    for (const name of ["Today", "Clients", "Jobs", "Team", "Alex"]) {
      const place = page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: new RegExp("^" + name) });
      await place.click();
      await place.and(page.locator("[aria-current=page]")).waitFor();
      const { wide, tall, narrow } = await page.locator("main").evaluate(main => ({
        wide: main.scrollWidth - main.clientWidth,
        tall: document.documentElement.scrollHeight - innerHeight,
        narrow: [...main.querySelectorAll(".row-wrap .grow")].filter(text => text.clientWidth < 150).length,
      }));
      assert.deepEqual({ name, wide, tall, narrow }, { name, wide: 0, tall: 0, narrow: 0 });
    }
  });
});

test("outside applications stay in the pipeline without offering to apply again", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Jobs").click();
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
    await button(page, "Update stage").click();
    await page.getByText("Stage updated", { exact: true }).waitFor();
    await page.getByRole("button", { name: /^Today/ }).click();
    await page.getByRole("button", { name: /Sample Agency.*Review screening/ }).waitFor();
  });
});

test("a client pitch stays distinct from a payment until manually updated", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Jobs").click();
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
    const stage = page.getByLabel("Application stage");
    await stage.selectOption("paid");
    assert.equal(await page.evaluate(async () => (await window.kite.snapshot()).jobs.find(j => j.company === "Sample Press")?.stage), "pitch");
    await button(page, "Update stage").click();
    await button(page, "Undo").click();
    await page.waitForFunction(async () => (await window.kite.snapshot()).jobs.find(j => j.company === "Sample Press")?.stage === "pitch");
    await stage.selectOption("paid");
    await button(page, "Update stage").click();
    await page.getByText("Stage updated", { exact: true }).waitFor();
    await button(page, "Back").click();
    assert.equal(await stages.inputValue(), "pitch");
    await button(page, "Jobs").press("Enter");
    await button(page, "Pipeline").click();
    assert.equal(await stages.inputValue(), "");
    await stages.selectOption("paid");
    await page.getByRole("button", { name: /Sample Press.*Payment received/ }).waitFor();
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  });
});

test("Today leads to separate Reddit requests and keeps a reviewed client pitch manual", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await page.getByRole("button", { name: /2 Reddit requests match your searches/ }).click();
    await page.getByText("3 public posts checked").waitFor();
    const requests = page.getByRole("article");
    assert.equal(await requests.count(), 2);
    await requests.filter({ hasText: "Client request" }).getByText("r/forhire", { exact: true }).waitFor();
    await requests.filter({ hasText: "Job opening" }).getByText("r/remotejobs", { exact: true }).waitFor();
    await button(page, "Open original post").first().click();
    await page.getByText("Sample links stay offline.").waitFor();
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
    const edited = await body.inputValue();
    await button(page, "Save opportunity").click();
    await button(page, "Remove from saved").waitFor();
    await button(page, "Back").click();
    await page.getByRole("button", { name: /Cirrus Studio.*View pitch/ }).click();
    assert.equal(await body.inputValue(), edited);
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

test("a chat request replaces the edited brief and completed documents stay visible", async t => {
  const launch = workspace(t);
  let database = "";
  await launch(async (page, archive) => {
    database = join(dirname(archive), "sample.sqlite");
    await page.setViewportSize({ width: 820, height: 620 });
    await openJob(page, "Loft Signal");
    await button(page, "Prepare application").click();
    const instructions = page.getByLabel("Instructions for this job");
    await instructions.fill("Old instructions");
    const question = "Prepare a CV and cover letter for this role.";
    await page.getByLabel("Ask Kite").fill(question);
    await page.keyboard.press("Enter");
    await button(page, "Check brief for Loft Signal").click();
    await page.locator("main h1:focus").waitFor();
    await page.waitForFunction(text => [...document.querySelectorAll("textarea")].some(field => field.value === text), question);
    assert.equal(await instructions.inputValue(), question);
    await instructions.fill("Lead with a result.");
    // The form is inert for a moment, and the browser drops the focus when it draws. A hidden window does that once a second, a recorded one all the time.
    await (await page.context().newCDPSession(page)).send("Page.startScreencast");
    await button(page, "Prepare documents").click();
    const letter = page.getByLabel("Letter body");
    await page.getByText("Documents reviewed", { exact: true }).waitFor();
    await page.getByRole("heading", { level: 1 }).and(page.locator(":focus")).waitFor();
    const original = await letter.inputValue();
    await button(page, "Change brief").click();
    await instructions.and(page.locator(":focus")).waitFor();
    await button(page, "Back to current documents").press("Enter");
    await button(page, "Change brief").and(page.locator(":focus")).waitFor();
    await button(page, "Change brief").press("Enter");
    await instructions.fill("Never submitted");
    page.once("dialog", dialog => void dialog.dismiss());
    await button(page, "Back to current documents").press("Enter");
    assert.equal(await instructions.inputValue(), "Never submitted");
    page.once("dialog", dialog => void dialog.accept());
    await button(page, "Back to current documents").click();
    await button(page, "Back").click();
    await openJob(page, "Loft Signal");
    await button(page, "View application").click();
    assert.equal(await letter.inputValue(), original);
    await letter.fill("Unsaved letter");
    await page.getByLabel("Application stage").selectOption("applied");
    await button(page, "Update stage").click();
    await button(page, "Undo").waitFor();
    assert.equal(await letter.inputValue(), original);
    await button(page, "Undo").click();
    await button(page, "Save edits").waitFor();
    assert.equal(await letter.inputValue(), "Unsaved letter");
  });

  // A later scan can restore a draft the board could not confirm on the last check.
  const store = new Store(database);
  try {
    const job = store.list("opportunities").find(row => row.company === "Loft Signal")!;
    store.put("opportunities", { ...job, verificationFailed: true, hold: { request: job.materials!.request } });
  } finally { store.close(); }
  await launch(async page => {
    await button(page, "Jobs").press("Enter");
    await button(page, "Drafts").press("Enter");
    await page.getByRole("button", { name: /Loft Signal.*Resume brief/ }).press("Enter");
    await page.getByLabel("Letter body").waitFor();
    const chat = page.getByLabel("Ask Kite");
    await chat.fill("Which opening");
    await page.evaluate(() => window.kite.act({ type: "scan" }));
    const instructions = page.getByLabel("Instructions for this job");
    await instructions.waitFor();
    await page.keyboard.type(" should I answer first?");
    assert.equal(await chat.inputValue(), "Which opening should I answer first?");
    assert.equal(await instructions.inputValue(), "Lead with a result.");
    await page.getByLabel("Application stage").selectOption("applied");
    await button(page, "Update stage").press("Enter");
    await button(page, "Undo").press("Enter");
    await instructions.waitFor();
    await page.locator("main h1:focus").waitFor();
  });
});

test("client and job filters survive Back and keep dismissed work separate", async t => {
  await workspace(t, store => {
    const now = Date.now();
    const website = "https://tern.example.test";
    store.put("prospects", { id: "tern.example.test", company: "Tern Workshop", website, firstSeen: now, lastSeen: now,
      stage: "held", held: "Contact the company yourself.", contact: { form: website + "/contact" },
      signal: { kind: "launch", text: "Launched a new form builder.", url: website, at: new Date(now).toISOString() },
      source: { id: "demo", name: "Sample launches" }, reasons: [], score: 70 });
  })(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Clients").press("Enter");
    await page.getByLabel("Filter clients").fill("zebra");
    await page.locator(".nav-list button").filter({ hasText: "Today" }).press("Enter");
    await page.getByRole("button", { name: /Kite won’t email/ }).click();
    assert.equal(await page.getByLabel("Filter clients").inputValue(), "");
    const held = button(page, "Held");
    assert.equal(await held.getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: /Tern Workshop/ }).click();
    const link = button(page, "Open contact page");
    const box = await link.boundingBox();
    const main = await page.locator("main").boundingBox();
    assert.ok(box && main && box.y >= main.y && box.y + box.height <= main.y + main.height);
    await link.click();
    await page.getByText("Sample links stay offline.").waitFor();
    await button(page, "Try again").press("Enter");
    await page.getByText("Found", { exact: true }).waitFor();
    await button(page, "Back").click();
    assert.equal(await held.getAttribute("aria-pressed"), "true");
    await button(page, "All").click();
    const filter = page.getByLabel("Filter clients");
    await filter.fill("Cirrus");
    const project = page.getByRole("button", { name: /Cirrus Studio.*Posted project.*(\$|Pay undisclosed).*(Strong match|Worth checking)/ });
    await project.click();
    await button(page, "Application").click();
    await page.getByLabel("Instructions for this job").waitFor();
    await button(page, "Back").click();
    assert.equal(await filter.inputValue(), "Cirrus");
    await held.click();
    await page.getByText("No matching clients").waitFor();
    await button(page, "Ready").click();
    await project.click();
    await page.getByLabel("Application stage").selectOption("closed");
    await button(page, "Update stage").click();
    await button(page, "Undo").waitFor();
    await button(page, "Back").click();
    await button(page, "All").click();
    await page.getByText("No matching clients").waitFor();
    await button(page, "Not a fit").click();
    await project.waitFor();
    await button(page, "Jobs").click();
    const query = page.getByLabel("Filter jobs");
    await query.fill("Loft");
    await button(page, "Save opportunity").first().click();
    await button(page, "Saved").click();
    await page.getByRole("button", { name: /^Loft Signal/ }).click();
    await button(page, "Back").click();
    assert.equal(await button(page, "Saved").getAttribute("aria-pressed"), "true");
    assert.equal(await query.inputValue(), "Loft");
    await button(page, "Jobs").press("Enter");
    await button(page, "All").and(page.locator('[aria-pressed="true"]')).waitFor();
    assert.equal(await query.inputValue(), "");
  });
});

test("keyboard focus remains on the opening through a pitch, stage changes and Undo", async t => {
  await workspace(t)(async page => {
    await openProject(page);
    async function activate(label: string) {
      await button(page, label).press("Enter");
      await page.waitForFunction(() => document.activeElement === document.querySelector("main h1"));
    }
    await activate("Plan a pitch");
    await button(page, "Draft pitch").click();
    await activate("Mark pitch sent");
    await activate("Undo");
    await page.getByText("Review passed", { exact: true }).first().waitFor();
    await page.getByLabel("Application stage").selectOption("applied");
    await activate("Update stage");
    await activate("Undo");
  });
});

test("keyboard shortcuts focus the first field and saved projects and jobs focus their headings", async t => {
  await workspace(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Clients").press("Enter");
    const add = button(page, "Add a client");
    const dialog = page.getByRole("dialog");
    const focused = (control: Locator) => control.and(page.locator(":focus")).waitFor();
    const keys = process.platform === "darwin" ? "⌘" : "Ctrl+";
    await page.getByTitle(`Talk to your recruiter (${keys}J)`).waitFor();
    await page.getByTitle(`Find a job or client (${keys}K)`).waitFor();
    await button(page, keys + "J").waitFor();
    await add.focus();
    for (const [key, label] of [["k", "Find by name"], ["j", "Ask Kite"]] as const) {
      await page.keyboard.press("Control+" + key);
      await dialog.waitFor();
      await page.keyboard.type("Quill");
      assert.equal(await dialog.getByLabel(label).inputValue(), "Quill");
      await page.keyboard.press("Escape");
      await focused(add);
    }
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    await page.keyboard.type("Quill");
    assert.equal(await dialog.getByLabel("Company").inputValue(), "Quill");
    await dialog.getByLabel("Project title").fill("Booking dashboard");
    await dialog.getByLabel("Public listing URL").fill("https://example.org/projects/booking");
    await dialog.getByLabel("Project description").fill("Build a booking dashboard with React. Please write your proposal in your own words.");
    await button(dialog, "Save opening").press("Enter");
    const heading = (name: string) => page.getByRole("heading", { name, level: 1, exact: true });
    await focused(heading("Booking dashboard"));
    const warning = page.locator("main .warning:visible");
    assert.match(await warning.allTextContents().then(lines => lines.join(" ")), /write their own application/);
    assert.equal(await page.getByText(/This listing restricts direct contact/).count(), 0);
    await button(page, "Back").press("Enter");
    await focused(heading("Clients"));

    // Find was opened from the question field. Whoever picks a page there goes to that page.
    await page.getByLabel("Ask Kite").press("Control+k");
    await page.keyboard.type("Loft");
    await dialog.getByRole("button", { name: /^Loft Signal/ }).press("Enter");
    await focused(heading("Senior AI Engineer"));

    await button(page, "Jobs").press("Enter");
    await button(page, "Add opening").press("Enter");
    await dialog.waitFor();
    await page.keyboard.type("Juniper");
    assert.equal(await dialog.getByLabel("Company").inputValue(), "Juniper");
    await dialog.getByLabel("Job title").fill("Booking engineer");
    await dialog.getByLabel("Public listing URL").fill("https://example.org/jobs/booking");
    await dialog.getByLabel("Job description").fill("Build and maintain our booking service in TypeScript.");
    await button(dialog, "Save opening").press("Enter");
    await focused(heading("Booking engineer"));
    await button(page, "Back").press("Enter");
    await focused(heading("Jobs"));
  });
});

test("a client answer begins with the reply and decisions, and closing Add keeps pasted work", async t => {
  await workspace(t, store => {
    const now = Date.now();
    const id = "willow.example.test", website = "https://" + id;
    const to = "hello@" + id, from = "jo@" + id;
    store.put("prospects", { id, company: "Willow Studio", website, firstSeen: now, lastSeen: now,
      signal: { kind: "launch", text: "Launched a new tool.", url: website, at: new Date(now).toISOString() },
      source: { id: "demo", name: "Sample launches" }, reasons: [], score: 70, contact: { to, page: website },
      stage: "replied", reply: { id: "inbound", at: now, from, text: "Can you start next week?" },
      answer: "answer", decide: ["Choose a start date."] });
    const answer: Outgoing = { id: "answer", owner: { type: "prospect", id }, label: "Willow Studio", kind: "reply",
      createdAt: now, version: "v1", source: website, to: from, originalTo: to, answering: "inbound", thread: "thread",
      state: "waiting", sent: [], attachments: false, proof: initialSettings("demo", true).profile.evidence[0]!,
      messages: [{ subject: "Re: New tool", body: "Which part would you like to start with?", after: 0 }] };
    answer.review = { verdict: "pass", reviewer: "Reviewer", summary: "The question matches the reply.", findings: [],
      fingerprint: outgoingFingerprint(answer, "emulator") };
    store.put("outbox", answer);
  })(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Clients").press("Enter");
    await button(page, "Replied").press("Enter");
    await page.getByRole("button", { name: /Willow Studio/ }).press("Enter");
    const reply = page.locator("section").filter({ hasText: "Their reply" });
    await reply.getByText(/jo@willow.example.test/).waitFor();
    assert.equal(await page.locator(".recipient strong").first().textContent(), "jo@willow.example.test");
    assert.equal(await page.locator(".sequence .problem").count(), 0);
    assert.deepEqual((await page.locator("main h2").allTextContents()).slice(0, 2), ["Their reply", "Your answer"]);
    const decisions = page.locator(".panel").filter({ hasText: "Choose a start date." });
    const gap = await decisions.evaluate(panel => panel.nextElementSibling!.getBoundingClientRect().top - panel.getBoundingClientRect().bottom);
    assert.ok(gap > 0);
    await button(page, "Back").press("Enter");
    await button(page, "Add a client").press("Enter");
    const text = page.getByLabel("Project description");
    await text.fill("Build a dashboard.");
    await page.keyboard.press("Escape");
    await text.waitFor({ state: "hidden" });
    assert.ok(await button(page, "Add a client").evaluate(el => el === document.activeElement));
    await button(page, "Add a client").press("Enter");
    assert.equal(await text.inputValue(), "Build a dashboard.");
  });
});

test("client search explains the unsent limit and opens the missing postal address field", async t => {
  await workspace(t, store => {
    const now = Date.now(), website = "https://harbor.example.test";
    store.put("client_runs", { id: "last", at: now, state: "completed", total: 5, sources: [], added: 0,
      ready: 0, held: 0, full: true });
    store.put("prospects", { id: "harbor.example.test", company: "Harbor Tools", website, firstSeen: now, lastSeen: now,
      signal: { kind: "launch", text: "Released a studio planner.", url: website, at: new Date(now).toISOString() },
      source: { id: "demo", name: "Sample launches" }, reasons: [], score: 70, stage: "found",
      contact: { to: "hello@harbor.example.test", page: website } });
  })(async page => {
    await button(page, "Clients").press("Enter");
    await page.getByText(/Five messages are still unsent/).waitFor();
    const result = await page.evaluate(async () => {
      const { settings } = await window.kite.snapshot();
      settings.clients.address = "";
      return window.kite.act({ type: "configure", settings });
    });
    assert.equal(result.error, undefined);
    await button(page, "Find clients now").press("Enter");
    await page.getByText(/^1 company is waiting for your postal address/).waitFor();
    const address = page.getByLabel("Your postal address");
    await address.fill("15 Sample Street, Example City");
    await button(page, "Save address").press("Enter");
    await page.getByText("Address saved").waitFor();
    assert.equal(await address.count(), 0);
  });
});

test("a client message to send yourself stays visible and Undo restores it without a delivery", async t => {
  await workspace(t)(async (page, _archive, readClipboard) => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Clients").press("Enter");
    await button(page, "Ready").press("Enter");
    const row = page.getByRole("button", { name: /Dune Ledger.*Send it yourself/ });
    await row.press("Enter");
    const before = await page.evaluate(() => window.kite.snapshot());
    const client = before.prospects.find(item => item.company === "Dune Ledger");
    assert.ok(client?.draft && client.manual);
    await page.getByRole("heading", { name: "Ready to send yourself" }).waitFor();
    await page.getByText(client.manual, { exact: true }).waitFor();
    const main = await page.locator("main").boundingBox();
    async function visible(label: string) {
      const box = await button(page, label).boundingBox();
      assert.ok(box && main && box.y >= main.y && box.y + box.height <= main.y + main.height, label);
    }
    await visible("Copy message to Dune Ledger");
    await visible("Open contact page");
    await visible("I sent it to Dune Ledger");
    await button(page, "Copy subject for Dune Ledger").press("Enter");
    await page.getByText("Subject copied").waitFor();
    assert.equal(await readClipboard(), client.draft.subject);
    await button(page, "Copy message to Dune Ledger").press("Enter");
    await page.getByText("Message copied").waitFor();
    assert.equal(await readClipboard(), client.draft.body);
    await button(page, "Open contact page").press("Enter");
    await page.getByText("Sample links stay offline.").waitFor();
    assert.equal(await page.locator(".mail-body").textContent(), client.draft.body);
    await button(page, "I sent it to Dune Ledger").press("Enter");
    await visible("Undo: I didn’t send it to Dune Ledger");
    const after = await page.evaluate(() => window.kite.snapshot());
    assert.equal(after.prospects.find(item => item.id === client.id)?.stage, "contacted");
    assert.ok(after.prospects.find(item => item.id === client.id)?.contactedAt);
    await page.getByText(/You sent the message/).waitFor();
    assert.equal(after.sentToday, before.sentToday);
    assert.deepEqual(after.deliveries, before.deliveries);
    await button(page, "Undo: I didn’t send it to Dune Ledger").press("Enter");
    await button(page, "I sent it to Dune Ledger").waitFor();
    await button(page, "Back").press("Enter");
    await row.waitFor();
    const undone = await page.evaluate(() => window.kite.snapshot());
    assert.equal(undone.prospects.find(item => item.id === client.id)?.contactedAt, undefined);
    assert.deepEqual(undone.prospects.find(item => item.id === client.id)?.draft, client.draft);
    assert.equal(undone.sentToday, before.sentToday);
    assert.deepEqual(undone.deliveries, before.deliveries);
  });
});

test("without a contact page the client action opens the website and a held contact has no Undo", async t => {
  await workspace(t, store => {
    const now = Date.now(), website = "https://harbor.example.test";
    store.put("prospects", { id: "harbor.example.test", company: "Harbor Tools", website, firstSeen: now, lastSeen: now,
      signal: { kind: "launch", text: "Released a studio planner.", url: website, at: new Date(now).toISOString() },
      source: { id: "demo", name: "Sample launches" }, reasons: [], score: 70, stage: "held", held: "Kite cannot email this company." });
  })(async page => {
    await button(page, "Clients").press("Enter");
    await page.getByText(/3 emails and 1 message to send yourself/).waitFor();
    await button(page, "Held").press("Enter");
    await page.getByRole("button", { name: /Harbor Tools/ }).press("Enter");
    await button(page, "Open website").press("Enter");
    await page.getByText("Sample links stay offline.").waitFor();
    assert.equal(await button(page, "Open contact page").count(), 0);
    page.once("dialog", dialog => void dialog.accept());
    await button(page, "I sent it").press("Enter");
    await page.getByText("Contacted", { exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: /^Undo/ }).count(), 0);
  });
});

test("Clear filters returns focus to search on both lists", async t => {
  await workspace(t)(async page => {
    for (const name of ["Jobs", "Clients"]) {
      await button(page, name).press("Enter");
      const search = page.getByLabel("Filter " + name.toLowerCase());
      await search.fill("not-a-match");
      await button(page, "Clear filters").press("Enter");
      await search.and(page.locator(":focus")).waitFor();
    }
    const search = page.getByLabel("Filter clients");
    await search.fill("Slate Workshop");
    await button(page, "Clear filters").focus();
    await page.evaluate(() => window.kite.act({ type: "addOpening", project: true, company: "Slate Workshop",
      title: "Designer", url: "https://slate.example.test/new", description: "Design a booking form for workshops." }));
    await search.and(page.locator(":focus")).waitFor();
  });
});

function savedJobs(t: TestContext, count = 105) {
  return workspace(t, store => {
    const now = Date.now();
    store.atomic(() => {
      for (let i = 1; i <= count; i++) {
        store.put("opportunities", manualOpening({ type: "addOpening", company: "Slate " + i, title: "Designer",
          url: "https://slate.example.test/" + i, description: "Design a booking form for workshops." }, [], now - i));
      }
    });
  });
}

test("leaving the final batch by click or Tab keeps focus outside the list", async t => {
  await savedJobs(t)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Jobs").press("Enter");
    const search = page.getByLabel("Filter jobs");
    async function showLastFive() {
      await search.fill("Slate");
      await page.getByRole("button", { name: /^Show 5 more/ }).click();
      await page.locator(".job-row:focus").filter({ hasText: "Slate 101" }).waitFor();
    }
    await showLastFive();
    await search.click();
    await page.keyboard.type(" 10");
    assert.equal(await search.inputValue(), "Slate 10");
    await page.locator(".job-row").nth(11).waitFor({ state: "detached" });

    await showLastFive();
    // Each of the last five rows has an opening and a bookmark button.
    for (let i = 0; i < 10; i++) await page.keyboard.press("Tab");
    await button(page, "Open recruiter").and(page.locator(":focus")).waitFor();
  });
});

test("a disappearing Show more leaves focus at the end of the list", async t => {
  await savedJobs(t, 101)(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    await button(page, "Jobs").press("Enter");
    await page.getByLabel("Filter jobs").fill("Slate");
    await page.getByRole("button", { name: /^Show 1 more/ }).focus();
    await page.evaluate(async () => {
      const job = (await window.kite.snapshot()).jobs.find(j => j.company === "Slate 101")!;
      await window.kite.act({ type: "stage", id: job.id, stage: "closed" });
    });
    await page.locator(".job-row:focus").filter({ hasText: "Slate 100" }).waitFor();
  });
});

test("Saved focuses the next row when a bookmark is removed", async t => {
  await savedJobs(t)(async page => {
    await button(page, "Jobs").press("Enter");
    await button(page, "Saved").press("Enter");
    await page.getByLabel("Filter jobs").fill("Slate");
    await button(page, "Saved").and(page.locator('[aria-pressed="true"]')).waitFor();
    await page.getByText("Showing 100 of 105").waitFor();
    await button(page, "Remove from saved").nth(3).press("Enter");
    await page.getByText("Showing 100 of 104").waitFor();
    await page.locator(".job-row:focus").filter({ hasText: "Slate 5" }).waitFor();
    const search = page.getByLabel("Filter jobs");
    await search.fill("Slate 105");
    await button(page.locator(".row-wrap").filter({ hasText: "Slate 105" }), "Remove from saved").press("Enter");
    await search.and(page.locator(":focus")).waitFor();
  });
});

test("Back to an empty search does not interrupt typing when results return", async t => {
  await savedJobs(t)(async page => {
    await button(page, "Jobs").press("Enter");
    const search = page.getByLabel("Filter jobs");
    await search.fill("Slate 105");
    await page.locator(".job-row").filter({ hasText: "Slate 105" }).press("Enter");
    await page.getByLabel("Application stage").selectOption("closed");
    await button(page, "Update stage").press("Enter");
    await button(page, "Undo").waitFor();
    await button(page, "Back").press("Enter");
    await page.getByText("No matching records").waitFor();
    await page.locator("main h1:focus").waitFor();
    await search.selectText();
    await page.keyboard.type("Slate 1");
    await page.locator(".row-wrap .job-row").first().waitFor();
    await page.keyboard.type("00");
    assert.equal(await search.inputValue(), "Slate 100");
    assert.ok(await search.evaluate(el => el === document.activeElement));
  });
});

test("Back after dismissal focuses the replacement or the last row", async t => {
  await savedJobs(t)(async page => {
    await button(page, "Jobs").press("Enter");
    await page.getByLabel("Filter jobs").fill("Slate");
    await page.getByRole("button", { name: /^Show 5 more/ }).press("Enter");
    const rows = page.locator(".row-wrap .job-row");
    for (const [at, next] of [[101, 103], [103, 104]] as const) {
      await rows.nth(at).press("Enter");
      await page.getByLabel("Application stage").selectOption("closed");
      await button(page, "Update stage").press("Enter");
      await button(page, "Undo").waitFor();
      await button(page, "Back").press("Enter");
      await rows.and(page.locator(":focus")).filter({ hasText: "Slate " + next }).waitFor();
    }
  });
});

test("equal additions and removals keep the focused result mounted", async t => {
  await savedJobs(t)(async page => {
    await button(page, "Jobs").press("Enter");
    await page.getByLabel("Filter jobs").fill("Slate");
    await page.getByText("Showing 100 of 105").waitFor();
    await page.locator(".row-wrap .job-row").last().focus();
    await page.evaluate(async () => {
      const job = (await window.kite.snapshot()).jobs.find(j => j.company === "Slate 105")!;
      await window.kite.act({ type: "addOpening", company: "Slate New", title: "Designer",
        url: "https://slate.example.test/new", description: "Design a new booking form for workshops." });
      await window.kite.act({ type: "stage", id: job.id, stage: "closed" });
    });
    await page.locator(".job-row").first().filter({ hasText: "Slate New" }).waitFor();
    await page.getByText(/Showing \d+ of 105/).waitFor();
    await page.locator(".job-row:focus").filter({ hasText: "Slate 100" }).waitFor();
    await page.getByLabel("Filter jobs").focus();
    await page.getByText("Showing 100 of 105").waitFor();
    await page.evaluate(async () => {
      for (let i = 0; i < 12; i++) {
        await window.kite.act({ type: "addOpening", company: "Slate Extra " + i, title: "Designer",
          url: "https://slate.example.test/extra/" + i, description: "Design a booking form for workshops." });
      }
    });
    await page.getByText("Showing 100 of 117").waitFor();
  });
});

test("long job and client lists search every result and return focus to the opened row", async t => {
  await workspace(t, store => {
    const now = Date.now();
    store.atomic(() => {
      for (const project of [true, false]) {
        for (let i = 1; i <= 265; i++) {
          store.put("opportunities", { ...manualOpening({ type: "addOpening", project, company: "Quarry " + i,
            title: project ? "Design project" : "Designer", url: `https://quarry.example.test/${project}/${i}`,
            description: "Design the booking form for the workshop." }, [], now - i), saved: !project });
        }
      }
    });
  })(async page => {
    await page.setViewportSize({ width: 820, height: 620 });
    for (const name of ["Jobs", "Clients"]) {
      await button(page, name).press("Enter");
      const search = page.getByLabel("Filter " + name.toLowerCase());
      await search.fill("Quarry");
      const rows = page.locator(".row-wrap .job-row");
      const more = page.getByRole("button", { name: /^Show \d+ more/ });
      await page.getByRole("status").filter({ hasText: "Showing 100 of 265" }).waitFor();
      assert.equal(await rows.count(), 100);
      const edge = rows.last();
      await edge.focus();
      const original = await edge.textContent();
      const top = await edge.evaluate(el => el.getBoundingClientRect().top);
      await page.evaluate(project => window.kite.act({ type: "addOpening", project, company: "Quarry New",
        title: project ? "Design project" : "Designer", url: "https://quarry.example.test/new/" + project,
        description: "Design a booking form for a series of workshops." }), name === "Clients");
      await rows.first().filter({ hasText: "Quarry New" }).waitFor();
      const focused = rows.and(page.locator(":focus"));
      assert.equal(await focused.textContent(), original);
      assert.ok(Math.abs(await focused.evaluate(el => el.getBoundingClientRect().top) - top) <= 1);
      await more.press("Enter");
      await rows.nth(101).and(page.locator(":focus")).waitFor();
      await more.press("Enter");
      await rows.nth(201).and(page.locator(":focus")).waitFor();
      assert.equal(await rows.count(), 266);
      const target = rows.nth(249);
      const text = await target.textContent();
      await target.press("Enter");
      await button(page, "Back").press("Enter");
      await target.and(page.locator(":focus")).waitFor();
      assert.equal(await target.textContent(), text);
      // Someone who goes into the question field before the page is there goes on writing.
      const question = page.getByLabel("Ask Kite");
      for (const [way, there] of [[target, button(page, "Back")], [button(page, "Back"), target]] as const) {
        await way.evaluate((control: HTMLElement) => { control.click(); document.querySelector<HTMLElement>(".ask input")!.focus(); });
        await there.waitFor();
        await page.keyboard.type("Which one?");
        assert.equal(await question.inputValue(), "Which one?");
      }
      await question.fill("");
      await search.fill("Quarry 1");
      await page.getByRole("status").filter({ hasText: "Showing 100 of 111" }).waitFor();
      await more.press("Enter");
      await button(page, name === "Jobs" ? "Saved" : "Projects").press("Enter");
      await page.getByRole("status").filter({ hasText: "Showing 100 of 111" }).waitFor();
      assert.equal(await rows.count(), 100);
      await search.fill("Quarry 199");
      await rows.nth(1).waitFor({ state: "detached" });
      assert.match(await rows.first().innerText(), /Quarry 199/);
    }
  });
});
