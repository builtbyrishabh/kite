import { clientsSchema, defaultClients, tags, type Prospect } from "./clients/model.ts";
import type { Outgoing } from "./outbox.ts";
import { z } from "zod";
import type { Listing, ProviderStatus } from "./ports.ts";
import type { Review } from "./review.ts";
import type { MaterialRequest } from "./brief.ts";
import type { Materials } from "./materials.ts";
import type { AgentReview } from "./agent-leads.ts";
import type { Introduction } from "./introduction.ts";
import { boardsSchema, channelsSchema, discoveryTerm, type CommunityReview, type WebReview } from "./sourcing.ts";

export const dailySends = 5; // Across all channels in a rolling 24 hours.
const line = tags.element;
const id = z.string().regex(/^[\w-]{1,80}$/);
const cvLine = (length: number) => z.string().trim().min(1).max(length).regex(/^[^\p{Cc}]+$/u);
export const cvSchema = z.strictObject({
  contact: z.string().trim().max(320).regex(/^[^\p{Cc}]*$/u),
  experience: z.array(z.strictObject({
    heading: cvLine(200),
    bullets: z.array(cvLine(500)).min(1).max(8),
  })).max(8),
  education: z.array(cvLine(200)).max(4),
});
export const profileSchema = z.strictObject({
  name: line,
  headline: line,
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/).overwrite(code => code === "UK" ? "GB" : code),
  years: z.int().min(0).max(80),
  skills: tags.min(1),
  evidence: z.array(z.string().trim().min(1).max(1200)).max(25),
  excludedCompanies: z.array(line).max(3000),
  resumeName: z.string().max(255),
  cv: cvSchema.optional(),
});
export type Profile = z.infer<typeof profileSchema>;

export const searchSchema = z.strictObject({
  id,
  name: line,
  enabled: z.boolean(),
  kind: z.enum(["jobs", "projects", "any"]),
  publicQuery: z.string().trim().max(60).regex(/^[^@\r\n]*$/).default(""),
  titles: tags.min(1),
  keywords: tags,
  coreSkills: tags,
  exclude: tags,
  remoteOnly: z.boolean(),
  minMonthly: z.int().min(0).max(1_000_000),
  minHourly: z.int().min(0).max(5_000),
  minScore: z.int().min(0).max(100),
});
export type Search = z.infer<typeof searchSchema>;

export const roles = {
  recruiter: { name: "Recruiter", job: "Answers questions about your shortlist and next steps.", skill: "Briefing" },
  scout: { name: "Scout", job: "Finds openings and checks the requirements against your search.", skill: "Qualification" },
  researcher: { name: "Researcher", job: "Extracts expectations and risks with quotes from the listing.", skill: "Source analysis" },
  writer: { name: "Writer", job: "Writes cover letters, form answers and short notes from confirmed work.", skill: "Application writing" },
  cv: { name: "CV writer", job: "Selects relevant skills, work and projects for one opening. Runs only when requested.", skill: "Résumé tailoring" },
  reviewer: { name: "Reviewer", job: "Compares each draft to the role and your confirmed facts.", skill: "Fact checking" },
} as const;
export type Role = keyof typeof roles;

export const skills = {
  concise: { name: "Concise writing", text: "Prefer short sentences. Avoid jargon and unnecessary words." },
  constraints: { name: "Check constraints", text: "Pay particular attention to timezone, location, budget, start dates and experience gaps." },
  proof: { name: "Demonstrate the work", text: "Prefer one specific example with a link to public work if supplied. Do not invent a link." },
} as const;
export type Skill = keyof typeof skills;
const agentSchema = z.strictObject({
  provider: id,
  skills: z.array(z.enum(Object.keys(skills) as Skill[])).max(3),
  model: z.string().trim().max(120).regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9._:[\]+-]*)?$/),
  instructions: z.string().trim().max(2000),
  access: z.array(z.enum(["profile", "listing", "evidence"])).max(3),
  autonomy: z.enum(["off", "manual", "automatic"]),
});

export const settingsSchema = z.strictObject({
  profile: profileSchema,
  clients: clientsSchema.default(defaultClients),
  boards: boardsSchema.default([]),
  communities: channelsSchema.default([]),
  jobicyQuery: discoveryTerm.optional(),
  searches: z.array(searchSchema).min(1).max(20).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  agents: z.record(z.enum(Object.keys(roles) as Role[]), agentSchema),
  intervalHours: z.int().min(1).max(168),
  notify: z.boolean(),
  email: z.boolean(),
  dailyDrafts: z.int().min(0).max(5),
});
export type Settings = z.infer<typeof settingsSchema>;
export type Agent = z.infer<typeof agentSchema>;

// Old workspaces have five specialists. Inherit the chosen subscription and
// access, without enabling a disabled writer or scheduling a new task.
export function readSettings(value: unknown): Settings {
  if (value && typeof value === "object" && "agents" in value) {
    const agents = value.agents;
    if (agents && typeof agents === "object" && "writer" in agents && !("cv" in agents)) {
      const writer = agentSchema.parse(agents.writer);
      const cv = { ...writer, instructions: "", autonomy: writer.autonomy === "off" ? "off" : "manual" };
      return settingsSchema.parse({ ...value, agents: { ...agents, cv } });
    }
  }
  return settingsSchema.parse(value);
}

export function initialSettings(provider: string, sample: boolean): Settings {
  const search: Search = {
    id: "engineering", name: "AI engineering", enabled: true, kind: "jobs", publicQuery: "",
    titles: ["full stack", "fullstack", "AI engineer", "applied AI", "product engineer", "software engineer", "AI developer", "AI agent", "frontend", "backend"],
    coreSkills: ["TypeScript", "Next.js", "Node.js"],
    keywords: ["AI", "LLM", "agents", "agentic", "RAG", "GPT", "language model"],
    exclude: ["Android", "iOS", "Java", "Python", "mobile developer", "AI trainer", "QA", "Test Automation", "Salesforce", "AI Training", "React Native", "DevOps"],
    remoteOnly: true, minMonthly: 4000, minHourly: 40, minScore: 70,
  };
  const common: Agent = { provider, skills: [], model: "", instructions: "", access: ["listing", "profile"], autonomy: "manual" };
  const writing: Agent = { ...common, access: ["listing", "profile", "evidence"], autonomy: "automatic" };
  return {
    clients: sample ? {
      ...defaultClients(), enabled: true, offer: "I build AI search tools and dashboards for software teams.",
      keywords: ["TypeScript", "AI", "Next.js"], address: "42 Kite Lane, Example City, IN 000000", perDay: 4,
    } : defaultClients(),
    boards: [], communities: sample ? ["forhire", "remotejobs"] : [],
    profile: {
      name: sample ? "Alex" : "",
      headline: "Full-stack engineer building AI products",
      country: "IN", years: 3, skills: ["TypeScript", "Next.js", "Node.js", "React", "PostgreSQL", "AI agents", "RAG"],
      evidence: sample ? [
        "I built a TypeScript search assistant that links every answer to a source.",
        "I shipped a Next.js dashboard that let operators find failed AI workflows and retry individual tasks.",
      ] : [],
      cv: sample ? {
        contact: "alex@example.test · https://example.test/work",
        experience: [
          { heading: "Software Engineer · Northwind Labs · 2024–present", bullets: [
            "Built a Next.js dashboard so operators could inspect failed runs and retry a single task.",
            "Added TypeScript tests that replayed interrupted workflows before release.",
          ] },
          { heading: "Developer · Pine Studio · 2023–2024", bullets: [
            "Built a React search interface that linked answers to the original reference pages.",
          ] },
        ],
        education: ["BSc Computer Science · Lakeside College"],
      } : undefined,
      resumeName: "", excludedCompanies: [],
    },
    searches: [search, {
      ...search, id: "freelance", name: "Freelance projects", kind: "projects",
      titles: [...search.titles, "TypeScript", "Next.js", "workflow", "automation", "web developer", "freelance", "AI", "LLM"],
    }],
    agents: {
      recruiter: { ...common, skills: ["concise"] }, scout: { ...common, skills: ["constraints"], autonomy: "automatic" }, researcher: { ...common, skills: ["constraints"], autonomy: "automatic" },
      writer: { ...writing, skills: ["concise", "proof"] }, reviewer: { ...writing, skills: ["constraints"] },
      cv: { ...writing, autonomy: "manual", skills: ["concise"] },
    },
    intervalHours: 6, notify: true, email: false, dailyDrafts: 0,
  };
}

export type Fit = {
  searchId: string;
  score: number;
  stretch: boolean;
  reasons: string[];
  concerns: string[];
  skills: string[];
  bucket: "strong" | "check";
};
export const channels = ["Employer form", "Email", "Freelance network", "Client pitch", "Community reply"] as const;
export const stageSchema = z.enum(["new", "applied", "pitch", "network", "screening", "reply", "interview", "offer", "paid", "bounced", "declined", "closed"]);
export type Stage = z.infer<typeof stageSchema>;

export const draftSchema = z.strictObject({
  subject: z.string().trim().min(1).max(180).regex(/^[^\r\n]+$/),
  body: z.string().trim().min(1).max(5000),
  quote: z.string().trim().min(1).max(600),
  proof: z.string().trim().min(1).max(1200),
});
export type Draft = z.infer<typeof draftSchema>;

export interface Opportunity extends Listing {
  id: string;
  source: { id: string; name: string; website: string; checkable: boolean };
  verifiedAt?: number;
  verificationFailed?: boolean;
  withdrawn?: boolean;
  announcedAt?: number;
  firstSeen: number;
  lastSeen: number;
  matches: Fit[];
  stage: Stage;
  stageAt: number;
  sentThread?: { id: string; binding: string; to?: string; acknowledged?: boolean; unclear?: boolean; checkWarned?: boolean };
  saved: boolean;
  notes: string;
  contact?: { name: string; role: string; url: string; confirmedAt: number };
  manualOutreach?: boolean;
  introPending?: boolean;
  introduction?: Introduction;
  followUp?: Introduction;
  followedUpAt?: number;
  draft?: Draft;
  automaticDraft?: boolean;
  materials?: Materials;
  hold?: { request: MaterialRequest; question?: string; retry?: boolean; keep?: boolean; includeIntro?: boolean };
  review?: Review;
  insights?: Partial<Record<"scout" | "researcher", { summary: string; quote: string; questions: string[] }>>;
}

export interface Scan {
  id: string;
  at: number;
  finished?: number;
  state: "running" | "completed" | "partial" | "failed" | "cancelled";
  total: number;
  added: number;
  strong: number;
  excluded: Record<string, number>;
  sources: { id: string; name: string; count: number; failed: boolean }[];
}
export interface Notice {
  id: string;
  at: number;
  title: string;
  body: string;
  opportunityIds: string[];
  read: boolean;
}

export type Activity = { at: number; role?: Role; title: string; detail: string; error?: boolean };
export type Chat = {
  context: string; jobId?: string; question: string; answer: string; at: number;
  suggestion?: { id: string; request: MaterialRequest };
  next?: { tab: "contact"; id: string } | { tab: "jobs" | "clients" | "reddit" | "sources" | "agent" };
};
export type Provider = ProviderStatus & { id: string; name: string; checking: boolean };

export type Outreach = {
  paused?: true;
  social?: { member: string; proofs: string[] };
  email?: { binding: string; since: number; resumeId: string };
  group?: { id: string; account: string; since: number; warned?: true }; // Warned: the user knows that Kite can't read it
  accounts?: string[]; // Every WhatsApp account that was allowed
};
export type Conversation = {
  id: string; group: string; author: string; at: number; skill: string;
  status: "open" | "dismissed" | "unknown" | "answered" | "handoff" | "sending"; // "sending" is never stored.
  // Kept only while the user decides. "chat" is the name of the group, "later" what the same person wrote since, oldest first.
  // "fingerprint" covers what the user reads.
  request?: { id: string; author: string; account: string; chat?: string; text: string; reply: string; fingerprint: string;
    later?: { id: string; at: number; text: string }[] };
  lastReply?: string; // The ID of Kite's message
  heard?: string[]; // Messages that quoted it
};

export interface ClientRun extends Pick<Scan, "at" | "finished" | "state" | "sources" | "total" | "added"> {
  id: string;
  ready: number;
  byHand?: number; // Of the ready ones, messages that the user sends
  held: number;
  full?: boolean; // So many emails were unsent that no further company was started
  waitingForAddress?: number; // Companies that Kite emails once the user fills in the postal address
}

export type Snapshot = {
  prospects: Prospect[];
  outbox: (Outgoing & { fingerprint: string; canApprove: boolean; warning?: string })[];
  paused: boolean;
  sentToday: number;
  clientRun?: ClientRun;
  team: Record<Role, { now?: string; last?: { text: string; at: number }; next?: { text: string; at: number } }>;
  discovery: {
    reddit: "off" | "configured" | "locked";
    web: "public" | "configured" | "locked";
    community?: CommunityReview;
    agent?: AgentReview;
    results?: WebReview;
    team?: WebReview;
  };
  applicationResume?: { id: string; name: string };
  outreach: { member?: string; publicExamples: number[]; email: boolean; group?: string; available: boolean; conversations: Conversation[] };
  configured: boolean;
  demo: boolean;
  settings: Settings;
  jobs: Opportunity[];
  scans: Scan[];
  inbox: Notice[];
  activity: Activity[];
  chat: Chat[];
  providers: Provider[];
  mail: { mode: "emulator" | "live" | "unavailable"; managed: boolean;
    account?: string | null; // Null: Kite asked for the address and couldn't read it
    recipient?: string; message: string };
  busy: string;
  nextScan: number | null;
  deliveries: { key: string; at: number; status: string; label: string }[];
};
