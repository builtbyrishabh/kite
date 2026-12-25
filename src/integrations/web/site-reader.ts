import { setImmediate } from "node:timers/promises";
import { Parser } from "htmlparser2";
import { z } from "zod";
import { SourceError, type SiteReader } from "../../core/ports.ts";
import { tidy } from "../sources/normalize.ts";
import { fetchPublicPage, siteUrl } from "./public-fetch.ts";

const textLimit = 20_000;
const labelLimit = 300; // The title, or the text of one link
const listLimit = 200; // Links, and also addresses
const addressLimit = 254;
const targetLimit = 1_000; // Different link targets looked at, on any site
const depthLimit = 512;
const chunkSize = 64 * 1024;

// noembed and noframes hold markup that the parser would return as text.
const skipped = new Set(["iframe", "noembed", "noframes", "noscript", "script", "style", "svg", "template"]);

const blocks = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "center", "dd", "details", "dialog", "dir", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "legend",
  "li", "main", "menu", "nav", "ol", "optgroup", "option", "p", "pre", "search", "section", "summary", "table", "td", "th", "tr", "ul",
]);

// Marks an inline tag. Styles can set "Email" and "info@example.org" apart, so an address never continues across one.
const seam = "\0";

// The end of a longer name is somebody else's address, and @name@example.org is a social handle.
const address = /(?<![\p{L}\p{M}\p{N}_.+@%&/=!#$~-]|\p{L}['’]|[.+@_-]\0)[\w.+-]+@[\w-]+(?:\.[\w-]+)+(?![\p{L}\p{M}\p{N}_-]|\0?(?:@|[.-][\p{L}\p{N}]))/gu;

// A soft hyphen or zero-width space only marks where a line may break. A reader never sees it.
function visible(text: string) {
  return text.replace(/[\u00ad\u200b]/g, "");
}

function clip(text: string, limit: number) {
  return tidy(visible(text).replaceAll(seam, "")).slice(0, limit).toWellFormed();
}

function label(text: string) {
  return clip(text.replaceAll("\n", " "), labelLimit);
}

// An address is ASCII, so each escaped byte is one character.
function recipients(mailto: string) {
  return mailto.split(",", listLimit).filter(part => part.length <= 3 * addressLimit).map(part =>
    part.replace(/%([\da-f]{2})/gi, (_, byte: string) => String.fromCharCode(parseInt(byte, 16))).trim());
}

function collect(emails: Set<string>, candidates: string[]) {
  for (const candidate of candidates) {
    if (emails.size === listLimit) return;
    if (candidate.length <= addressLimit && z.regexes.email.test(candidate)) emails.add(candidate.toLowerCase());
  }
}

// A browser drops a tag that the end of the page cuts off. The parser returns parts of it as text.
function complete(html: string) {
  const tail = html.lastIndexOf(">") + 1;
  const tag = html.slice(tail).search(/<[a-z/!?]/i);
  return tag < 0 ? html : html.slice(0, tail + tag);
}

async function readHtml(html: string, page: URL, signal: AbortSignal) {
  const shown: string[] = [];
  const emails = new Set<string>();
  const targets = new Map<string, string | undefined>(); // From a link as written to its address on this site
  const links = new Map<string, string>();
  let title = "";
  let inTitle = false;
  let base: URL | undefined;
  let link: { url: string; start: number; name: string } | undefined;
  let depth = 0;
  let hidden = 0; // Depth of the outermost element that is left out

  const separate = (tag: string) => {
    const last = shown.at(-1);
    if (blocks.has(tag)) {
      if (last !== "\n") shown.push("\n");
    } else if (tag !== "wbr" && last !== "\n" && last !== seam) shown.push(seam);
  };
  const startLink = (href: string, name = "") => {
    if (!targets.has(href) && targets.size < targetLimit) targets.set(href, siteUrl(page, URL.parse(href, base ?? page))?.href);
    const url = targets.get(href);
    if (url && (links.has(url) || links.size < listLimit)) link = { url, start: shown.length, name };
  };
  const endLink = () => {
    // A logo often links to a page first, and its name follows in the menu.
    if (link && !links.get(link.url)) links.set(link.url, label(shown.slice(link.start).join("")) || label(link.name));
    link = undefined;
  };

  const parser = new Parser({
    onopentagname() {
      if (++depth > depthLimit) throw new SourceError("This page is too complex to read.");
    },
    onopentag(tag, { hidden: invisible, href, "aria-hidden": ariaHidden, "aria-label": name }) {
      if (hidden) return;
      if (invisible !== undefined || ariaHidden?.toLowerCase() === "true") {
        hidden = depth;
        return;
      }
      separate(tag);
      if (skipped.has(tag) || (tag === "title" && title)) hidden = depth;
      else if (tag === "title") inTitle = true;
      else if (tag === "base" && href !== undefined) base ??= siteUrl(page, URL.parse(href, page)) ?? page;
      else if (tag === "a") {
        endLink();
        const mailto = /^\s*mailto:([^?]*)/i.exec(href ?? "")?.[1];
        if (mailto !== undefined) collect(emails, recipients(mailto));
        else if (href !== undefined) startLink(href, name);
      }
    },
    ontext(text) {
      if (hidden) return;
      if (inTitle) title += text;
      else shown.push(text.replaceAll("\n", " ")); // Only a tag starts a new line
    },
    onclosetag(tag) {
      if (hidden === depth) hidden = 0;
      else if (!hidden) {
        if (tag === "a") endLink();
        else if (tag === "title") inTitle = false;
        separate(tag);
      }
      depth--;
    },
  });
  // The app keeps responding between two chunks, however slow a hostile page is.
  for (let start = 0; start < html.length; start += chunkSize) {
    parser.write(html.slice(start, start + chunkSize));
    await setImmediate();
    signal.throwIfAborted();
  }
  parser.end();
  return { title: label(title), shown: shown.join(""), emails, links: [...links].map(([url, text]) => ({ text, url })) };
}

// Reduces one public page to its visible text, published addresses and links on the same site.
export function siteReader(fetchPage: typeof fetchPublicPage = fetchPublicPage): SiteReader {
  return {
    async read(start, signal) {
      const { url, type, body } = await fetchPage(start, signal);
      const { title, shown, emails, links } = type === "text/html"
        ? await readHtml(complete(body), new URL(url), signal)
        : { title: "", shown: body, emails: new Set<string>(), links: [] };
      collect(emails, visible(shown).match(address) ?? []);
      return { url, title, text: clip(shown, textLimit), emails: [...emails], links };
    },
  };
}
