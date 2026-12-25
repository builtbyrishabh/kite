import { z } from "zod";
import type { Lead, ThreadState } from "../ports.ts";

export interface Prospect {
  id: string;
  company: string;
  website: string;
  signal: Lead["signal"];
  source: { id: string; name: string };
  firstSeen: number;
  lastSeen: number;
  score: number;
  reasons: string[];
  research?: { need: string; quote: string; page: string; at: number };
  country?: { code: string; quote: string; page: string };
  contact?: { to: string; page: string } | { form: string };
  outgoing?: string;
  draft?: { subject: string; body: string; at: number }; // In stage "ready" without an outgoing email, the user sends this
  contactedAt?: number; // When the user confirmed sending a message themselves
  manual?: string; // Why Kite doesn’t email this company itself
  answer?: string;
  decide?: string[]; // What the drafted answer leaves to the user, such as a price or a date
  reply?: ThreadState["latest"];
  stage: "found" | "drafting" | "ready" | "contacted" | "replied" | "won" | "held" | "closed";
  held?: string;
  attempts?: number[]; // Every start that spends today's budget, even if it failed
  retryAt?: number; // After a failure, Kite leaves this company alone until then
}

export const tags = z.array(z.string().trim().min(1).max(140).regex(/^[^\r\n]+$/)).max(60);
export const clientsSchema = z.strictObject({
  enabled: z.boolean(),
  offer: z.string().trim().max(600),
  keywords: tags,
  address: z.string().trim().max(200).overwrite(text => text.replace(/\s*\n\s*/g, "\n")), // One block at the end of each email
  perDay: z.int().min(1).max(5).default(3),
});

export function defaultClients(): z.output<typeof clientsSchema> {
  return clientsSchema.parse({ enabled: false, offer: "", keywords: [], address: "" });
}
