import { z } from "zod";
import { draftSchema, settingsSchema, stageSchema } from "./model.ts";
import type { Snapshot } from "./model.ts";

const id = z.string().regex(/^[a-z0-9-]{1,80}$/);
export const commands = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("configure"), settings: settingsSchema }),
  z.strictObject({ type: z.literal("scan") }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({ type: z.literal("providers") }),
  z.strictObject({ type: z.literal("saved"), id, saved: z.boolean() }),
  z.strictObject({ type: z.literal("stage"), id, stage: stageSchema }),
  z.strictObject({ type: z.literal("notes"), id, notes: z.string().max(6000) }),
  z.strictObject({ type: z.literal("recheck"), id }),
  z.strictObject({ type: z.literal("analyze"), id, role: z.enum(["researcher", "scout"]) }),
  z.strictObject({ type: z.literal("write"), id, revise: z.boolean().optional() }),
  z.strictObject({ type: z.literal("edit"), id, draft: draftSchema }),
  z.strictObject({ type: z.literal("review"), id }),
  z.strictObject({ type: z.literal("mailDraft"), id, to: z.email(), fingerprint: z.string().length(64) }),
  z.strictObject({ type: z.literal("digest"), id }),
  z.strictObject({ type: z.literal("read"), id }),
  z.strictObject({ type: z.literal("chat"), question: z.string().trim().min(1).max(2000), id: id.optional() }),
  z.strictObject({ type: z.literal("open"), id, target: z.enum(["apply", "listing", "source"]) }),
]);

export type Command = z.infer<typeof commands>;
export type MailSettings = { apiKey: string; userId: string; connectedAccountId: string; digestRecipient: string };
export type API = {
  mail(value: MailSettings | null): Promise<{ error?: string }>;
  workspace(demo: boolean): Promise<{ error?: string }>;
  snapshot(): Promise<Snapshot>;
  act(command: Command): Promise<{ error?: string }>;
  onChange(listener: () => void): () => void;
};
