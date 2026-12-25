import type { Opportunity } from "./model.ts";
import type { Listing, WebHit } from "./ports.ts";
import { mentionsCompany } from "./opening-key.ts";

export function isProject(job: Listing) {
  if (job.kind === "contract" || job.kind === "part-time" || job.salary?.period === "project") return true;
  if (job.kind !== "unknown") return false;
  // Contract managers and smart contract developers can hold permanent roles.
  if (/\b(?:freelance|contractor|part[- ]?time|consultant|(?<!smart )contract(?! (?:manager|management|administrat\w+|specialist|negotiator|review)))\b/i.test(job.title)) return true;
  const text = job.description.replace(/\s+/g, " ");
  if (/\b(?:not|no|never) (?:an? )?(?:contract|part[- ]?time|freelance)\b/i.test(text)) return false;
  return /\b(?:seeking|looking for|need) (?:a )?(?:freelancer|contractor|consultant)\b/i.test(text) ||
    /\b(?:contract|part[- ]?time|freelance) (?:job|role|position|assignment|engagement|basis|opportunity)\b/i.test(text) ||
    /\b(?:(?:employment|job|position|work) type\s*[:–—-]\s*|(?:this|the) (?:role|position|job) (?:is|will be) |this is )(?:an? )?(?:\w+[- ](?:week|month|year)s? )?(?:part[- ]?time|freelance|contract(?:or)?)\b(?! (?:manager|management|review|administrat\w+|specialist|negotiator))/i.test(text);
}

export interface Approach {
  project: boolean;
  person?: { name: string; role: string; quote: string };
  route: "form" | "email" | "post" | "listing";
  instruction: string;
  evidence?: string;
  directAllowed: boolean;
  limit?: ReturnType<typeof applicationLimit>;
}

export const ownWordsNotice = "This listing asks applicants to write their own application. Follow the original instructions and write it yourself.";

// A ban on automated submission can still allow a personally reviewed draft.
export function applicationLimit(text: string) {
  const normalized = text.replace(/\s+/g, " ");
  if (/\bno (?:generative )?(?:ai|llm|chatgpt)[ -](?:generated|written|assisted|applications?|tools?)\b/i.test(normalized) ||
      /\b(?:do not|don['’]t|must not|please avoid) (?:use|using) (?:generative )?(?:ai|chatgpt|llms?)\b/i.test(normalized) ||
      /\b(?:ai|llm)[ -](?:generated|written|assisted) (?:applications?|cover letters?|answers?|proposals?|responses?) (?:are not|will not|won['’]t|will be (?:rejected|ignored|discarded))\b/i.test(normalized) ||
      /\b(?:must be (?:written )?|please write [^.!?]{0,40})in your own words\b/i.test(normalized)) return "personal";
  if (/\b(?:no automated (?:applications?|submissions?|messages?)|automated (?:applications?|submissions?|messages?) (?:are not|will not|won['’]t|will be (?:rejected|ignored|discarded)))\b/i.test(normalized)) return "manual";
}

const role = "(hiring manager|(?:technical )?recruiter|project owner|decision[- ]maker)";
const label = new RegExp(String.raw`^(?:(?:your|our|the) )?${role}(?: for this (?:role|position|project))?(?:\s*[:–—-]\s*| is )(.+?)\.?$`, "i");
const statement = new RegExp(String.raw`^(.{2,90}?) is (?:your|our|the) ${role}\.?$`, "i");
const generic = /\b(?:team|operations|lead|manager|recruiter|engineer|director|talent|people|hiring|assigned|disclosed|unknown|to be|not available|pending)\b/i;

// A reporting line or a founder's name doesn't identify the person doing the hiring.
function contact(sentences: string[]): Approach["person"] {
  let result: Approach["person"];
  for (const quote of sentences) {
    const direct = label.exec(quote);
    const reverse = direct ? undefined : statement.exec(quote);
    const name = direct?.[2] ?? reverse?.[1];
    const title = direct?.[1] ?? reverse?.[2];
    if (!name || !title) continue;
    const words = name.split(" ");
    if (words.length < 2 || words.length > 3 || generic.test(name) ||
        words.some(word => !/^\p{Lu}[\p{L}'’-]{1,35}$/u.test(word) || !/\p{Ll}/u.test(word))) return;
    if (result && result.name !== name) return;
    result = { name, role: title, quote };
  }
  return result;
}

const noContact = /\b(?:no|do not|don['’]t|avoid|refrain from)(?: (?:send(?:ing)?|accept|allow|me|us|an?|any|direct|directly|unsolicited|private|cold|personal|individual|linkedin))*[ -](?:contact(?:ing)?|reach(?:ing)? out|messages?|messaging|dms?|pms?|e-?mail(?:s|ing)?|calls?|outreach|solicitation)\b/i;
const denied = /\b(?:e-?mail(?:ed)? applications?|applications? by e-?mail|messages?|dms?|e-?mails?) (?:will not be|won['’]t be|are not|aren['’]t) (?:considered|accepted|answered|read|reviewed)\b/i;
const noEmailApplications = /\b(?:no|do not|don['’]t|cannot|can['’]t|never|avoid|refrain from) (?:apply(?:ing)?|(?:(?:send(?:ing)?|submit(?:ting)?|accept(?:ing)?|consider|review) )?(?:(?:your|an?|any|job) ){0,2}(?:applications?|proposals?|cvs?|r[eé]sum[eé]s?)) (?:by|via|through|over) e-?mail\b/i;
const applicationOnly = /\b(?:(?:only|exclusively) (?:apply|submit|applications?|via|through)|(?:apply|applications?|submit)[^.!?\n]{0,65}\b(?:only|exclusively|must be submitted)|(?:form|portal|website|apply)[- ]only|must (?:apply|submit) (?:through|via|using))\b(?!\s+(?:if|when)\b)/i;
const form = /\b(?:apply|submit|(?:applications?|submissions?|proposals?)\b[^.!?\n]{0,35}\b(?:via|through|using|on|at))\b[^.!?\n]{0,55}\b(?:form|portal|website|careers? (?:page|site))\b/i;
const requiredForm = /\b(?:(?:only|exclusively) (?:accept|review|consider|process|take) (?:online )?(?:applications?|submissions?|proposals?)|(?:applications?|submissions?|proposals?) (?:must|need to|have to))\b/i;
const method = /^(?:please )?(?:to apply\b|apply (?:via|on|at|through|by|here|using)\b|email (?:me|us|your)\b|submit your application\b)/i;
const materials = /^(?:please )?(?:include|attach|send|submit|share|provide)\b.{0,80}\b(?:cv|résumé|resume|portfolio|example|sample|cover letter|proposal|rate|link)\b/i;

// A search excerpt is a lead to verify. Require the employer, role and a named responsibility.
export function contactSuggestion(job: Opportunity, hit: WebHit) {
  const plan = approach(job);
  if (!plan.directAllowed || job.contact) return;
  const text = hit.title + "\n" + hit.description;
  if (!mentionsCompany(text, job.company) || !mentionsCompany(text, job.title)) return;
  const candidate = contact(text.split(/\n+|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean));
  if (!candidate || (plan.person && candidate.name !== plan.person.name)) return;
  return candidate;
}

export function projectOpening(job: Opportunity) {
  return isProject(job) || job.source.id === "hn-freelance";
}

// directAllowed describes wording in the listing. It never grants permission to send.
export function approach(job: Opportunity): Approach {
  const limit = applicationLimit(job.title + "\n" + job.description);
  const sentences = job.description.split(/\n+|(?<=[.!?])\s+/).map(s => s.trim()).filter(Boolean);
  const restriction = [job.title, ...sentences].find(s => noContact.test(s) || denied.test(s) ||
    noEmailApplications.test(s) || applicationOnly.test(s) || (requiredForm.test(s) && form.test(s)));
  const evidence = restriction ?? sentences.find(s => method.test(s)) ?? sentences.find(s => materials.test(s));
  const project = projectOpening(job);
  const route = !restriction && job.invitation ? "email" : job.applyUrl || sentences.some(s => form.test(s)) ? "form" :
    /^(?:hn-|social-)/.test(job.source.id) ? "post" : "listing";
  const instruction = {
    form: "Use the application link provided with the listing.",
    email: "Check the application address in the original post before emailing.",
    post: "Open the original post and check how the author wants applications.",
    listing: "Check the original listing for application instructions.",
  }[route];
  return {
    project, person: contact(sentences), route, directAllowed: !restriction, limit,
    instruction: limit === "personal" ? ownWordsNotice : limit === "manual" ? "Submit the application yourself. " + instruction : instruction,
    evidence: evidence && !/@|https?:\/\//i.test(evidence) ? evidence.slice(0, 300) : undefined,
  };
}
