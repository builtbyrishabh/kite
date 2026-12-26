import { createComposio } from "../src/integrations/composio/index.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Kite } from "../src/core/kite.ts";
import { initialSettings } from "../src/core/model.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { hackerNews } from "../src/integrations/sources/hacker-news.ts";
import { jobSource } from "../src/integrations/sources/http.ts";
import { applicationAddress } from "../src/integrations/sources/normalize.ts";
import { Store } from "../src/storage/store.ts";
import { samplePDF } from "./pdf.ts";

test("an application address must belong to an unqualified application instruction", () => {
  for (const invitation of [
    "To apply, email team@example.test.", "Please apply by email to team@example.test!",
    "Email your CV to team@example.test.", "Send your application to team@example.test.",
    "We provide healthcare. To apply, email team@example.test. We hire worldwide.",
  ]) assert.equal(applicationAddress(invitation), "team@example.test", invitation);
  for (const invitation of [
    "Email help@example.test for accessibility requests.", "Email us at jobs@example.test for questions only.",
    "Email hiring@example.test with your portfolio.", "Questions? Email me at jobs@example.test.",
    "Email office@example.test.", "For other inquiries. Email team@example.test.",
    "Send your application to jobs@example.test with a code sample.",
    "Include your portfolio. To apply, email jobs@example.test.", "Email jobs@example.test. Include your portfolio.",
    "No AI-generated applications. Send your CV to apply@example.test.",
    "Automated applications will be ignored. To apply, email team@example.test.",
    "Please share a link to your portfolio. Send your CV to apply@example.test.",
  ]) assert.equal(applicationAddress(invitation), undefined, invitation);
});

test("an enabled mail account sends only to an invited application address after reading the original post", async t => {
  let now = Date.now();
  const story = { objectID: "81", title: "Ask HN: Who is hiring? (May 2026)", author: "whoishiring", created_at_i: now / 1000 };
  const posts = [
    ["Fern", "Email help@example.test for accessibility requests."],
    ["Pine", "Applications must be submitted through our website. Email team@example.test for other inquiries."],
    ["Cedar", "Email office@example.test for questions only. Email applications will not be considered."],
    ["Oak", "Applications must be submitted through our website. To apply, email oak@example.test."],
    ["Maple", "To apply, email recruiting@example.test."],
  ].map(([company, invitation], i) => ({
    id: 100 + i, type: "comment", parent_id: 81, created_at: new Date(now).toISOString(),
    text: company + " | Full-stack AI Engineer | Remote worldwide | Full-time<p>Build AI search with Next.js, React and TypeScript.</p><p>" + invitation + "</p>",
  }));
  const source = jobSource(hackerNews("IN", false), async raw => {
    const path = new URL(raw).pathname;
    if (path.endsWith("/search_by_date")) return Response.json({ hits: [story] });
    if (path.endsWith("/items/81")) return Response.json({ ...story, id: 81, children: posts });
    return Response.json(posts.find(post => path.endsWith("/items/" + post.id)));
  });
  const store = new Store(":memory:");
  t.after(() => store.close());
  store.configure({ ...initialSettings("demo", true), dailyDrafts: posts.length });
  const sent: string[] = [];
  const app = new Kite({
    store, demo: false, now: () => now, sources: () => [source], agents: [demoAgent()],
    mailboxId: "fixture", recipient: "owner@example.test",
    mail: {
      ...createComposio(), mode: "live", async sendOutreach(message) { sent.push(message.to); return { id: "fixture" }; },
      async createDraft() { assert.fail(); }, async sendDigest() { assert.fail(); },
    },
    async renderLetter() { return samplePDF(); }, notify() {}, changed() {}, async open() { assert.fail(); },
  });
  assert.deepEqual(await app.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } }), {});
  assert.deepEqual(await app.act({ type: "emailApplications", resumeId: app.snapshot().applicationResume?.id }), {});
  assert.deepEqual(await app.act({ type: "scan" }), {});
  const jobs = app.snapshot().jobs;
  assert.equal(jobs.length, posts.length);
  assert.ok(jobs.every(job => job.verifiedAt === now && job.matches[0]?.bucket === "strong"));
  assert.deepEqual(sent, []);
  const queue = app.snapshot().outbox;
  assert.deepEqual(queue.map(item => item.to), ["recruiting@example.test"]);
  const { id, fingerprint } = queue[0]!;
  await app.checkProviders();
  assert.deepEqual(await app.act({ type: "approve", sender: app.snapshot().mail.account, items: [{ id, fingerprint }] }), {});
  now += 600_000;
  await app.tick();
  assert.deepEqual(sent, ["recruiting@example.test"]);
  assert.deepEqual(app.snapshot().jobs.filter(job => job.stage === "applied").map(job => job.company), ["Maple"]);
  const portal = jobs.find(job => job.company === "Oak")!;
  assert.equal(portal.draft, undefined);
  await app.act({ type: "write", id: portal.id });
  const note = app.snapshot().jobs.find(job => job.id === portal.id)!;
  assert.equal(note.review?.verdict, "pass");
  const save = await app.act({ type: "mailDraft", id: note.id, to: "oak@example.test",
    fingerprint: note.review!.fingerprint, resumeId: app.snapshot().applicationResume?.id });
  assert.match(save.error ?? "", /restricts direct contact/);
});
