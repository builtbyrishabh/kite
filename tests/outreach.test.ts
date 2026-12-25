import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { whatsapp } from "../src/integrations/whatsapp.ts";
import { linkedIn } from "../src/integrations/linkedin.ts";
import { applicationAddress } from "../src/integrations/sources/normalize.ts";
import { social } from "../src/integrations/sources/social.ts";
import { exploration } from "../src/integrations/sources/index.ts";
import { startScan } from "../src/core/discovery.ts";
import { Kite } from "../src/core/kite.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { initialSettings, type Conversation, type Snapshot } from "../src/core/model.ts";
import type { GroupMessage, JobSource } from "../src/core/ports.ts";
import { fingerprint } from "../src/core/review.ts";
import { Store } from "../src/storage/store.ts";

const signal = new AbortController().signal;

test("explicit application invitations exclude generic contacts and special instructions", () => {
  assert.equal(applicationAddress("Worldwide. Email me at jobs@example.test."), "jobs@example.test");
  assert.equal(applicationAddress("Please send your résumé and a cover letter to jobs@example.test."), "jobs@example.test");
  assert.equal(applicationAddress("India. To apply, email your CV to jobs@example.test"), "jobs@example.test");
  for (const text of ["Contact info@example.test", "Email jobs@example.test with your CV",
    "No attachments. Email me at jobs@example.test", "Email your resume to jobs@example.test with a portfolio",
    "Include a reference. Send your resume to jobs@example.test", "Send CV and cover letter to jobs@example.test. Use subject AI.",
    "Do not email. Email me at jobs@example.test", "Email us at jobs@example.test or team@example.test"]) {
    assert.equal(applicationAddress(text), undefined);
  }
});

test("any mention of PDFs or attachments leaves the post to the applicant, even at a company that builds PDF tools, because a wrong guess sends two PDFs", () => {
  for (const text of [
    "No PDFs.", "No PDF format please.", "PDFs are prohibited.", "We reject all PDFs.", "No .PDFs.", "No\nPDFs.", "Send .docx, not .pdf",
    "No attachments.", "Attached files are deleted.", "Avoid attaching anything.",
    "We build PDF tools.", "No PDF experience required.", "PDFs are accepted.",
  ]) {
    assert.equal(applicationAddress(text + " To apply, email jobs@example.test."), undefined, text);
    assert.equal(applicationAddress("To apply, email jobs@example.test. " + text), undefined, text);
  }
});

test("a clear request for text or no files leaves the post to the applicant", () => {
  const apply = " To apply, email jobs@example.test.";
  for (const text of [
    "No files.", "No files please!", "No links or files.", "No Word docs.", "No documents.", "No file uploads.", "No\nfiles.",
    "Plain text only.", "Plain-text only please.", "Plaintext only.", "PLAIN TEXT EMAILS ONLY", "Plain text please.", "Only plain text.",
    "We only read plain text.", "Please use plain text.", "Please stick to\nplain text.", "We prefer plain text.",
    "Applications should be in plain text.", "Send everything as plain text.", "Text only.", "Word format only.", ".docx only.",
    "Put everything in the email body.", "Write it in the body of your email.",
  ]) {
    assert.equal(applicationAddress(text + apply), undefined, text);
    assert.equal(applicationAddress("To apply, email jobs@example.test. " + text), undefined, text);
  }
  for (const text of [
    "There are no file-size limits.", "No file system knowledge needed.", "There is no documentation yet.", "No meetings, and files are shared async.",
    "We sync files across devices.", "Read and review files in the browser.", "Move beyond text-only models.", "Build a text editor only for Linux.",
    "We store logs in plain text.", "Use plain text to store logs.", "Never store passwords in plain text.", "Build a plain-text editor.",
  ]) assert.equal(applicationAddress(text + apply), "jobs@example.test", text);
});

const hour = 3_600_000;
const group = "555555@g.us";
const start = 1000 * hour;
type Message = GroupMessage & { row?: object };
const message = (id: string, changes: Partial<Message> = {}): Message =>
  ({ id, author: id, at: start, text: "Need a paid TypeScript developer", chat: "Example Builders", ...changes });
// As wacli prints it
const listed = (to: string, m: Message) => ({ ChatJID: to, ChatName: m.chat, MsgID: m.id, SenderJID: m.author, Timestamp: new Date(m.at).toISOString(),
  FromMe: false, Text: m.text, quoted_msg_id: m.quoted, IsForwarded: false, ReactionToID: "", MediaType: "", Revoked: false, DeletedForMe: false, ...m.row });

async function watch(t: TestContext, prepare: (file: string) => void = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "kite-group-"));
  const file = join(dir, "test.sqlite");
  const stores: Store[] = [];
  t.after(() => { for (const store of stores) store.close(); rmSync(dir, { recursive: true, force: true }); });
  const f = {
    now: start, account: "linked", page: [] as Message[], sent: [] as string[][], alerts: [] as string[], sources: [] as JobSource[],
    checking() {}, reading() {}, reply: async (id: string) => "reply-" + id,
    open() {
      const store = new Store(file);
      stores.unshift(store);
      return new Kite({
        store, now: () => f.now, demo: false, agents: [demoAgent()], sources: () => f.sources, mail: createComposio(),
        notify(title) { f.alerts.push(title); }, changed() {}, async open() {}, chat: whatsapp(async args => {
          const option = (name: string) => args[args.indexOf("--" + name) + 1]!;
          if (args.includes("status")) {
            f.checking();
            return { success: true, data: { authenticated: true, linked_jid: f.account } };
          }
          if (args.includes("send")) {
            f.sent.push([option("to"), option("reply-to"), option("message")]);
            return { success: true, data: { sent: true, to: option("to"), id: await f.reply(option("reply-to")) } };
          }
          f.reading();
          const page = args.includes("--sender") ? f.page.filter(m => m.author === option("sender") && m.at > Date.parse(option("after"))) : f.page;
          // wacli keeps the latest and lists them newest first.
          return { success: true, data: { messages: page.slice(-option("limit")).map(m => listed(option("chat"), m)).toReversed() } };
        }),
      });
    },
    get db() { return stores[0]!; },
    get state(): Snapshot { return kite.snapshot(); },
    get waiting(): Conversation[] { return f.state.outreach.conversations; },
    get problems(): string[] { return f.state.activity.filter(row => row.error).map(row => row.title); },
    act: (command: object) => kite.act(command),
    tick: () => kite.tick(),
    get busy(): boolean { return kite.busy; },
    close: (): Promise<void> => kite.close(),
    restart() { kite = f.open(); },
    async poll(page: Message[]) { f.page = page; assert.deepEqual(await kite.act({ type: "pollGroup" }), {}); },
    shown: (id: string): string => f.waiting.find(c => c.id === hashed(id))?.request?.fingerprint ?? "0".repeat(64),
    send: (id: string, shown: string = f.shown(id)) => kite.act({ type: "sendReply", id: hashed(id), fingerprint: shown }),
    end: (id: string) => kite.act({ type: "endConversation", id: hashed(id), fingerprint: f.waiting.find(c => c.id === hashed(id))?.request?.fingerprint }),
    watch: (id: string | null = group) => kite.act({ type: "watchGroup", group: id }),
  };
  let kite = f.open();
  const settings = initialSettings("demo", true);
  settings.agents.scout.autonomy = "manual";
  f.db.configure({ ...settings, notify: true });
  prepare(file);
  f.now = start - 30 * hour;
  assert.deepEqual(await f.watch(), {});
  f.now = start;
  return f;
}
const hashed = (id: string) => fingerprint([group, id]);

// Invented before the filter was written. A missed request costs the user work, a wrong card only a glance.
const requests = [
  "Hey folks, we need a React dev for about 3 weeks, remote is fine. DM me.",
  "Looking for a freelancer who knows Next.js to rebuild our marketing site",
  "Anyone here available to fix a Node.js memory leak this week? Happy to pay",
  "Can anybody recommend a good TypeScript contractor?",
  "Our startup is hiring a full-stack engineer (React, Postgres). Ping me for details",
  "Does anyone do RAG chatbots? A client of mine wants one for their support docs",
  "Need help setting up an AI agent for lead qualification, budget 1.5k",
  "We're searching for a backend person with Node and PostgreSQL experience, 20h/week",
  "Is there someone who could take over a NextJS project? The previous dev left",
  "Any freelance react devs free in January? We have more work than we can handle",
  "Got a client who needs their React app migrated to TypeScript. Who's interested?",
  "We could use an extra pair of hands on our React app, paid per sprint",
  "hi guys any react developer here? need for short project",
  "Seeking technical cofounder or contractor, stack is Node and React",
  "Can anyone fix our React checkout for $500?",
  "Small fee for whoever sets up Postgres backups for us",
  "We haven't found a TypeScript developer yet, still looking", "Got no replies yesterday, so again: who can help with React? Paid",
  "Friend's company wants a chatbot over their PDFs (RAG). Anyone up for it?",
];
const chatter = [
  "Morning everyone! Coffee at 10?", "Need a plumber near the station, somebody good please", "Has anyone tried the new React compiler? Worth it?",
  "I'm a React developer looking for work, open to contracts", "I'm looking for my next role as a senior Node.js engineer",
  "Available for freelance React work from February, DM me", "Hi! I’m available, ten years as a React developer",
  "Hire me! Next.js, Tailwind, any budget", "Anyone hiring? My friend knows React and Node", "I offer React and Node development for every budget",
  "Just shipped our Next.js site, feedback welcome", "Does anyone know why Postgres ignores my index?",
  "Need to upgrade Node.js on the server tonight, expect downtime", "Great talk on RAG yesterday, slides are in the drive",
  "The React position has been filled, thanks everyone", "I need help with this React bug, the state resets on every render",
  "We are not hiring React developers anymore", "We hired a React dev last month, finally", "My old boss was hiring Node developers by the dozen",
  "Paid React internship at our office", "Looking for a React dev for an unpaid side project", "Can someone review my React homework for free?",
  "Need a paid TypeScript developer. Please do not reply here, my site has a form", "Hiring a React dev, no bots please",
  "Looking for feedback on my RAG article", "Is Next.js still the best choice for a blog?", "Can someone share the link to the Next.js meetup?",
  "The React workshop costs $15 at the door",
];

test("nothing reaches the group without the command, and the filter rather shows too much than too little", async t => {
  const f = await watch(t);
  const page = [...requests, ...chatter].map((text, i) => message("m" + i, { text }));
  for (let i = 0; i < 3; i++) {
    await f.poll(page);
    f.now += 60_000;
    await f.tick();
    f.restart();
  }
  const shown = f.waiting.map(c => c.request?.text);
  assert.deepEqual(requests.filter(text => !shown.includes(text)), ["Friend's company wants a chatbot over their PDFs (RAG). Anyone up for it?"]);
  assert.deepEqual(chatter.filter(text => shown.includes(text)), chatter.slice(-2));
  assert.equal(f.alerts.length, shown.length);
  assert.deepEqual([f.sent, f.db.deliveries()], [[], []]);
});

test("the user sees the request with the exact reply, and that text leaves once", async t => {
  const f = await watch(t);
  await f.poll([message("ask"), message("other")]);
  const { request } = f.waiting.find(c => c.id === hashed("ask"))!;
  const card = f.shown("ask");
  assert.deepEqual([request?.text, request?.chat], ["Need a paid TypeScript developer", "Example Builders"]);
  assert.match(request?.reply ?? "", /automated assistant for Alex.*TypeScript/);
  // A double click, a second window and a late click.
  const window = f.open();
  const results = await Promise.all([f.send("ask"), f.send("ask"), window.act({ type: "sendReply", id: hashed("ask"), fingerprint: card })]);
  assert.equal(results.filter(result => !result.error).length, 1);
  assert.match((await f.send("ask", card)).error ?? "", /no longer open/);
  assert.deepEqual(f.sent, [[group, "ask", request?.reply]]);
  assert.deepEqual(f.db.deliveries().map(d => d.status), ["confirmed"]);
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("other")]);
});

test("a click sends only the card that was on screen", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  const old = f.shown("ask");
  // The clock jumps, the card expires, and the same message comes back with another reply.
  f.now += 48 * hour;
  await f.tick();
  f.now = start;
  const settings = f.db.settings()!;
  f.db.configure({ ...settings, profile: { ...settings.profile, name: "Robin" } });
  await f.poll([message("ask")]);
  assert.match((await f.send("ask", old)).error ?? "", /This request changed/);
  assert.deepEqual([f.sent, f.waiting[0]?.status], [[], "open"]);
  assert.deepEqual(await f.send("ask"), {});
  assert.match(f.sent[0]?.[2] ?? "", /for Robin\./);
});

test("Kite reads the group again after the click and drops a request that is gone or changed", async t => {
  const later = (changes: Partial<Message>) => [message("ask"), message("later", { author: "ask", at: start + 1, text: "Filled", ...changes })];
  const again = message("again", { author: "ask", at: start + 2 });
  const cases: [string, Message[], gone?: true][] = [
    ["deleted", [], true],
    ["edited", [message("ask", { text: "Need a paid TypeScript developer in the office" })], true],
    ["long edit", [message("ask", { text: "Need a paid TypeScript developer " + "on site ".repeat(500) })], true],
    ["another sender", [message("ask", { author: "somebody" })], true],
    ["somebody else", later({ author: "reader" })],
    ["written before", later({ at: start - 1000 })],
    ["taken back", later({ row: { Revoked: true, Text: "" } })],
    ["the user’s own message", later({ row: { FromMe: true } })],
    ["reaction", later({ row: { Text: "", ReactionToID: "ask", ReactionEmoji: "x" } })],
    ["request with a picture", [message("ask", { row: { MediaType: "image" } })]],
    ["a very busy group", [message("ask"), ...Array.from({ length: 3000 }, (_, i) => message("n" + i, { at: start + 1, text: "gm" }))]],
  ];
  for (const [name, page, gone] of cases) {
    const f = await watch(t);
    await f.poll([message("ask")]);
    f.now += 5;
    f.page = page;
    const { error } = await f.send("ask");
    if (gone) assert.match(error ?? "", /changed or deleted.*sent nothing/, name);
    else assert.equal(error, undefined, name);
    assert.deepEqual([f.sent.length, f.db.deliveries().length, f.waiting], [gone ? 0 : 1, gone ? 0 : 1, []], name);
    assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /paid/);
    // Kite never wrote to them, so their next request is a new card.
    await f.poll([...page, again]);
    assert.deepEqual(f.waiting.map(c => c.id), gone ? [hashed("again")] : [], name);
  }
  const f = await watch(t);
  await f.poll([message("ask")]);
  f.reading = () => { throw new Error("private detail"); };
  assert.match((await f.send("ask")).error ?? "", /couldn’t read the group, so nothing was sent/);
  assert.deepEqual([f.sent, f.waiting[0]?.status], [[], "open"]);
  f.reading = () => {};
  assert.deepEqual(await f.send("ask"), {});
});

test("a reply leaves only when the user has seen everything the person wrote since the request", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  const seen = () => f.waiting[0]?.request?.later?.map(m => m.text);
  // Kite does not have to understand any of these.
  const texts = ["No more replies please.", "Please stop replying.", "Do\nnot reply.", "Bitte keine Antworten mehr", "لا ترد من فضلك", "Filled, thanks all", "Remote is fine"];
  for (const [i, text] of texts.entries()) {
    const old = f.shown("ask");
    f.page = [...f.page, message("later" + i, { author: "ask", at: start + 1000 * i, text, row: { IsForwarded: i === 1 } })];
    assert.match((await f.send("ask")).error ?? "", /wrote something new, so nothing was sent/, text);
    assert.deepEqual(seen(), texts.slice(0, i + 1));
    assert.match((await f.send("ask", old)).error ?? "", /This request changed/, "Another window still shows the card without it");
  }
  // One is edited, one arrives late, and with this computer’s clock behind one is dated in the future.
  f.page = [message("ask"), ...f.page.slice(1).map(m => m.id === "later6" ? { ...m, text: "On site only" } : m),
    message("late", { author: "ask", at: start + 500, text: "Budget is $800" }), message("ahead", { author: "ask", at: start + hour, text: "Never mind" })];
  assert.match((await f.send("ask")).error ?? "", /wrote something new/);
  f.restart();
  assert.deepEqual(seen(), [texts[0], "Budget is $800", ...texts.slice(1, 6), "On site only", "Never mind"]);
  assert.deepEqual([f.sent, f.db.deliveries(), f.waiting.map(c => c.status), f.alerts.length], [[], [], ["open"], 1]);
  assert.deepEqual(await f.send("ask"), {});
  assert.deepEqual([f.sent.length, f.waiting], [1, []]);
  assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /paid|Never mind/);
});

test("the group watch keeps an open card up to date, so one click is enough", async t => {
  const f = await watch(t);
  const later = (id: string, at: number, text = id) => message(id, { author: "ask", at: start + at, text });
  await f.poll([message("ask")]);
  const old = f.shown("ask");
  await f.poll([later("before", -1), message("ask"), message("reader", { text: "Me!" }), { ...later("voice", 1), row: { Text: "[Audio]", MediaType: "audio" } }]);
  assert.equal(f.shown("ask"), old, "Nothing from them that belongs on the card");
  const page = [message("ask"), later("first", 1), later("second", 2, message("x").text)];
  await f.poll([page[0]!, page[2]!]);
  for (let i = 0; i < 2; i++) await f.poll(page);
  assert.deepEqual([f.waiting.map(c => c.request?.later?.map(m => m.id)), f.alerts.length], [[["first", "second"]], 1]);
  assert.match((await f.send("ask", old)).error ?? "", /This request changed/);
  assert.deepEqual([await f.send("ask"), f.sent.length], [{}, 1]);
  // The user has read the later messages of a card that is not relevant. Only a newer request makes another one.
  f.now += 10;
  const more = (id: string, at: number) => message(id, { author: "other", at: start + at });
  await f.poll([more("one", 0)]);
  const before = f.shown("one");
  await f.poll([more("one", 0), more("two", 5)]);
  // The second job came in just before the click, so the user has not seen it.
  for (const shown of [before, undefined]) {
    assert.match((await f.act({ type: "endConversation", id: hashed("one"), fingerprint: shown })).error ?? "", /wrote something new\. Read it and decide again/);
    assert.deepEqual(f.waiting.map(c => [c.status, c.request?.later?.map(m => m.id)]), [["open", ["two"]]]);
  }
  assert.deepEqual(await f.end("one"), {});
  await f.poll([more("one", 0), more("between", 3), more("two", 5)]);
  assert.deepEqual([f.waiting, f.db.list("conversations").some(c => c.request)], [[], false]);
  await f.poll([more("one", 0), more("two", 5), more("three", 6)]);
  assert.deepEqual([f.waiting.map(c => c.request?.id), f.alerts.length], [["three"], 3]);
});

test("a later message that Kite can’t read completely stops the reply and leaves the decision to the user", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  const rows: Record<string, object | undefined> = {
    "voice note": { Text: "[Audio]", MediaType: "audio" }, sticker: { Text: "", MediaType: "sticker" }, "picture with a caption": { Text: "See this", MediaType: "image" }, "no text": { Text: undefined },
    "long text": { Text: "Some background. ".repeat(250) },
    "wrong type": { Text: 5 }, "unreadable time": { Timestamp: "yesterday" }, "deleted on this account": { DeletedForMe: true },
    "unknown state": { Revoked: undefined }, "unknown sender": { SenderJID: undefined }, "unknown chat": { ChatJID: undefined },
  };
  const pages = Object.entries(rows).map(([name, row]): [string, Message[]] =>
    [name, [message("ask"), message("later", { author: "ask", at: start + 1, text: "Fine", row })]]);
  pages.push(["cut off", [message("ask"), ...Array.from({ length: 999 }, (_, i) => message("n" + i, { author: "ask", at: start + 1, text: "gm" }))]]);
  for (const [name, page] of pages) {
    f.page = page;
    assert.match((await f.send("ask")).error ?? "", /can’t read completely, so nothing was sent\. Check the group/, name);
    assert.deepEqual([f.sent, f.db.deliveries(), f.waiting.map(c => c.status)], [[], [], ["open"]], name);
  }
  f.page = [message("ask")];
  assert.deepEqual(await f.send("ask"), {});
});

test("a reply leaves beside a running scan and neither disturbs the other", async t => {
  const f = await watch(t);
  await f.poll([message("ask"), message("other"), message("no")]);
  const scanning = Promise.withResolvers<AbortSignal>(), listings = Promise.withResolvers<[]>();
  f.sources = [{ id: "sample", name: "Sample", website: "https://jobs.example.org", fetch(signal) { scanning.resolve(signal); return listings.promise; } }];
  const scan = f.act({ type: "scan" });
  const running = await scanning.promise;
  const { busy } = f.state;
  const calling = Promise.withResolvers<void>(), receipt = Promise.withResolvers<string>();
  f.reply = () => { calling.resolve(); return receipt.promise; };
  const card = f.shown("ask");
  const click = f.send("ask");
  await calling.promise;
  assert.deepEqual([f.state.busy, f.waiting.map(c => c.status), f.waiting[2]?.request?.fingerprint], [busy, ["open", "open", "sending"], card]);
  assert.match((await f.send("ask", card)).error ?? "", /already sending/);
  assert.deepEqual(await f.end("no"), {});
  assert.equal(running.aborted, false);
  listings.resolve([]);
  await scan;
  assert.deepEqual([f.state.busy, f.busy], ["", true], "The workspace stays open until the reply is out");
  // Stop and Pause end the tasks. A message that is already leaving can’t be taken back.
  await f.act({ type: "cancel" });
  await f.act({ type: "pause", paused: true });
  receipt.resolve("sent");
  assert.deepEqual(await click, {});
  assert.deepEqual([f.sent.length, f.db.deliveries().map(d => d.status), f.waiting.map(c => c.id), f.busy], [1, ["confirmed"], [hashed("other")], false]);
});

test("a group that can’t be read stays on with its open requests, and the user hears of it once", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  const fail = () => { throw new Error("private detail"); };
  for (const broken of ["reading", "checking"] as const) {
    f[broken] = fail;
    for (let i = 0; i < 2; i++) { await f.tick(); f.restart(); }
    assert.deepEqual([f.state.outreach.group, f.waiting.length], [group, 1]);
    f[broken] = () => {};
    await f.tick();
  }
  assert.deepEqual(f.problems, ["WhatsApp group not read", "WhatsApp group not read"]);
  assert.doesNotMatch(JSON.stringify(f.state.activity), /private detail/);
  // Another account turns the group off, whether it was linked before or during the read.
  let reads = 0;
  f.account = "second";
  f.reading = () => { reads++; f.account = "third"; };
  f.page = [message("wrong")];
  for (const read of [0, 1]) {
    await f.tick();
    await f.tick();
    assert.deepEqual([reads, f.state.outreach.group, f.db.list("conversations").length, f.problems[0]], [read, undefined, 1, "Needs attention"]);
    await f.watch();
  }
});

test("a person gets one reply, also in another group", async t => {
  const f = await watch(t);
  const [first, second] = [group, "666666@g.us"];
  await f.poll([message("ask")]);
  await f.watch(second);
  f.now++;
  const elsewhere = () => message("elsewhere", { author: "ask", at: f.now });
  await f.poll([elsewhere()]);
  const card = f.waiting[0]!;
  assert.deepEqual(await f.act({ type: "sendReply", id: card.id, fingerprint: card.request?.fingerprint }), {});
  f.now++;
  await f.poll([{ ...elsewhere(), id: "more" }]);
  assert.equal(f.waiting.length, 0);
  await f.watch(first);
  f.page = [message("ask")];
  assert.match((await f.send("ask")).error ?? "", /already written to this person/);
  assert.deepEqual(f.sent.map(([to]) => to), [second]);
});

test("quitting keeps the receipt of a reply that is leaving and starts nothing new", async t => {
  const f = await watch(t);
  await f.poll([message("ask"), message("other")]);
  const calling = Promise.withResolvers<void>(), receipt = Promise.withResolvers<string>();
  f.reply = () => { calling.resolve(); return receipt.promise; };
  const click = f.send("ask");
  await calling.promise;
  let closed = false;
  const closing = f.close().then(() => { closed = true; });
  assert.match((await f.send("other")).error ?? "", /closing/);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, false);
  receipt.resolve("late");
  await closing;
  assert.deepEqual(await click, {});
  f.restart();
  assert.deepEqual([f.db.deliveries().map(d => d.status), f.waiting.map(c => c.id)], [["confirmed"], [hashed("other")]]);
  // This one is still being checked, so it does not leave.
  let quitting: Promise<void> | undefined;
  f.reading = () => { quitting = f.close(); };
  assert.ok((await f.send("other")).error);
  await quitting;
  f.restart();
  assert.deepEqual([f.sent.length, f.db.deliveries().length, f.waiting.map(c => c.status)], [1, 1, ["open"]]);
  // The user hears of a receipt that gets lost while Kite closes.
  f.reading = () => {};
  f.reply = async () => { quitting = f.close(); throw new Error("private detail"); };
  assert.match((await f.send("other")).error ?? "", /didn’t confirm this reply/);
  await quitting;
  assert.match(f.state.activity[0]?.detail ?? "", /didn’t confirm this reply/);
});

test("an unknown outcome is shown and never sent again", async t => {
  for (const outcome of ["crash", "lost receipt"]) {
    const f = await watch(t);
    await f.poll([message("ask"), message("other")]);
    const calling = Promise.withResolvers<void>();
    f.reply = () => {
      calling.resolve();
      return outcome === "crash" ? new Promise(() => {}) : Promise.reject(new Error("private detail"));
    };
    const card = f.shown("ask");
    const click = f.send("ask");
    await calling.promise;
    assert.deepEqual(await f.end("other"), {}, "The user can decide on another request meanwhile");
    if (outcome === "crash") f.restart();
    else assert.match((await click).error ?? "", /didn’t confirm this reply.*won’t send it again/);
    assert.deepEqual([f.waiting.map(c => c.status), f.db.deliveries().map(d => d.status)], [["unknown"], ["unknown"]], outcome);
    assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /paid/);
    assert.match((await f.send("ask", card)).error ?? "", /no longer open/);
    assert.deepEqual(await f.end("ask"), {});
    await f.poll([message("ask"), message("again", { author: "ask" })]);
    assert.deepEqual([f.waiting, f.sent.length], [[], 1], outcome);
  }
});

test("a pause, another group or another account stops the reply, before the click and while Kite checks", async t => {
  type Desk = Awaited<ReturnType<typeof watch>>;
  const allow = (f: Desk, change: object) => f.db.allow({ ...f.db.outreach(), ...change });
  const other = "666666@g.us";
  const changes: [string, (f: Desk) => void, cards: number, watched?: string][] = [
    ["paused", f => allow(f, { paused: true }), 1, group],
    ["linked to another account", f => { f.account = "second"; }, 0],
    ["turned off", f => allow(f, { group: undefined }), 0],
    ["another group", f => allow(f, { group: { ...f.db.outreach().group, id: other } }), 0, other],
    ["allowed for another account", f => { f.account = "second"; allow(f, { group: { ...f.db.outreach().group, account: fingerprint("second") } }); }, 0, group],
  ];
  for (const [name, change, cards, watched] of changes) for (const during of ["checking", "reading", undefined] as const) {
    const f = await watch(t);
    await f.poll([message("ask")]);
    if (during) f[during] = () => change(f);
    else change(f);
    assert.match((await f.send("ask")).error ?? "", name.startsWith("linked") ? /Another WhatsApp account is linked/ : /./, name);
    assert.deepEqual([f.sent, f.db.deliveries(), f.waiting.length, f.state.outreach.group], [[], [], cards, watched], name + " " + during);
  }
});

test("switching application emails off never asks WhatsApp and never allows another account", async t => {
  const f = await watch(t);
  const { group: allowed } = f.db.outreach();
  const email = { binding: "fixture", since: start, resumeId: crypto.randomUUID() };
  f.db.allow({ ...f.db.outreach(), email });
  f.account = "second";
  f.checking = () => { throw new Error("offline"); };
  f.reading = () => { assert.fail("Another account's group was read"); };
  assert.deepEqual(await f.act({ type: "emailApplications", resumeId: null }), {});
  assert.deepEqual([f.db.outreach().email, f.db.outreach().group], [undefined, allowed]);

  // The group's own switch leaves the emails alone, also when WhatsApp gives no answer.
  f.db.allow({ ...f.db.outreach(), email });
  assert.match((await f.watch("666666@g.us")).error ?? "", /Check that wacli is installed/);
  assert.deepEqual([f.db.outreach().email, f.db.outreach().group], [email, allowed]);
  assert.deepEqual(await f.watch(null), {});
  assert.deepEqual([f.db.outreach().email, f.db.outreach().group], [email, undefined]);

  f.db.allow({ ...f.db.outreach(), group: allowed });
  f.checking = () => {};
  await f.act({ type: "pollGroup" });
  assert.equal(f.state.outreach.group, undefined);
});

test("the last decision about the group holds, also while WhatsApp is still being asked", async t => {
  const f = await watch(t);
  const other = "666666@g.us";
  // Stopped with a group on, and with none on yet.
  for (const before of [group, null]) {
    await f.watch(before);
    f.checking = () => { f.checking = () => {}; void f.watch(null); };
    assert.match((await f.watch(other)).error ?? "", /^You changed this while Kite was asking WhatsApp, so your latest choice counts\.$/);
    assert.equal(f.state.outreach.group, undefined);
    assert.equal(f.state.activity[0]?.title, "Needs attention");
  }
  assert.deepEqual(await f.watch(other), {});
  assert.equal(f.state.outreach.group, other);
});

test("a request survives turning the group off and on, and a check that ends afterwards finds nothing", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  await f.watch(null);
  assert.equal(f.waiting.length, 0);
  await f.watch();
  await f.poll([message("before", { at: start - 1 })]);
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("ask")]);
  // The page arrives after the user paused or turned the group off.
  f.now++;
  for (const stop of [() => f.act({ type: "pause", paused: true }), () => f.watch(null)]) {
    f.page = [message("late", { at: f.now })];
    f.db.allow({ ...f.db.outreach(), group: { ...f.db.outreach().group!, since: start } });
    const check = f.act({ type: "pollGroup" });
    await stop();
    await check;
    await f.act({ type: "pause", paused: false });
  }
  assert.deepEqual([f.db.list("conversations").length, f.alerts.length], [1, 1]);
});

test("five replies leave in 24 hours, counted from the moment each one is claimed", async t => {
  const f = await watch(t);
  const ids = ["a", "b", "c", "d", "e", "f"];
  await f.poll(ids.map(id => message(id)));
  f.checking = () => { f.now += hour; };
  for (const id of ids.slice(0, 5)) assert.deepEqual(await f.send(id), {});
  assert.deepEqual(f.db.deliveries().map(d => d.at), [10, 8, 6, 4, 2].map(n => start + n * hour));
  assert.match((await f.send("f")).error ?? "", /5 sends/);
  assert.equal(f.waiting.length, 1);
  await f.poll([message("g", { at: f.now }), message("h", { at: f.now })]);
  f.now = start + 24 * hour;
  assert.deepEqual(await f.send("g"), {});
  f.checking = () => {};
  assert.match((await f.send("h")).error ?? "", /5 sends/);
  assert.equal(f.sent.length, 6);
});

test("the text goes when the user decides and after a day at the latest", async t => {
  const f = await watch(t);
  const page = [message("old", { at: start - 24 * hour }), message("ask"), message("no"), message("yes")];
  await f.poll(page);
  assert.equal(f.waiting.length, 3);
  assert.deepEqual([await f.end("no"), await f.send("yes")], [{}, {}]);
  await f.poll(page);
  assert.equal(JSON.stringify(f.db.list("conversations")).match(/paid/g)?.length, 1);
  f.now = start + 24 * hour - 1;
  await f.tick();
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("ask")]);
  f.now = start - 1;
  assert.match((await f.send("ask")).error ?? "", /no longer open/, "It is dated in the future now");
  f.now = start + 24 * hour;
  assert.match((await f.send("ask")).error ?? "", /no longer open/);
  // Closed for a while: the old card is gone before the window shows anything.
  f.restart();
  assert.equal(f.waiting.length, 0);
  await f.poll([...page, message("yes-again", { author: "yes", at: f.now })]);
  assert.deepEqual([f.waiting, f.sent.length, f.alerts.length], [[], 1, 3]);
  assert.doesNotMatch(JSON.stringify(f.db.list("conversations")), /paid|"yes"|Example Builders/);
  const early = message("early", { at: f.now + 1 });
  await f.poll([early]);
  assert.equal(f.waiting.length, 0);
  f.now++;
  await f.poll([early, message("answer", { author: "yes", quoted: "reply-yes" })]);
  assert.deepEqual(f.waiting.map(c => c.status), ["open", "handoff"]);
});

test("one person’s repeated or renumbered messages make one request", async t => {
  const f = await watch(t);
  const renamed = message("ask", { author: "new-sender-id" });
  await f.poll([message("ask"), message("ask"), renamed, message("repeat", { author: "ask", at: start - hour })]);
  await f.poll([renamed, message("ask")]);
  assert.deepEqual([f.waiting.length, f.alerts.length], [1, 1]);
  // Once it is not relevant, a different request from the same person may be. A second click changes nothing.
  assert.deepEqual([await f.end("ask"), await f.end("ask")], [{}, {}]);
  f.now++;
  await f.poll([message("ask"), message("next", { author: "ask", at: f.now })]);
  assert.deepEqual(f.waiting.map(c => c.id), [hashed("next")]);
});

test("after the reply only messages that quote it reach the user, each of them once", async t => {
  const f = await watch(t);
  await f.poll([message("ask")]);
  await f.send("ask");
  f.now += 5;
  const later = (id: string, changes: Partial<Message> = {}) => message(id, { author: "ask", text: "Stop!", at: start + 2, ...changes });
  const chatter = [message("ask"), later("chat"), later("ask-again", { text: message("x").text }), later("quote-other", { quoted: "someone" })];
  await f.poll(chatter);
  assert.deepEqual([f.waiting, f.alerts.length], [[], 1]);
  const page = [...chatter, later("answer", { quoted: "reply-ask" })];
  for (let i = 0; i < 2; i++) {
    await f.poll(page);
    f.restart();
    assert.deepEqual([f.waiting.map(c => c.status), f.alerts.length], [["handoff"], 2]);
  }
  await f.end("ask");
  await f.poll(page);
  assert.deepEqual([f.waiting, f.alerts.length], [[], 2]);
  // It was written earlier but arrives late, from somebody else.
  await f.poll([...page, later("late", { author: "reader", at: start + 1, quoted: "reply-ask" })]);
  assert.deepEqual([f.waiting.length, f.alerts.length, f.sent.length], [1, 3, 1]);
  // Kite can’t read these, but somebody may be waiting. Without the quote they are chatter, whoever sends them.
  const unreadable: Record<string, Partial<Message>> = {
    voice: { row: { Text: "[Audio]", MediaType: "audio" } }, picture: { row: { Text: "", MediaType: "image" } }, "no-text": { row: { Text: undefined } },
    long: { text: message("x").text + ", a private detail".repeat(200) },
  };
  let alerts = f.alerts.length;
  for (const [id, changes] of Object.entries(unreadable)) {
    await f.end("ask");
    const answers = [later(id, { ...changes, quoted: "reply-ask" })];
    for (let i = 0; i < 2; i++) await f.poll([...answers, message("other-" + id, changes), message("quoting-" + id, { ...changes, quoted: "someone" })]);
    assert.deepEqual([f.waiting.map(c => c.status), f.alerts.length], [["handoff"], ++alerts], id);
    assert.equal(f.state.activity[0]?.detail, "TypeScript · Someone answered Kite’s reply with something Kite can’t read. Open WhatsApp.", id);
  }
  await f.end("ask");
  await f.poll([{ ReactionToID: "reply-ask", Text: "" }, { Revoked: true, Text: "" }, { FromMe: true, Text: "[Audio]", MediaType: "audio" }]
    .map((row, i) => later("none-" + i, { quoted: "reply-ask", row })));
  assert.deepEqual([f.waiting, f.alerts.length, f.sent.length], [[], alerts, 1]);
  assert.doesNotMatch(JSON.stringify([f.db.list("conversations"), f.state.activity]), /private detail/);
});

test("people from earlier versions stay respected", async t => {
  const states = ["scope", "timing", "handoff", "finished", "stopped", "unknown"];
  const f = await watch(t, file => {
    const old = new DatabaseSync(file);
    const add = old.prepare("INSERT INTO conversations VALUES(?,?)");
    for (const status of states) add.run(hashed("old-" + status), JSON.stringify({ id: hashed("old-" + status), group,
      author: fingerprint([group, status]), skill: "TypeScript", at: 10, status, lastReply: "first-" + status }));
    old.prepare("INSERT INTO group_stops VALUES(?)").run(fingerprint([group, fingerprint("linked"), "opted-out"]));
    // A crash in between left a claim without a conversation.
    old.prepare("INSERT INTO deliveries VALUES(?,?,?,?,NULL)").run("outreach-group-" + hashed("claimed"), "WhatsApp", 10, "unknown");
    old.close();
  });
  assert.deepEqual(f.waiting.map(c => c.status), ["unknown", "handoff"]);
  const page = [...states, "opted-out", "newcomer"].map(author => message("new-" + author, { author })).concat(message("claimed", { author: "claimer" }));
  await f.poll(page);
  assert.deepEqual(f.waiting.map(c => c.status), ["open", "unknown", "handoff"]);
  for (const id of ["claimed", ...states.map(status => "old-" + status)]) assert.match((await f.send(id)).error ?? "", /no longer open/);
  await f.poll([message("answer", { author: "timing", quoted: "first-timing" })]);
  assert.deepEqual(f.waiting.map(c => c.status), ["open", "unknown", "handoff", "handoff"]);
  assert.deepEqual([f.sent, f.alerts.length], [[], 2]);
  // Another account sees the same people.
  f.account = "second";
  await f.watch(null);
  await f.watch();
  f.db.allow({ ...f.db.outreach(), group: { ...f.db.outreach().group!, since: 0 } });
  await f.poll(page);
  assert.deepEqual(f.waiting.filter(c => c.request).map(c => c.id), [hashed("new-newcomer")]);
  // Another group has the same people too. Kite never wrote to the newcomer.
  await f.watch("666666@g.us");
  f.now++;
  await f.poll([...states, "newcomer"].map(author => message("there-" + author, { author, at: f.now })));
  assert.deepEqual(f.waiting.map(c => c.request?.id), ["there-newcomer"]);
});

test("group adapter reads people’s own messages of one group and hands the exact reply to the companion", async () => {
  const at = "2026-03-10T12:00:00.000Z";
  const m = { ChatJID: group, MsgID: "abc", SenderJID: "user@lid", Timestamp: at, ChatName: "Example Builders",
    FromMe: false, Text: "Need a paid engineer", Revoked: false, DeletedForMe: false, IsForwarded: false, Edited: false, ReactionToID: "" };
  const calls: string[][] = [];
  const adapter = whatsapp(async args => {
    calls.push(args);
    if (args.includes("list")) return { success: true, data: { messages: [m, { ...m, MsgID: "edit", Edited: true, quoted_msg_id: "first" },
      { ...m, ChatJID: "other" }, { ...m, FromMe: true }, { ...m, Revoked: true }, { ...m, DeletedForMe: true }, { ...m, IsForwarded: true },
      { ...m, Text: "x".repeat(3001) }] } };
    return { success: true, data: { sent: true, to: args.includes("bad") ? "other" : group, id: "confirmed" } };
  });
  const row = { id: "abc", author: "user@lid", at: Date.parse(at), text: "Need a paid engineer", quoted: undefined, chat: "Example Builders" };
  assert.deepEqual(await adapter.read(group, signal), [{ ...row, text: "" }, { ...row, text: "" }, { ...row, id: "edit", quoted: "first" }, row]);
  await assert.rejects(adapter.read(group, signal, { id: "abc", author: "user@lid", at: Date.parse(at) + 1000 }), /can’t read completely/);
  const text = "Hi, I’m Kite.\n\"Quotes\" & --flags";
  assert.equal(await adapter.reply(group, "abc", text), "confirmed");
  const list = ["--read-only", "messages", "list", "--chat", group, "--limit"];
  assert.deepEqual(calls, [[...list, "100"], [...list, "1000", "--sender", "user@lid", "--after", at],
    ["send", "text", "--to", group, "--reply-to", "abc", "--message", text, "--no-preview"]]);
  await assert.rejects(adapter.account(signal), /Check that wacli is installed/);
  await assert.rejects(adapter.reply(group, "bad", "Thanks"));
});

test("LinkedIn checks the member, sends plain text and requires a publication receipt", async t => {
  assert.equal(linkedIn("wrong account", "test"), undefined);
  const publisher = linkedIn("member", "fixture")!;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).author, "urn:li:person:member");
    return new Response(null, { status: 201, headers: ++calls === 1 ? { "x-restli-id": "post" } : {} });
  });
  assert.equal(await publisher.publish("Hello", signal), "post");
  await assert.rejects(publisher.publish("Hello", signal));
});

test("social feeds rotate and reject boosts, private messages and candidate advertisements", async () => {
  const [first, second] = exploration([], []);
  const scan = startScan(1);
  scan.sources = [first!, second!].map(id => ({ id, name: id, count: 0, failed: false }));
  assert.ok(exploration([scan], []).every(id => id !== first && id !== second));
  const p = { id: "123", url: "https://mastodon.social/@example/123", content: "We are hiring a TypeScript engineer",
    created_at: new Date().toISOString(), visibility: "public", in_reply_to_id: null, reblog: null, account: { acct: "example" } };
  const results = await social("hiring").read(async () => [p, { ...p, reblog: {} }, { ...p, visibility: "private" },
    { ...p, content: "Looking for work #hiring" }]);
  assert.equal(results.length, 1);
  await assert.rejects(social("hiring").read(async () => ({ error: "offline" })));
});

test("unknown outcomes consume the rolling outreach limit and cannot be replayed", () => {
  const db = new Store(":memory:");
  try {
    assert.ok(db.claimOutreach("group-a", "test", 1, 1));
    db.recordDelivery("outreach-group-a", "unknown");
    assert.equal(db.claimOutreach("email-b", "test", 100, 1), false);
    assert.equal(db.claimOutreach("group-a", "test", 86_400_002, 1), false);
    assert.ok(db.claimOutreach("email-b", "test", 86_400_002, 1));
  } finally { db.close(); }
});
