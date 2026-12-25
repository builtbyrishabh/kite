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

// Preserve obfuscation markers that would otherwise disappear as HTML tags.
export function postText(html: string) {
  return plainText(html.replace(/<\s*(at|dot|@|\.)\s*>/gi, "[$1]"));
}

const at = String.raw`[\p{Ps}<\p{Pd}]\s*(?:at|a|[@＠])\s*[\p{Pe}>\p{Pd}]`;
const dot = String.raw`\s*(?:[\p{Ps}<\p{Pd}]\s*(?:dot|\.)\s*[\p{Pe}>\p{Pd}]|\bdot\b)\s*|\.`;
const ending = String.raw`(?:${dot})[\w-]+`;
const email = new RegExp(String.raw`\b[\w.+-]{1,64}\s*(?:(?:${at}|[@＠])\s*[\w-]+(?:${ending})*|\bat\b\s*[\w-]+(?:${ending})+)`, "giu");

export function redactEmails(text: string) {
  return text.replace(email, "[contact omitted]");
}

export function siteKey(site: string) {
  return new URL(site).hostname.replace(/^www\./, "");
}

function domain(host: string) {
  const compound = /\.(?:(?:co|com|org|net)\.[a-z]{2}|example\.test)$/.test(host);
  return host.split(".").slice(compound ? -3 : -2).join(".");
}

function compact(name: string) {
  return name.toLowerCase().replace(/[^\p{L}\d]/gu, "");
}

function variant(brand: string, host: string, label: string) {
  const expanded = brand.replaceAll("&", "and");
  const name = compact(expanded);
  const root = compact(expanded.replace(/\s+(?:labs|technologies|software)$/i, ""));
  return compact(host) === name || label === name || label.replace(/^(?:get|go|try|join|use)/, "") === name
    || label.replace(/(?:hq|app)$/, "") === name || label.replace(/(?:labs|technologies|software)$/, "") === root;
}

// Bare words in prose can be filenames, library names or missing sentence spaces.
const bare = /^[\w.-]+\.(?:com|org|net|io|ai|co|dev|app|tech|xyz|me|so|eu|uk|de|fr|ca|us|in|au|example|test)(?:\/|$)/;

export function companySite(company: string, html: string, primary?: string | null) {
  const site = primary && origin(primary);
  if (site) return site;
  const brand = company.replace(/,?\s+(?:inc|llc|ltd|gmbh|corp|b\.v)\.?$/i, "");
  const name = compact(brand);
  if (!name) return;
  // HN truncates visible link labels. Prefer the actual target.
  const targets = html.replace(/<a\b[^<>]*?\bhref=["']([^"']+)["'][^<>]*>[^<>]*<\/a>/gi, " $1 ");
  const sites = new Map<string, string>();
  for (const [line, text] of postText(targets).split("\n").entries()) {
    for (const token of redactEmails(text).split(/[\s<>"'|]+/)) {
      const value = token.replace(/^[([]/, "").replace(/[),.;:!?\]]+$/, "");
      const candidate = origin(line === 0 && bare.test(value) ? "https://" + value : value);
      if (!candidate) continue;
      const key = domain(siteKey(candidate));
      const previous = sites.get(key);
      if (!previous || candidate.length < previous.length) sites.set(key, candidate);
    }
  }
  const namedDomain = /^[\w-]+(?:\.[\w-]+)+$/.test(brand);
  let match: string | undefined;
  for (const [host, candidate] of sites) {
    const label = compact(host.split(".")[0] ?? "");
    const exact = namedDomain ? host === brand.toLowerCase() : label === name;
    if (!exact && (namedDomain || sites.size !== 1 || !variant(brand, host, label))) continue;
    if (match) return;
    match = candidate;
  }
  return match;
}
