import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prospect } from "../src/core/clients/model.ts";
import { initialSettings, type Opportunity, type Snapshot } from "../src/core/model.ts";
import { happened, progress, type Records } from "../src/renderer/history.ts";
import { batches, chosen, condition, needsYou, newChoices, nextSend, notReady, undone, wanted, type Choice, type Work } from "../src/renderer/queue.ts";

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

test("a message to send yourself waits after the emails until it is sent or dismissed", () => {
  const draft = { subject: "Runs", body: "Hello", at: now };
  const prospects = [
    client("late", { draft }), client("early", { draft: { ...draft, at: now - hour } }), client("emailed", { outgoing: "e1" }),
    client("sent", { stage: "contacted", draft }), client("dismissed", { stage: "closed", draft }),
  ];
  const outbox = [email("e1")];
  const queue = needsYou(work({ prospects, outbox }), now);
  assert.deepEqual(queue.messages.map(row => row.id), ["early", "late"]);
  assert.equal(queue.count, 3);
  assert.equal(progress({ activity: [], deliveries: [], ...work({ outbox, prospects }) }, now).waiting, 3);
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
  const providers = [{ id: "claude", name: "Claude Code", ready: false, checking: false, message: "Sign in" },
    { id: "codex", name: "Codex", ready: true, checking: false, message: "Connected" }];
  assert.deepEqual(notReady({ providers, settings }).map(({ id, waiting }) => [id, ...waiting]), [["claude", "recruiter", "researcher", "writer"]]);
  for (const role of ["recruiter", "researcher", "writer"] as const) settings.agents[role].provider = "codex";
  assert.deepEqual(notReady({ providers, settings }), []);
});

test("the status claims to work only with scheduled scans and specialists who can work", () => {
  const settings = initialSettings("claude", false);
  const state = (changes: Partial<Snapshot>, provider: Partial<Snapshot["providers"][number]> = {}) => condition({
    busy: "", nextScan: now, paused: false, settings,
    providers: [{ id: "claude", name: "Claude Code", ready: false, checking: false, message: "Sign in", ...provider }], ...changes,
  });
  assert.equal(state({}, { ready: true }), "working");
  assert.equal(state({}), "partly");
  assert.equal(state({}, { checking: true }), "checking");
  assert.equal(state({ nextScan: null }), "off");
  assert.equal(state({ nextScan: null }, { ready: true }), "off");
  assert.equal(state({ busy: "Checking job boards", nextScan: null }), "busy");
  assert.equal(state({ busy: "Checking job boards", paused: true }), "paused");
});

// The ticks as they stand after each list has been on screen, in order.
function ticks(...lists: Item[][]) {
  const held = new Map<string, Choice>();
  lists.forEach((items, i) => { for (const [id, choice] of newChoices(items, held, !i)) held.set(id, choice); });
  return { held, chosen: (items = lists.at(-1)!, editing = new Map<string, unknown>()) => chosen(items, held, editing).map(item => item.id) };
}

test("an email that arrives later never joins the approval by itself", () => {
  const a = email("a");
  assert.deepEqual(ticks([a]).chosen(), ["a"]);
  assert.deepEqual(ticks([a], [a, email("b")]).chosen(), ["a"]);
  assert.deepEqual(ticks([a], [a, email("b", { warning: "Kite wrote to this company before." })]).chosen(), ["a"]);
  assert.deepEqual(ticks([a], [email("b")]).chosen(), [], "it took the place of the only email on screen");
});

test("answers and emails with a warning or without approval wait for a tick", () => {
  assert.deepEqual(ticks([email("answer", { kind: "reply" })]).chosen(), []);
  assert.deepEqual(ticks([email("a"), email("warned", { warning: "Kite wrote to this company before." }), email("unchecked", { canApprove: false }),
    email("withdrawn", { problem: "Check the sender and approve it again." })]).chosen(), ["a"]);
  const unchecked = email("later", { canApprove: false });
  assert.deepEqual(ticks([unchecked], [{ ...unchecked, canApprove: true }]).chosen(), [], "it passed the check while on screen");
});

test("with 50 emails, unticking or skipping one never promotes another", () => {
  const items = Array.from({ length: 50 }, (_, i) => email("e" + i));
  const { held, chosen } = ticks(items);
  assert.deepEqual(chosen(), items.slice(0, 20).map(item => item.id));
  held.set("e3", { fingerprint: "f1", ticked: false });
  assert.deepEqual(newChoices(items, held, false), []);
  assert.equal(chosen().length, 19);
  assert.equal(chosen(items.slice(1)).length, 18);
});

test("a tick is gone when the email changes or is being edited", () => {
  const items = [email("a"), email("b")];
  const { chosen } = ticks(items);
  assert.deepEqual(chosen([email("a", { fingerprint: "f2" }), email("b")]), ["b"]);
  assert.deepEqual(chosen(items, new Map([["b", {}]])), ["a"]);
});

test("Undo covers only what Kite has not claimed, and tells how it ended", () => {
  const approval = { fingerprint: "f1", at: now, sendAt: now + 10 * 60_000 };
  const outbox = [email("a", { state: "approved", approval }), email("b", { state: "approved", approval, pending: "m1" }), email("c", { state: "approved", approval }),
    email("early", { state: "approved", approval: { fingerprint: "f1", at: now - hour, sendAt: now - hour } }), email("waiting"), email("sent", { state: "active" })];
  assert.deepEqual(batches(outbox).map(({ sendAt, open, leaving }) => [sendAt, open.map(item => item.id), leaving.map(item => item.id)]), [
    [now - hour, ["early"], []], [now + 10 * 60_000, ["a", "c"], ["b"]],
  ], "an email whose time has come can be stopped until it is claimed");
  const error = "This message can no longer be undone.";
  const after = [email("claimed", { state: "approved", pending: "m1" }), email("sent", { state: "active", sent: [{ at: now, id: "m2" }] }),
    email("stopped", { state: "stopped" }), email("back"), email("again")];
  const told = (noun: string, failed: string[], stopped: string[] = []) => undone([...stopped.map(id => ({ id })), ...failed.map(id => ({ id, error }))], after, noun);
  assert.equal(told("email", [], ["back", "again"]), "Not sent. The 2 emails wait for you again.");
  assert.equal(told("answer", [], ["back"]), "Not sent. The answer waits for you again.");
  assert.equal(told("email", ["claimed"], ["back"]), "1 not sent, 1 already on its way.");
  assert.equal(told("email", ["sent"]), "1 email already on its way.");
  assert.equal(told("email", ["claimed", "sent"]), "2 emails already on their way.");
  assert.equal(told("email", ["stopped"]), error, "it failed for another reason");
  assert.equal(told("email", ["stopped", "sent"], ["back"]), "1 not sent, 1 already on its way. " + error);
});

test("a follow-up approved together with a new email keeps its own day, row and place in the limit", () => {
  // As older versions stored it: ten minutes for all of them
  const approval = { fingerprint: "f1", at: now, sendAt: now + 10 * 60_000 };
  const begun = (id: string, after: number, sentAt: number) => email(id, { state: "approved", approval, sent: [{ at: sentAt, id: "m1" }],
    messages: [{ subject: "Runs", body: "Hello", after: 0 }, { subject: "Runs", body: "One more thing", after }] });
  const outbox = [begun("later", 6, now - 24 * hour), begun("same minute", 6, now - 24 * hour + 9000), begun("overdue", 1, now - 48 * hour), email("new", { state: "approved", approval }),
    email("before", { state: "approved", approval: { ...approval, at: now - 60_000 } })];
  const rows = batches(outbox);
  assert.deepEqual(rows.map(({ sendAt, open }) => [sendAt, open.map(item => item.id)]), [
    [approval.sendAt, ["overdue", "new"]], [approval.sendAt, ["before"]], [now + 120 * hour, ["later", "same minute"]],
  ]);
  assert.equal(new Set(rows.map(row => row.id)).size, 3);
  assert.equal(wanted(outbox, now), 3);
  assert.equal(wanted([email("sending", { state: "approved", approval, pending: "m1" })], now), 0);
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
    deliveries: [["1", "confirmed"], ["2", "simulated"], ["3", "failed"], ["4", "unknown"]].map(([id, status]) =>
      ({ key: "outreach-email-" + id, at: now - hour, status: status!, label: "" })),
    outreach: { publicExamples: [], email: false, available: true, conversations: [chat("asks"), { ...chat("answered"), status: "handoff" }] },
  }, now), { found: 1, read: 1, drafted: 2, checked: 0, waiting: 2, sent: 2, replied: 1 });
});
