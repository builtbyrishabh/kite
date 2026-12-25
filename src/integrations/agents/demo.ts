import { z } from "zod";
import type { AgentProvider } from "../../core/ports.ts";
import { mentionsCompany } from "../../core/opening-key.ts";
import type { Proposal } from "../../core/setup.ts";

function demoBrief(text: string) {
  const lines = text.split("\n").map(line => line.trim().replace(/^[-*•]\s+/, ""))
    .filter(line => line && !line.includes("[contact omitted]"));
  const skills = [...new Set(text.match(/\b(?:SEO|TypeScript|Python|React|JavaScript|Figma|Excel|SQL)\b/gi))];
  const evidence: string[] = [];
  const experience: Proposal["cv"]["experience"] = [];
  const education: string[] = [];
  let role: (typeof experience)[number] | undefined;
  for (const line of lines) {
    if (line.length <= 200 && /\b(?:college|university|bsc|msc|phd)\b/i.test(line)) {
      education.push(line);
      role = undefined;
    } else if (line.length <= 200 && /\b(?:engineer|developer|designer|manager|analyst|writer|consultant)\b/i.test(line) &&
        /\b(?:19|20)\d\d\b/.test(line)) {
      role = { heading: line, bullets: [] };
      experience.push(role);
    } else if (/^(?:Built|Led|Created|Designed|Reduced|Delivered|Managed|Improved) /i.test(line)) {
      evidence.push(line);
      role?.bullets.push(line);
    }
  }
  const headline = lines[0]?.slice(0, 140) ?? "";
  const offer = lines.find(line => /^(?:I|We) /i.test(line)) ?? evidence[0] ?? headline;
  return { headline, skills, evidence, offer, keywords: skills, cv: { experience, education } };
}

const packet = z.object({
  text: z.string().optional(), role: z.string().optional(), kind: z.string().optional(), question: z.string().optional(), brief: z.string().optional(),
  listing: z.object({ company: z.string(), title: z.string(), description: z.string() }).optional(),
  profile: z.object({ skills: z.array(z.string()) }).optional(),
  experience: z.array(z.object({ bullets: z.array(z.string()) })).optional(),
  letter: z.boolean().optional(), questions: z.array(z.object({ text: z.string() })).optional(),
  evidence: z.array(z.string()).optional(),
  openings: z.array(z.object({ company: z.string(), title: z.string() })).optional(),
  work: z.string().optional(),
  company: z.string().optional(), example: z.string().optional(), reply: z.string().optional(),
  pages: z.array(z.object({ text: z.string() })).optional(), quote: z.string().optional(),
});

const sampleReview = z.object({
  body: z.string().optional(), subject: z.string().optional(), letter: z.string().optional(),
  answers: z.array(z.string()).optional(), cv: z.object({ summary: z.string() }).optional(),
});

const sampleCountries = Object.entries({ "United States": "US", "United Kingdom": "GB", Canada: "CA", Ireland: "IE", "New Zealand": "NZ" });

// Every sample website names one job that people still do by hand.
function readSampleSite(company: string, pages: { text: string }[]) {
  const lines = pages.flatMap(({ text }, page) => text.split("\n").map(line => ({ line, page })));
  const manual = lines.find(({ line }) => line.includes("by hand"));
  const [seat] = lines.flatMap(({ line }) =>
    sampleCountries.filter(([name]) => line.replace(/\.$/, "").endsWith(name)).map(([, code]) => ({ line, code })));
  return {
    fit: !!manual, reason: manual ? "They describe manual work that the offer replaces." : "Their website describes no matching work.",
    need: manual ? company + " still does this work by hand and could hand part of it to software." : "",
    quote: manual?.line ?? "", page: manual?.page ?? 0,
    country: seat?.code ?? "", countryQuote: seat?.line ?? "",
  };
}

function sampleEmail(company: string, quote: string, example: string) {
  const retry = /retry/i.test(example);
  return {
    subject: retry ? "Failed steps at " + company : "Search at " + company,
    bodies: retry ? [
      `Hello,\n\nYour website says: “${quote}” A dashboard could show your team each failed step and restart it. ${example}\n\nWhich failed step costs your team the most time?`,
      "I could build a first dashboard for one of your workflows. It would list each failed step with its reason and restart it from the same page.",
      "I could also add a search over past failures, so your team sees how the same step was fixed before.",
    ] : [
      `Hello,\n\nYour website says: “${quote}” A search tool could find these answers for your team. ${example}\n\nWhich question does your team look up most often?`,
      "I could build a first search over one set of your documents. Your team would ask a question and open the page that each answer comes from.",
      "I could also build a small dashboard with the questions your team asks and the ones that found no answer. It would show what to add next.",
    ],
  };
}

const recoverySummary = "Full-stack engineer building recovery tools for AI workflows. Shipped a Next.js dashboard for operators and wrote TypeScript tests that replayed interrupted runs before release.";
function supportsRecovery(facts: string[]) {
  return facts.some(f => f.includes("Next.js dashboard so operators could inspect failed runs")) &&
    facts.some(f => f.includes("TypeScript tests that replayed interrupted workflows"));
}

// This fixture illustrates the workflow. It has no language model or real accounts.
export function demoAgent(): AgentProvider {
  return {
    id: "demo", name: "Demo",
    async status() { return { ready: true, message: "Simulated responses. No account used." }; },
    async run(request, signal, onEvent) {
      signal.throwIfAborted();
      onEvent?.("started");
      const { text, role, kind, listing, evidence, openings, work, question, letter, questions, profile, experience, brief, company, example, reply, pages, quote: siteQuote } = packet.parse(request.input);
      const description = listing?.description ?? "";
      const firstLine = description.split(/(?<=[.?!])\s+/)[0]!;
      const quote = (firstLine.length >= 12 ? firstLine : description).slice(0, 250).trim();
      const workflow = /retry|failed workflow/i.test(listing?.description ?? "");
      const needsCheck = /how you checked the quality/i.test(description);
      const selected = evidence?.findIndex(fact => needsCheck ? /evaluated|checked|tested|compared/i.test(fact) :
        workflow ? /retry/i.test(fact) : /search/i.test(fact)) ?? -1;
      const index = Math.max(0, selected);
      const proof = evidence?.[index];
      const offer = workflow
        ? "I’d help operators see when it’s safe to retry a failed task."
        : "I’d let researchers check an answer against its source without leaving the results page.";
      onEvent?.("completed");
      if (role === "client-research" && company && pages) return readSampleSite(company, pages);
      if (role === "pitch" && company && siteQuote && example) return sampleEmail(company, siteQuote, example);
      if (role === "answer" && reply && example) {
        return {
          body: `Thank you for the reply. The closest project I can describe is this one. ${example}\n\n`
            + (/availab/i.test(reply) ? "I still have to check my availability and will confirm it separately. " : "") + "What should a first demo show your team?",
          decide: /availab/i.test(reply) ? ["When could you start, and how much time do you have each week?"] : [],
        };
      }
      if (role === "introduction" && listing) {
        const question = kind === "follow-up" ? "Is there a next step I can help with?"
          : kind === "pitch" ? workflow ? "Which failure should the first demo handle?" : "What should the first demo show?"
            : "Which part of the workflow needs the most attention right now?";
        const start = kind === "follow-up" ? "I’m following up on my note about the " + listing.title + " opportunity at " + listing.company + "."
          : "For " + listing.company + ", " + offer;
        return { subject: listing.title + " at " + listing.company,
          body: start + " " + proof + "\n\n" + question,
          quote, proofIndex: index };
      }
      if (role === "writer" && listing) {
        return { subject: `${listing.title} at ${listing.company}`,
          body: `For ${listing.company}, ${offer} ${proof}\n\nI’d be happy to walk you through how it works.`,
          quote, proofIndex: index };
      }
      if (role === "letter" && listing) {
        if (needsCheck && selected < 0) {
          return { result: { question: "What’s one generated answer you checked against its source, and what did you find?" } };
        }
        if (questions?.some(q => /salary|sponsor|consent|authori[sz]ation/i.test(q.text))) {
          return { result: { question: "This field needs your own decision. Can you answer it directly on the employer’s form?" } };
        }
        const approach = workflow
          ? "I’d design for a lost response first. A retry can time out even if the task succeeded. I’d show “Checking status” while the dashboard looks up the attempt. If the outcome stays unclear, I’d flag it for review and keep retry disabled."
          : "I’d test retrieval and answer quality separately. First I’d check whether search found the right passage. Then I’d compare each claim in the answer with that passage.";
        const close = workflow
          ? "For the first demo at " + listing.company + ", I’d drop the response after a successful retry and show that refreshing the page still reveals just one completed run."
          : "For " + listing.company + ", I’d turn the first missed claim into a repeatable check before the next release.";
        const short = /shorten|shorter|condense|more concise|cut (?:the|it)/i.test(brief ?? "");
        const body = [offer + " " + proof, ...short ? [] : [approach], close].join("\n\n");
        return { result: { quote, proofIndexes: [index], answers: questions?.map(() => proof) ?? [], letter: letter ? body : "" } };
      }
      if (role === "cv" && profile && experience) {
        const sameWork = workflow && supportsRecovery(experience.flatMap(role => role.bullets.slice(0, 3)));
        const summary = sameWork ? recoverySummary : proof ?? experience[0]?.bullets[0];
        return { result: { quote, summary: summary?.slice(0, 700),
          skills: profile.skills.slice(0, 5).map((_, i) => i), projects: proof && !sameWork ? [index] : [],
          experience: experience.map(role => role.bullets.slice(0, 3).map((_, i) => i)) } };
      }
      if (role === "recruiter") {
        if (text) return demoBrief(text);
        const query = question?.toLowerCase() ?? "";
        const names = openings?.filter(j => mentionsCompany(query, j.company)) ?? [];
        const named = names.length === 1 ? openings!.indexOf(names[0]!) : -1;
        const job = openings?.[Math.max(0, named)];
        if (/^(?:how (?:do|should|can|would) i|what (?:should|would))\b/.test(query) && /\b(?:cv|letter|résumé|resume)\b/.test(query)) {
          return { answer: "Lead with the result a reader can verify. Use one project to explain what you did and why it mattered.",
            choice: "none", opening: -1, questions: [] };
        }
        const cv = /\bcv\b|r[eé]sum[eé]/.test(query);
        const fields = [...(question ?? "").matchAll(/["“]([^"”]{1,999}\?)["”]/g)].slice(0, 6).map(m => m[1]!);
        const choice = /letter/.test(query) ? cv ? "both" : "letter" : cv ? "cv" :
          /form (?:answer|question)|answer (?:the|this)/.test(query) ? "answers" : "none";
        if (choice === "none") {
          const discover = /\bmcp\b|(?:from|another) (?:an? )?agent/.test(query) ? "agent"
            : /reddit/.test(query) ? "reddit" : /(?:connect|add|follow) (?:a |an )?(?:source|board|integration)/.test(query) ? "sources"
            : /(?:find|search|discover|look for).*(?:clients|projects|freelance)/.test(query) ? "clients"
              : /(?:find|search|discover|look for).*(?:jobs|roles|openings)/.test(query) ? "jobs" : undefined;
          if (discover) return {
            answer: discover === "agent" ? "Use your agent’s authorized search tools. Bring the public listings here for a local check before saving."
              : discover === "reddit" ? "Review the recent requests that match your searches. Check the original post before responding."
              : discover === "sources" ? "Choose a board or connection to include in Discover."
                : "Check the public search phrase before you search. Your confirmed examples stay out of the query.",
            choice: discover, opening: -1, questions: [],
          };
          if (/introduc|intro\b|pitch|contact|decision[ -]?maker|follow[ -]?up|hiring manager/.test(query)) {
            const index = named >= 0 ? named : openings?.length === 1 ? 0 : -1;
            return { answer: index < 0 ? "Which company and opening do you mean?"
              : "Check how " + job!.company + " wants to be contacted. Use the listing’s instructions and verify the person’s role before reaching out.",
              choice: index < 0 ? "none" : "contact", opening: index, questions: [] };
          }
        }
        const suggested = choice !== "none" && job && (named >= 0 || openings?.length === 1);
        return { answer: suggested ? `Check the brief for ${job.company}. You can change the instructions before asking the writers.`
          : choice !== "none" ? "Which opening should we prepare this for? Include the company name."
          : job ? `I’d start with the ${job.title} opening at ${job.company}. Review the listing, then choose a project that demonstrates the same work.`
            : "Run a search to see the sample openings.",
          choice: suggested ? choice : "none", opening: suggested ? Math.max(0, named) : -1, questions: fields };
      }
      if (role === "researcher" || role === "scout") {
        return { summary: `Compare the requirements for ${listing?.title} to a project you can demonstrate.`, quote,
          questions: ["What does the team want to ship in the first month?", "How does the team evaluate quality?"] };
      }
      if (work && evidence) {
        const copy = sampleReview.parse(JSON.parse(work));
        const supported = (text: string) => evidence.slice(1).some(fact => text.includes(fact));
        const summary = copy.cv?.summary;
        const summaryMatches = !summary || (summary === recoverySummary && supportsRecovery(evidence)) ||
          evidence.slice(1).some(fact => fact.includes(summary));
        if ((copy.body && /^(?:For |I’m following up on my note about |Hello,|Thank you for the reply\.)/.test(copy.body) && supported(copy.body)) ||
          (copy.answers && (!copy.letter || copy.letter.startsWith("I’d ") && supported(copy.letter)) &&
            copy.answers.every(supported) && summaryMatches)) {
          return { verdict: "pass", summary: "The sample uses a confirmed example to show how the applicant would approach the work.", findings: [] };
        }
      }
      return { verdict: "needs_context", summary: "Check the edited sample against your evidence.", findings: [] };
    },
  };
}
