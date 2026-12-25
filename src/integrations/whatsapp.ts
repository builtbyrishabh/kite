import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { GroupChat } from "../core/ports.ts";
import { environment } from "./agents/process.ts";

const execute = promisify(execFile);
async function cli(args: string[], signal: AbortSignal): Promise<unknown> {
  const { stdout } = await execute("wacli", ["--json", ...args], {
    env: environment(), signal, timeout: 25_000, maxBuffer: 4_000_000,
  });
  return JSON.parse(stdout);
}

const message = z.object({
  ChatJID: z.string(), MsgID: z.string().regex(/^[\w-]+$/), SenderJID: z.string().min(1),
  Timestamp: z.iso.datetime({ offset: true }), FromMe: z.literal(false), Text: z.string().trim().min(1).max(3000),
  quoted_msg_id: z.string().optional(), ChatName: z.string().optional(), Revoked: z.literal(false), DeletedForMe: z.literal(false),
  IsForwarded: z.literal(false), ReactionToID: z.literal(""),
});

export function whatsapp(run = cli): GroupChat {
  async function data(args: string[], signal: AbortSignal) {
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
    async read(group, signal, after) {
      const range = after === undefined ? ["--limit", "100"] : ["--limit", "1000", "--after", new Date(after).toISOString()];
      const page = await data(["--read-only", "messages", "list", "--chat", group, ...range], signal);
      return (z.object({ messages: z.array(z.unknown()).nullable() }).parse(page).messages ?? []).flatMap(row => {
        const m = message.safeParse(row).data;
        if (!m || m.ChatJID !== group) return [];
        return [{ id: m.MsgID, author: m.SenderJID, at: Date.parse(m.Timestamp), text: m.Text, quoted: m.quoted_msg_id, chat: m.ChatName || undefined }];
      });
    },
    async reply(group, id, text, signal) {
      const result = await data(["send", "text", "--to", group, "--reply-to", id, "--message", text, "--no-preview"], signal);
      return z.object({ sent: z.literal(true), to: z.literal(group), id: z.string().min(1) }).parse(result).id;
    },
  };
}
