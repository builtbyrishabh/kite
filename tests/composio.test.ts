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

test("the default adapter exercises both mail operations without network access", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("Offline"); });
  const adapter = createComposio();
  assert.equal(adapter.mode, "emulator");
  const sent = await adapter.sendDigest(digest, signal);
  const draft = await adapter.createDraft(application, signal);
  assert.match(sent.id, /^demo-message-/);
  assert.match(draft.id, /^demo-draft-/);
  assert.match(draft.threadId ?? "", /^demo-thread-/);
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
    await assert.rejects(adapter.createDraft(application, signal), {
      message: "Mail action unconfirmed. Check Gmail before trying again.",
    });
    assert.equal(network.mock.callCount(), 1);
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
  await assert.rejects(adapter.sendOutreach!(application, signal), /Missing résumé/);
  assert.equal((await adapter.sendOutreach!(packet, signal)).threadId, "abc");
  assert.equal(await adapter.threadStatus!("abc", signal), "reply");
  assert.equal(await adapter.threadStatus!("def", signal), "none");
  await assert.rejects(adapter.threadStatus!("invalid", signal));
});

test("a screening request supersedes an automatic receipt in either thread order", async t => {
  const adapter = createComposio(options);
  const receipt = { labelIds: ["INBOX"], subject: "Thanks for applying to Example",
    snippet: "Your application was submitted successfully. We will contact you if selected for an interview." };
  const next = { labelIds: ["INBOX"], sender: "no-reply@example.test", subject: "One step left" };
  let messages: unknown[] = [receipt, { ...next, labelIds: ["SENT"] }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages } }));
  const status = () => adapter.threadStatus!("abc", signal);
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
