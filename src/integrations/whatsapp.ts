import { z } from "zod";
import { SourceError, type GroupChat } from "../core/ports.ts";
import { execute } from "./agents/process.ts";

// Quitting waits for a reply that is leaving. With the second it takes to end a stuck process, that is 25 s at most.
export function wacli(timeout = 24_000) {
  return async (args: string[], signal?: AbortSignal): Promise<unknown> => {
    const { status, stdout } = await execute({ id: "wacli", name: "wacli", args: ["--json", ...args], signal, timeout, limit: 4_000_000 });
    if (status !== 0) throw new Error("wacli failed.");
    return JSON.parse(stdout);
  };
}

const message = z.object({
  ChatJID: z.string(), MsgID: z.string().regex(/^[\w-]+$/), SenderJID: z.string().min(1),
  Timestamp: z.iso.datetime({ offset: true }), FromMe: z.literal(false), Text: z.string().trim().max(3000).catch(""),
  quoted_msg_id: z.string().optional(), ChatName: z.string().optional(), Revoked: z.literal(false), DeletedForMe: z.literal(false),
  IsForwarded: z.boolean(), ReactionToID: z.literal(""), MediaType: z.string().optional(),
});
// None of these can end a request: a message its author took back, a reaction, or one from the user.
const silent = [z.object({ Revoked: z.literal(true) }), z.object({ ReactionToID: z.string().min(1) }), z.object({ FromMe: z.literal(true) })];
const unread = "They wrote something new that Kite can’t read completely, so nothing was sent. Check the group.";
const pageSize = 1000;

export function whatsapp(run = wacli()): GroupChat {
  async function data(args: string[], signal?: AbortSignal) {
    const result = await run(args, signal);
    return z.object({ success: z.literal(true), data: z.unknown() }).parse(result).data;
  }
  return {
    async account(signal) {
      try {
        const status = await data(["--read-only", "auth", "status"], signal);
        return z.object({ authenticated: z.literal(true), linked_jid: z.string().min(1) }).parse(status).linked_jid;
      } catch { throw new Error("Check that wacli is installed and linked to your account."); }
    },
    async read(group, signal, since) {
      const range = since ? ["--limit", String(pageSize), "--sender", since.author, "--after", new Date(since.at - 1000).toISOString()] : ["--limit", "100"];
      const page = await data(["--read-only", "messages", "list", "--chat", group, ...range], signal);
      const rows = z.object({ messages: z.array(z.unknown()).nullable() }).parse(page).messages ?? [];
      if (since && rows.length >= pageSize) throw new SourceError(unread);
      // wacli lists the newest first.
      return rows.reverse().flatMap(row => {
        const m = message.safeParse(row).data;
        const here = m?.ChatJID === group;
        const request = here && m.MsgID === since?.id;
        // The user can’t see media on the card. wacli writes “[Audio]” for a voice note.
        const readable = here && (since ? request || !m.MediaType : m.MediaType !== "audio" && !m.IsForwarded);
        const text = readable ? m.Text : "";
        if (since && !request && !text && !silent.some(kind => kind.safeParse(row).success)) throw new SourceError(unread);
        return here ? [{ id: m.MsgID, author: m.SenderJID, at: Date.parse(m.Timestamp), text, quoted: m.quoted_msg_id, chat: m.ChatName || undefined }] : [];
      });
    },
    async reply(group, id, text) {
      const result = await data(["send", "text", "--to", group, "--reply-to", id, "--message", text, "--no-preview"]);
      return z.object({ sent: z.literal(true), to: z.literal(group), id: z.string().min(1) }).parse(result).id;
    },
  };
}
