import { setImmediate } from "node:timers/promises";
import { Parser } from "htmlparser2";
import { z } from "zod";
import { SourceError, type SitePage, type SiteReader } from "../../core/ports.ts";
import { tidy } from "../sources/normalize.ts";
import { fetchPublicPage, siteUrl } from "./public-fetch.ts";

const labelLimit = 300; // The title, or the text of one link
const listLimit = 200; // Links, and also addresses
const addressLimit = 254;
const targetLimit = 1_000; // Different link targets looked at, on any site
const variantLimit = 100; // Of these, targets with a query. A calendar or shop can have thousands.
const depthLimit = 256;
const chunkSize = 64 * 1024;

// noembed and noframes hold markup that the parser would return as text.
const skipped = new Set([
  "audio", "canvas", "datalist", "iframe", "noembed", "noframes", "noscript", "object", "script", "style", "svg", "template", "video",
]);

const blocks = new Set([
  "address", "article", "aside", "blockquote", "br", "caption", "center", "dd", "details", "dialog", "dir", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "legend",
  "li", "main", "menu", "nav", "ol", "optgroup", "option", "p", "pre", "search", "section", "summary", "table", "td", "th", "tr", "ul",
]);

// These never have an end tag.
const voids = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

const concealed = /(?<![\w-])(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*(?:0+(?:\.0+)?|\.0+)(?:[a-z]+|%)?)(?![\w.%-])/i;
// Many sites fade such a section in, so its text counts. An address in it can also be a trap that nobody sees.
const transparent = /(?<![\w-])opacity\s*:\s*(?:0+(?:\.0+)?|\.0+)%?(?![\w.%-])/i;

// Stands for an inline tag. The reader may or may not see a gap there.
const seam = "\0";

// Everything around an "@" up to a clear separator. All of it has to be one address, because a part of a longer name,
// a word set apart by a style or an invisible character would give an address that nobody published.
const separator = String.raw`\p{Z}\t-\r\p{Ps}\p{Pe}\p{So},;:<>"“”«»|…•·–—`;
const mention = new RegExp(`(?<![^${separator}])[^${separator}]*@[^${separator}]*`, "gu");
const whole = /^[\0\p{DI}'‘’]*(\w[\w.+'-]*@[\w-]+(?:\.[\w-]+)+)[\0\p{DI}'‘’.!?]*$/u;

function address(text: string) {
  const found = whole.exec(text)?.[1]?.toLowerCase();
  return found && found.length <= addressLimit && z.regexes.email.test(found) ? found : undefined;
}

function mentions(text: string) {
  return (text.match(mention) ?? []).map(address);
}

// An address is ASCII, so each escaped byte is one character.
function recipient(mailto: string) {
  if (mailto.length > 3 * addressLimit) return;
  return address(mailto.replace(/%([\da-f]{2})/gi, (_, byte: string) => String.fromCharCode(parseInt(byte, 16))).trim());
}

function clean(text: string) {
  return tidy(text.replace(/[\0\u00ad\u200b\u2060\ufeff]/g, ""));
}

function label(text: string) {
  return clean(text.replaceAll("\n", " ")).slice(0, labelLimit).toWellFormed();
}

// A browser drops a tag that the end of the page cuts off. The parser returns parts of it as text.
function complete(html: string) {
  const tail = html.lastIndexOf(">") + 1;
  const tag = html.slice(tail).search(/<[a-z/!?]/i);
  return tag < 0 ? html : html.slice(0, tail + tag);
}

async function readHtml(html: string, page: URL, signal: AbortSignal): Promise<Omit<SitePage, "url">> {
  const shown: string[] = [];
  const faint = new Set<number>(); // Which of these parts have no opacity
  const emails = new Set<string | undefined>();
  const disputed = new Set<string | undefined>();
  const targets = new Map<string, string | undefined>(); // From a link as written to its address on this site
  const links = new Map<string, string>();
  let variants = 0;
  let title = "";
  let inTitle = false;
  let base: URL | null = null;
  let link: { href: string; name: string; start: number; icon: boolean } | undefined;
  let depth = 0;
  let hidden = 0; // Depth of the outermost element that is left out
  let faded = 0; // Depth of the outermost element without opacity
  let doubt = Infinity; // From here on, text may belong to a hidden or faded element without an end tag

  const resolve = (href: string) => {
    if (!targets.has(href)) {
      if (targets.size === targetLimit || (href.includes("?") && ++variants > variantLimit)) return;
      targets.set(href, siteUrl(page, URL.parse(href, base ?? page))?.href);
    }
    return targets.get(href);
  };
  const endLink = () => {
    if (!link) return;
    const { href, name, start, icon } = link;
    link = undefined;
    const mailto = /^\s*mailto:([^?]*)/i.exec(href)?.[1];
    if (mailto !== undefined) {
      const content = shown.slice(start).filter((_, i) => !faint.has(start + i)).join("");
      const to = recipient(mailto);
      const written = mentions(content);
      for (const email of written) if (email && email !== to) disputed.add(email).add(to);
      // An address in the text is left to the final pass, which also sees what surrounds the link.
      if (!written.length && (clean(content) || icon) && start < doubt) emails.add(to);
      return;
    }
    const url = resolve(href);
    // A logo often links to a page first, and its name follows in the menu.
    if (!url || links.get(url) || (!links.has(url) && links.size === listLimit)) return;
    links.set(url, label(shown.slice(start).join("")) || label(name));
  };

  const parser = new Parser({
    onopentagname() {
      if (++depth > depthLimit) throw new SourceError("This page is too complex to read.");
    },
    onopentag(tag, { hidden: attribute, popover, open, style = "", href, "aria-hidden": ariaHidden, "aria-label": name = "" }) {
      if (hidden) return;
      const unseen = attribute !== undefined || popover !== undefined || (tag === "dialog" && open === undefined) || concealed.test(style);
      if (!unseen && !faded && transparent.test(style)) faded = depth;
      if (link && !unseen && !faded && (tag === "img" || tag === "svg")) link.icon = true;
      if (unseen || ariaHidden?.toLowerCase() === "true") {
        shown.push(seam);
        hidden = depth;
        return;
      }
      shown.push(blocks.has(tag) ? "\n" : seam);
      if (skipped.has(tag) || (tag === "title" && title)) hidden = depth;
      else if (tag === "title") inTitle = true;
      else if (tag === "base" && href !== undefined) base ??= URL.parse(href, page);
      else if (tag === "a") {
        endLink();
        if (href !== undefined) link = { href, name, start: shown.length, icon: false };
      }
    },
    ontext(text) {
      if (hidden) return;
      if (inTitle) title += text;
      else {
        if (faded) faint.add(shown.length);
        shown.push(text.replaceAll("\n", " ")); // Only a tag starts a new line
      }
    },
    onclosetag(tag, implied) {
      if ((hidden === depth || faded === depth) && implied && !voids.has(tag)) doubt = Math.min(doubt, shown.length);
      if (faded === depth) faded = 0;
      if (hidden === depth) hidden = 0;
      else if (!hidden) {
        if (tag === "a") endLink();
        else if (tag === "title") inTitle = false;
        shown.push(blocks.has(tag) ? "\n" : seam);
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
  const certain = shown.map((part, i) => i >= doubt || faint.has(i) ? part.replaceAll("@", "") : part).join("");
  mentions(certain).forEach(email => emails.add(email));
  return {
    title: label(title), text: clean(shown.join("")),
    emails: [...emails].filter(email => email !== undefined).filter(email => !disputed.has(email)).slice(0, listLimit),
    links: [...links].map(([url, text]) => ({ text, url })),
  };
}

function readText(text: string): Omit<SitePage, "url"> {
  const emails = [...new Set(mentions(text))].filter(email => email !== undefined);
  return { title: "", text: clean(text), emails: emails.slice(0, listLimit), links: [] };
}

// Reduces one public page to its visible text, published addresses and links on the same site.
export function siteReader(fetchPage: typeof fetchPublicPage = fetchPublicPage): SiteReader {
  return {
    async read(start, signal) {
      const { url, type, body } = await fetchPage(start, signal);
      const page = type === "text/html" ? await readHtml(complete(body), new URL(url), signal) : readText(body);
      if (!page.text) throw new SourceError("This page has no readable text. It may need JavaScript.");
      return { url, ...page };
    },
  };
}
