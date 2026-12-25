import { fingerprint, type Review } from "./review.ts";

export interface Outgoing {
  id: string;
  kind: "pitch" | "application" | "reply";
  owner: { type: "prospect" | "opening"; id: string };
  label: string;
  to: string;
  source: string;
  version: string;
  messages: { subject: string; body: string; after: number }[];
  attachments: boolean;
  resumeId?: string;
  proof: string;
  review?: Review;
  state: "waiting" | "approved" | "active" | "done" | "stopped";
  approval?: { fingerprint: string; at: number; sendAt: number };
  sent: { at: number; id: string }[];
  thread?: string;
  stopped?: string;
  createdAt: number;
}

export function outgoingFingerprint(item: Outgoing, binding: string | undefined) {
  return fingerprint([
    item.to, item.messages.map(({ subject, body, after }) => [subject, body, after]),
    item.attachments, item.resumeId, binding, item.thread, item.version,
  ]);
}
