export interface Listing {
  externalId: string;
  company: string;
  title: string;
  url: string;
  applyUrl?: string;
  invitation?: string; // Explicit application address, never included in specialist prompts.
  location: string;
  workMode: "remote" | "hybrid" | "onsite" | "unknown";
  kind: "full-time" | "contract" | "part-time" | "internship" | "unknown";
  description: string;
  skills: string[];
  form?: {
    questions: { text: string; required: boolean; limit?: number }[];
    manual: number;
    letter?: "required" | "optional";
    cv?: "required" | "optional";
  };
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
  // Restore detail-only fields when a board returns an unchanged summary.
  complete?(listing: Listing, previous: Pick<Listing, "company" | "publishedAt" | "updatedAt" | "expiresAt" | "form">): Listing;
  // A null response means the provider explicitly removed the listing.
  verify?(externalId: string, signal: AbortSignal): Promise<Listing | null>;
}

// A company with a current, public reason to buy. Not a job application.
export interface Lead {
  company: string;
  website: string; // HTTPS origin
  signal: { kind: "launch" | "hiring"; text: string; url: string; at: string }; // ISO 8601
}

export interface LeadSource {
  id: string;
  name: string;
  website: string;
  fetch(signal: AbortSignal): Promise<Lead[]>;
}

// Community posts stay in memory. They never become saved jobs or agent input.
export interface CommunityPost {
  id: string;
  channel: string;
  title: string;
  text: string;
  url: string;
  publishedAt: string;
}

export interface CommunitySource {
  read(channel: string, signal: AbortSignal): Promise<CommunityPost[]>;
}

// Only adapter messages explicitly written for the user may leave a connection.
export class SourceError extends Error {}

export interface WebHit {
  title: string;
  url: string;
  description: string;
}

export interface WebSearch {
  search(query: string, signal: AbortSignal): Promise<WebHit[]>;
}

// One public page of a company's own website, reduced to what a reader sees.
export interface SitePage {
  url: string;
  title: string;
  text: string; // Complete, so a request not to be contacted is never cut off. Can be long.
  emails: string[]; // Addresses published on this page, lower case
  links: { text: string; url: string }[]; // Same site only
}

export interface SiteReader {
  read(url: string, signal: AbortSignal): Promise<SitePage>;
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
  status(signal?: AbortSignal): Promise<ProviderStatus>;
  run(request: AgentRequest, signal: AbortSignal, onEvent?: (event: AgentEvent) => void): Promise<unknown>;
}

export interface MailPdf {
  name: string;
  bytes: Uint8Array;
}

// A failure before the provider receives a mail request is distinct from a lost receipt.
export class MailNotSent extends Error {
  retryAfter?: number;
  constructor(message: string, retryAfter?: number) {
    super(message);
    this.retryAfter = retryAfter;
  }
}

export interface Letter {
  name: string;
  headline: string;
  company: string;
  role: string;
  body: string;
  date: string;
}

export interface CvDocument {
  name: string;
  contact: string;
  headline: string;
  summary: string;
  skills: string[];
  experience: { heading: string; bullets: string[] }[];
  projects: string[];
  education: string[];
}

export interface Mail {
  to: string;
  subject: string;
  body: string;
}

// The résumé and the cover letter
export type MailPdfs = [MailPdf, MailPdf];

// A file that the provider already holds, under its own ID
export interface MailFile {
  name: string;
  id: string;
}

export interface MailReceipt {
  id: string;
  threadId?: string;
}

// "unclear" is spam or a report that no rule explains. It ends the follow-ups but is nobody's answer.
export type ThreadStatus = "reply" | "screening" | "bounced" | "declined" | "optout" | "unclear" | "acknowledged" | "none";

export interface ThreadState {
  status: ThreadStatus;
  latest?: { id: string; at: number; from: string; text: string };
  optouts?: string[]; // The address of everyone who asked to be left alone
}

export interface MailAdapter {
  mode: "emulator" | "live";
  // The address of the connected account, as the provider reports it.
  account(signal: AbortSignal): Promise<string>;
  readThread(thread: string, signal: AbortSignal): Promise<ThreadState>;
  // Uploading takes long and can be cancelled. Sending is a single request that can’t.
  upload(files: MailPdfs, signal: AbortSignal): Promise<MailFile[]>;
  sendOutreach(message: Mail, files?: MailFile[]): Promise<MailReceipt>;
  reply(thread: string, message: Mail): Promise<MailReceipt>;
  deliveryFailures(targets: { to: string; since: number }[], signal: AbortSignal): Promise<Set<string>>;
  sendDigest(message: Mail, signal: AbortSignal): Promise<MailReceipt>;
  createDraft(message: Mail, signal: AbortSignal, files?: MailPdfs): Promise<MailReceipt>;
}

export interface GroupMessage {
  id: string;
  author: string;
  at: number;
  text: string;
  quoted?: string;
  chat?: string; // Name of the group
}

export interface GroupChat {
  account(signal: AbortSignal): Promise<string>;
  // The latest messages, or a request and everything its author wrote since, oldest first. A message that Kite can’t read
  // completely has no text. After a request it is a SourceError instead, because nothing may be left out silently then.
  read(group: string, signal: AbortSignal, since?: Pick<GroupMessage, "id" | "author" | "at">): Promise<GroupMessage[]>;
  reply(group: string, id: string, text: string): Promise<string>;
}

export interface Publisher {
  member: string;
  publish(text: string, signal: AbortSignal): Promise<string>;
}
