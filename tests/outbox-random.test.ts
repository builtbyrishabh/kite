import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Kite } from "../src/core/kite.ts";
import { initialSettings, type Settings, type Snapshot } from "../src/core/model.ts";
import { optOutLine } from "../src/core/outgoing-text.ts";
import { outgoingFingerprint, type Outgoing } from "../src/core/outbox.ts";
import type { JobSource, Listing } from "../src/core/ports.ts";
import { fingerprint } from "../src/core/review.ts";
import { demoAgent } from "../src/integrations/agents/demo.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { Store } from "../src/storage/store.ts";
import { samplePDF } from "./pdf.ts";

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
const address = "42 Kite Lane, Example City, IN 000000";
const recipient = "user@example.test";
const accounts = [undefined, "one@example.test", "one@example.test", "two@example.test"];

// Fifteen days with one mailbox connection. Anything can happen while Kite waits for Gmail: another account appears behind the
// connection, the user does something, a request fails or Kite is killed. In quiet times nothing does, and no answer may be missed.
async function world(t: TestContext, seed: number) {
  let state = seed * 2654435761 >>> 0;
  const random = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 2 ** 32; };
  const pick = <T>(list: T[]) => list[Math.floor(random() * list.length)];

  const store = new Store(":memory:");
  const settings: Settings = { ...initialSettings("demo", true), dailyDrafts: 5 };
  const proof = settings.profile.evidence[0]!;
  let now = Date.UTC(2026, 0, 5), count = 0, stormy = true, nested = false, disturbed = now, connection = "first";
  let lost = 0; // When Kite last didn’t hear whether an email arrived
  let real = accounts[1]; // Whose mailbox it is
  let app: Kite, screen: Snapshot, killed = Promise.withResolvers<void>();
  const threads = new Map<string, { home?: string; from: string; answers: { id: string; at: number }[] }>();
  const approved = new Map<string, { sender?: string | null; to: string; messages: Outgoing["messages"] }>();
  const left = new Map<string, number>(); // What reached Gmail, and when

  const listings = new Map<string, Listing>();
  const source: JobSource = { id: "hn-hiring", name: "Hiring", website: "https://jobs.example.org",
    async fetch() { return [...listings.values()]; }, async verify(id) { return listings.get(id)!; } };
  const mail = createComposio({ apiKey: "key", userId: "user", connectedAccountId: "account", digestRecipient: recipient });
  function start() {
    app = new Kite({ store, now: () => now, demo: false, agents: [demoAgent()], sources: () => [source], mail, mailboxId: connection, recipient,
      async renderLetter() { return samplePDF(); }, changed() {}, notify() {}, async open() {} });
    screen = app.snapshot();
  }
  const maybe = (chance: number) => {
    if (!stormy || random() >= chance) return false;
    disturbed = now;
    return true;
  };
  const key = ({ id, kind, thread, answering, to, sent }: Outgoing) => kind === "reply" ? [thread, answering].join() : sent.length ? [id, sent.length].join() : to;
  const allow = () => app.act({ type: "emailApplications", resumeId: store.applicationResume()?.id });

  // Each command, on a screen that can be older than the outbox
  async function user() {
    if (random() < .9) screen = app.snapshot();
    const { outbox, mail: { account }, paused } = screen;
    // Mostly a conversation that has begun, since much more can go wrong there.
    const open = outbox.filter(row => row.state === "waiting" || row.state === "approved"), begun = open.filter(row => row.sent.length);
    const item = pick(begun.length ? begun : open);
    const dice = random();
    if (dice < (paused ? .3 : .04)) { disturbed = now; await app.act({ type: "pause", paused: !paused }); }
    else if (dice < .15) await app.checkProviders();
    else if (dice < .155) {
      disturbed = now;
      connection = connection === "first" ? "second" : "first";
      app.changeMail(mail, recipient, connection);
      await allow();
    } else if (dice < .5 || !item) {
      const chosen = outbox.filter(row => row.canApprove && random() < .8);
      const { error } = await app.act({ type: "approve", sender: account ?? undefined, items: chosen.map(({ id, fingerprint }) => ({ id, fingerprint })) });
      if (!error) for (const { id, to, messages } of chosen) approved.set(id, { sender: account, to, messages });
    } else {
      const { id, version, messages, kind, state } = item;
      const command = dice < .54 ? { type: "stopOutgoing", id } : dice < .7 && state === "approved" ? { type: "undo", id } : dice < .58 ? { type: "reviewOutgoing", id, version }
        : { type: "editOutgoing", id, version, messages: messages.filter((_, i) => !i || random() < .4).map((message, i) =>
          random() < (i < item.sent.length ? .9 : .5) ? message : { ...message, body: text(kind), after: i && message.after + 5 }) };
      const { error } = await app.act(command);
      if (error || command.type === "reviewOutgoing") return;
      approved.delete(id);
      const edited = store.get("outbox", id)!;
      if (edited.version !== version) await app.act({ type: "reviewOutgoing", id, version: edited.version });
    }
  }
  const text = (kind: Outgoing["kind"]) => `Hello,\nthis is letter ${++count}. ${proof}` + (kind === "pitch" ? `\n${address}\n${optOutLine}` : "");

  async function gmail(request: Request): Promise<Response> {
    const tool = request.url.split("/").at(-1)!;
    const fail = (status: number) => new Response(null, { status });
    const answer = (data: unknown) => Response.json({ successful: true, data });
    if (tool === "GMAIL_SEND_EMAIL" || tool === "GMAIL_REPLY_TO_THREAD") {
      // Nothing comes between the claim and this request.
      const { arguments: { recipient_email: to, subject, body, thread_id, message_body, attachment } } = await request.json();
      if (maybe(.1)) return fail(429);
      const id = (++count).toString(16);
      const item = store.list("outbox").find(row => row.pending)!;
      const permit = approved.get(item.id);
      const next = permit?.messages[item.sent.length];
      assert.equal(real, permit?.sender, "sent from another account than approved");
      assert.deepEqual([to, thread_id ?? subject, message_body ?? body], [permit?.to, item.thread ?? next?.subject, next?.body], "sent another text than approved");
      assert.equal(attachment?.length, item.kind === "application" ? 2 : undefined);
      assert.ok(!left.has(key(item)), "sent twice");
      assert.ok(now >= lost + hour, "sent within an hour after an unconfirmed one");
      if (item.sent.length) assert.ok(now >= item.sent.at(-1)!.at + next!.after * day, "a follow-up left too early");
      left.set(key(item), now);
      assert.ok([...left.values()].filter(at => at > now - day).length <= 5, "more than five in 24 hours");
      if (!thread_id) threads.set(id, { home: real, from: to, answers: [] });
      await meanwhile();
      if (maybe(.03)) { lost = now; await kill(); }
      if (maybe(.07)) { lost = now; throw new Error("socket hang up"); }
      return answer({ id, threadId: thread_id ?? id });
    }
    const reading = tool === "GMAIL_FETCH_MESSAGE_BY_THREAD_ID" && app.snapshot().mail;
    const thread = reading && threads.get((await request.json()).arguments.thread_id);
    if (thread) assert.equal(reading.account, thread.home, "read a conversation without knowing that it is in this mailbox");
    await meanwhile();
    if (maybe(.01)) await kill();
    if (request.method === "PUT") return fail(maybe(.05) ? 500 : 200);
    if (tool === "request") return maybe(.05) ? fail(429) : Response.json({ key: "file" + ++count, new_presigned_url: "https://files.s3.amazonaws.com/pdf" });
    if (tool === "GMAIL_GET_PROFILE") return real && !maybe(.05) ? answer({ emailAddress: real }) : fail(500);
    if (tool === "GMAIL_FETCH_EMAILS") return answer({ messages: [] });
    if (!thread || thread.home !== real || maybe(.05)) return fail(404);
    return answer({ messages: [{ labelIds: ["SENT"] }, ...thread.answers.map(({ id, at }) => ({ messageId: id, labelIds: ["INBOX"], sender: thread.from,
      subject: "Re: Hello", messageText: "Can you tell me more?", messageTimestamp: new Date(at).toISOString() }))] });
  }
  // Kite ends in the middle of its work and starts again. First everything else comes to rest, so that no step of the old one follows.
  async function kill() {
    await setImmediate();
    start();
    nested = false;
    killed.resolve();
  }
  async function meanwhile() {
    if (maybe(.1)) real = pick(accounts);
    if (nested || !maybe(.1)) return;
    nested = true;
    await user();
    nested = false;
  }
  // Kite handles every failed request, so a broken rule has to get past it. A killed Kite hears nothing more.
  let broken: unknown;
  t.mock.method(globalThis, "fetch", (request: Request) => {
    const asking = app;
    return gmail(request).catch(error => {
      if (error instanceof assert.AssertionError) broken ??= error;
      throw error;
    }).finally(() => asking === app ? undefined : new Promise(() => {}));
  });
  t.after(() => store.close());
  async function alive(work: () => Promise<unknown>) {
    killed = Promise.withResolvers();
    await Promise.race([work(), killed.promise]);
  }

  store.configure(settings);
  start();
  await app!.act({ type: "applicationResume", file: { name: "sample.pdf", bytes: samplePDF() } });
  await allow();

  function contact() {
    const id = `company${++count}.test`;
    const item: Outgoing = { id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "pitch", to: "hi@" + id, label: id, source: "https://" + id,
      owner: { type: "prospect", id }, attachments: false, proof, sent: [], state: "waiting", createdAt: now,
      messages: [0, 1, 2].slice(0, 2 + random() * 2).map(after => ({ subject: "Hello", body: text("pitch"), after })) };
    store.put("outbox", { ...item, review: { verdict: "pass", summary: "OK", findings: [], reviewer: "Demo", fingerprint: outgoingFingerprint(item, fingerprint([connection, recipient])) } });
    store.put("prospects", { id, company: id, website: item.source, source: { id: "demo", name: "Launches" }, reasons: [], score: 1, firstSeen: now, lastSeen: now,
      signal: { kind: "launch", text: "Launched", url: item.source, at: "" }, stage: "ready", outgoing: item.id });
  }
  function publish() {
    const id = "studio" + ++count, at = new Date(now).toISOString();
    listings.set(id, { company: id, title: "Full-stack AI Engineer", workMode: "remote", location: "India", externalId: id, url: "https://jobs.example.org/" + id,
      description: "Build an AI assistant with Next.js, TypeScript and React for research teams.", skills: ["Next.js", "TypeScript", "React"],
      kind: "full-time", invitation: `jobs@${id}.test`, publishedAt: at, updatedAt: at });
  }

  const begin = now, load = random() / 4;
  for (let step = 0; now < begin + 15 * day; step++) {
    if (step % 20 === 0) {
      stormy = step % 40 === 0;
      real = pick(accounts);
      disturbed = now;
    }
    now += Math.ceil(random() * (random() < .5 ? 20 : 480)) * minute;
    if (now < begin + 8 * day && random() < load) (random() < .55 ? contact : publish)();
    const thread = pick([...threads.values()]);
    if (thread && random() < .06) thread.answers.push({ id: "answer" + ++count, at: now });
    if (maybe(.1)) real = pick(accounts);
    if (stormy || random() < .3) await alive(user);
    // A closed opening or a failed request ends a check. Kite looks again a minute later.
    for (let i = 0; i < 4; i++) { await alive(() => app.tick()); now += minute; }

    if (broken) throw broken;
    const { paused } = store.outreach();
    for (const item of store.list("outbox")) {
      if (item.state === "waiting") approved.delete(item.id);
      if (item.unconfirmedAt !== undefined) assert.ok(left.has(key(item)), "called unconfirmed, although nothing left");
      const from = threads.get(item.thread ?? ""), latest = from?.answers.at(-1), last = item.sent.at(-1);
      if (!last || !latest || item.kind === "reply" || paused || from!.home !== real ||
          item.mailbox !== fingerprint([connection, recipient])) continue;
      const interval = item.unreadableSince === undefined ? Math.max(hour, ((item.checkedAt ?? now) - last.at) / 12) : hour;
      if (now - Math.max(disturbed, latest.at) >= interval + 20 * minute) assert.ok(item.inbound?.endsWith(latest.id), "missed an answer");
    }
  }
}

for (let seed = 1; seed <= 12; seed++) {
  test(`fifteen random days of mail keep every promise, world ${seed}`, t => world(t, seed));
}
