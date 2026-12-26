import type { Listing } from "./ports.ts";

export function clean(s: string) {
  return s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\d+#]+/gu, " ").trim();
}

export function escaped(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function companyKey(company: string) {
  return clean(company).replace(/(?:\s+(?:inc|ltd|llc|limited|gmbh|pvt|corp|technologies|private))+$/, "");
}

export function mentionsCompany(text: string, company: string) {
  const name = clean(company);
  return !!name && (" " + clean(text) + " ").includes(" " + name + " ");
}

// A word like “remote” in a general chat must not expose a manually pasted description.
export function namesPrivateOpening(question: string, company: string) {
  const name = clean(company);
  if (!name || (!name.includes(" ") && !question.includes(company))) return false;
  const phrase = " " + clean(question);
  return ["at", "for", "about", "from", "with", "to"].some(preposition => {
    const explicit = " " + preposition + " " + name;
    return ["", " role", " job", " position"].some(suffix => phrase.endsWith(explicit + suffix)) ||
      phrase.includes(explicit + " and answer ");
  });
}

// A title match across different boards warrants a manual check, never merging two provider IDs.
export function roleKey(job: Pick<Listing, "company" | "title">) {
  return companyKey(job.company) + "/" + clean(job.title);
}

// Compare public permalinks without common attribution tags. Keep job IDs in query strings and hash routes.
function permalink(raw: string) {
  const url = URL.parse(raw);
  if (!url) return;
  url.pathname = url.pathname.replace(/\/+$/, "");
  for (const key of [...url.searchParams.keys()]) {
    if (/^(?:utm_|gh_src$)/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url.href;
}

type Role = Pick<Listing, "company" | "title" | "url" | "applyUrl">;

export function existingOpening<T extends Role>(input: Role, jobs: T[]) {
  const links = [input.url, input.applyUrl].map(v => v && permalink(v)).filter(Boolean);
  if (links.length) {
    const exact = jobs.find(job => links.includes(permalink(job.url) ?? "") ||
      (job.applyUrl && links.includes(permalink(job.applyUrl) ?? "")));
    if (exact) return exact;
  }
  if (!input.company.trim() || !input.title.trim()) return;
  const key = roleKey(input);
  return jobs.find(job => roleKey(job) === key);
}

// Personal notes, invitations and confirmed contacts are separate local fields.
// Remove common contact details embedded in a listing too.
export function publicListingText(text: string) {
  const phone = /(?<![\p{L}\d])(?:\+\p{Zs}?)?(?:\(?\d[().\p{Zs}\p{Pd}]{0,3}){9,14}\d(?!\d)/gu;
  return text.replace(phone, (value: string, at: number) => {
    // Two salary amounts can look like one phone number. Require an explicit currency.
    const range = /^([1-9]\d{3,7})\p{Zs}*\p{Pd}\p{Zs}*([1-9]\d{3,7})$/u.exec(value);
    if (range && Number(range[1]) < Number(range[2])) {
      const before = text.slice(Math.max(0, at - 10), at);
      const after = text.slice(at + value.length, at + value.length + 10);
      if (/(?:[$₹£€]|\b(?:USD|INR|GBP|EUR|CAD|AUD))\s*$/i.test(before) || /^\s*(?:USD|INR|GBP|EUR|CAD|AUD)\b/i.test(after)) return value;
    }
    return "[contact omitted]";
  }).replace(/\S+/g, word => {
    if (/@|%(?:25)*40|\b(?:mailto|tel):/i.test(word)) return "[contact omitted]";
    const url = /https?:\/\/[^\s<>"']+/i.exec(word)?.[0];
    return url && !publicOpeningUrl(url) ? "[private link omitted]" : word;
  });
}

// The app never fetches a pasted link. Reject common private routes before storing or displaying it.
export function publicOpeningUrl(raw: string) {
  const url = URL.parse(raw);
  if (!url || !/^https:\/\//i.test(raw) || /[\s\\]/.test(raw) || url.username || url.password) return false;
  const host = url.hostname.replace(/\.$/, "");
  if (!/^(?:[\w-]+\.)+[a-z][a-z\d-]+$/i.test(host) || /\.(localhost|local|internal|lan|home|home\.arpa)$/.test(host)) return false;
  try {
    const route = decodeURIComponent(url.pathname + url.search + url.hash);
    return !/(?:[/?&#])(?:invite|invitation|magic[-_]?link|private|access[-_]?token|token|session)(?:[=/?&#]|$)/i.test(route) &&
      !/[?&#](?:code|sig|auth|[^?&#=]*(?:token|secret|password|signature|credential|session[-_]?id|api[-_]?key|invite|invitation)[^?&#=]*)=/i.test(route);
  } catch {
    return false;
  }
}
