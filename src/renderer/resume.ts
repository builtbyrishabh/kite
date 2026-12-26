import { skillAliases } from "../core/skill-terms.ts";
import type { Proposal } from "../core/setup.ts";
import { historyYears, workPeriod } from "../core/work-years.ts";

const names = [
  "TypeScript", "JavaScript", "React", "Next.js", "Node.js", "React Native", "Vue.js", "Angular", "Svelte",
  "HTML", "CSS", "Tailwind CSS", "GraphQL", "Express.js", "NestJS", "Python", "Django", "Flask", "FastAPI",
  "Go", "Rust", "Java", "C#", "C++", ".NET", "Ruby", "Ruby on Rails", "PHP", "Kotlin", "Swift", "Flutter",
  "PostgreSQL", "MySQL", "SQL", "MongoDB", "Redis", "SQLite", "Supabase", "Firebase", "AWS", "Azure",
  "Google Cloud", "Docker", "Kubernetes", "Terraform", "Linux", "Git", "CI/CD", "Playwright", "Jest",
  "AI agents", "LLMs", "RAG", "OpenAI", "LangChain", "LangGraph", "Vercel AI SDK", "MCP", "Mastra",
  "Machine learning", "Deep learning", "PyTorch", "TensorFlow", "Prompt engineering", "n8n", "Zapier",
  "Data analysis", "Data science", "Pandas", "Tableau", "Power BI", "Excel", "Google Sheets", "Figma",
  "UX research", "UX design", "UI design", "Product design", "Graphic design", "Illustrator", "Photoshop",
  "Project management", "Product management", "User research", "Scrum", "Agile", "Jira", "Recruiting",
  "Copywriting", "Content writing", "Content strategy", "Editing", "SEO", "Digital marketing", "Google Ads",
  "Google Analytics", "Email marketing", "Social media", "Salesforce", "HubSpot", "Sales", "Lead generation",
  "Customer support", "Customer success", "Accounting", "Bookkeeping", "Financial modeling", "Translation",
  "WordPress", "Shopify", "Webflow", "Video editing", "Motion graphics", "Blender", "Premiere Pro",
];
const skills = new Map(names.map(name => [name.toLowerCase(), name]));
for (const [alias, name] of Object.entries(skillAliases)) skills.set(alias, name);

// Match the longest complete term first, including punctuation in C++, C# and .NET.
const terms = [...skills.keys()].sort((a, b) => b.length - a.length).map(key => key.replace(/[.+]/g, "\\$&"));
const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${terms.join("|")})(?![\\p{L}\\p{N}_])`, "giu");

export function suggestSkills(text: string): string[] {
  const found = new Set<string>();
  const prose = text.normalize("NFKC").split(/\s+/)
    .map(word => word.includes("@") || /^(?:https?:\/\/|www\.)/i.test(word) ? "" : word).join(" ");
  for (const [term] of prose.matchAll(pattern)) {
    if (term === "go") continue;
    const name = skills.get(term.toLowerCase());
    if (name) found.add(name);
    if (found.size === 24) break;
  }
  return [...found];
}

const contact = /@|https?:|www\.|\d{7}|(?:\d[\s().+-]*){10}/i;
const roleEnding = /\b(?:engineer|designer|consultant|specialist|manager|analyst|developer|architect|scientist|writer|copywriter|marketer|editor|recruiter|accountant|illustrator|translator|researcher|artist|animator|videographer|representative|coordinator|strategist|producer|director)$/i;
const introduction = /^(?:I(?: am|['’]m)|We(?: are|['’]re))\s+(?:an?\s+)?(.{3,80}?)(?=[.,;:]|\s+(?:who|that|with|for|in|based|helping|building|working)\b|$)/i;
// "We are Fern & Loop, a small web studio": only capitalised words, followed by what they are.
const introducedName = /^(?:I(?: am|['’]m)|We(?: are|['’]re)) (\p{Lu}[\p{L}\p{M}.'’-]*(?: (?:&|and|[\p{Lu}\d][\p{L}\p{M}\d.'’-]*))*), (?=an? )/u;

function introduced(line: string) {
  const name = introducedName.exec(line)?.[1];
  return name && !roleEnding.test(name) ? name : undefined;
}

// Suggest a short role line. Never derive a public search from prose, links or contact information.
export function suggestHeadline(text: string) {
  const lines = text.split("\n").map(line => line.trim().replace(/^#+\s*/, "")).filter(Boolean).slice(0, 5);
  const role = lines.find(line => line.length <= 60 && line.split(/\s+/).length <= 6 &&
    /^[\p{L}\p{M} .+#&/-]+$/u.test(line) && roleEnding.test(line) &&
    !/https?|www\.|\b(?:seeking|hiring|looking|need|hire|about|for)\b/i.test(line));
  const first = lines[0] ?? "", name = introduced(first);
  const described = introduction.exec(name ? first.replace(name + ", ", "") : first)?.[1];
  return role ?? (described && !contact.test(described) ? described[0]!.toUpperCase() + described.slice(1) : undefined);
}

export function suggestName(text: string) {
  const line = text.split("\n", 1)[0]!.trim();
  const name = line.length <= 55 && /^(?:\p{Lu}[\p{L}\p{M}.'’-]* ){1,3}\p{Lu}[\p{L}\p{M}.'’-]*$/u.test(line);
  if (name && !roleEnding.test(line) && !/(?:^| )(?:résumé|resume|profile|cv|curriculum)(?: |$)/i.test(line)) return line;
  const other = introduced(line);
  return other?.includes(" ") ? other : undefined; // One word can be anything, as in "I am German, a designer"
}

const sections = {
  work: /^(?:(?:work|professional|employment|relevant|career|selected|key|recent) )*(?:experience|employment|history|projects|work|case studies|portfolio|achievements)$/i,
  education: /^(?:education|academic background|qualifications)$/i,
  about: /^(?:(?:professional|career|executive) )?(?:summary|profile|about(?: me| us)?|objective)$/i,
  skills: /^(?:(?:technical|core|key|professional) )?(?:skills|tools|technologies|competencies)$/i,
  other: /^(?:languages|interests|hobbies|certifications?|awards|publications|references|contact|volunteering)$/i,
};
type Section = keyof typeof sections;
const bullet = /^[-–—*•▪◦●‣·]\s+/;
const degree = /\b(?:university|college|bachelor|master['’]?s|b\.?sc|m\.?sc|ph\.?d)\b/i;

interface Block { text: string; item: boolean; section?: Section }

// Put wrapped lines back together. A PDF breaks a sentence wherever the column ends.
function blocks(text: string) {
  const rows: Block[] = [];
  let section: Section | undefined;
  let before = "";
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^#+\s*/, "").replace(/\s+/g, " ");
    const title = line.replace(/ ?:$/, "");
    const heading = (Object.keys(sections) as Section[]).find(name => sections[name].test(title));
    const wrapped = before && !bullet.test(line) && !workPeriod(line) &&
      (/^[\p{Ll}\d(]/u.test(line) || before.length >= 60 && !/[.!?:]$/.test(before));
    if (heading) section = heading;
    else if (line && wrapped) rows.at(-1)!.text += " " + line;
    else if (line) rows.push({ text: line.replace(bullet, ""), item: bullet.test(line), section });
    before = heading ? "" : line;
  }
  return rows;
}

const sentences = (text: string) => text.split(/(?<=[.!?])\s+/);
const words = (text: string) => text.split(" ").length;
const isTitle = ({ text, item }: Block) => !item && text.length <= 60 && words(text) <= 6 && !/[.!?:]$/.test(text);

const hasFigure = (text: string) => /\d/.test(text.replace(/\b(?:19|20)\d\d\b/g, "")) && !/\byears\b/i.test(text);

// A line about finished work says something. A label, a list of tools and an address do not.
function isFact(text: string) {
  const parts = text.split(",");
  return text.length >= 30 && text.length <= 500 && words(text) >= 5 && !contact.test(text) &&
    !/^[\p{L} &/]{2,30}:/u.test(text) && !(parts.length >= 4 && parts.every(part => words(part.trim()) <= 3));
}

function workHistory(rows: Block[]) {
  const roles: { heading: string; bullets: string[] }[] = [];
  const education: string[] = [];
  const facts: string[] = [];
  let role: (typeof roles)[number] | undefined;
  let titles: string[] = [];
  let before: Section | undefined;
  for (const row of rows) {
    const { text, item, section } = row;
    const dates = workPeriod(text);
    if (section !== before) { role = undefined; titles = []; }
    before = section;
    if (section === "education" || !section && !item && !/\.$/.test(text) && degree.test(text)) {
      education.push(text);
      role = undefined;
    } else if (section === "skills" || section === "other") {
      continue;
    } else if (dates && !item && text.length <= 200 && !/\.$/.test(text)) {
      const bare = text.length - dates.length < 4;
      role = { heading: [...(section || bare ? titles : []), text].join(" · "), bullets: [] };
      roles.push(role);
      titles = [];
    } else if (isTitle(row)) {
      if (role && !role.bullets.length) role.heading += " · " + text;
      else titles = [...titles, text].slice(-2);
    } else {
      titles = [];
      // Outside a role, only a listed item or a figure sets a result apart from a description.
      const found = role || item || section === "work" ? [text] : sentences(text).filter(hasFigure);
      for (const fact of found.filter(isFact)) {
        facts.push(fact);
        role?.bullets.push(fact);
      }
    }
  }
  return { roles, education, facts, years: historyYears(roles) };
}

// Suggest intact lines so the applicant can check every claim against the source.
export function suggestExamples(text: string) {
  return [...new Set(workHistory(blocks(text)).facts)].slice(0, 10);
}

function firstSentences(text: string, limit: number) {
  let result = "";
  for (const sentence of sentences(text)) {
    if (result.length + sentence.length >= limit) break;
    result += (result && " ") + sentence;
  }
  return result;
}

const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

// Reads a résumé, a business description or both without a model. Whatever it cannot find stays empty.
export function summarize(text: string): Omit<Proposal, "dropped"> {
  const rows = blocks(text);
  const { roles, education, years } = workHistory(rows);
  const headline = suggestHeadline(text) ??
    roles[0]?.heading.split(/ · | at |[,|@]/).map(part => part.trim()).find(part => part.length <= 60 && roleEnding.test(part)) ?? "";
  const named = rows.flatMap(({ text, section }) => {
    const listed = /^(?:(?:technical|core|key) )?skills: ?(.+)$/i.exec(text)?.[1] ?? (section === "skills" ? text : "");
    return listed.replace(/^[\p{L} &/]{2,30}: ?/u, "").split(/[,;|•·]/).map(skill => skill.trim().replace(/\.$/, ""))
      .filter(skill => skill && skill.length <= 40 && words(skill) <= 4 && !contact.test(skill));
  });
  const skills = [...new Set([...suggestSkills(text), ...named.filter(skill => !suggestSkills(skill).length)])].slice(0, 24);
  const history = rows.findIndex(row => row.section === "work" || workPeriod(row.text));
  const prose = rows.find((row, i) => (row.section === "about" || !row.section && (history < 0 || i < history)) &&
    !row.item && !isTitle(row) && words(row.text) >= 5 && !contact.test(row.text) && !/^[\p{L} &/]{2,30}:/u.test(row.text));
  const stated = /\b(\d{1,2})\+? years\b(?=[^.\n]{0,40}\bexperience)|\bexperience\b[^.\n]{0,20}?\b(\d{1,2})\+? years\b/i.exec(text);
  return {
    headline, skills, keywords: skills.slice(0, 8), evidence: suggestExamples(text),
    years: stated ? Number(stated[1] ?? stated[2]) : years,
    offer: prose ? firstSentences(prose.text, 600) : headline && skills.length
      ? headline + " working with " + list.format(skills.slice(0, 3)) + "." : "",
    cv: {
      experience: roles.filter(role => role.bullets.length).slice(0, 8)
        .map(({ heading, bullets }) => ({ heading: heading.slice(0, 200), bullets: bullets.slice(0, 8) })),
      education: education.filter(line => line.length <= 200 && !contact.test(line)).slice(0, 4),
    },
  };
}
