import { publicListingText } from "../../core/opening-key.ts";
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
  "linkedin.com", "facebook.com", "instagram.com", "twitter.com", "x.com", "reddit.com", "threads.net",
  "bsky.app", "tiktok.com", "discord.com", "discord.gg", "t.me", "wa.me", "mastodon.social",
  "youtube.com", "youtu.be", "vimeo.com", "loom.com", "twitch.tv", "dailymotion.com",
  "notion.site", "notion.so", "dropbox.com", "forms.gle", "typeform.com", "airtable.com", "figma.com",
  "medium.com", "substack.com", "calendly.com", "cal.com", "linktr.ee", "tally.so",
  "bit.ly", "t.co", "tinyurl.com", "goo.gl", "lnkd.in", "ow.ly", "buff.ly", "is.gd", "shorturl.at",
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

export function companySite(html: string, primary?: string | null) {
  const site = primary && origin(primary);
  if (site) return site;
  // HN truncates visible link labels. Prefer the actual target, even when the label looks like a URL.
  const targets = html.replace(/<a\b[^<>]*?\bhref=["']([^"']+)["'][^<>]*>[^<>]*<\/a>/gi, " $1 ");
  for (const [value] of plainText(targets).matchAll(/https?:\/\/[^\s<>"'|]+/gi)) {
    const candidate = origin(value.replace(/[),.;\]]+$/, ""));
    if (candidate) return candidate;
  }
}
