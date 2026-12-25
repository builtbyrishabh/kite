import { readJson, ResponseTooLarge } from "../body.ts";
import { withDeadline } from "../deadline.ts";
import { optedOut } from "./optout.ts";
import { messageLimit, replyText } from "./replies.ts";
import { z } from "zod";
import { createHash } from "node:crypto";
import { pdfBytes } from "../../core/commands.ts";
import { MailNotSent } from "../../core/ports.ts";
import type { Mail, MailAdapter, MailPdf, MailReceipt, ThreadState, ThreadStatus } from "../../core/ports.ts";

const endpoint = "https://backend.composio.dev/api/v3/tools/execute/";
const send = "GMAIL_SEND_EMAIL";
const draft = "GMAIL_CREATE_EMAIL_DRAFT";
const reply = "GMAIL_REPLY_TO_THREAD";
const read = "GMAIL_FETCH_MESSAGE_BY_THREAD_ID";
const profile = "GMAIL_GET_PROFILE";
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
const demoThread = z.string().regex(/^demo-thread-\d{13}-[\w-]+$/);
const simulatedRequest = z.strictObject({
  version: z.literal(version),
  user_id: z.literal(account.userId),
  connected_account_id: z.literal(account.connectedAccountId),
  arguments: z.unknown(),
});
const addressed = z.strictObject({
  user_id: z.literal("me"),
  recipient_email: mailSchema.shape.to,
  is_html: z.literal(false),
  include_signature: z.literal(false),
});
const simulatedMail = addressed.extend({
  subject: mailSchema.shape.subject,
  body: mailSchema.shape.body,
  attachment: z.tuple([uploaded, uploaded]).optional(),
});
const simulatedReply = addressed.extend({ thread_id: demoThread, message_body: content });
const simulatedRead = z.strictObject({ user_id: z.literal("me"), thread_id: demoThread });

async function emulate(request: Request): Promise<Response> {
  const invalid = () => Response.json({ successful: false, error: "Invalid request", data: {} }, { status: 400 });
  const parsed = simulatedRequest.safeParse(await request.json());
  if (request.method !== "POST" || request.headers.get("x-api-key") !== account.apiKey ||
      request.headers.get("content-type") !== "application/json" || !parsed.success) return invalid();
  const args = parsed.data.arguments;
  if (request.url === endpoint + profile) {
    return z.strictObject({ user_id: z.literal("me") }).safeParse(args).success
      ? Response.json({ successful: true, error: null, data: { emailAddress: "alex@example.test" } }) : invalid();
  }
  if (request.url === endpoint + read) {
    const query = simulatedRead.safeParse(args);
    if (!query.success) return invalid();
    return Response.json({ successful: true, error: null, data: { messages: [{
      messageId: query.data.thread_id + "-inbound", labelIds: ["INBOX"], sender: "team@example.test",
      subject: "Re: Project", payload: {}, preview: {},
      messageTimestamp: new Date(Number(query.data.thread_id.split("-")[2]) + 1000).toISOString(),
      messageText: "Can you share a similar project and your availability?",
    }] } });
  }

  const id = crypto.randomUUID();
  let threadId = "demo-thread-" + Date.now() + "-" + id;
  if (request.url === endpoint + reply) {
    const response = simulatedReply.safeParse(args);
    if (!response.success) return invalid();
    threadId = response.data.thread_id;
  } else if (![endpoint + send, endpoint + draft].includes(request.url) || !simulatedMail.safeParse(args).success) {
    return invalid();
  }
  const message = { id: "demo-message-" + id, threadId };
  const data = request.url === endpoint + draft ? { id: "demo-draft-" + id, message } : message;
  return Response.json({ successful: true, error: null, data, log_id: "demo-log-" + id });
}

const gmailId = z.string().regex(/^[\w-]+$/);
const envelope = z.object({ successful: z.literal(true), error: z.literal("").nullish(), data: z.unknown() });
const messagePage = z.object({ nextPageToken: z.string().nullish(), messages: z.array(z.object({
  messageId: gmailId.optional(),
  labelIds: z.array(z.string()).optional(),
  subject: z.string().nullish(), sender: z.string().nullish(), messageText: z.string().nullish(),
  messageTimestamp: z.string().nullish(),
  payload: z.object({ headers: z.array(z.object({ name: z.string(), value: z.string() })).optional() }).nullish(),
})) });
type Metadata = z.infer<typeof messagePage>["messages"][number];

function header(message: Metadata, name: string) {
  return message.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? "";
}

function outgoing(message: Metadata) {
  return message.labelIds?.some(label => label === "SENT" || label === "DRAFT");
}

const automatic = /^(?:out of (?:the )?office|automatic reply|auto[- ]?reply|automatische antwort|réponse automatique|respuesta automática)(?:\s*:|$)/i;
const receiptSubject = /^(?:thank(?:s| you) for applying|application (?:received|confirmation)|we(?:['’]ve)? received your application)\b/i;

function senderAddress(message: Metadata) {
  const sender = (message.sender || header(message, "from")).trim().toLowerCase();
  const parts = /^([^<>\r\n]*)<([^<>]+)>$/.exec(sender);
  if (!parts) return sender.indexOf("@") !== sender.lastIndexOf("@") ? "" : sender;
  const name = parts[1]!.trim().replace(/^"|"$/g, "");
  return name.includes("@") && name !== parts[2] ? "" : parts[2]!;
}

function subjectOf(message: Metadata) {
  return (message.subject || header(message, "subject")).trim().slice(0, 500);
}

const mailSystem = /^(?:mailer-daemon(?:@|$| \()|postmaster@|MicrosoftExchange\w+@)/i;
const failedSubject = /^(?:delivery status notification \(failure\)|failure notice|(?:mail )?delivery failed|(?:email )?delivery failure|undeliverable|undelivered mail|returned mail|unzustellbar|non remis)(?:$|[ :])/i;
const noticeSubject = /^(?:warning:|delivery status notification \((?:delay|success)\)|(?:delivery |message |mail )?delayed\b|delivery incomplete|(?:delivery|read) receipt|delivered:|relayed:|read:|verzögert:|retard de livraison)/i;

function deliveryStatus(message: Metadata) {
  const subject = subjectOf(message).replace(/^\[postmaster\]\s*/i, "");
  const body = message.messageText?.slice(0, messageLimit) ?? "";
  if (/^action:[ \t]*failed\b/im.test(body)) return "bounced";
  if (noticeSubject.test(subject) ||
      /^(?:action: *(?:delayed|delivered|relayed|expanded)\b|status: *[24]\.|delivery incomplete\b)/im.test(body)) return "acknowledged";
  if (failedSubject.test(subject) ||
      /^(?:status: *|5\d\d +)5\.\d+\.\d+\b/im.test(body)) return "bounced";
  return "unclear";
}

const noReply = /^(?:no-?|donot)reply@/i;

function inbound(text: string, subject: string, automated: boolean): ThreadStatus {
  if (automated) return "acknowledged";
  if (/\b(?:one step left|video (?:introduction|screening)|assessment|interview|take[- ]home (?:assignment|task|test))\b/i.test(subject) ||
      /\b(?:please (?:complete|record|submit|schedule)|invite you to)\b.{0,55}\b(?:video|assessment|assignment|exercise|screening|interview)\b/i.test(text)) return "screening";
  if (/\b(?:not (?:be )?(?:moving|proceeding) (?:forward )?with your (?:application|candidacy)|decided (?:not to (?:move forward|proceed)|to move forward with other)|your application (?:was|has been) (?:unsuccessful|declined))\b/i.test(text)) return "declined";
  return "reply";
}

const priority: ThreadStatus[] = ["bounced", "optout", "declined", "reply", "screening", "unclear", "acknowledged", "none"];

// "answerable" is about the latest message, "complete" about every message.
type ThreadScan = { state: ThreadState; complete: boolean; answerable: boolean; remaining: number };

function updateThread(scan: ThreadScan, messages: Metadata[]) {
  const { state } = scan;
  // Once a stop is found, older bodies cannot change it. Still check every sender for failures.
  const dated = messages.map(message => ({ message, at: Date.parse(message.messageTimestamp ?? "") || 0 }));
  for (const { message, at } of dated.sort((a, b) => b.at - a.at)) {
    if (!message.labelIds) throw new Error("Thread unavailable.");
    const older = state.status === "optout" && at > 0 && state.latest && at < state.latest.at;
    const from = senderAddress(message);
    const system = mailSystem.test(from);
    if (older && !system) continue;
    scan.remaining -= Math.min(messageLimit, message.messageText?.length ?? 0);
    if (scan.remaining < 0) return;
    const spam = message.labelIds.includes("SPAM");
    const delivery = spam ? "unclear" : system ? deliveryStatus(message) : undefined;
    if (!delivery && message.messageText == null) throw new Error("Thread unavailable.");
    const text = delivery ? "" : replyText(message.messageText!);
    const subject = subjectOf(message);
    const automated = automatic.test(subject) || /^auto-replied(?:[;\s]|$)/i.test(header(message, "auto-submitted").trim()) ||
      (noReply.test(from) && receiptSubject.test(subject));
    const request = delivery ? undefined : optedOut(text || (/^(?:re|aw|fwd):/i.test(subject) ? "" : subject), message.messageText!);
    const status = delivery ?? (request === "optout" ? request : inbound(text, subject, automated));
    if (priority.indexOf(status) < priority.indexOf(state.status)) state.status = status;
    if (status === "bounced") return;
    if (delivery || automated || noReply.test(from)) continue;
    const id = message.messageId;
    if (!id || at <= 0 || !mailSchema.shape.to.safeParse(from).success) scan.complete = false;
    else if (!state.latest || at > state.latest.at) {
      state.latest = { id, at, from, text: text.slice(0, 8000) };
      scan.answerable = request !== "unsure";
    } else if (at === state.latest.at && id !== state.latest.id) scan.answerable = false;
  }
}

const receipt = z.object({
  id: gmailId,
  threadId: gmailId.optional(),
  message: z.object({ threadId: gmailId.optional() }).optional(),
});

function toolData(payload: unknown) {
  const { data } = envelope.parse(payload);
  const value: unknown = typeof data === "string" ? JSON.parse(data) : data;
  return value && typeof value === "object" && "response_data" in value ? value.response_data : value;
}

function parseReceipt(payload: unknown): MailReceipt {
  // Gmail returns the draft ID at the top level and the thread ID on its message.
  const result = receipt.parse(toolData(payload));
  const threadId = result.threadId ?? result.message?.threadId;
  return threadId ? { id: result.id, threadId } : { id: result.id };
}

export function createComposio(options?: Options): MailAdapter {
  const config = optionsSchema.optional().safeParse(options);
  if (!config.success) throw new Error("Incomplete or invalid Composio settings.");
  const live = config.data;
  const { apiKey, userId, connectedAccountId } = live ?? account;

  function requestData(request: Request): Promise<unknown> {
    return withDeadline(request.signal, async () => {
      const response = await (live ? fetch(request) : emulate(request)).catch(error => {
        // Only connection setup can prove that the request never reached Composio.
        const code = error.cause?.code ?? error.code;
        if (["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) {
          throw new MailNotSent("Could not connect to Gmail, so Kite will try again in 15 minutes.", 900_000);
        }
        throw error;
      });
      const accepted = request.url.startsWith(endpoint) ? response.status === 200 : response.ok;
      if (accepted && request.method !== "PUT") return readJson(response);
      await response.body?.cancel();
      if (accepted) return;
      // Composio rejects these requests at its API boundary. A tool error in a 200 response is ambiguous.
      if (request.url.startsWith("https://backend.composio.dev/")) {
        if (response.status === 401 || response.status === 403) {
          throw new MailNotSent("Check your Composio API key and reconnect Gmail before Kite tries again.", 3_600_000);
        }
        if (response.status === 429) {
          const seconds = Number(response.headers.get("retry-after"));
          const delay = Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86_400) * 1000 : 900_000;
          throw new MailNotSent("Composio reached its rate limit, so Kite will try again later.", delay);
        }
      }
      throw new Error();
    });
  }

  async function upload(file: MailPdf, tool: string, signal: AbortSignal) {
    const mimetype = "application/pdf";
    if (!live) return { name: file.name, mimetype, s3key: "demo-" + crypto.randomUUID() };
    const data = await requestData(new Request("https://backend.composio.dev/api/v3/files/upload/request", {
      method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({
        toolkit_slug: "gmail", tool_slug: tool, filename: file.name, mimetype,
        md5: createHash("md5").update(file.bytes).digest("hex"),
      }),
    }));
    const slot = z.object({ key: content, new_presigned_url: z.url() }).parse(data);
    const target = new URL(slot.new_presigned_url);
    if (target.protocol !== "https:" || target.username || target.password || target.port ||
        !/(^|\.)s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i.test(target.hostname)) throw new Error();
    // Never forward the Composio key to storage, or follow redirects with the document.
    await requestData(new Request(target, {
      method: "PUT", body: new Uint8Array(file.bytes), headers: { "content-type": mimetype }, redirect: "error", signal,
    }));
    return { name: file.name, mimetype, s3key: slot.key };
  }

  function checkThread(thread: string) {
    if (live ? !/^[a-f0-9]+$/i.test(thread) : !demoThread.safeParse(thread).success) throw new MailNotSent("Invalid thread.");
  }

  async function execute(action: "digest" | "outreach" | "draft" | { thread: string }, message: Mail, signal: AbortSignal) {
    const replying = typeof action === "object";
    const tool = action === "draft" ? draft : replying ? reply : send;
    const mail = mailSchema.safeParse(message);
    if (!mail.success) throw new MailNotSent("Enter one email address, a single-line subject and a message.");
    if (action === "digest" && live && mail.data.to !== live.digestRecipient) {
      throw new MailNotSent("Digests can only go to the configured recipient.");
    }
    if (signal.aborted) throw new MailNotSent("Cancelled before contacting Gmail.");
    if (action === "digest" && mail.data.attachments) throw new MailNotSent("Digests cannot include files.");
    if (replying) {
      checkThread(action.thread);
      if (mail.data.attachments) throw new MailNotSent("Replies cannot include files.");
    }
    const attachment = [];
    if (mail.data.attachments) {
      const stop = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      try {
        for (const file of mail.data.attachments) {
          stop.throwIfAborted();
          attachment.push(await upload(file, tool, stop));
        }
        stop.throwIfAborted();
      } catch (error) {
        if (error instanceof MailNotSent) throw error;
        if (signal.aborted) throw new MailNotSent("The upload was interrupted, so Kite will try again when it resumes.", 0);
        throw new MailNotSent("Document upload failed. No request was sent to Gmail.");
      }
    }

    const request = new Request(endpoint + tool, {
      method: "POST",
      redirect: "error",
      signal: action === "outreach" || replying ? AbortSignal.timeout(20_000) : AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({
        version,
        user_id: userId,
        connected_account_id: connectedAccountId,
        arguments: {
          user_id: "me",
          recipient_email: mail.data.to,
          ...(replying ? { thread_id: action.thread, message_body: mail.data.body }
            : { subject: mail.data.subject, body: mail.data.body }),
          ...(attachment.length ? { attachment } : {}),
          is_html: false,
          include_signature: false,
        },
      }),
    });

    // Never retry a write. An interrupted request may already have reached Gmail.
    try {
      const result = parseReceipt(await requestData(request));
      if (replying && result.threadId !== action.thread) throw new Error();
      return result;
    } catch (error) {
      if (error instanceof MailNotSent) throw error;
      // Transport errors and validation reports can contain headers or message content.
      throw new Error("Mail action unconfirmed. Check Gmail before trying again.");
    }
  }

  async function query(action: string, args: Record<string, string | boolean | number>, signal: AbortSignal) {
    signal.throwIfAborted();
    const request = new Request(endpoint + action, {
      method: "POST", redirect: "error", signal,
      headers: { "content-type": "application/json", "x-api-key": apiKey },
      body: JSON.stringify({ version, user_id: userId, connected_account_id: connectedAccountId,
        arguments: { ...args, user_id: "me" } }),
    });
    return toolData(await requestData(request));
  }

  async function messages(action: typeof read | "GMAIL_FETCH_EMAILS",
    args: Record<string, string | boolean | number>, signal: AbortSignal) {
    try {
      return messagePage.parse(await query(action, args, signal));
    } catch (error) {
      if (error instanceof ResponseTooLarge) throw error;
      throw new Error("Thread unavailable.");
    }
  }

  return {
    mode: live ? "live" : "emulator",
    async account(signal) {
      try {
        const data = await query(profile, {}, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
        return z.object({ emailAddress: z.email() }).parse(data).emailAddress;
      } catch {
        throw new Error("Account unavailable.");
      }
    },
    reply: (thread, message, signal) => execute({ thread }, message, signal),
    async readThread(thread, signal) {
      checkThread(thread);
      const scan: ThreadScan = { state: { status: "none" }, complete: true, answerable: true, remaining: 512_000 };
      const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
      const seen = new Set<string>();
      let count = 0;
      let empty = true;
      let token: string | null | undefined;
      // A thread only grows, so trying again cannot help. The user reads the rest in Gmail.
      const tooLong = (): ThreadState => ({ status: scan.state.status === "optout" ? "optout" : "reply" });
      do {
        const page = await messages(read, { thread_id: thread, ...(token ? { page_token: token } : {}) }, stop).catch(error => {
          if (!(error instanceof ResponseTooLarge)) throw error;
        });
        if (!page) return tooLong();
        if (page.messages.length) empty = false;
        const incoming = page.messages.filter(message => !outgoing(message));
        count += incoming.length;
        if (count > 1000) return tooLong();
        updateThread(scan, incoming);
        if (scan.remaining < 0) return tooLong();
        if (scan.state.status === "bounced") return { status: "bounced" };
        token = page.nextPageToken;
        if (token && seen.has(token)) throw new Error("Thread unavailable.");
        if (token && seen.size >= 49) {
          if (!count) throw new Error("Thread unavailable.");
          return tooLong();
        }
        if (token) seen.add(token);
      } while (token);
      if (empty) throw new Error("Thread unavailable.");
      // Never present an older message as the latest when the order is uncertain, or prepare an answer to a likely opt-out.
      return scan.complete && scan.answerable ? scan.state : { status: scan.state.status };
    },
    async deliveryFailures(targets, signal) {
      const failed = new Set<string>();
      for (let i = 0; i < targets.length; i += 15) {
        const batch = targets.slice(i, i + 15);
        const after = Math.floor(Math.min(...batch.map(t => t.since)) / 1000) - 1;
        const addresses = batch.map(t => '"' + z.email().parse(t.to) + '"').join(" ");
        const query = `from:mailer-daemon@googlemail.com subject:"Delivery Status Notification (Failure)" after:${after} {${addresses}}`;
        const page = await messages("GMAIL_FETCH_EMAILS", {
          query, include_payload: true, verbose: true, max_results: 50,
        }, AbortSignal.any([signal, AbortSignal.timeout(15_000)]));
        for (const m of page.messages) {
          if (outgoing(m) || m.labelIds?.includes("SPAM")) continue;
          if (m.messageText == null) throw new Error("Thread unavailable.");
          const text = m.messageText.slice(0, messageLimit);
          if (senderAddress(m) !== "mailer-daemon@googlemail.com" || deliveryStatus(m) !== "bounced") continue;
          const time = Date.parse(m.messageTimestamp ?? "");
          const address = /\b(?:wasn['’]t|was not|couldn['’]t be) delivered to\s+([^\s,;<>]+)/i.exec(text)?.[1]?.replace(/[.!]$/, "").toLowerCase();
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
