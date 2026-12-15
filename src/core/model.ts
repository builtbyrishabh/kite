import { z } from "zod";
import type { Listing, ProviderStatus } from "./ports.ts";
import type { Review } from "./review.ts";

const line = z.string().trim().min(1).max(140).regex(/^[^\r\n]+$/);
const tags = z.array(line).max(60);
const id = z.string().regex(/^[\w-]{1,80}$/);
export const profileSchema = z.strictObject({
  name: line,
  headline: line,
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
  years: z.int().min(0).max(80),
  skills: tags.min(1),
  evidence: z.array(z.string().trim().min(1).max(1200)).max(25),
  excludedCompanies: z.array(line).max(3000),
  resumeName: z.string().max(255),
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
  writer: { name: "Writer", job: "Drafts a note from one confirmed example of your work.", skill: "Application writing" },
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
  searches: z.array(searchSchema).min(1).max(20).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  agents: z.record(z.enum(Object.keys(roles) as Role[]), agentSchema),
  intervalHours: z.int().min(1).max(168),
  notify: z.boolean(),
  email: z.boolean(),
  dailyDrafts: z.int().min(0).max(5),
});
export type Settings = z.infer<typeof settingsSchema>;
export type Agent = z.infer<typeof agentSchema>;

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
    profile: {
      name: sample ? "Alex" : "",
      headline: "Full-stack engineer building AI products",
      country: "IN", years: 3, skills: ["TypeScript", "Next.js", "Node.js", "React", "PostgreSQL", "AI agents", "RAG"],
      evidence: sample ? [
        "I built a TypeScript search assistant that links every answer to a source.",
        "I built a Next.js dashboard for monitoring AI workflows and retrying failed tasks.",
      ] : [],
      resumeName: "", excludedCompanies: [],
    },
    searches: [search, {
      ...search, id: "freelance", name: "Freelance projects", kind: "projects",
      titles: [...search.titles, "TypeScript", "Next.js", "workflow", "automation", "web developer", "freelance", "AI", "LLM"],
    }],
    agents: {
      recruiter: { ...common, skills: ["concise"] }, scout: { ...common, skills: ["constraints"], autonomy: "automatic" }, researcher: { ...common, skills: ["constraints"] },
      writer: { ...writing, skills: ["concise", "proof"] }, reviewer: { ...writing, skills: ["constraints"] },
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
export const stageSchema = z.enum(["new", "applied", "reply", "interview", "offer", "closed"]);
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
  saved: boolean;
  notes: string;
  draft?: Draft;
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

export type Activity = { at: number; title: string; detail: string; error?: boolean };
export type Chat = { context: string; question: string; answer: string; at: number };
export type Provider = ProviderStatus & { id: string; name: string };

export type Snapshot = {
  configured: boolean;
  demo: boolean;
  settings: Settings;
  jobs: Opportunity[];
  scans: Scan[];
  inbox: Notice[];
  activity: Activity[];
  chat: Chat[];
  providers: Provider[];
  mail: { mode: "emulator" | "live" | "unavailable"; managed: boolean; recipient?: string; message: string };
  busy: string;
  nextScan: number | null;
  deliveries: { key: string; at: number; status: string; label: string }[];
};
