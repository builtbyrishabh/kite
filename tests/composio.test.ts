import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposio } from "../src/integrations/composio/index.ts";
import { samplePDF } from "./pdf.ts";
import type { Mail } from "../src/core/ports.ts";

const options = {
  apiKey: "test-key",
  userId: "user-123",
  connectedAccountId: "ca_test",
  digestRecipient: "owner@example.com",
};
const digest = { to: options.digestRecipient, subject: "Two matches", body: "Engineer\nDesigner" };
const application = { to: "team@example.org", subject: "Hello", body: "Hi team,\nMy work…" };
const { signal } = new AbortController();
const packet: Mail = { ...application, attachments: [
  { name: "Applicant-Resume.pdf", bytes: samplePDF() },
  { name: "Applicant-Cover-Letter.pdf", bytes: samplePDF() },
] };

test("the emulator sends, drafts and reads a deterministic reply without network access", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("Offline"); });
  const adapter = createComposio();
  assert.equal(adapter.mode, "emulator");
  const sent = await adapter.sendDigest(digest, signal);
  const draft = await adapter.createDraft(application, signal);
  assert.match(sent.id, /^demo-message-/);
  assert.match(draft.id, /^demo-draft-/);
  assert.match(draft.threadId ?? "", /^demo-thread-/);
  const { threadId } = await adapter.sendOutreach!(application, signal);
  assert.ok(threadId);
  const state = await adapter.readThread!(threadId, signal);
  assert.equal(state.status, "reply");
  assert.ok(state.latest?.text);
  assert.deepEqual(await adapter.readThread!(threadId, signal), state);
  assert.equal((await adapter.reply!(threadId, application, signal)).threadId, threadId);
  assert.equal(network.mock.callCount(), 0);
});

test("Composio receives an addressed Gmail draft and a separate owner-only digest", async t => {
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request);
    const data = requests.length === 1
      ? { id: "r-987", message: { id: "abc1", threadId: "t1" } }
      : JSON.stringify({ response_data: { id: "abc2", threadId: "t2", labelIds: ["SENT"] } });
    return Response.json({ data, successful: true, error: null, log_id: "log_test" });
  });

  const adapter = createComposio(options);
  assert.equal(adapter.mode, "live");
  assert.deepEqual(await adapter.createDraft(application, signal), { id: "r-987", threadId: "t1" });
  assert.deepEqual(await adapter.sendDigest(digest, signal), { id: "abc2", threadId: "t2" });
  assert.equal(requests.length, 2);

  for (const [index, request] of requests.entries()) {
    const [slug, mail] = index === 0
      ? ["GMAIL_CREATE_EMAIL_DRAFT", application] as const
      : ["GMAIL_SEND_EMAIL", digest] as const;
    assert.equal(request.url, "https://backend.composio.dev/api/v3/tools/execute/" + slug);
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.headers.get("x-api-key"), options.apiKey);
    assert.equal(request.headers.get("content-type"), "application/json");
    assert.deepEqual(await request.json(), {
      version: "20261208_00",
      user_id: options.userId,
      connected_account_id: options.connectedAccountId,
      arguments: {
        user_id: "me",
        recipient_email: mail.to,
        subject: mail.subject,
        body: mail.body,
        is_html: false,
        include_signature: false,
      },
    });
  }
});

test("invalid settings, header injection, unauthorized recipients and cancellation fail before dispatch", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("Offline"); });
  for (const patch of [{ apiKey: "" }, { userId: " " }, { connectedAccountId: "instant_account" }, { digestRecipient: "me" }]) {
    assert.throws(() => createComposio({ ...options, ...patch }), /invalid Composio settings/);
  }

  const adapter = createComposio(options);
  await assert.rejects(adapter.sendDigest(application, signal), /configured recipient/);
  await assert.rejects(adapter.createDraft({ ...application, subject: "Hi\r\nBcc: other@example.com" }, signal), /subject/);
  await assert.rejects(adapter.createDraft({ ...application, to: "a@example.com,b@example.com" }, signal), /address/);
  await assert.rejects(adapter.sendDigest(digest, AbortSignal.abort()), /Cancelled/);
  await assert.rejects(adapter.reply!("abc", application, AbortSignal.abort()), /Cancelled/);
  await assert.rejects(adapter.reply!("demo-thread-1", application, signal));
  await assert.rejects(adapter.reply!("abc", packet, signal));
  await assert.rejects(adapter.readThread!("abc", AbortSignal.abort()));
  assert.equal(network.mock.callCount(), 0);
});

test("unconfirmed actions never claim success, leak provider errors, or retry", async t => {
  const failures = [
    () => Response.json({ successful: true, data: { id: "abc" } }, { status: 429 }),
    () => Response.json({ successful: false, data: { id: "abc" }, error: options.apiKey }),
    () => Response.json({ successful: true, data: { id: "abc" }, error: application.to }),
    () => Response.json({ successful: true, data: { message: { id: "abc" } } }),
    () => new Response("not JSON"),
    () => { throw new Error(options.apiKey); },
  ];
  const adapter = createComposio(options);
  for (const failure of failures) {
    const network = t.mock.method(globalThis, "fetch", async () => failure());
    const unconfirmed = { message: "Mail action unconfirmed. Check Gmail before trying again." };
    await assert.rejects(adapter.createDraft(application, signal), unconfirmed);
    await assert.rejects(adapter.reply!("abc", application, signal), unconfirmed);
    await assert.rejects(adapter.sendOutreach!(application, signal), unconfirmed);
    await assert.rejects(adapter.readThread!("abc", signal), { message: "Thread unavailable." });
    assert.equal(network.mock.callCount(), 4);
    network.mock.restore();
  }
});

test("outreach uses a separate send operation and can check the resulting thread", async t => {
  const adapter = createComposio(options);
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    if (request.method === "PUT") {
      assert.equal(request.headers.has("x-api-key"), false);
      assert.equal(request.redirect, "error");
      assert.deepEqual(Buffer.from(await request.arrayBuffer()), samplePDF());
      return new Response(null, { status: 200 });
    }
    if (request.url.endsWith("/files/upload/request")) {
      const file = await request.json();
      assert.equal(file.tool_slug, "GMAIL_SEND_EMAIL");
      assert.equal(file.mimetype, "application/pdf");
      return Response.json({ key: "uploads/" + file.filename, new_presigned_url: "https://files.s3.us-east-1.amazonaws.com/pdf" });
    }
    const args = (await request.json()).arguments;
    if (request.url.endsWith("GMAIL_SEND_EMAIL")) {
      assert.equal(args.recipient_email, application.to);
      assert.deepEqual(args.attachment, packet.attachments?.map(f => ({
        name: f.name, mimetype: "application/pdf", s3key: "uploads/" + f.name,
      })));
      return Response.json({ successful: true, data: { id: "01", threadId: "abc" } });
    }
    assert.ok(request.url.endsWith("GMAIL_FETCH_MESSAGE_BY_THREAD_ID"));
    return Response.json({ successful: true, data: { messages: [{ labelIds: args.thread_id === "abc" ? ["INBOX"] : ["SENT"] }] } });
  });
  assert.equal((await adapter.sendOutreach!(packet, signal)).threadId, "abc");
  assert.equal((await adapter.readThread!("abc", signal)).status, "reply");
  assert.equal((await adapter.readThread!("def", signal)).status, "none");
  await assert.rejects(adapter.readThread!("invalid", signal));
});

test("a screening request supersedes an automatic receipt in either thread order", async t => {
  const adapter = createComposio(options);
  const receipt = { labelIds: ["INBOX"], subject: "Thanks for applying to Example",
    snippet: "Your application was submitted successfully. We will contact you if selected for an interview." };
  const next = { labelIds: ["INBOX"], sender: "no-reply@example.test", subject: "One step left" };
  let messages: unknown[] = [receipt, { ...next, labelIds: ["SENT"] }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages } }));
  const status = async () => (await adapter.readThread!("abc", signal)).status;
  assert.equal(await status(), "acknowledged");
  messages = [receipt, next];
  assert.equal(await status(), "screening");
  messages.reverse();
  assert.equal(await status(), "screening");
  messages.push({ labelIds: ["INBOX"], subject: "Can we schedule a call?" });
  assert.equal(await status(), "reply");
  messages = [{ labelIds: ["INBOX"], snippet: "We decided not to move forward with your application." }];
  assert.equal(await status(), "declined");
  messages = [{ labelIds: ["INBOX"], payload: { headers: [
    { name: "From", value: "Postmaster <postmaster@example.test>" }, { name: "Subject", value: "Undeliverable" },
  ] } }];
  assert.equal(await status(), "bounced");
});

test("separate Gmail failures must name an exact recipient and postdate the attempt", async t => {
  const adapter = createComposio(options);
  const since = Date.parse("2026-04-01T10:00:00Z");
  const bounce = { sender: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    subject: "Delivery Status Notification (Failure)", messageTimestamp: new Date(since + 1000).toISOString(),
    snippet: "Address not found Your message wasn't delivered to JOBS@example.test because the address couldn't be found." };
  let messages: unknown[] = [bounce];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.ok(request.url.endsWith("GMAIL_FETCH_EMAILS"));
    const args = (await request.json()).arguments;
    assert.equal(args.include_payload, false);
    assert.match(args.query, /from:mailer-daemon@googlemail\.com .*after:\d+ \{"jobs@example\.test"\}/);
    return Response.json({ successful: true, data: { response_data: { messages } } });
  });
  const check = () => adapter.deliveryFailures!([{ to: "jobs@example.test", since }], signal);
  assert.deepEqual(await check(), new Set(["jobs@example.test"]));
  messages = [{ ...bounce, internalDate: String(since - 1) }, { ...bounce, sender: "manager@example.test" },
    { ...bounce, sender: "mailer-daemon@googlemail.com.invalid" }, { ...bounce, snippet: bounce.snippet.replace("JOBS", "myjobs") },
    { ...bounce, subject: "Delivery Status Notification (Delay)", snippet: "Your message was not delivered to jobs@example.test" }];
  assert.equal((await check()).size, 0);
});

test("a failed second upload or unsafe storage address never creates a partial Gmail draft", async t => {
  const adapter = createComposio(options);
  let uploads = 0;
  let requests = 0;
  const network = t.mock.method(globalThis, "fetch", async (request: Request) => {
    if (request.method === "PUT") {
      uploads++;
      assert.equal(request.headers.has("x-api-key"), false);
      return new Response(null, { status: uploads === 2 ? 403 : 200 });
    }
    if (!request.url.endsWith("/files/upload/request")) assert.fail("Unexpected Gmail request");
    requests++;
    const file = await request.json();
    assert.equal(file.tool_slug, "GMAIL_CREATE_EMAIL_DRAFT");
    return Response.json({ key: "test", new_presigned_url: requests > 2
      ? "https://example.test/fake.s3.amazonaws.com" : "https://bucket.s3.amazonaws.com/object" });
  });
  await assert.rejects(adapter.createDraft(packet, signal), /No request was sent/);
  assert.equal(uploads, 2);
  await assert.rejects(adapter.createDraft(packet, signal), /No request was sent/);
  assert.equal(uploads, 2);
  await assert.rejects(adapter.sendDigest({ ...packet, to: digest.to }, signal), /cannot include files/);
  assert.equal(network.mock.callCount(), 5);
});

test("plain outreach and replies use one addressed write each and confirm the correct thread", async t => {
  const requests: Request[] = [];
  const thread = "19bf77729bcb3a44";
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request);
    return Response.json({ successful: true, error: null, data: JSON.stringify({
      response_data: { id: "abc", threadId: requests.length > 2 ? "def" : thread, labelIds: ["SENT"] },
    }) });
  });
  const adapter = createComposio(options);
  await adapter.sendOutreach!(application, signal);
  assert.deepEqual(await adapter.reply!(thread, application, signal), { id: "abc", threadId: thread });
  assert.equal(requests.length, 2);
  for (const [index, request] of requests.entries()) {
    assert.equal(request.method, "POST");
    assert.equal(request.redirect, "error");
    assert.equal(request.url, "https://backend.composio.dev/api/v3/tools/execute/" +
      (index ? "GMAIL_REPLY_TO_THREAD" : "GMAIL_SEND_EMAIL"));
    assert.deepEqual(await request.json(), {
      version: "20261208_00", user_id: options.userId, connected_account_id: options.connectedAccountId,
      arguments: { user_id: "me", recipient_email: application.to, is_html: false, include_signature: false,
        ...(index ? { thread_id: thread, message_body: application.body } : { subject: application.subject, body: application.body }) },
    });
  }
  await assert.rejects(adapter.reply!(thread, application, signal), /unconfirmed/);
  assert.equal(requests.length, 3);
});

test("thread reads select the newest human message across pages and remove quoted history", async t => {
  const adapter = createComposio(options);
  const inbound = { labelIds: ["INBOX"], messageId: "a1", messageTimestamp: "2026-04-01T10:00:00Z" };
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push((await request.json()).arguments);
    const data = requests.length === 1 ? { nextPageToken: "more", messages: [
      { ...inbound, snippet: "Earlier" },
      { ...inbound, internalDate: "1900000000000", labelIds: ["SENT"], snippet: "Reply no" },
      { ...inbound, internalDate: "1900000000000", subject: "Automatic reply: Interview", snippet: "Away" },
    ] } : { messages: [
      { ...inbound, messageId: "a2", internalDate: "1800000000000",
        snippet: "Can we talk?\r\nOn Tue, Alex <alex@example.test> wrote:\r\n> Reply no to unsubscribe" },
      { ...inbound, snippet: "Earlier still" },
    ] };
    return Response.json({ successful: true, data });
  });
  assert.deepEqual(await adapter.readThread!("abc", signal), {
    status: "reply", latest: { id: "a2", at: 1800000000000, text: "Can we talk?" },
  });
  assert.deepEqual(requests, [{ thread_id: "abc", user_id: "me" }, { thread_id: "abc", user_id: "me", page_token: "more" }]);
});

test("opt-outs outrank declines and replies, but never bounces or our quoted footer", async t => {
  const adapter = createComposio(options);
  const message = { labelIds: ["INBOX"], id: "ab", messageTimestamp: "2026-04-01T10:00:00Z" };
  const messages = [{ ...message, snippet: "Please reply no if unsure." }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages } }));
  const read = () => adapter.readThread!("abc", signal);
  assert.equal((await read()).status, "reply");
  messages.push({ ...message, messageTimestamp: "unknown", snippet: "Newer?" });
  assert.deepEqual(await read(), { status: "reply" });
  messages.pop();
  for (const snippet of ["unsubscribe", "remove me", "Please stop emailing me.", "Do not contact me again", "NO!", "No, thanks."]) {
    messages[0]!.snippet = snippet + "\n> Reply no";
    assert.equal((await read()).status, "optout");
  }
  messages.push({ ...message, snippet: "We decided not to proceed." }, { ...message, snippet: "Yes" });
  assert.equal((await read()).status, "optout");
  const bounce = { ...message, sender: "postmaster@example.test", snippet: "Undeliverable" };
  messages.push(bounce);
  assert.equal((await read()).status, "bounced");
  messages.splice(0, messages.length, { ...message, snippet: "x".repeat(9000) + " remove me" });
  assert.deepEqual(await read(), { status: "optout",
    latest: { id: "ab", at: Date.parse(message.messageTimestamp), text: "x".repeat(8000) } });
});

test("missing labels, malformed headers and repeated page tokens fail without exposing mail", async t => {
  const adapter = createComposio(options);
  const privateText = "Private message";
  const responses = [
    { messages: [{ snippet: privateText }] },
    { messages: [{ payload: { headers: [{ name: "Subject", value: [privateText] }] } }] },
    { messages: [], nextPageToken: "same" },
  ];
  let page = responses[0];
  const network = t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: page }));
  for (page of responses) {
    await assert.rejects(adapter.readThread!("abc", signal), { message: "Thread unavailable." });
  }
  assert.equal(network.mock.callCount(), 4);
});
