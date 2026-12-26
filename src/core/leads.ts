import { z } from "zod";
import { matcher } from "./match.ts";
import type { Fit, Settings } from "./model.ts";
import { clean, companyKey } from "./opening-key.ts";
import type { CommunityPost, Listing } from "./ports.ts";

export interface CommunityLead extends CommunityPost {
  kind: "jobs" | "projects";
  match: Fit;
  evidence: string;
  nextStep: string;
}

const timestamp = z.iso.datetime({ offset: true }).or(z.iso.datetime({ offset: true, precision: -1 }));
const seller = /\b(?:for[- ]hire|hire me|open to work|available for (?:hire|work|projects))\b/i;
const seekingWork = /\b(?:jobs?|work|gigs?|clients?|opportunit(?:y|ies)|roles?|positions?|contracts)\b/i;
const closed = /\b(?:closed|filled|found someone|no longer (?:looking|hiring|accepting)|not hiring|hiring freeze)\b/i;
const unpaid = /\b(?:unpaid|volunteers?|equity[- ]only|only equity|commission[- ]only|no (?:budget|pay)|for free)\b/i;
const discussion = /\b(?:advice|tips|recommendations?|discussion|hiring process|is (?:hard|difficult))\b/i;
const person = /\b(?:someone|somebody|freelancers?|contractors?|consultants?|devs?|developers?|engineers?|designers?|programmers?|specialists?|experts?|agenc(?:y|ies)|marketers?|managers?|analysts?|scientists?|researchers?|(?:copy)?writers?|editors?|videographers?)\b/i;
const hiring = /^(?:\[hiring\]|(?:we(?:['’]re| are)? |i(?:['’]m| am) |our (?:company|team) is )?(?:hiring|looking to hire)\b)/i;
const seeking = /^(?:we(?:['’]re| are)? |i(?:['’]m| am)? )?(?:need|looking for|seeking)\b/i;

// Keep a literal sentence containing the buyer's request. A tag in a discussion
// or a mention of the applicant's skill alone is not a hiring signal.
function request(text: string) {
  for (const sentence of text.split(/\n+|(?<=[.!?])\s+/)) {
    const line = sentence.trim().slice(0, 240);
    if (line.includes("?") || discussion.test(line)) continue;
    const start = line.replace(/^(?:\[(?:paid|remote|contract|job|project)\]\s*)+/i, "");
    if (hiring.test(start)) return line;
    if (!seeking.test(start)) continue;
    const target = person.exec(start);
    if (!target) continue;
    // The buyer can ask a developer to work on a job board. Only the object
    // of "looking for" distinguishes that request from seeking a developer job.
    const before = start.slice(0, target.index);
    const after = start.slice(target.index + target[0].length).trimStart();
    if (seekingWork.test(before) || seekingWork.exec(after)?.index === 0 || /^(?:hiring|who is hiring|looking to hire)\b/i.test(after)) continue;
    return line;
  }
}

// Only compare rates with an explicit currency and period to the USD floors.
function rate(text: string): Listing["salary"] {
  const pay = /\b(?:USD|US\$)\s*([\d,]+)(?:\s*[-–—]\s*([\d,]+))?\s*(?:\/|per )\s*(hr|hour|month|year)\b/i.exec(text);
  if (!pay?.[1] || !pay[3]) return;
  const number = (value: string) => /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value) ? Number(value.replaceAll(",", "")) : NaN;
  const min = number(pay[1]), max = number(pay[2] ?? pay[1]);
  if (!Number.isFinite(max) || !(min > 0 && min <= max)) return;
  return { currency: "USD", min, max, period: /month/i.test(pay[3]) ? "month" : /year/i.test(pay[3]) ? "year" : "hour" };
}

// A fixed or per-item fee can make a short buyer request explicit.
function pricedDeliverable(text: string) {
  const item = /\b(?:articles?|blog posts?|posts?|newsletters?|logos?|illustrations?|banners?|flyers?|videos?|landing pages?)\b/i;
  if (!item.test(text)) return false;
  const fee = /(?:\b(?:USD|GBP|EUR|CAD|INR)|[$£€₹])\s*[1-9][\d,.]*\s*([^\n.!?]{1,52})/i.exec(text)?.[1];
  if (!fee) return false;
  if (/^(?:flat|fixed|total|for (?:all|both))\b/i.test(fee)) return true;
  if (/^for /i.test(fee)) return item.test(fee);
  const unit = /^(?:per\s+|\/\s*)(.+)/i.exec(fee)?.[1];
  return !!unit && item.exec(unit)?.index === 0;
}

function workMode(text: string): Listing["workMode"] {
  if (/\bhybrid\b/i.test(text)) return "hybrid";
  if (/\b(?:on[- ]?site|in[- ]office|(?:no|not) remote)\b/i.test(text)) return "onsite";
  return /\b(?:remote(?:ly)?|work from anywhere)\b/i.test(text) ? "remote" : "unknown";
}

export function buyerRequest(text: string) {
  if (seller.test(text) || closed.test(text) || unpaid.test(text)) return;
  const evidence = request(text);
  if (!evidence) return;
  const project = !/\bfull[- ]?time\b/i.test(text) && (
    /\b(?:freelanc(?:e|ers?)|contract(?:ors?)?|consultants?|part[- ]?time|paid project|budget|fixed[- ]price)\b/i.test(text) ||
    pricedDeliverable(text) ||
    (!hiring.test(evidence) && /\b(?:project|(?:someone|somebody) to|to (?:build|fix|migrate|redesign|debug|integrate))\b/i.test(evidence)));
  return { evidence, project, workMode: workMode(text), salary: rate(text) };
}

export function qualifyPosts(posts: CommunityPost[], settings: Settings, now: number): CommunityLead[] {
  const match = matcher(settings, now);
  const excluded = settings.profile.excludedCompanies.map(companyKey).filter(Boolean);
  const leads: CommunityLead[] = [];
  const ids = new Set<string>(), urls = new Set<string>();
  for (const post of posts) {
    if (!timestamp.safeParse(post.publishedAt).success || ids.has(post.id) || urls.has(post.url)) continue;
    const at = Date.parse(post.publishedAt);
    if (at > now || at < now - 7 * 86_400_000) continue;
    const text = post.title + "\n" + post.text;
    const buyer = buyerRequest(text);
    if (!buyer) continue;
    const { evidence, project, salary } = buyer;
    const words = " " + clean(text) + " ";
    if (excluded.some(company => words.includes(" " + company + " "))) continue;
    const fits = match({
      externalId: post.id, url: post.url, publishedAt: post.publishedAt, company: post.channel,
      title: post.title.includes(evidence) ? post.title : post.title + " " + evidence,
      description: text, kind: project ? "contract" : "unknown", workMode: buyer.workMode,
      location: "Unknown", skills: [], salary,
    });
    if (typeof fits === "string" || !fits[0]) continue;
    const fit = fits[0];
    if (!salary) {
      fit.bucket = "check";
      fit.concerns.push("Pay needs confirmation.");
    }
    const budget = /\bbudget\s*(?:is|of|:)?\s*(?:USD|[$₹£€])\s*\d/i.test(text);
    const nextStep = project
      ? budget || salary ? "Confirm the first deliverable and deadline before quoting." : "Check the budget and agree on a first deliverable."
      : salary ? "Check the application instructions and eligibility." : "Check the pay range and eligibility before applying.";
    ids.add(post.id);
    urls.add(post.url);
    leads.push({ ...post, kind: project ? "projects" : "jobs", match: fit, evidence, nextStep });
  }
  return leads.sort((a, b) => Number(a.match.stretch) - Number(b.match.stretch) ||
    b.match.score - a.match.score || Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
}
