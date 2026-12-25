import { skillAliases } from "../core/skill-terms.ts";
import type { TextContent } from "pdfjs-dist/types/src/display/api.js";
import type { MailPdf } from "../core/ports.ts";

const maxText = 30_000;
const maxXml = 2 * 1024 * 1024;
class ResumeError extends Error {}

function checkLength(text: string) {
  if (text.length > maxText) throw new ResumeError("Choose a résumé under 30,000 characters.");
}

async function openPDF(data: Uint8Array) {
  const [pdf, worker] = await Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  // No PDF viewer, scripting manager, URL or external resources.
  const task = pdf.getDocument({
    data, enableXfa: false, disableFontFace: true, useSystemFonts: true,
    useWorkerFetch: false, useWasm: false, disableWorkerRendering: true, maxImageSize: 0,
    verbosity: pdf.VerbosityLevel.ERRORS,
  });
  return { task, PasswordException: pdf.PasswordException };
}

async function pdfText(data: Uint8Array): Promise<string> {
  const { task, PasswordException } = await openPDF(data);
  try {
    const document = await task.promise;
    if (document.numPages > 20) throw new ResumeError("Choose a PDF with at most 20 pages.");
    let text = "";
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const stream: ReadableStream<TextContent> = page.streamTextContent();
      // PDF.js requires a reason for cancellation. Let task.destroy() close a partial stream.
      for await (const { items } of stream.values({ preventCancel: true })) {
        for (const item of items) {
          if (!("str" in item)) continue;
          text += item.str + (item.hasEOL ? "\n" : "");
          checkLength(text);
        }
      }
      text += "\n";
      page.cleanup();
    }
    return text;
  } catch (error) {
    if (error instanceof PasswordException) throw new ResumeError("Choose a PDF without password protection.");
    throw error;
  } finally {
    await task.destroy();
  }
}

function download(name: string, bytes: Uint8Array, type: string) {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function downloadDocument(file: MailPdf) {
  download(file.name, file.bytes, "application/pdf");
}

export async function downloadApplication([resume, letter]: [MailPdf, MailPdf], company: string, letterFirst = false) {
  const { zipSync } = await import("fflate");
  const [first, second] = letterFirst ? [letter, resume] : [resume, letter];
  // PDF.js can transfer the buffers to its worker. Keep the original attachments intact.
  const { task } = await openPDF(first.bytes.slice());
  try {
    const doc = await task.promise;
    const combined = await doc.extractPages([{ document: null }, { document: second.bytes.slice() }]);
    const name = resume.name.replace(/-(?:Resume|CV)\.pdf$/i, "") + "-" +
      (company.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60) || "Application");
    const conflict = [resume, letter].some(file => file.name.toLowerCase() === name.toLowerCase() + ".pdf");
    const combinedName = name + (conflict ? "-Combined.pdf" : ".pdf");
    const files = zipSync({ [resume.name]: resume.bytes, [letter.name]: letter.bytes, [combinedName]: combined });
    download(name + ".zip", files, "application/zip");
  } finally {
    await task.destroy();
  }
}

async function wordText(data: Uint8Array): Promise<string> {
  const { unzipSync } = await import("fflate");
  let found = false;
  const path = "word/document.xml";
  const xml = unzipSync(data, {
    filter(entry) {
      if (entry.name !== path) return false;
      if (found || entry.originalSize > maxXml || entry.size > maxXml) {
        throw new ResumeError("Choose a DOCX with a single document body under 2 MiB.");
      }
      found = true;
      return true;
    },
  })[path];
  if (!xml || xml.length > maxXml) throw new ResumeError("Choose a valid, unlocked DOCX file.");

  const source = new TextDecoder("utf-8", { fatal: true }).decode(xml);
  if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) throw new ResumeError("Unsupported DOCX markup.");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  const ns = doc.documentElement.namespaceURI;
  const body = doc.getElementsByTagNameNS(ns, "body")[0];
  if (!body || doc.querySelector("parsererror")) throw new ResumeError("Could not read the DOCX body.");

  // Preserve adjacent runs of formatted text within a word. Never inject XML into the UI.
  let text = "";
  for (const element of body.getElementsByTagNameNS(ns, "*")) {
    switch (element.localName) {
      case "t": text += element.textContent; break;
      case "tab": text += "\t"; break;
      case "p": case "br": case "cr": text += "\n"; break;
    }
    checkLength(text);
  }
  return text;
}

export async function readResume(file: File): Promise<string> {
  if (file.size > 5 * 1024 * 1024) throw new ResumeError("Choose a résumé up to 5 MiB.");
  const ext = file.name.toLowerCase().match(/\.(pdf|docx|txt|md)$/)?.[1];
  if (!ext) throw new ResumeError("Choose a PDF, DOCX, TXT or Markdown (.md) file.");
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const raw = ext === "pdf" ? await pdfText(data)
      : ext === "docx" ? await wordText(data)
      : new TextDecoder("utf-8", { fatal: true }).decode(data);
    checkLength(raw);
    const text = raw.split(/\r\n?|\n/).map(line => line.trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
    if (!text) throw new ResumeError("No selectable text found. Try a searchable PDF or a text file.");
    if (text.includes("\0")) throw new ResumeError("Save the résumé as UTF-8 text and try again.");
    return text;
  } catch (error) {
    if (error instanceof ResumeError) throw error;
    throw new ResumeError("Could not read that résumé. Try an unlocked document or UTF-8 text.");
  }
}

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

// Suggest a short role line. Never derive a public search from prose, links or contact information.
export function suggestHeadline(text: string) {
  return text.split("\n", 5).map(line => line.trim().replace(/^#+\s*/, "")).find(line =>
    line.length <= 60 && line.split(/\s+/).length <= 6 &&
    /^[\p{L}\p{M} .+#&/-]+$/u.test(line) &&
    /\b(?:engineer|designer|consultant|specialist|manager|analyst|developer|architect|scientist|writer|copywriter|marketer|editor|recruiter|accountant|illustrator|translator|researcher|artist|animator|videographer|representative|coordinator|strategist|producer|director)$/i.test(line) &&
    !/https?|www\.|\b(?:seeking|hiring|looking|need|hire|about|for)\b/i.test(line));
}

// Suggest intact lines so the applicant can check every claim against the preview.
export function suggestExamples(text: string) {
  const actions = /^(?:I )?(?:built|created|delivered|designed|developed|grew|improved|increased|launched|led|managed|produced|reduced|shipped|wrote)\b/i;
  const examples = new Set<string>();
  for (const line of text.split("\n")) {
    const example = line.trim().replace(/^[-*•]\s+/, "");
    if (example.length < 30 || example.length > 500 || !actions.test(example) ||
      /@|https?:|www\.|\d{7}|(?:\d[\s().+-]*){10}/i.test(example)) continue;
    examples.add(example);
    if (examples.size === 3) break;
  }
  return [...examples];
}
