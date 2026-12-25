import { z } from "zod";
import type { CommunityLead } from "./leads.ts";
import type { WebHit } from "./ports.ts";
import { publicOpeningUrl } from "./opening-key.ts";

export const boardSchema = z.strictObject({
  platform: z.enum(["ashby", "greenhouse"]),
  slug: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
  company: z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u),
});
export type Board = z.infer<typeof boardSchema>;

export function boardId(board: Pick<Board, "platform" | "slug">) {
  return board.platform + "-" + board.slug.toLowerCase();
}

// Recognize the board behind a public vacancy. Never fetch a user-supplied URL.
export function boardFromURL(raw: string): Board | undefined {
  raw = raw.trim();
  if (!publicOpeningUrl(raw) || /^https:\/\/[^/?#]*:/i.test(raw)) return;
  const url = new URL(raw);
  const ashby = url.hostname === "jobs.ashbyhq.com";
  if (!ashby && !["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(url.hostname)) return;
  const slug = url.pathname.split("/")[1];
  if (!slug || /^(?:embed|api|jobs|application|login|account|oauth)$/i.test(slug)) return;
  return boardSchema.safeParse({ platform: ashby ? "ashby" : "greenhouse", slug, company: slug }).data;
}

// Match an indexed vacancy to its board record across tracking links and aliases.
export function boardVacancyKey(raw: string) {
  const board = boardFromURL(raw);
  if (!board) return;
  const path = new URL(raw).pathname;
  const id = board.platform === "greenhouse" ? /^\/[\w-]+\/jobs\/([1-9]\d{0,15})\/?$/.exec(path)?.[1]
    : /^\/[\w-]+\/([\w-]+)(?:\/application)?\/?$/.exec(path)?.[1];
  if (!id || /^(?:application|jobs|login|account|oauth)$/i.test(id)) return;
  return boardId(board) + "/" + id;
}

export const communityName = z.string().trim().regex(/^[a-zA-Z0-9_]{2,21}$/)
  .refine(s => !/^(?:all|popular|random|myrandom|randnsfw|friends|mod)$/i.test(s));
export const channelsSchema = z.array(communityName).max(5)
  .refine(rows => new Set(rows.map(name => name.toLowerCase())).size === rows.length);
export const boardsSchema = z.array(boardSchema).max(12)
  .refine(rows => new Set(rows.map(boardId)).size === rows.length);

export type CommunityReview = {
  id: string;
  at: number;
  channels: { name: string; count: number; error?: string }[];
  leads: CommunityLead[];
};

// Keep community access separate and look for official pages, not personal directories.
export const excludedSearchDomains = [
  "reddit.com", "redd.it", "redditmedia.com", "redditstatic.com", "redditinc.com", "reddithelp.com", "reddit.app.link",
  "linkedin.com", "lnkd.in", "x.com", "twitter.com", "t.co", "facebook.com", "fb.me", "instagram.com", "threads.net",
  "threads.com", "tiktok.com", "bsky.app", "mastodon.social", "youtube.com", "youtu.be", "discord.com", "discord.gg",
  "rocketreach.co", "zoominfo.com", "apollo.io", "contactout.com", "hunter.io", "signalhire.com", "lusha.com",
  "theorg.com", "crunchbase.com", "pitchbook.com", "whitepages.com", "peopledatalabs.com", "spokeo.com",
  "bit.ly", "tinyurl.com", "linktr.ee", "t.me", "wa.me",
];

export function publicResult(raw: string) {
  // URL.port removes an explicit :443. Check the original authority as well.
  if (!publicOpeningUrl(raw) || /^https:\/\/[^/?#]*:/i.test(raw) || /@|%40|%25/i.test(raw)) return false;
  const url = new URL(raw);
  const host = url.hostname.replace(/\.$/, "");
  if (excludedSearchDomains.some(domain => host === domain || host.endsWith("." + domain))) return false;
  const route = decodeURIComponent(url.pathname + url.search + url.hash);
  return !/\/\/|[\\\p{Cc}]|\/(?:login|logout|sign[-_]?in|oauth|account|admin|redirect|referral|profiles?|users?)(?:[/?#]|$)/iu.test(route)
    && !/\/(?:u|users?|members?|profiles?|people|persons?|authors?|team)\/[^/?#]/i.test(route)
    && !/[?&#](?:url|redirect|next|return|email|recipient|ref|referral|referrer)=/i.test(route);
}

export const discoveryTerm = z.string().trim().min(2).max(80)
  .regex(/^[\p{L}\p{M}\d .+#&’'/-]+$/u).refine(s => !/https?|www\.|\/\/|(?:\d[ .+/-]*){9}/i.test(s));
export type Intent = "jobs" | "projects" | "team";

export function webQuery(term: string, intent: Intent, role?: string) {
  switch (intent) {
    case "jobs": return term + " hiring (site:jobs.ashbyhq.com OR site:job-boards.greenhouse.io OR site:boards.greenhouse.io)";
    case "projects": return term + ' ("looking for a contractor" OR "seeking a freelancer" OR "request for proposals") -site:reddit.com';
    case "team": return role
      ? '"' + term + '" "' + role + '" ("hiring manager" OR recruiter OR "project owner") -site:linkedin.com -site:reddit.com'
      : '"' + term + '" (leadership OR "our team" OR "hiring manager") -site:linkedin.com -site:reddit.com';
  }
}

export type WebReview = {
  id: string;
  at: number;
  intent: Intent;
  term: string;
  jobId?: string;
  role?: string;
  hits: WebHit[];
};
