import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposio } from "../src/integrations/composio/index.ts";
import { samplePDF } from "./pdf.ts";
import { MailNotSent, type Mail } from "../src/core/ports.ts";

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
  const before = Date.now();
  const { threadId } = await adapter.sendOutreach!(application, signal);
  assert.ok(threadId);
  const state = await adapter.readThread!(threadId, signal);
  assert.equal(state.status, "reply");
  assert.equal(state.latest?.from, "team@example.test");
  assert.ok(state.latest.text);
  assert.ok(state.latest.at > before);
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

test("the connected account names its own address, and a bad answer names nobody", async t => {
  const requests: Request[] = [];
  let answer = () => Response.json({ successful: true, error: null, data: { response_data: { emailAddress: "owner@example.org", historyId: "1" } } });
  t.mock.method(globalThis, "fetch", async (request: Request) => { requests.push(request); return answer(); });
  assert.equal(await createComposio().account(signal), "alex@example.test");
  assert.equal(requests.length, 0);

  const adapter = createComposio(options);
  assert.equal(await adapter.account(signal), "owner@example.org");
  assert.equal(requests[0]?.url, "https://backend.composio.dev/api/v3/tools/execute/GMAIL_GET_PROFILE");
  assert.deepEqual(await requests[0].json(), {
    version: "20261208_00", user_id: options.userId, connected_account_id: options.connectedAccountId, arguments: { user_id: "me" },
  });
  for (const bad of [
    () => Response.json({ successful: false, error: options.apiKey, data: { emailAddress: "owner@example.org" } }),
    () => Response.json({ successful: true, error: null, data: { emailAddress: "Owner" } }),
    () => Response.json({}, { status: 401 }),
  ]) {
    answer = bad;
    await assert.rejects(adapter.account(signal), { message: "Account unavailable." });
  }
  assert.equal(requests.length, 4);
  await assert.rejects(adapter.account(AbortSignal.abort()));
  assert.equal(requests.length, 4);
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
  const partial = structuredClone(packet);
  partial.attachments!.pop();
  await assert.rejects(adapter.sendOutreach!(partial, signal));
  await assert.rejects(adapter.createDraft(partial, signal));
  await assert.rejects(adapter.reply!("abc", packet, signal));
  await assert.rejects(adapter.readThread!("abc", AbortSignal.abort()));
  assert.equal(network.mock.callCount(), 0);
});

test("unconfirmed actions never claim success, leak provider errors, or retry", async t => {
  const failures = [
    () => Response.json({ successful: true, data: { id: "abc" } }, { status: 503 }),
    () => Response.json({ successful: false, error: "429", data: {} }),
    () => Response.json({ successful: false, data: { id: "abc" }, error: options.apiKey }),
    () => Response.json({ successful: true, data: { id: "abc" }, error: application.to }),
    () => Response.json({ successful: true, data: { message: { id: "abc" } } }),
    () => new Response("not JSON", { headers: { "content-type": "application/json" } }),
    () => new Response('{"successful":true,"data":{"id":"abc","threadId":"abc","messages":[]}}', { headers: { "content-type": "text/plain" } }),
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
    return Response.json({ successful: true, data: { messages: [{ messageText: "Hello", labelIds: args.thread_id === "abc" ? ["INBOX"] : ["SENT"] }] } });
  });
  assert.equal((await adapter.sendOutreach!(packet, signal)).threadId, "abc");
  assert.equal((await adapter.readThread!("abc", signal)).status, "reply");
  assert.equal((await adapter.readThread!("def", signal)).status, "none");
  await assert.rejects(adapter.readThread!("invalid", signal));
});

test("a screening request supersedes an automatic receipt in either thread order", async t => {
  const adapter = createComposio(options);
  const receipt = { sender: "no-reply@example.test", labelIds: ["INBOX"], subject: "Thanks for applying to Example",
    messageText: "Your application was submitted successfully. We will contact you if selected for an interview." };
  const next = { labelIds: ["INBOX"], messageText: "Take the test", sender: "no-reply@example.test", subject: "One step left" };
  let messages: unknown[] = [receipt, { ...next, labelIds: ["SENT"] }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages } }));
  const status = async () => (await adapter.readThread!("abc", signal)).status;
  assert.equal(await status(), "acknowledged");
  messages = [receipt, next];
  assert.equal(await status(), "screening");
  messages.reverse();
  assert.equal(await status(), "screening");
  messages.push({ labelIds: ["INBOX"], messageText: "Hello", subject: "Can we schedule a call?" });
  assert.equal(await status(), "reply");
  messages = [{ labelIds: ["INBOX"], messageText: "We decided not to move forward with your application." }];
  assert.equal(await status(), "declined");
  messages = [{ labelIds: ["INBOX"], messageText: "Failed", payload: { headers: [
    { name: "From", value: "Postmaster <postmaster@example.test>" }, { name: "Subject", value: "Undeliverable" },
  ] } }];
  assert.equal(await status(), "bounced");
});

test("separate Gmail failures must name an exact recipient and postdate the attempt", async t => {
  const adapter = createComposio(options);
  const since = Date.parse("2026-04-01T10:00:00Z");
  const bounce = { sender: "Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    subject: "Delivery Status Notification (Failure)", messageTimestamp: new Date(since + 1000).toISOString(),
    messageText: "Address not found Your message wasn't delivered to JOBS@example.test because the address couldn't be found." };
  let messages: unknown[] = [bounce];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.ok(request.url.endsWith("GMAIL_FETCH_EMAILS"));
    const args = (await request.json()).arguments;
    assert.equal(args.include_payload, true);
    assert.match(args.query, /from:mailer-daemon@googlemail\.com .*after:\d+ \{"jobs@example\.test"\}/);
    return Response.json({ successful: true, data: { response_data: { messages } } });
  });
  const check = () => adapter.deliveryFailures!([{ to: "jobs@example.test", since }], signal);
  assert.deepEqual(await check(), new Set(["jobs@example.test"]));
  messages = [{ ...bounce, labelIds: ["SPAM"] }, { ...bounce, messageTimestamp: new Date(since - 1).toISOString() }, { ...bounce, sender: "manager@example.test" },
    { ...bounce, sender: "mailer-daemon@googlemail.com.invalid" }, { ...bounce, messageText: bounce.messageText.replace("JOBS", "myjobs") },
    { ...bounce, subject: "Delivery Status Notification (Delay)", messageText: "Your message was not delivered to jobs@example.test" }];
  assert.equal((await check()).size, 0);
  messages = [{ ...bounce, messageText: null }];
  await assert.rejects(check(), /unavailable/);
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
  const inbound = { sender: "team@example.test", labelIds: ["INBOX"], messageId: "a1", messageTimestamp: "2026-04-01T10:00:00Z" };
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push((await request.json()).arguments);
    const data = requests.length === 1 ? { nextPageToken: "more", messages: [
      { ...inbound, messageText: "Earlier" },
      { ...inbound, messageTimestamp: new Date(1900000000000).toISOString(), labelIds: ["SENT"], messageText: "Reply no" },
      { ...inbound, messageTimestamp: new Date(1900000000000).toISOString(), subject: "Automatic reply: Interview", messageText: "Away" },
    ] } : { messages: [
      { ...inbound, sender: '"sam@example.test" <SAM@Example.test>', messageId: "a2", messageTimestamp: new Date(1800000000000).toISOString(),
        messageText: "Can we talk?\r\nOn Tue, 1 Apr 2026, Alex <alex@example.test> wrote:\r\n> Reply no to unsubscribe" },
      { ...inbound, messageText: "Earlier still" },
    ] };
    return Response.json({ successful: true, data });
  });
  assert.deepEqual(await adapter.readThread!("abc", signal), {
    status: "reply", latest: { from: "sam@example.test", id: "a2", at: 1800000000000, text: "Can we talk?" },
  });
  assert.deepEqual(requests, [{ thread_id: "abc", user_id: "me" }, { thread_id: "abc", user_id: "me", page_token: "more" }]);
});

test("opt-outs outrank everything else, but not our quoted footer", async t => {
  const adapter = createComposio(options);
  const message = { sender: "sam@example.test", labelIds: ["INBOX"], messageId: "ab", messageTimestamp: "2026-04-01T10:00:00Z" };
  const messages = [{ ...message, messageText: "Please reply no if unsure." }];
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages } }));
  const read = () => adapter.readThread!("abc", signal);
  assert.equal((await read()).status, "reply");
  messages.push({ ...message, messageTimestamp: "unknown", messageText: "Newer?" });
  assert.deepEqual(await read(), { status: "reply" });
  messages.pop();
  for (const messageText of ["unsubscribe", "remove me", "Please stop emailing me.", "Do not contact me again", "STOP!"]) {
    messages[0]!.messageText = messageText + "\n> Reply no";
    assert.equal((await read()).status, "optout");
  }
  messages.push({ ...message, messageText: "We decided not to proceed." }, { ...message, messageText: "Yes" });
  assert.equal((await read()).status, "optout");
  const bounce = { ...message, sender: "postmaster@example.test", subject: "Undeliverable", messageText: "Failed" };
  messages.push(bounce);
  assert.equal((await read()).status, "optout");
  messages.shift();
  assert.equal((await read()).status, "bounced");
  messages.splice(0, messages.length, { ...message, messageText: "x".repeat(9000) + ". Please remove me" });
  assert.deepEqual(await read(), { status: "optout", optouts: ["sam@example.test"],
    latest: { from: "sam@example.test", id: "ab", at: Date.parse(message.messageTimestamp), text: "x".repeat(8000) } });
});

test("missing labels, malformed headers and repeated page tokens fail without exposing mail", async t => {
  const adapter = createComposio(options);
  const privateText = "Private message";
  const responses = [
    { messages: [{ messageText: privateText }] },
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

const incoming = { messageId: "ab", messageTimestamp: "2026-04-01T10:00:00Z", labelIds: ["INBOX"],
  sender: "dana@example.test", subject: "Re: Project", payload: {}, preview: {} };

test("no reply target is offered when the latest sender is missing or ambiguous", async t => {
  let sender = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [
    { ...incoming, messageText: "Earlier" },
    { ...incoming, sender, messageId: "bc", messageTimestamp: "2026-05-01T00:00:00Z", messageText: "Hello" },
  ] } }));
  for (sender of ["", "Dana", "Dana <bad>", '"a@example.test" <b@example.test>', "a@example.test, B <b@example.test>", "noreply@example.test, b@example.test", "A <a@example.test>, B <b@example.test>"]) {
    assert.deepEqual(await createComposio(options).readThread!("abc", signal), { status: "reply" });
  }
});

test("no message is the latest when people sent several at the same newest time", async t => {
  const first = { ...incoming, messageText: "Can we talk?" };
  const second = { ...incoming, messageId: "bc", messageText: "We have already hired someone." };
  const later = "2026-05-01T00:00:00Z";
  let pages: unknown[][] = [];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    const page = Number((await request.json()).arguments.page_token ?? 0);
    return Response.json({ successful: true, data: { messages: pages[page], nextPageToken: pages[page + 1] && String(page + 1) } });
  });
  const read = () => createComposio(options).readThread("abc", signal);
  for (pages of [[[first, second]], [[second, first]], [[first], [second]], [[first, second], [first]],
    [[{ ...first, messageTimestamp: "2026-03-01T10:00:00Z" }, first], [second]]]) assert.deepEqual(await read(), { status: "reply" });
  pages = [[first], [{ ...second, messageText: "Please remove me from your list." }]];
  assert.deepEqual(await read(), { status: "optout", optouts: [incoming.sender] });
  // One message can come twice, and only people's messages count.
  for (pages of [[[first], [first]], [[first, { ...second, labelIds: ["SENT"] }]], [[first, { ...second, subject: "Automatic reply: Project" }]]]) {
    assert.equal((await read()).latest?.id, first.messageId);
  }
  pages = [[first, second], [{ ...first, messageId: "cd", messageTimestamp: later }]];
  assert.equal((await read()).latest?.id, "cd");
});

test("spam and machine mail can stop follow-ups without replacing a person's reply target", async t => {
  const person = { ...incoming, messageText: "When are you free?" };
  const newer = { ...incoming, messageId: "bc", messageTimestamp: "2026-05-01T00:00:00Z", messageText: "No details" };
  let messages: typeof person[] = [];
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages } }));
  const read = () => createComposio(options).readThread!("abc", signal);
  const cases: [string, Partial<typeof person>][] = [
    ["unclear", { labelIds: ["SPAM"] }], ["unclear", { sender: "postmaster@example.test" }],
    ["reply", { sender: "no-reply@example.test" }], ["reply", { sender: "Desk <NoReply@example.test>" }], ["reply", { sender: "donotreply@example.test" }],
  ];
  for (const [status, fields] of cases) {
    messages = [{ ...newer, ...fields }];
    assert.deepEqual(await read(), { status });
    messages.push({ ...person, subject: "Automatic reply: Project" });
    assert.deepEqual(await read(), { status }, "An acknowledgment doesn't hide it.");
    messages[1] = person;
    const { status: answered, latest } = await read();
    assert.deepEqual([answered, latest?.id], ["reply", person.messageId]);
  }
});

test("missing inbound text is unavailable even with a preview", async t => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [incoming] } }));
  await assert.rejects(createComposio(options).readThread!("abc", signal), /unavailable/);
});

test("automatic evidence, explicit stops and spam determine thread status", async t => {
  const cases: [string, string, Partial<typeof incoming>?, string?][] = [
    ["reply", "I was out of office last week, sorry. Yes, send the sketch."],
    ["optout", "Out of office today, typing on my phone. Take me off this list"],
    ["reply", "Not interested", {}, "auto-generated"],
    ["reply", "Can we talk?\n> We received your application."],
    ["reply", "We received your application. When can you start?", { subject: "Thanks for applying" }],
    ["reply", "Dana commented: yes", { sender: "no-reply@example.test" }],
    ["acknowledged", "Recorded", { sender: "no-reply@example.test", subject: "Application received" }],
    ["acknowledged", "Away", {}, "auto-replied"],
    ["acknowledged", "Please complete the assessment.", {}, "auto-replied"],
    ["acknowledged", "Back after the holidays.", { subject: "Automatic reply: Interview" }],
    ["acknowledged", "Recorded", { sender: "donotreply@example.test", subject: "Application received" }],
    ["unclear", "Stop", { labelIds: ["SPAM"] }],
    ["optout", "Stop", { labelIds: ["TRASH"] }],
    ["unclear", "Action: failed", { labelIds: ["SPAM"], sender: "postmaster@example.test" }],
    ["reply", "Undeliverable", { subject: "Delivery failed" }],
    ["bounced", "Failed", { sender: "MicrosoftExchange123@example.test", subject: "Non remis : Offer" }],
    ["acknowledged", "Retrying", { sender: "postmaster@example.test", subject: "Delivery delayed" }],
    ["none", "Unsubscribe", { labelIds: ["DRAFT"] }],
    ["reply", "Hi Sam,\nNo, thanks.\n--\nDana"],
    ["optout", "Hi Sam,\nStop, please."],
    ["optout", "", { subject: "Unsubscribe" }],
    ["reply", "", { subject: "Re: Unsubscribe" }],
    ["acknowledged", "Action: delayed", { sender: "postmaster@example.test", subject: "Avis" }],
    ["optout", "Please remove me from your list.", {}, "auto-replied"],
    ["reply", "Thanks.\nPlease remove us from your list."],
    ["reply", "No Problem!"], ["reply", "No Worries"], ["reply", "No, Tuesday"],
    ["reply", "No\nBut please send it to Dana."], ["reply", "Interested\nNo"],
    ["reply", "No\n> Is it useful?\nYes!"], ["reply", "Remove me from the CC, Dana can help."],
    ["reply", "Yes\nUnsubscribe"], ["reply", "Yes\n> Reply “no” and I won't write again."],
    ["reply", "Yes", { subject: "Re: Unsubscribe" }], ["reply", "Yes", { subject: "AW: No" }],
    ["reply", "Yes", { subject: "Fwd: Stop" }], ["reply", "Yes", { subject: "Auto-reply setup" }],
  ];
  let message: typeof incoming & { messageText: string };
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [message] } }));
  const read = () => createComposio(options).readThread!("abc", signal);
  for (const [status, messageText, fields, auto] of cases) {
    message = { ...incoming, ...fields, messageText,
      payload: { headers: auto ? [{ name: "Auto-Submitted", value: auto }] : [] } };
    assert.equal((await read()).status, status, messageText);
  }
});

test("new replies, signatures, automatic notices and delivery reports", async t => {
  const system = "mailer-daemon@example.test";
  const human = "Rin <rin@example.test>";
  const cases: [string, string, string?, string?, string?][] = [
    ["reply", "", "Re: No"],
    ["reply", "", "Re: Please remove me"],
    ["reply", "Available now", "Re: Automatic reply"],
    ["reply", "Looking into it", "Ticket received - Shipping"],
    ["reply", "No thanks.\nKind regards,\nRin"],
    ["bounced", "Action: failed\r\nStatus: 4.4.7", "Final report", system],
    ["reply", "NO!"],
    ["reply", "No\nWe can meet tomorrow."],
    ["reply", "No.\nTry Sam"],
    ["reply", "No, Wednesday is better."],
    ["reply", "> Should I wait?\nNo"],
    ["unclear", "I can help.", "Re: Next steps", "postmaster@example.test"],
    ["unclear", "No technical details.", "Report", system, "auto-replied"],
    ["reply", "Status: 5.1.1", "Re: Help", human],
    ["bounced", "Action: failed", "Report", system],
    ["bounced", "Status: 5.2.0", "Report", "MAILER-DAEMON"],
    ["bounced", "Mailbox missing", "Delivery failed", system],
    ["bounced", "Unknown", "Undeliverable: Delayed shipment", system],
    ["acknowledged", "Retrying", "Warning: delivery has not completed", system],
    ["acknowledged", "Delivery incomplete", "Notice", system],
    ["acknowledged", "Status: 4.3.0", "Report", system],
    ["acknowledged", "Action: delivered", "Report", system],
    ["acknowledged", "Done", "Delivery receipt: Hello", system],
    ["acknowledged", "Opened", "Read receipt: Project", system],
    ["acknowledged", "Action: relayed", "Report", system],
  ];
  let message: unknown;
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [message] } }));
  const mail = createComposio(options);
  for (const [expected, messageText, subject = "Re: Project", sender = human, auto] of cases) {
    message = { ...incoming, messageText, subject, sender,
      payload: { headers: auto ? [{ name: "Auto-Submitted", value: auto }] : [] } };
    assert.equal((await mail.readThread!("abc", signal)).status, expected, subject + " / " + messageText);
  }
});

test("marked history is removed while unmarked and inline answers survive", async t => {
  let messageText = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [{ ...incoming, messageText }] } }));
  for (messageText of [
    "Yes\nFrom: Sam\nSent: Thursday\nTo: Dana\nSubject: Pitch\n\nOld",
    "Yes\n-------- Original message --------\nFrom: Sam\nDate: Thursday\nTo: Dana\nSubject: Pitch\nOld",
    "Yes\n    On Thursday, 24 Dec 2026, Sam <sam@example.test> wrote:\n\nOld",
    "Yes\n________________________________\nVon: Sam\nGesendet: Dienstag\nAn: Dana\nCc: Rin\nBetreff: Pitch\n\nOld",
    "<div>Yes</div><blockquote type='cite'>No</blockquote>",
    "<div>Yes</div><div class='gmail_quote'>Old</div>",
    "<blockquote type='cite'>Old</blockquote><p>Yes</p>",
  ]) assert.equal((await createComposio(options).readThread!("abc", signal)).latest?.text, "Yes", messageText);
  for (messageText of ["From: Sam\nYes, send it", "No.\nFrom: Oslo\nDate: 3 May\nTo: Paris\nCan you quote?"]) {
    assert.equal((await createComposio(options).readThread!("abc", signal)).latest?.text, messageText);
  }
});

test("only marked history disappears, including localized attribution lines", async t => {
  let messageText = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [{ ...incoming, messageText }] } }));
  for (const header of ["On Apr 1, 2026 Sam wrote:", "Am 1. April schrieb Sam:", "Le 1 avril Sam a écrit :",
    "El 1 abr Sam escribió:", "-----Original Message-----\nFrom: Sam\nSent: April 1\nTo: Dana\nSubject: Project"]) {
    messageText = "As Sam wrote: the budget is 5k\n" + header + "\n> Unsubscribe\n> No\nLet's talk";
    const state = await createComposio(options).readThread!("abc", signal);
    assert.equal(state.latest?.text, "As Sam wrote: the budget is 5k\nLet's talk", header);
    assert.equal(state.status, "reply");
  }
});

const footer = "This is a sales email. Reply “no” and I won't write again.";

test("only a clear request in the first line is an opt-out, and Writer gets every other answer to read", async t => {
  let messageText = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [{ ...incoming, messageText }] } }));
  for (messageText of [
    "Please do not contact me anymore.\n\nMarta Quill\nOperations Lead\nNorth Harbour Ltd\n+1 555 0142",
    "Unsubscribe\n\nBest regards,\nJonas Field\nHead of Operations\nLantern Works Ltd\n12 Mill Lane, Example City",
    "Hi Alex, please take me off your list. Thanks",
    "Could you please remove us from your mailing list?\n\nKind regards,\nIda Sommer | Office Manager\nPaper Boat Studio",
    "Stop sending me emails.\n\nSent from my iPhone",
    "This is spam!! Do not write to us any more!!\nDIRECTOR\nEXAMPLE FREIGHT",
    "<div dir=ltr>Unsubscribe</div><br><div class=gmail_quote><div>On 2 May Sam wrote:</div><blockquote>Hello</blockquote></div>",
    "Opt out, thanks.\nRin", "Not interested. Can you unsubscribe us?", "Hello!\n\nPlease don’t email us again.\nOn Tuesday, May 5, 2026, Sam wrote:\nHi", "Please stop!",
    "Stop\n\nOn 2 May Sam <sam@example.test> wrote:\n> Hello", "Hi Sam,\nStop.\n\nFrom: Sam\nSent: Monday\nTo: Dana\nSubject: Hello\n\nHello",
    "<div dir=ltr>Stop</div><br><div class=gmail_quote><div>On 2 May Sam wrote:</div><blockquote>Hello</blockquote></div>",
    "<div>Please do not contact me anymore.</div><div>Marta Quill<br>Operations Lead<br>North Harbour<br>+1 555 0142</div><blockquote>Hello</blockquote>",
  ]) assert.equal((await createComposio(options).readThread("abc", signal)).status, "optout", messageText);
  for (messageText of [
    "Please don't stop here, tell me more!",
    "We don't want to unsubscribe from your updates, please send the next one.",
    "Do not contact me by phone, email is best.",
    "Sounds good, what would it cost?\n\n" + footer,
    "Yes, let's talk on Monday.\n\nDana\nYou receive this email because you signed up for our newsletter.\nUnsubscribe | Manage preferences\n" +
      "If you no longer wish to receive these emails, please unsubscribe.",
    "Can you build an unsubscribe page? Ours never removes people from the list.",
    "Please remove me from the CC and write to Dana instead.",
    "Please don't email me the file, share a link instead.",
    "No, Tuesday doesn't work. How about Thursday?",
    "Stop by our office on Monday if you are in town.",
    "Please don't contact us before January, we are moving offices. After that, gladly.",
    "We want customers to be able to opt out of text messages. Is that something you do?",
    "Our last agency would not stop emailing us, so one weekly update is enough.",
    "Don't write to us at hello@example.test, Dana is the right person: dana@example.test",
    "Never email passwords, please use our portal. Otherwise we are in.",
    // Above an answer there can be a quoted message, with or without a mark.
    "From: Joe <joe@example.test>\nSent: Monday\nTo: Kit\nSubject: Footer copy\nUnsubscribe.\n\nCould we use that wording in the footer?",
    "On 2 May Kit <kit@example.test> wrote:\nUnsubscribe.\n\nI like this link. Can we talk?", "> Unsubscribe.\nI like this link.",
    "<blockquote>Unsubscribe.</blockquote><p>I like this link.</p>", "<p>Hi,</p><div class=gmail_quote>Unsubscribe.</div><p>I like this link.</p>",
    "<blockquote>Unsubscribe.<p>I like this link.", "<p><b>From:</b> Joe<br><b>Sent:</b> Monday<br><b>To:</b> Kit<br><b>Subject:</b> Footer</p><p>Unsubscribe.</p><p>Nice!</p>",
    // Whatever starts below the first line can be one too.
    "Yes!\nOn Tuesday, May 5, 2026, Pat wrote:\nDo not contact us again.", "Yes!\nAm Dienstag schrieb Pat:\nDo not contact us again.",
    "Sounds good.\n\nFrom: Pat\nSent: Tuesday\nDo not contact us again.", "Fine\nSent from my iPhone\nDo not contact us again.",
    "Yes\n\n---------- Forwarded message ---------\nFrom: Rin <rin@example.test>\nDate: Tuesday\nSubject: Pitch\nTo: Dana\n\nRemove me.",
    "Do not contact us again\n until January.", "Do not contact us again\nBefore January.", "Stop.\nI got approval! Can you start today?",
    "Thank you for applying. Please do not contact us. We will contact you.", "Please don't email me. Call me.",
    "Please remove this address from your list. Use dana@example.test instead.", "Remove me from your list, the old one. Tell me more!",
    "“Stop emailing me.” is what our customers write. Can you help?", "Unsubscribe us? Never!", "Unsubscribe, preferences and the footer need a redesign.",
    "Stop emailing me, call me.", "Please take my name off the list of speakers.", "Unsubscribe rates are our problem.",
    "Interesting.\n> " + footer + "\n> Remove me from your list\nHow much is it?",
    // Writer can hold back here.
    "Merci de ne plus jamais m’écrire.", "Ikke kontakt meg igjen.", "One more email and I will report you.", "Leave me alone.",
    "Not interested. Please don't email us again, and delete my address from your records.", "No", "Please stop.\n\nKind regards,\nRuth Hale", "Stop\n\n> Hello\n\nRuth Hale",
    "Stop\n> Hello\nby our office", "<p>Stop</p><blockquote>Hello</blockquote><p>by our office</p>", "On 2 May Kit <kit@example.test> wrote:\nStop",
    "> Go on or stop?\nStop", "<blockquote>Stop</blockquote>", "<blockquote>Go on or stop?</blockquote><p>Stop</p>",
  ]) {
    const { status, latest } = await createComposio(options).readThread("abc", signal);
    assert.deepEqual([status, latest?.id], ["reply", "ab"], messageText);
  }
});

test("the emulator rejects extra fields on serialized reads and replies", async t => {
  const adapter = createComposio();
  const thread = (await adapter.sendOutreach!(application, signal)).threadId!;
  const parse = Request.prototype.json;
  t.mock.method(Request.prototype, "json", async function(this: Request) {
    const body = await parse.call(this);
    body.arguments.extra = true;
    return body;
  });
  await assert.rejects(adapter.readThread!(thread, signal), /unavailable/);
  await assert.rejects(adapter.reply!(thread, application, signal), /unconfirmed/);
});

test("read and write deadlines remain active while the response body stalls", async t => {
  const adapter = createComposio(options);
  const deadlines: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    deadlines.push(ms);
    return deadline.signal;
  });
  let deadline = new AbortController();
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    start(stream) {
      setImmediate(() => deadline.abort());
      const finish = setTimeout(() => {
        stream.enqueue(new TextEncoder().encode('{"successful":true,"data":{"messages":[],"id":"ab","threadId":"abc"}}'));
        stream.close();
      }, 500);
      t.after(() => clearTimeout(finish));
    },
  }), { headers: { "content-type": "application/json" } }));
  await assert.rejects(adapter.readThread!("abc", signal), /unavailable/);
  deadline = new AbortController();
  await assert.rejects(adapter.reply!("abc", application, signal), /unconfirmed/);
  assert.deepEqual(deadlines, [15_000, 20_000]);
});

test("hostile text is bounded before quote and stop matching", async t => {
  const messageText = "On ".repeat(1_750_000) + "\nRemove me";
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [{ ...incoming, messageText }] } }));
  const state = await createComposio(options).readThread!("abc", signal);
  assert.equal(state.status, "reply");
  assert.equal(state.latest?.text.length, 8000);
});

test("thread limits apply across pages and keep a known stop", async t => {
  const old = { ...incoming, messageText: "a".repeat(64_000) };
  const stop = { ...incoming, messageText: "Stop", messageTimestamp: "2026-05-01T00:00:00Z" };
  let first = [old];
  const rest = Array.from({ length: 8 }, () => old);
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    const data = (await request.json()).arguments.page_token ? { messages: rest } : { messages: first, nextPageToken: "more" };
    return Response.json({ successful: true, data });
  });
  const read = () => createComposio(options).readThread!("abc", signal);
  assert.deepEqual(await read(), { status: "reply" });
  first = [stop];
  assert.deepEqual(await read(), { status: "optout", optouts: [incoming.sender] });
});

test("everyone who asked to be left alone is named, whatever else the thread holds", async t => {
  const dana = { ...incoming, messageText: "Can we talk?" };
  const marta = { ...incoming, messageId: "bc", sender: "Marta <Marta@Harbour.test>", messageText: "Unsubscribe" };
  const rin = { ...marta, messageId: "cd", sender: "rin@example.net", messageTimestamp: "2026-03-01T10:00:00Z", messageText: "Please remove me from your list." };
  const bounce = { ...incoming, messageId: "de", sender: "postmaster@example.test", subject: "Undeliverable", messageText: "Failed" };
  const later = { messageTimestamp: "2026-05-01T00:00:00Z" };
  const json = { headers: { "content-type": "application/json" } };
  let pages: (unknown[] | (() => Response))[] = [];
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    const index = Number((await request.json()).arguments.page_token ?? 0);
    const page = pages[index]!;
    return typeof page === "function" ? page()
      : Response.json({ successful: true, data: { messages: page, nextPageToken: pages[index + 1] && String(index + 1) } });
  });
  const read = () => createComposio(options).readThread("abc", signal);
  const one = ["marta@harbour.test"], both = [...one, "rin@example.net"];
  for (const [optouts, ...thread] of [
    [one, [dana, marta]], [one, [dana], [marta]], [one, [marta, { ...dana, messageId: undefined }]],
    [one, [marta], () => oversized(json).response], [one, [marta], () => new Response(null, { status: 503 })],
    [one, [marta, { ...bounce, ...later }]], [one, [bounce, marta]], [one, [{ ...bounce, ...later }], [marta]],
    [one, [marta, ...Array(9).fill({ ...dana, messageText: "a".repeat(64_000) })]], [one, [marta, ...Array(1000).fill(dana)]],
    [both, [rin, dana, marta]], [both, [marta, bounce], [rin]],
  ] as [string[], ...typeof pages][]) {
    pages = thread;
    const state = await read();
    assert.deepEqual([state.status, state.optouts], ["optout", optouts]);
  }
  pages = [[rin, { ...marta, subject: "Automatic reply: Project" }, { ...dana, ...later }]];
  const { latest, optouts } = await read();
  assert.deepEqual([latest?.from, optouts], [incoming.sender, both], "A newer message from somebody else hides nobody.");
  pages = [[{ ...marta, sender: "no-reply@harbour.test" }, dana]];
  assert.deepEqual([(await read()).status, (await read()).optouts], ["optout", undefined], "A machine is not a person to block.");
  pages = [[bounce], () => new Response(null, { status: 503 })];
  assert.deepEqual(await read(), { status: "bounced" });
});

test("a response that can't be cancelled changes nothing that is already known", async t => {
  const broken = [
    () => new ReadableStream({ start(stream) { stream.error(new Error("Connection reset.")); } }),
    () => new ReadableStream({ cancel() { return new Promise(() => {}); } }),
  ];
  const adapter = createComposio(options);
  const known = { 401: 3_600_000, 403: 3_600_000, 429: 900_000 };
  for (const body of broken) {
    for (const [status, retryAfter] of Object.entries(known)) {
      const network = t.mock.method(globalThis, "fetch", async () => new Response(body(), { status: Number(status) }));
      for (const act of [adapter.sendOutreach(application, signal), adapter.reply("abc", application, signal), adapter.createDraft(packet, signal)]) {
        await assert.rejects(act, error => error instanceof MailNotSent && error.retryAfter === retryAfter);
      }
      network.mock.restore();
    }
    const network = t.mock.method(globalThis, "fetch", async (request: Request) => request.method === "PUT" ? new Response(body())
      : Response.json(request.url.endsWith("/files/upload/request") ? { key: "key", new_presigned_url: "https://files.s3.us-east-1.amazonaws.com/pdf" }
        : { successful: true, data: { id: "01", threadId: "abc" } }));
    assert.equal((await adapter.sendOutreach(packet, signal)).id, "01");
    network.mock.restore();
  }
  // Over the limit: the reader stops, even if the connection doesn't.
  t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream({
    pull(stream) { stream.enqueue(new Uint8Array(3 * 1024 * 1024)); },
    cancel() { throw new Error("Connection reset."); },
  }), { headers: { "content-type": "application/json" } }));
  assert.deepEqual(await adapter.readThread("abc", signal), { status: "unclear" });
});

// A valid 16 MiB response that counts what the adapter takes from it.
function oversized(init: ResponseInit) {
  const body = { bytes: 0, cancelled: false };
  const encoder = new TextEncoder();
  const response = new Response(new ReadableStream({
    pull(stream) {
      const chunk = encoder.encode(body.bytes ? "x".repeat(256 * 1024)
        : '{"successful":true,"data":{"id":"abc","threadId":"abc","emailAddress":"owner@example.org","messages":[]},"padding":"');
      body.bytes += chunk.length;
      stream.enqueue(chunk);
      if (body.bytes < 16 * 1024 * 1024) return;
      stream.enqueue(encoder.encode('"}'));
      stream.close();
    },
    cancel() { body.cancelled = true; },
  }), init);
  return { body, response };
}

test("a response over 8 MiB, of another type or with an error is not read to its end", async t => {
  const adapter = createComposio(options);
  const actions: [() => Promise<unknown>, string][] = [
    [() => adapter.readThread("abc", signal), "Thread unavailable."],
    [() => adapter.deliveryFailures([{ to: application.to, since: 1 }], signal), "Thread unavailable."],
    [() => adapter.account(signal), "Account unavailable."],
    [() => adapter.sendOutreach(application, signal), "Mail action unconfirmed. Check Gmail before trying again."],
    [() => adapter.reply("abc", application, signal), "Mail action unconfirmed. Check Gmail before trying again."],
    [() => adapter.sendOutreach(packet, signal), "Document upload failed. No request was sent to Gmail."],
  ];
  let current = oversized({});
  t.mock.method(globalThis, "fetch", async () => current.response);
  const json = { "content-type": "application/json" };
  for (const [act, message] of actions) {
    for (const init of [{ headers: { "content-type": "text/plain" } }, { status: 500, headers: json }]) {
      current = oversized(init);
      await assert.rejects(act(), { message });
      assert.ok(current.body.cancelled && current.body.bytes < 1024 * 1024, message);
    }
    for (const status of [401, 429]) {
      current = oversized({ status, headers: json });
      await assert.rejects(act());
      assert.ok(current.body.cancelled && current.body.bytes < 1024 * 1024, status + " " + message);
    }
    current = oversized({ headers: json });
    await act().catch(() => {});
    assert.ok(current.body.cancelled && current.body.bytes < 9 * 1024 * 1024, message);
  }
});

test("a long thread with all its parts is read, a longer one ends the follow-ups for the user to read in Gmail", async t => {
  // Every message quotes the ones before it and carries its text again as encoded plain text and HTML.
  const messages = Array.from({ length: 28 }, (_, i) => {
    const messageText = "Yes, we still need the search.\n" + "> An earlier line of this long conversation about the search\n".repeat(20 * i);
    const part = (text: string) => ({ body: { data: Buffer.from(text).toString("base64url") } });
    return { ...incoming, messageId: "a" + i, messageTimestamp: new Date(Date.parse("2026-04-01") + i * 86_400_000).toISOString(), messageText,
      payload: { headers: [], parts: [part(messageText), part(messageText.replaceAll("\n", "<br>".padEnd(180, " ")))] } };
  });
  const long = JSON.stringify({ successful: true, data: { messages } });
  assert.ok(long.length > 3 * 1024 * 1024 && long.length < 8 * 1024 * 1024, "Bytes: " + long.length);
  const headers = { "content-type": "application/json; charset=utf-8" };
  let first = () => new Response(long, { headers });
  t.mock.method(globalThis, "fetch", async (request: Request) =>
    (await request.json()).arguments.page_token ? oversized({ headers }).response : first());
  const read = () => createComposio(options).readThread("abc", signal);
  assert.equal((await read()).latest?.id, "a27");
  first = () => oversized({ headers }).response;
  assert.deepEqual(await read(), { status: "unclear" }, "Kite saw no answer.");
  for (const [status, messages] of [["reply", [incoming]], ["unclear", [{ ...incoming, labelIds: ["SENT"] }]],
    ["unclear", [{ ...incoming, subject: "Automatic reply: Project" }]]] as const) {
    first = () => Response.json({ successful: true, data: { messages: messages.map(message => ({ ...message, messageText: "Hello" })), nextPageToken: "more" } });
    assert.deepEqual(await read(), { status });
  }
});

test("hostile mail at the size limit stays within a second of CPU time", async t => {
  let messageText = "";
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: { messages: [{ ...incoming, messageText }] } }));
  const adapter = createComposio(options);
  const start = process.cpuUsage();
  for (const shape of [".", "!", " ", "On 1 wrote ", "<div>", "From: team\n", "From: a\nSent: b\n", "_____\n\n\n", "-----Original Message-----\n\n", "Am 1 schrieb ", "No\n", "remove me ",
    "please ", "I want you to ", "please remove a@", "please don't email us and "]) {
    messageText = shape.repeat(Math.ceil(64_000 / shape.length)).slice(0, 63_999) + "x";
    await adapter.readThread!("abc", signal);
  }
  const { user, system } = process.cpuUsage(start);
  assert.ok(user + system < 1_000_000, "CPU microseconds: " + (user + system));
});

test("empty threads fail and inbound message and page limits stop without a reply target", async t => {
  const answer = { ...incoming, messageText: "Yes" };
  let messages: typeof answer[] = [];
  let pages = 1;
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({ successful: true, data: {
    messages, nextPageToken: ++calls < pages ? String(calls) : null,
  } }));
  const read = () => createComposio(options).readThread!("abc", signal);
  await assert.rejects(read(), /unavailable/);
  messages = Array(1000).fill(answer);
  messages.push({ ...answer, labelIds: ["SENT"] });
  assert.equal((await read()).latest?.text, "Yes");
  messages.push(answer);
  assert.deepEqual(await read(), { status: "reply" });
  messages = [answer];
  pages = 50;
  calls = 0;
  assert.equal((await read()).latest?.text, "Yes");
  assert.equal(calls, 50);
  pages = 51;
  calls = 0;
  assert.deepEqual(await read(), { status: "reply" });
  assert.equal(calls, 50);
});

test("only a connection setup failure proves that Gmail never received a request", async t => {
  let code = "";
  t.mock.method(globalThis, "fetch", async () => { throw new TypeError("fetch failed", { cause: { code } }); });
  const adapter = createComposio(options);
  for (code of ["ENOTFOUND", "ECONNREFUSED", "ENETUNREACH", "EAI_AGAIN"]) {
    await assert.rejects(adapter.sendOutreach(application, signal), error => error instanceof MailNotSent && error.retryAfter === 900_000);
  }
  for (code of ["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"]) {
    await assert.rejects(adapter.reply("abc", application, signal), error => error instanceof Error && !(error instanceof MailNotSent));
  }
});

test("cancelling the pass cannot abort an in-flight Gmail send or reply", async t => {
  const adapter = createComposio(options);
  for (const reply of [false, true]) {
    const controller = new AbortController();
    let aborted = true;
    const mock = t.mock.method(globalThis, "fetch", async (request: Request) => {
      controller.abort();
      aborted = request.signal.aborted;
      return Response.json({ successful: true, data: { id: "message", threadId: "abc" } });
    });
    const receipt = await (reply ? adapter.reply("abc", application, controller.signal) : adapter.sendOutreach(application, controller.signal));
    assert.equal(receipt.id, "message");
    assert.equal(aborted, false);
    mock.mock.restore();
  }
});

test("Composio HTTP authorization and rate limits are explicit pre-dispatch refusals", async t => {
  let status = 401;
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status, headers: { "Retry-After": "1200" } }));
  const adapter = createComposio(options);
  for (status of [401, 403, 429]) {
    const refused = (e: unknown) => e instanceof MailNotSent && e.retryAfter === (status === 429 ? 1200000 : 3600000);
    await assert.rejects(adapter.sendOutreach(application, signal), refused);
    await assert.rejects(adapter.reply("abc", application, signal), refused);
  }
});

test("Composio retry delays are bounded to one day", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429, headers: { "Retry-After": "999999999" } }));
  await assert.rejects(createComposio(options).sendOutreach(application, signal),
    error => error instanceof MailNotSent && error.retryAfter === 86_400_000);
});
