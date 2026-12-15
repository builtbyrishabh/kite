import assert from "node:assert/strict";
import { test } from "node:test";
import { createComposio } from "../src/integrations/composio/index.ts";

const options = {
  apiKey: "test-key",
  userId: "user-123",
  connectedAccountId: "ca_test",
  digestRecipient: "owner@example.com",
};
const digest = { to: options.digestRecipient, subject: "Two matches", body: "Engineer\nDesigner" };
const application = { to: "team@example.org", subject: "Hello", body: "Hi team,\nMy work…" };
const { signal } = new AbortController();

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
