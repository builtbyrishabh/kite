import type { Update } from "./update.ts";
import type { Proposal } from "./setup.ts";
import { z } from "zod";
import { channels, draftSchema, settingsSchema, stageSchema } from "./model.ts";
import type { Snapshot } from "./model.ts";
import type { MailPdf } from "./ports.ts";
import { manualOpeningSchema, requestSchema } from "./brief.ts";
import { copySchema } from "./materials.ts";
import { briefLimit } from "./contacts.ts";
import { discoveryTerm } from "./sourcing.ts";
import { publicOpeningUrl } from "./opening-key.ts";

const host = z.string().max(253).regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
const message = z.strictObject({
  subject: z.string().max(180).regex(/^[^\p{Cc}\u2028\u2029]+$/u).regex(/\S/),
  body: z.string().max(3000).regex(/\S/),
  after: z.int().min(0).max(365),
});
const id = z.string().regex(/^[a-z0-9-]{1,80}$/);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const field = z.string().trim().min(1).max(200).regex(/^[^\p{Cc}]+$/u);
export const pdfBytes = z.instanceof(Uint8Array).refine(data =>
  data.byteLength <= 5 * 1024 * 1024 &&
  new TextDecoder().decode(data.subarray(0, 5)) === "%PDF-" &&
  new TextDecoder().decode(data.subarray(-1024)).trimEnd().endsWith("%%EOF"));
export const commands = z.discriminatedUnion("type", [
  manualOpeningSchema,
  z.strictObject({ type: z.literal("findClients") }),
  z.strictObject({ type: z.literal("approve"), sender: z.email().optional(), items: z.array(z.strictObject({
    id: z.uuid(), fingerprint,
  })).min(1).max(20) }),
  z.strictObject({ type: z.literal("undo"), id: z.uuid() }),
  z.strictObject({ type: z.literal("editOutgoing"), id: z.uuid(), version: z.uuid(),
    messages: z.array(message).min(1).max(3).refine(rows => rows.every((row, i) => i ? row.after > 0 : row.after === 0)) }),
  z.strictObject({ type: z.literal("reviewOutgoing"), id: z.uuid(), version: z.uuid() }),
  z.strictObject({ type: z.literal("stopOutgoing"), id: z.uuid() }),
  z.strictObject({ type: z.literal("pause"), paused: z.boolean() }),
  z.strictObject({ type: z.literal("prospect"), id: host, stage: z.enum(["won", "closed", "found", "contacted", "ready"]) }),
  z.strictObject({ type: z.literal("openProspect"), id: host, target: z.enum(["website", "signal", "contact"]) }),
  z.strictObject({ type: z.literal("readBrief"), provider: id, text: z.string().max(briefLimit).regex(/\S/) }),
  z.strictObject({ type: z.literal("contact"), id, person: z.strictObject({
    name: field.regex(/^[\p{L}\p{M}.'’ -]+$/u), role: field.regex(/^[^@\d]+$/),
    url: z.string().trim().max(2000).refine(publicOpeningUrl), verified: z.literal(true),
  }).nullable() }),
  z.strictObject({ type: z.literal("writeIntro"), id, version: z.uuid().optional() }),
  z.strictObject({ type: z.literal("editIntro"), id, version: z.uuid(), ...draftSchema.pick({ subject: true, body: true }).shape }),
  z.strictObject({ type: z.literal("reviewIntro"), id, version: z.uuid() }),
  z.strictObject({ type: z.literal("followedUp"), id }),
  z.strictObject({ type: z.literal("saveBrief"), id, request: requestSchema, version: z.uuid().optional(), keep: z.boolean().optional(), includeIntro: z.boolean().optional() }),
  z.strictObject({ type: z.literal("prepareMaterials"), id, request: requestSchema, version: z.uuid().optional(), keep: z.boolean().optional(), includeIntro: z.boolean().optional() }),
  z.strictObject({ type: z.literal("editMaterials"), id, version: z.uuid(), copy: copySchema }),
  z.strictObject({ type: z.literal("reviewMaterials"), id, version: z.uuid() }),
  z.strictObject({ type: z.literal("downloadMaterials"), id, version: z.uuid(), fingerprint: z.string().length(64),
    part: z.enum(["letter", "cv", "both"]), letterFirst: z.boolean().optional() }),
  z.strictObject({ type: z.literal("applicationResume"), file: z.strictObject({
    name: z.string().max(255).regex(/^[^/\\\p{Cc}]+\.pdf$/iu), bytes: pdfBytes,
  }).nullable() }),
  z.strictObject({ type: z.literal("configure"), settings: settingsSchema }),
  z.strictObject({ type: z.literal("track"), company: field, title: field, url: z.string().trim().max(2000),
    channel: z.enum(channels), notes: z.string().trim().max(6000),
    stage: stageSchema.exclude(["new", "closed"]), at: z.int().positive() }),
  z.strictObject({ type: z.literal("scan") }),
  z.strictObject({ type: z.literal("scanCommunities") }),
  z.strictObject({ type: z.literal("screenLeads"), json: z.string().trim().min(1).max(200_000).nullable() }),
  z.strictObject({ type: z.literal("searchWeb"), intent: z.enum(["jobs", "projects", "team"]), term: discoveryTerm, id: id.optional(), role: discoveryTerm.optional(), browser: z.literal(true).optional() }),
  z.strictObject({ type: z.literal("openResult"), session: z.uuid(), index: z.int().nonnegative() }),
  // Two separate permissions. Without a résumé or a group it ends.
  z.strictObject({ type: z.literal("emailApplications"), resumeId: z.uuid().nullable() }),
  z.strictObject({ type: z.literal("watchGroup"), group: z.string().regex(/^\d{5,24}(?:-\d{5,18})?@g\.us$/).nullable() }),
  z.strictObject({ type: z.literal("pollGroup") }),
  z.strictObject({ type: z.literal("sendReply"), id, fingerprint }),
  z.strictObject({ type: z.literal("endConversation"), id, fingerprint: fingerprint.optional() }),
  z.strictObject({ type: z.literal("publicPosts"), examples: z.array(z.string().min(1).max(1200)).max(25) }),
  z.strictObject({ type: z.literal("cancel") }),
  z.strictObject({ type: z.literal("providers") }),
  z.strictObject({ type: z.literal("saved"), id, saved: z.boolean() }),
  z.strictObject({ type: z.literal("stage"), id, stage: stageSchema, at: z.int().positive().optional() }),
  z.strictObject({ type: z.literal("notes"), id, notes: z.string().max(6000) }),
  z.strictObject({ type: z.literal("recheck"), id }),
  z.strictObject({ type: z.literal("analyze"), id, role: z.enum(["researcher", "scout"]) }),
  z.strictObject({ type: z.literal("write"), id, revise: z.boolean().optional() }),
  z.strictObject({ type: z.literal("edit"), id, draft: draftSchema }),
  z.strictObject({ type: z.literal("review"), id }),
  z.strictObject({ type: z.literal("applicationFiles"), id, fingerprint: z.string().length(64), resumeId: z.uuid() }),
  z.strictObject({ type: z.literal("mailDraft"), id, to: z.email(), fingerprint: z.string().length(64), resumeId: z.uuid().optional() }),
  z.strictObject({ type: z.literal("digest"), id }),
  z.strictObject({ type: z.literal("read"), id }),
  z.strictObject({ type: z.literal("chat"), question: z.string().trim().min(1).max(2000), id: id.optional() }),
  z.strictObject({ type: z.literal("open"), id, target: z.enum(["apply", "listing", "source", "contact"]) }),
]);

export type Command = z.infer<typeof commands>;
export type ActionResult = { proposal?: Proposal; error?: string; openingId?: string; documents?: [MailPdf] | [MailPdf, MailPdf] };
export type MailSettings = { apiKey: string; userId: string; connectedAccountId: string; digestRecipient: string };
export type DiscoveryConnection =
  | { platform: "reddit"; credentials: { clientId: string; clientSecret: string; username: string; approved: true } | null }
  | { platform: "web"; credentials: { apiKey: string } | null };
export type API = {
  discovery(value: DiscoveryConnection): Promise<{ error?: string }>;
  mail(value: MailSettings | null): Promise<{ error?: string }>;
  workspace(demo: boolean): Promise<{ error?: string }>;
  snapshot(): Promise<Snapshot & { version: number }>;
  snapshot(have?: number): Promise<Update>;
  act(command: Command): Promise<ActionResult>;
  onChange(listener: () => void): () => void;
};
