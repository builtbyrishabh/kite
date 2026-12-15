import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { _electron as electron, type Page } from "playwright";
import { zipSync, strToU8 } from "fflate";

const executablePath = process.env.KITE_TEST_APP;

function workspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "kite-desktop-"));
  const errors: string[] = [];
  const env: Record<string, string> = { KITE_DATA_DIR: directory };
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
  return async (use: (page: Page) => Promise<void>) => {
    const args = executablePath ? ["--demo"] : [".", "--demo"];
    const app = await electron.launch({ executablePath, args, env, timeout: 30_000 });
    try {
      const page = await app.firstWindow();
      page.setDefaultTimeout(12000);
      if (executablePath) assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (/^https?:/.test(request.url())) errors.push("Unexpected network request");
      });
      await page.getByRole("heading", { name: "Top matches" }).waitFor();
      await use(page);
    } finally {
      await app.close();
    }
  };
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("scan, assess, draft, review, simulate Gmail, and resume the same application after quitting", async t => {
  const launch = workspace(t);
  await launch(async page => {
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
    await page.getByLabel("Recipient email").fill("person@example.test");
    await button(page, "Simulate draft").click();
    await page.getByText("Draft simulated. Nothing sent.").waitFor();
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
    await button(page, "Connections").click();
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
    await button(page, "Specialists").click();
    await button(page, "Scout active").click();
    await button(page, "Pause scheduled scans").click();
    await button(page, "Scout paused").waitFor();
    await page.getByLabel("Custom instructions").fill("Check for timezone overlap.");
    await button(page, "Save Scout").click();
    await page.getByText("Scout updated").waitFor();
    await button(page, "Scout paused").waitFor();
    await button(page, "Today").click();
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
function samplePDF() {
  const line = "BT /F1 12 Tf 40 750 Td (Kite PDF fixture TypeScript) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${line.length} >>\nstream\n${line}\nendstream`,
  ];
  let text = "%PDF-1.4\n";
  const xref = ["0000000000 65535 f "];
  objects.forEach((body, i) => {
    xref.push(String(text.length).padStart(10, "0") + " 00000 n ");
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  return Buffer.from(text + `xref\n0 6\n${xref.join("\n")}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`);
}

test("import real PDF and DOCX containers offline and keep their raw text out of the workspace", async t => {
  const launch = workspace(t);
  await launch(async page => {
    await button(page, "Alex").click();
    const upload = page.getByLabel("Choose a résumé");
    await upload.setInputFiles({ name: "sample.pdf", mimeType: "application/pdf", buffer: samplePDF() });
    const preview = page.getByLabel("Résumé preview", { exact: true });
    assert.match(await preview.inputValue(), /Kite PDF fixture TypeScript/);
    const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Kite local-only fixture with React and TypeScript</w:t></w:r></w:p></w:body></w:document>';
    const doc = Buffer.from(zipSync({ "word/document.xml": strToU8(xml) }));
    await upload.setInputFiles({ name: "sample.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: doc });
    await page.getByText("sample.docx", { exact: true }).waitFor();
    assert.match(await preview.inputValue(), /local-only fixture/);
    await button(page, "Save profile").click();
    await page.getByText("Profile saved", { exact: true }).waitFor();
    const snapshot = await page.evaluate(() => window.kite.snapshot());
    assert.ok(snapshot.settings.profile.skills.includes("React"));
    assert.doesNotMatch(JSON.stringify(snapshot), /local-only fixture|PDF fixture/);
  });
});

test("a new user can try the sample and return to a clean workspace without real accounts", { skip: !!executablePath }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "kite-first-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const name of ["claude", "codex"]) {
    writeFileSync(join(directory, name), "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  }
  const env: Record<string, string> = { HOME: directory, KITE_DATA_DIR: directory, PATH: directory + ":/usr/bin:/bin" };
  for (const key of ["USER", "TMPDIR", "DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const app = await electron.launch({ args: ["."], env, timeout: 20_000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(7000);
    await button(page, "Explore with sample data").click();
    await page.getByRole("heading", { name: "Top matches" }).waitFor();
    await button(page, "Open Cirrus Studio opportunity").click();
    await button(page, "Save opportunity").click();
    await button(page, "Remove from saved").waitFor();
    await button(page, "Sample workspace").click();
    await button(page, "Confirm and search").waitFor();
    const state = await page.evaluate(() => window.kite.snapshot());
    assert.equal(state.demo, false);
    assert.equal(state.configured, false);
    assert.equal(state.jobs.length, 0);
    assert.equal(state.inbox.length, 0);
    assert.equal(state.mail.mode, "emulator");
    assert.ok(state.providers.every(p => !p.ready));
  } finally { await app.close(); }
});
