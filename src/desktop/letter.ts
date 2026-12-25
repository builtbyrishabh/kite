import { WebContentsView } from "electron";
import { safeLink } from "../core/match.ts";
import type { CvDocument, Letter } from "../core/ports.ts";

function escape(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

// Preserve the exact reviewed text. Only a visible HTTPS URL can become a PDF link.
function linked(text: string) {
  return text.split(/(?<=^|[\s(\[])(https:\/\/[^\s<>"“”]+)/i).map((part, index) => {
    if (index % 2 === 0) return escape(part);
    let url = part.replace(/[.,;:!?…'’\]}]+$/u, "");
    if (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1);
    if (!safeLink(url)) return escape(part);
    return `<a href="${escape(url)}">${escape(url)}</a>${escape(part.slice(url.length))}`;
  }).join("");
}

const baseStyle = `
@page { size: A4; margin: 19mm 18mm }
body { margin: 0; color: #18201f; font: 11.5pt/1.6 Arial, sans-serif; overflow-wrap: anywhere }
h1 { margin: 0; font: normal 33pt/1.2 Georgia, serif; letter-spacing: -1pt }
header { border-bottom: 1px solid #25332f; padding-bottom: 13pt; break-inside: avoid }
header div { margin-top: 5pt; font-size: 11pt; color: #07594b }
a { color: #07594b; text-underline-offset: 2pt }
p { white-space: pre-line; margin: 0 0 14pt; orphans: 3; widows: 3 }
`;

const letterStyle = `
section { display: grid; gap: 12pt; grid-template-columns: 55pt 1fr 1.3fr 90pt; margin-bottom: 24pt;
  border-bottom: 1px solid #d5dad6; padding: 13pt 0; font-size: 10pt; line-height: 1.45 }
em { font: italic 15pt Georgia, serif; color: #07594b }
small { display: block; font-size: 8pt; letter-spacing: 1pt; color: #485954 }
main, p:last-child { break-after: avoid }
footer { margin-top: 23pt; padding-top: 14pt; border-top: 1px solid #d5dad6; break-inside: avoid }
`;

// Use only the reviewed text and public byline. Private profile evidence stays out of the letter.
export function renderLetter(letter: Letter, signal: AbortSignal) {
  const note = letter.body.trim().split(/\n\s*\n/).map(p => `<p>${linked(p)}</p>`).join("");
  return printDocument("Cover letter", letter.name, letterStyle, `
<header><h1>${escape(letter.name)}</h1><div>${escape(letter.headline)}</div></header>
<section><em>Letter</em><div><small>TO</small>${escape(letter.company)}</div>
<div><small>ROLE</small>${escape(letter.role)}</div><div><small>DATE</small>${escape(letter.date)}</div></section>
<main>${note}</main><footer>Thanks,<br><b>${escape(letter.name)}</b></footer>`, signal);
}

const cvStyle = `
@page { margin: 16mm 18mm }
body { font: 11pt/1.42 Arial, sans-serif }
h1 { font-size: 29pt }
header { padding-bottom: 10pt; margin-bottom: 12pt }
header div { margin-top: 3pt; font-size: 12pt }
address { margin-top: 5pt; font: 10.5pt/1.4 Arial, sans-serif; white-space: pre-line }
h2 { font-size: 12pt; color: #07594b; margin: 14pt 0 5pt; break-after: avoid }
h3 { font-size: 11pt; margin: 8pt 0 4pt; break-after: avoid }
article { break-inside: avoid }
p, ul { margin: 0 }
ul { padding-left: 15pt }
li { padding-left: 2pt; margin-bottom: 4pt; white-space: pre-line; break-inside: avoid }
li::marker { color: #07594b }
`;

export function renderCv(cv: CvDocument, signal: AbortSignal) {
  const list = (items: string[]) => `<ul>${items.map(item => `<li>${linked(item)}</li>`).join("")}</ul>`;
  const roles = cv.experience.map(job => `<article><h3>${escape(job.heading)}</h3>${list(job.bullets)}</article>`).join("");
  return printDocument("CV", cv.name, cvStyle, `
<header><h1>${escape(cv.name)}</h1><div>${escape(cv.headline)}</div>
${cv.contact ? `<address>${linked(cv.contact)}</address>` : ""}</header>
<main>
${cv.summary ? `<p>${linked(cv.summary)}</p>` : ""}
${cv.skills.length ? `<h2>Skills</h2><p>${escape(cv.skills.join(", "))}</p>` : ""}
${roles ? `<h2>Experience</h2>${roles}` : ""}
${cv.projects.length ? `<h2>Projects</h2>${list(cv.projects)}` : ""}
${cv.education.length ? `<h2>Education</h2>${list(cv.education)}` : ""}
</main>`, signal);
}

async function printDocument(kind: "CV" | "Cover letter", name: string, style: string, body: string, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${escape(name)} | ${kind}</title>
<style>${baseStyle}${style}</style><body>${body}</body></html>`;
  // Nothing owns this offscreen view. Keep it alive through printing or GC can close the page mid-load.
  const view = new WebContentsView({
    webPreferences: { sandbox: true, javascript: false, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false },
  });
  const close = () => { if (!view.webContents.isDestroyed()) view.webContents.close(); };
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  stop.addEventListener("abort", close, { once: true });
  try {
    await view.webContents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    stop.throwIfAborted();
    const pdf = await view.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true });
    stop.throwIfAborted();
    return pdf;
  } catch {
    throw new Error(`Could not render the ${kind} PDF. No application was sent.`);
  } finally {
    stop.removeEventListener("abort", close);
    close();
  }
}
