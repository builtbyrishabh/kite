import { z } from "zod";
import { createHash } from "node:crypto";
import { pdfBytes } from "../../core/commands.ts";
import { AttachmentError } from "../../core/ports.ts";
import type { Mail, MailAdapter, MailPdf, MailReceipt, ThreadStatus } from "../../core/ports.ts";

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
const filename = z.string().max(100).regex(/^[\p{L}\p{N}-]+\.pdf$/u);
const pdf = z.strictObject({ name: filename, bytes: pdfBytes });
const uploaded = z.strictObject({ name: filename, mimetype: z.literal("application/pdf"), s3key: content });
const mailSchema = z.strictObject({
  to: z.email(),
  subject: content.refine(value => !/[\p{Cc}\u2028\u2029]/u.test(value)),
  body: content,
  attachments: z.tuple([pdf, pdf]).optional(),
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
    attachment: z.tuple([uploaded, uploaded]).optional(),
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
const messagePage = z.object({ messages: z.array(z.object({
  labelIds: z.array(z.string()).optional(),
  subject: z.string().nullish(), sender: z.string().nullish(), snippet: z.string().nullish(),
  internalDate: z.union([z.string(), z.number()]).optional(), messageTimestamp: z.string().nullish(),
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).nullish(),
})) });
type Metadata = z.infer<typeof messagePage>["messages"][number];

function header(message: Metadata, name: string) {
  return message.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? "";
}

function inbound(message: Metadata): ThreadStatus {
  const labels = message.labelIds ?? [];
  if (labels.some(l => ["SENT", "DRAFT", "TRASH", "SPAM"].includes(l))) return "none";
  const sender = message.sender || header(message, "from");
  const subject = message.subject || header(message, "subject");
  const preview = message.snippet ?? "";
  if (/\b(?:mailer-daemon|postmaster)@/i.test(sender) &&
    /(?:notification \(failure\)|delivery failed|undeliverable|address not found|returned to sender)/i.test(subject + " " + preview)) return "bounced";
  if (!labels.includes("INBOX")) return "none";
  if (/\b(?:not (?:be )?(?:moving|proceeding) (?:forward )?with your (?:application|candidacy)|decided (?:not to (?:move forward|proceed)|to move forward with other)|your application (?:was|has been) (?:unsuccessful|declined))\b/i.test(preview)) return "declined";
  if (/\b(?:one step left|video (?:introduction|screening)|technical assessment|take[- ]home (?:assignment|task|test))\b/i.test(subject) ||
      /\bplease (?:complete|record|submit)\b.{0,55}\b(?:video|assessment|assignment|exercise|screening)\b/i.test(preview)) return "screening";
  if (/\b(?:next steps?|interview|assessment|schedule a call|book a (?:call|time))\b/i.test(subject) ||
      /\b(?:please (?:complete|record|schedule|book)|schedule (?:a|your) (?:call|interview)|book a (?:call|time))\b/i.test(preview)) return "reply";
  if (/^(?:thank(?:s| you) for applying|application (?:received|confirmation)|we['’]ve received your application|out of (?:the )?office|automatic reply)/i.test(subject) ||
      /\b(?:submitted successfully|we(?: have|['’]ve)? received your application)\b/i.test(preview) ||
      /\bno-?reply@/i.test(sender) || /^auto-(?:generated|replied)$/i.test(header(message, "auto-submitted"))) return "acknowledged";
  return "reply";
}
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

  async function upload(file: MailPdf, tool: string, signal: AbortSignal) {
    const mimetype = "application/pdf";
    if (!live) return { name: file.name, mimetype, s3key: "demo-" + crypto.randomUUID() };
    const response = await fetch(new Request("https://backend.composio.dev/api/v3/files/upload/request", {
      method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({
        toolkit_slug: "gmail", tool_slug: tool, filename: file.name, mimetype,
        md5: createHash("md5").update(file.bytes).digest("hex"),
      }),
    }));
    if (!response.ok) throw new Error();
    const slot = z.object({ key: content, new_presigned_url: z.url() }).parse(await response.json());
    const target = new URL(slot.new_presigned_url);
    if (target.protocol !== "https:" || target.username || target.password || target.port ||
        !/(^|\.)s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i.test(target.hostname)) throw new Error();
    // Never forward the Composio key to storage, or follow redirects with the document.
    const put = await fetch(new Request(target, {
      method: "PUT", body: new Uint8Array(file.bytes), headers: { "content-type": mimetype }, redirect: "error", signal,
    }));
    if (!put.ok) throw new Error();
    return { name: file.name, mimetype, s3key: slot.key };
  }

  async function execute(action: "digest" | "outreach" | "draft", message: Mail, signal: AbortSignal) {
    const tool = action === "draft" ? draft : send;
    const mail = mailSchema.safeParse(message);
    if (!mail.success) throw new Error("Enter one email address, a single-line subject and a message.");
    if (action === "digest" && live && mail.data.to !== live.digestRecipient) {
      throw new Error("Digests can only go to the configured recipient.");
    }
    if (signal.aborted) throw new Error("Cancelled before contacting Gmail.");
    if (action === "digest" && mail.data.attachments) throw new Error("Digests cannot include files.");
    if (action === "outreach" && !mail.data.attachments) throw new Error("Missing résumé and cover letter.");
    const attachment = [];
    if (mail.data.attachments) {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      try {
        for (const file of mail.data.attachments) {
          stop.throwIfAborted();
          attachment.push(await upload(file, tool, stop));
        }
        stop.throwIfAborted();
      } catch {
        throw new AttachmentError("Document upload failed. No request was sent to Gmail.");
      }
    }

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
          ...(attachment.length ? { attachment } : {}),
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

  async function messages(action: "GMAIL_FETCH_MESSAGE_BY_THREAD_ID" | "GMAIL_FETCH_EMAILS",
    args: Record<string, string | boolean | number>, signal: AbortSignal) {
    if (!live) throw new Error("No live mailbox.");
    const response = await fetch(new Request(endpoint + action, {
      method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({ version, user_id: userId, connected_account_id: connectedAccountId,
        arguments: { ...args, user_id: "me" } }),
    }));
    if (!response.ok) throw new Error("Thread unavailable.");
    const { data } = envelope.parse(await response.json());
    const raw: unknown = typeof data === "string" ? JSON.parse(data) : data;
    const body = raw && typeof raw === "object" && "response_data" in raw ? raw.response_data : raw;
    return messagePage.parse(body).messages;
  }

  return {
    mode: live ? "live" : "emulator",
    async threadStatus(thread, signal) {
      if (!/^[a-f0-9]+$/i.test(thread)) throw new Error("No live thread.");
      const page = await messages("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", { thread_id: thread }, signal);
      // The provider does not guarantee message order. A later request must supersede a receipt.
      const outcomes = page.map(inbound);
      const priority: ThreadStatus[] = ["bounced", "declined", "reply", "screening", "acknowledged"];
      return priority.find(status => outcomes.includes(status)) ?? "none";
    },
    async deliveryFailures(targets, signal) {
      const failed = new Set<string>();
      for (let i = 0; i < targets.length; i += 15) {
        const batch = targets.slice(i, i + 15);
        const after = Math.floor(Math.min(...batch.map(t => t.since)) / 1000) - 1;
        const addresses = batch.map(t => '"' + z.email().parse(t.to) + '"').join(" ");
        const query = `from:mailer-daemon@googlemail.com subject:"Delivery Status Notification (Failure)" after:${after} {${addresses}}`;
        const page = await messages("GMAIL_FETCH_EMAILS", {
          query, include_payload: false, verbose: true, max_results: 50,
        }, signal);
        for (const m of page) {
          if (inbound(m) !== "bounced" || !/(?:^|<)mailer-daemon@googlemail\.com>?$/i.test(m.sender || header(m, "from"))) continue;
          const time = Number(m.internalDate) || Date.parse(m.messageTimestamp ?? "");
          const address = /\b(?:wasn['’]t|was not|couldn['’]t be) delivered to\s+([^\s,;<>]+)/i.exec(m.snippet ?? "")?.[1]?.replace(/[.!]$/, "").toLowerCase();
          if (address && batch.some(t => t.to === address && time >= t.since)) failed.add(address);
        }
      }
      return failed;
    },
    sendDigest: (message, signal) => execute("digest", message, signal),
    sendOutreach: (message, signal) => execute("outreach", message, signal),
    createDraft: (message, signal) => execute("draft", message, signal),
  };
}
