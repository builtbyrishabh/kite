export interface Listing {
  externalId: string;
  company: string;
  title: string;
  url: string;
  applyUrl?: string;
  location: string;
  workMode: "remote" | "hybrid" | "onsite" | "unknown";
  kind: "full-time" | "contract" | "part-time" | "internship" | "unknown";
  description: string;
  skills: string[];
  publishedAt?: string; // ISO 8601
  updatedAt?: string;
  expiresAt?: string;
  eligibleCountries?: string[]; // ISO 3166-1 alpha-2
  utcOffsets?: number[]; // UTC hours
  salary?: { currency: string; min?: number; max?: number; period: "year" | "month" | "hour" | "project" };
}

export interface JobSource {
  id: string;
  name: string;
  website: string;
  fetch(signal: AbortSignal): Promise<Listing[]>;
  // A null response means the provider explicitly removed the listing.
  verify?(externalId: string, signal: AbortSignal): Promise<Listing | null>;
}

export interface ProviderStatus {
  ready: boolean;
  message: string;
}

export interface AgentRequest {
  instructions: string;
  input: unknown;
  schema: Record<string, unknown>;
  model?: string;
}

export type AgentEvent = "started" | "working" | "completed";
export interface AgentProvider {
  id: string;
  name: string;
  status(): Promise<ProviderStatus>;
  run(request: AgentRequest, signal: AbortSignal, onEvent?: (event: AgentEvent) => void): Promise<unknown>;
}

export interface Mail {
  to: string;
  subject: string;
  body: string;
}

export interface MailReceipt {
  id: string;
  threadId?: string;
}

export interface MailAdapter {
  mode: "emulator" | "live";
  sendDigest(message: Mail, signal: AbortSignal): Promise<MailReceipt>;
  createDraft(message: Mail, signal: AbortSignal): Promise<MailReceipt>;
}
