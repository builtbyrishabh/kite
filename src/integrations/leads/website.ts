import { publicListingText } from "../../core/opening-key.ts";
import { excludedSearchDomains } from "../../core/sourcing.ts";
import { link, plainText } from "../sources/normalize.ts";

// A link to someone else's platform is not evidence of a company's own domain.
const platforms = new Set([
  "greenhouse.io", "greenhouse.com", "ashbyhq.com", "lever.co", "workable.com", "smartrecruiters.com",
  "workday.com", "myworkdayjobs.com", "bamboohr.com", "recruitee.com", "teamtailor.com", "icims.com",
  "pinpointhq.com", "jobs.net", "jazz.co", "jobvite.com", "breezy.hr", "applytojob.com", "personio.de", "personio.com", "rippling.com",
  "wellfound.com", "indeed.com", "ycombinator.com", "workatastartup.com", "jobs.com", "glassdoor.com",
  "github.com", "github.io", "gitlab.io", "githubusercontent.com", "gitlab.com", "bitbucket.org",
  "codeberg.org", "sourceforge.net", "npmjs.com", "pypi.org", "replit.com", "codepen.io",
  "apple.com", "google.com", "microsoft.com", "producthunt.com",
  ...excludedSearchDomains,
  "grnh.se", "join.com", "deel.com", "myworkdaysite.com", "dover.com", "gem.com", "welcometothejungle.com",
  "huggingface.co", "hf.space", "streamlit.app", "railway.app", "itch.io", "steampowered.com",
  "stackexchange.com", "wikipedia.org",
  "vimeo.com", "loom.com", "twitch.tv", "dailymotion.com",
  "notion.site", "notion.so", "dropbox.com", "forms.gle", "typeform.com", "airtable.com", "figma.com",
  "medium.com", "substack.com", "calendly.com", "cal.com", "tally.so",
  "goo.gl", "ow.ly", "buff.ly", "is.gd", "shorturl.at",
  "vercel.app", "pages.dev", "netlify.app", "herokuapp.com", "web.app", "firebaseapp.com", "onrender.com",
  "workers.dev", "fly.dev", "replit.app", "glitch.me", "surge.sh", "carrd.co", "wordpress.com", "wixsite.com",
  "blogspot.com", "webflow.io", "framer.website", "framer.app", "readthedocs.io", "gitbook.io", "lovable.app", "amazonaws.com", "appspot.com",
  "local", "localhost", "internal", "home.arpa",
]);

function origin(value: string) {
  if (value.length > 2048 || !/^https?:\/\//i.test(value) || /[\s\\]/.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password) return;
  const host = url.hostname.replace(/\.$/, "");
  const site = "https://" + host;
  if (!link.safeParse(site).success || publicListingText(host) !== host) return;
  const labels = host.split(".");
  if (labels.some((_, i) => platforms.has(labels.slice(i).join(".")))) return;
  return site;
}

export function redactEmails(text: string) {
  const email = /\b[\w.+-]{1,64}\s*(?:\[at\]|\(at\)|\bat\b|@)\s*[\w-]+(?:\s*(?:\[dot\]|\(dot\)|\bdot\b|\.)\s*[\w-]+)+/gi;
  return text.replace(email, "[contact omitted]");
}

export function siteKey(site: string) {
  return new URL(site).hostname.replace(/^www\./, "");
}

export function domainLabel(site: string) {
  const host = new URL(site).hostname;
  const labels = host.split(".");
  const compound = /\.(?:(?:co|com|org|net)\.[a-z]{2}|example\.test)$/.test(host);
  return labels.at(compound ? -3 : -2) ?? "";
}

function compact(name: string) {
  return name.toLowerCase().replace(/[^\p{L}\d]/gu, "");
}

export function companySite(company: string, html: string, primary?: string | null) {
  const site = primary && origin(primary);
  if (site) return site;
  const brand = company.replace(/,?\s+(?:inc|llc|ltd|gmbh|corp)\.?$/i, "");
  const name = compact(brand);
  if (!name) return;
  // HN truncates visible link labels. Prefer the actual target, even when the label looks like a URL.
  const targets = html.replace(/<a\b[^<>]*?\bhref=["']([^"']+)["'][^<>]*>[^<>]*<\/a>/gi, " $1 ");
  let match: string | undefined;
  for (const token of redactEmails(plainText(targets)).split(/[\s<>"'|]+/)) {
    const value = token.replace(/^[([]/, "").replace(/[),.;\]]+$/, "");
    if (!value.includes(".")) continue;
    const candidate = origin(/^https?:\/\//i.test(value) ? value : "https://" + value);
    if (!candidate) continue;
    const host = siteKey(candidate);
    if (brand.includes(".") ? host !== brand.toLowerCase() : compact(domainLabel(candidate)) !== name) continue;
    if (match && siteKey(match) !== host) return;
    match = candidate;
  }
  return match;
}
