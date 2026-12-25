import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prospect } from "../src/core/clients/model.ts";
import { initialSettings, type Opportunity, type Snapshot } from "../src/core/model.ts";
import { happened, progress, type Records } from "../src/renderer/history.ts";
import { needsYou, nextSend, notReady, type Work } from "../src/renderer/queue.ts";

const now = Date.parse("2026-03-10T12:00:00Z");
const hour = 3_600_000;
type Item = Snapshot["outbox"][number];

function email(id: string, changes: Partial<Item> = {}): Item {
  return {
    id, kind: "pitch", owner: { type: "prospect", id: id + ".example.test" }, label: id, to: "hello@example.test", source: "https://example.test/contact",
    version: "v1", messages: [{ subject: "Runs", body: "Hello", after: 0 }], attachments: false, proof: "Built a dashboard.",
    state: "waiting", sent: [], createdAt: now, fingerprint: "f1", canApprove: true, ...changes,
  };
}

function client(id: string, changes: Partial<Prospect> = {}): Prospect {
  return {
    id, company: id, website: "https://" + id, source: { id: "s", name: "Launches" }, firstSeen: now, lastSeen: now, score: 80, reasons: [], stage: "ready",
    signal: { kind: "launch", text: "Launched", url: "https://news.example.test/1", at: "2026-03-09T00:00:00Z" }, ...changes,
  };
}

function job(id: string, changes: Partial<Opportunity> = {}): Opportunity {
  return {
    id, externalId: id, title: "Engineer", company: id, description: "Build things", location: "Remote", workMode: "remote", url: "https://example.test/" + id, skills: [],
    kind: "unknown", source: { id: "manual-opening", name: "Added by you", website: "https://example.test", checkable: false },
    firstSeen: now, lastSeen: now, matches: [], stage: "new", stageAt: now, saved: false, notes: "", ...changes,
  };
}

const idle: Snapshot["team"] = { recruiter: {}, scout: {}, researcher: {}, writer: {}, cv: {}, reviewer: {} };
function work(changes: Partial<Work> = {}): Work {
  return {
    busy: "", discovery: { reddit: "off", web: "public" }, jobs: [], outbox: [], prospects: [], team: idle,
    demo: true, mail: { mode: "emulator", managed: false, message: "" }, settings: initialSettings("demo", true),
    outreach: { publicExamples: [], email: false, available: false, conversations: [] }, ...changes,
  };
}

test("answers come before emails, and a new email never moves the one being read", () => {
  const queue = needsYou(work({ outbox: [
    email("late", { createdAt: now }), email("early", { createdAt: now - hour }), email("answer", { kind: "reply" }),
    email("gone", { state: "approved" }), email("skipped", { state: "stopped" }),
  ] }), now);
  assert.deepEqual(queue.answers.map(item => item.id), ["answer"]);
  assert.deepEqual(queue.emails.map(item => item.id), ["early", "late"]);
  assert.equal(queue.count, 3);
});

const chat = (id: string) => ({ id, group: "g", author: id, at: now, skill: "React", status: "open" as const });

test("WhatsApp requests count as things that need the user, oldest first", () => {
  const queue = needsYou(work({ outreach: { publicExamples: [], email: false, available: true, conversations: [chat("new"), chat("old")] } }), now);
  assert.deepEqual([queue.chats.map(item => item.id), queue.count], [["old", "new"], 2]);
});

test("a reply waits for the user until someone answers it", () => {
  const replied = (id: string, answer?: Item) => ({
    prospect: client(id, { stage: "replied", reply: { id: "m1", from: "hello@example.test", at: now, text: "Can we talk?" }, answer: answer?.id }), answer,
  });
  const rows = [
    replied("no-draft"), replied("drafted", email("a1", { kind: "reply" })), replied("sending", email("a2", { kind: "reply", state: "approved" })),
    replied("answered", email("a3", { kind: "reply", state: "done", sent: [{ at: now + 1, id: "m" }] })),
    replied("wrote-again", email("a4", { kind: "reply", state: "done", sent: [{ at: now - 1, id: "m" }] })),
    replied("skipped", email("a5", { kind: "reply", state: "stopped" })), { prospect: client("unread", { stage: "replied", lastSeen: now - 1 }), answer: undefined },
  ];
  const queue = needsYou(work({ prospects: rows.map(row => row.prospect), outbox: rows.flatMap(row => row.answer ?? []) }), now);
  assert.deepEqual(queue.replies.map(task => task.name), ["no-draft", "wrote-again", "skipped", "unread"]);
  assert.deepEqual(queue.answers.map(item => item.id), ["a1"]);
});

test("a writer's question stays during a scan and disappears while the writer works on it", () => {
  const request = { cv: false, letter: true, format: "standard" as const, brief: "", fact: "", questions: [] };
  const jobs = [job("Northstar", { hold: { request, question: "Which team did you lead?" } })];
  const titles = (changes: Partial<Work>) => needsYou(work({ jobs, ...changes }), now).tasks.map(task => task.title);
  assert.deepEqual(titles({}), ["A question about Northstar"]);
  assert.deepEqual(titles({ busy: "Checking job boards", team: { ...idle, scout: { now: "Checking job boards" } } }), ["A question about Northstar"]);
  assert.deepEqual(titles({ busy: "Writer is preparing a note", team: { ...idle, writer: { now: "Writer is preparing a note" } } }), []);
});

test("an application that already waits for approval is not offered twice", () => {
  const review = { verdict: "pass" as const, summary: "Good", findings: [], fingerprint: "x", reviewer: "Demo" };
  const jobs = [
    job("Quiet", { stage: "applied", stageAt: now - 8 * 24 * hour }),
    job("Ready", { review }), job("Queued", { review }),
  ];
  const outbox = [email("q", { kind: "application", owner: { type: "opening", id: "Queued" } })];
  const { tasks } = needsYou(work({ jobs, outbox }), now);
  assert.deepEqual(tasks.map(task => task.label + " " + task.name), ["Follow up Quiet", "Open Ready"]);
});

test("a real workspace asks for the mailbox and the postal address, and the sample never does", () => {
  const settings = initialSettings("claude", false);
  const setup = (changes: Partial<Work>) => {
    const { count, setup } = needsYou(work({ demo: false, settings, ...changes }), now);
    return { ...setup, count };
  };
  assert.deepEqual(setup({}), { address: false, mailbox: false, count: 0 });
  assert.deepEqual(setup({ outbox: [email("a")] }), { address: false, mailbox: true, count: 2 });
  assert.deepEqual(setup({ outbox: [email("a")], demo: true }), { address: false, mailbox: false, count: 1 });
  settings.clients.enabled = true;
  assert.deepEqual(setup({ mail: { mode: "live", managed: false, message: "" } }), { address: true, mailbox: false, count: 1 });
});

test("a CLI that is not ready names the specialists that wait for it, and scans go on without one", () => {
  const settings = initialSettings("claude", false);
  settings.agents.cv.autonomy = "off";
  settings.agents.reviewer.provider = "codex";
  const providers = [{ id: "claude", name: "Claude Code", checking: false, ready: false, message: "Sign in" }, { id: "codex", name: "Codex", checking: false, ready: true, message: "Connected" }];
  assert.deepEqual(notReady({ providers, settings }).map(({ id, waiting }) => [id, ...waiting]), [["claude", "recruiter", "researcher", "writer"]]);
  for (const role of ["recruiter", "researcher", "writer"] as const) settings.agents[role].provider = "codex";
  assert.deepEqual(notReady({ providers, settings }), []);
});

test("the next send opens a day after the fifth most recent one", () => {
  const row = (hoursAgo: number, key = "outreach-email-") => ({ key: key + hoursAgo, at: now - hoursAgo * hour, status: "confirmed", label: "" });
  const others = [1, 2, 3, 25].map(ago => row(ago)).concat(row(4, "digest-"));
  assert.equal(nextSend([row(9), ...others], now), undefined);
  assert.equal(nextSend([row(9), ...others, row(20)], now), now + 4 * hour);
  assert.equal(nextSend([row(9), ...others, row(20), row(5)], now), now + 15 * hour);
});

function records(changes: Partial<Records> = {}): Records {
  return { activity: [], deliveries: [], inbox: [], jobs: [], outbox: [], prospects: [], scans: [], settings: initialSettings("demo", true), ...changes };
}
const scan = (id: string, at: number, changes: Partial<Snapshot["scans"][number]> = {}): Snapshot["scans"][number] =>
  ({ id, at, finished: at + 1000, state: "completed", total: 9, added: 1, strong: 0, excluded: {}, sources: [], ...changes });

test("the history tells replies, sends and problems newest first and leaves out what the user did", () => {
  const events = happened(records({
    prospects: [client("Fern", { reply: { id: "m1", from: "hello@example.test", at: now - hour, text: "Yes please" } })],
    deliveries: [{ key: "outreach-email-1", at: now - 3 * hour, status: "unknown", label: "Opal" }, { key: "digest-1", at: now, status: "confirmed", label: "Digest" }],
    jobs: [job("Mine", { stage: "reply" }), job("Bounced", { stage: "bounced", stageAt: now - 2 * hour, sentThread: { id: "t", binding: "b" } })],
    inbox: [{ id: "n", at: now - 4 * hour, title: "2 new matches", body: "Engineer at A\nEngineer at B", opportunityIds: [], read: true }],
    activity: [
      { at: now, title: "Stopped", detail: "Task stopped.", error: true }, { at: now, title: "Checked 9 listings", detail: "", error: true, role: "scout" }, { at: now, title: "Preferences updated", detail: "" },
      { at: now - 5 * hour, title: "Needs attention", detail: "No job board responded.", error: true }],
  }));
  assert.deepEqual(events.map(event => event.title), ["Fern replied", "The email to Bounced came back", "Not confirmed: Opal", "2 new matches", "Needs attention"]);
  assert.deepEqual(events.map(event => !!event.problem), [false, true, true, false, true]);
  assert.equal(events[3]!.notice, undefined);
});

test("a problem that has its own event is not told twice", () => {
  const stopped = "Gmail could not deliver this email.";
  const events = happened(records({
    outbox: [email("Opal", { state: "stopped", stopped, inbound: "bounced:m1" })],
    deliveries: [{ key: "outreach-email-1", at: now - hour, status: "unknown", label: "Fern" }],
    activity: [{ at: now, title: "Email stopped", detail: `Opal · ${stopped}` }, { at: now - hour, title: "Delivery unconfirmed", detail: "Fern · Check your Sent folder.", error: true }],
  }));
  assert.deepEqual(events.map(({ title, at, target }) => [title, at, target]), [
    ["The email to Opal came back", now, { client: "Opal.example.test" }], ["Not confirmed: Fern", now - hour, { page: "Team", view: "log" }]]);
});

test("a notice opens the page that lists its matches", () => {
  const notice = (id: string, opportunityIds: string[]) => ({ id, at: now, title: id, body: "", opportunityIds, read: false });
  const events = happened(records({
    jobs: [job("Role"), job("Project", { title: "Freelance product designer", kind: "contract" })],
    inbox: [notice("both", ["Role", "Project"]), notice("project", ["Project"]), notice("emails", [])],
  }));
  assert.deepEqual(events.map(({ title, target }) => [title, target]), [
    ["both", { page: "Jobs", view: "strong" }], ["project", { page: "Clients" }], ["emails", { page: "Clients", view: "ready" }]]);
});

test("a gap between scheduled scans is told once, and a silent board is counted", () => {
  const scans = [
    scan("c", now, { state: "partial", sources: [{ id: "x", name: "X", count: 0, failed: true }] }), scan("b", now - 20 * hour), scan("a", now - 60 * hour)];
  assert.deepEqual(happened(records({ scans })).map(event => event.title), ["1 job board didn’t answer", "No scans for 20 hours"]);
  const settings = initialSettings("demo", true);
  settings.agents.scout.autonomy = "manual";
  assert.deepEqual(happened(records({ scans, settings })).map(event => event.title), ["1 job board didn’t answer"]);
});

test("the team numbers cover the last 24 hours", () => {
  const old = now - 25 * hour;
  assert.deepEqual(progress({
    activity: [{ at: now, title: "Researcher", detail: "", role: "researcher" }, { at: now, title: "Draft prepared", detail: "", role: "writer" },
      { at: now, title: "Draft prepared", detail: "", role: "writer" }, { at: old, title: "Draft reviewed", detail: "", role: "reviewer" }],
    prospects: [client("a"), client("b", { firstSeen: old, reply: { id: "m1", from: "hello@example.test", at: now, text: "Hi" } })],
    jobs: [job("c"), job("d", { stage: "reply", stageAt: old })],
    outbox: [email("1"), email("2", { state: "done" })],
    outreach: { publicExamples: [], email: false, available: true, conversations: [chat("asks"), { ...chat("answered"), status: "handoff" }] },
    sentToday: 2,
  }, now), { found: 1, read: 1, drafted: 2, checked: 0, waiting: 2, sent: 2, replied: 1 });
});
