import { z } from "zod";
import type { Mail, MailAdapter, MailReceipt } from "../../core/ports.ts";

const endpoint = "https://backend.composio.dev/api/v3/tools/execute/";
const send = "GMAIL_SEND_EMAIL";
const draft = "GMAIL_CREATE_EMAIL_DRAFT";
const version = "20261208_00";
const account = {
  userId: "kite-demo",
  connectedAccountId: "ca_kite_demo",
  apiKey: "offline",
};

const optionsSchema = z.object({
  apiKey: z.string().regex(/^[!-~]+$/),
  userId: z.string().trim().min(1),
  connectedAccountId: z.string().trim().min(1).refine(id => id !== "instant_account"),
  digestRecipient: z.email(),
});
type Options = z.infer<typeof optionsSchema>;

const content = z.string().refine(value => value.trim().length > 0);
const mailSchema = z.strictObject({
  to: z.email(),
  subject: content.refine(value => !/[\p{Cc}\u2028\u2029]/u.test(value)),
  body: content,
});

// Validate the serialized request at the same boundary where live mode calls fetch.
const simulatedRequest = z.strictObject({
  version: z.literal(version),
  user_id: z.literal(account.userId),
  connected_account_id: z.literal(account.connectedAccountId),
  arguments: z.strictObject({
    user_id: z.literal("me"),
    recipient_email: mailSchema.shape.to,
    subject: mailSchema.shape.subject,
    body: mailSchema.shape.body,
    is_html: z.literal(false),
    include_signature: z.literal(false),
  }),
});

async function emulate(request: Request): Promise<Response> {
  if (request.method !== "POST" || request.headers.get("x-api-key") !== account.apiKey ||
      request.headers.get("content-type") !== "application/json" ||
      ![endpoint + send, endpoint + draft].includes(request.url) ||
      !simulatedRequest.safeParse(await request.json()).success) {
    return Response.json({ successful: false, error: "Invalid request", data: {} }, { status: 400 });
  }

  const id = crypto.randomUUID();
  const message = { id: "demo-message-" + id, threadId: "demo-thread-" + id };
  const data = request.url === endpoint + draft ? { id: "demo-draft-" + id, message } : message;
  return Response.json({ successful: true, error: null, data, log_id: "demo-log-" + id });
}

const envelope = z.object({ successful: z.literal(true), error: z.literal("").nullish(), data: z.unknown() });
const gmailId = z.string().regex(/^[\w-]+$/);
const receipt = z.object({
  id: gmailId,
  threadId: gmailId.optional(),
  message: z.object({ threadId: gmailId.optional() }).optional(),
});

function parseReceipt(payload: unknown): MailReceipt {
  const { data } = envelope.parse(payload);
  const value: unknown = typeof data === "string" ? JSON.parse(data) : data;
  // Gmail returns the draft ID at the top level and the thread ID on its message.
  const result = receipt.parse(value && typeof value === "object" && "response_data" in value
    ? value.response_data : value);
  const threadId = result.threadId ?? result.message?.threadId;
  return threadId ? { id: result.id, threadId } : { id: result.id };
}

export function createComposio(options?: Options): MailAdapter {
  const config = optionsSchema.optional().safeParse(options);
  if (!config.success) throw new Error("Incomplete or invalid Composio settings.");
  const live = config.data;
  const { apiKey, userId, connectedAccountId } = live ?? account;

  async function execute(tool: typeof send | typeof draft, message: Mail, signal: AbortSignal) {
    const mail = mailSchema.safeParse(message);
    if (!mail.success) throw new Error("Enter one email address, a single-line subject and a message.");
    if (tool === send && live && mail.data.to !== live.digestRecipient) {
      throw new Error("Digests can only go to the configured recipient.");
    }
    if (signal.aborted) throw new Error("Cancelled before contacting Gmail.");

    const request = new Request(endpoint + tool, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({
        version,
        user_id: userId,
        connected_account_id: connectedAccountId,
        arguments: {
          user_id: "me",
          recipient_email: mail.data.to,
          subject: mail.data.subject,
          body: mail.data.body,
          is_html: false,
          include_signature: false,
        },
      }),
    });

    // Never retry a write. An interrupted request may already have reached Gmail.
    try {
      const response = await (live ? fetch(request) : emulate(request));
      if (response.status !== 200) throw new Error();
      return parseReceipt(await response.json());
    } catch {
      // Transport errors and validation reports can contain headers or message content.
      throw new Error("Mail action unconfirmed. Check Gmail before trying again.");
    }
  }

  return {
    mode: live ? "live" : "emulator",
    sendDigest: (message, signal) => execute(send, message, signal),
    createDraft: (message, signal) => execute(draft, message, signal),
  };
}
