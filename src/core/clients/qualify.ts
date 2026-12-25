import { contains } from "../match.ts";
import { clean } from "../opening-key.ts";
import type { Lead, SitePage } from "../ports.ts";
import type { Settings } from "../model.ts";
import type { Prospect } from "./model.ts";

export const day = 86_400_000;
const signalDays = 45;

export function siteHost(url: string) {
  return new URL(url).hostname.replace(/^www\./, "").replace(/\.$/, "");
}

// Kite has no public suffix list. These shared endings never belong to one company.
export function siteDomains(host: string) {
  const parent = host.slice(host.indexOf(".") + 1);
  return !parent.includes(".") || /^(?:ac|co|com|edu|gov|ltd|net|or|org|plc)\.[a-z]{2}$/.test(parent) ? [host] : [host, parent];
}

const generalWords = new Set(["about", "build", "business", "companies", "company", "create", "services", "teams", "their", "tools", "with", "work"]);

// A sorting aid without a model. A company needs one of the user's own keywords in its public post.
export function rankSignal(signal: Lead["signal"], { keywords, offer }: Settings["clients"], now: number) {
  const age = (now - Date.parse(signal.at)) / day;
  if (!(age <= signalDays)) return;
  const text = ` ${clean(signal.text)} `;
  const matches = keywords.filter(term => contains(text, term));
  if (!matches.length) return;
  const words = new Set(clean(offer).split(" ").filter(word => word.length > 3 && !generalWords.has(word)));
  const shared = [...words].filter(word => contains(text, word)).length;
  return {
    score: Math.round(30 + Math.min(40, 20 * matches.length) + Math.min(10, 5 * shared)
      + (signal.kind === "hiring" ? 10 : 5) + 10 * Math.min(1, 1 - age / signalDays)),
    reasons: [signal.kind === "hiring" ? "Hiring now" : "Launched recently", "Mentions " + matches.slice(0, 4).join(", ")],
  };
}

// In reading order. The first four topics that a home page links to are enough to judge a company.
const topics = [
  /\b(?:contact|kontakt|yhteystiedot)\b/i,
  /\b(?:imprint|impressum|legal|mentions[- ]l[eé]gales)\b/i,
  /\b(?:about|company|qui[- ]sommes[- ]nous|a[- ]propos)\b/i,
  /\b(?:services?|products?|solutions)\b/i,
  /\bteam\b/i,
];
const contactTopic = topics[0]!;
const isTopic = (topic: RegExp, text: string, url: string) =>
  text.length <= 60 && topic.test(text) || topic.test(new URL(url).pathname.replaceAll("_", "-"));

export function pagesToRead(home: SitePage) {
  const chosen = new Set<string>();
  const links = home.links.filter(link => siteHost(link.url) === siteHost(home.url)).map(({ text, url }) => ({ text, url: url.split("#")[0]! }))
    .filter(({ url }) => new URL(url).pathname !== new URL(home.url).pathname)
    .sort((a, b) => a.url.length - b.url.length);
  for (const topic of topics) {
    const link = links.find(({ text, url }) => !chosen.has(url) && isTopic(topic, text, url));
    if (link) chosen.add(link.url);
  }
  return [...chosen].slice(0, 4);
}

// A privacy policy promises customers "we never send unsolicited email". Only a notice to senders counts.
const refusals = [
  /\bno (?:soliciting|solicitors?|(?:sales )?solicitations?|cold (?:calls?|calling|e-?mails?|outreach|pitches)|sales (?:e-?mails?|pitches|inquiries|enquiries))\b/i,
  /(?<!\bsend(?: you)?(?: any)? )\bunsolicited (?:commercial |sales |marketing |business )*(?:e-?mails?|mail|messages?|offers?|proposals?|pitches|inquiries|enquiries|solicitations?|sales|marketing|advertising|communications?|contact|approaches)\b/i,
  /(?<!\bwe )\b(?:do not|don['’]t|please avoid) (?:solicit|pitch|cold[- ](?:call|e-?mail)|sell to|market to|send (?:us )?(?:any )?unsolicited)\b/i,
  /\bnot for (?:sales|marketing|solicitations?|advertising)\b/i,
  // France, Finland and Norway
  /\b(?:pas de|aucune?) (?:d[ée]marchage|prospection|sollicitations?)\b|\bd[ée]marchage (?:commercial )?(?:interdit|refus[ée])/i,
  /\bei (?:suora)?(?:markkinointia|mainoksia)\b|\bsuoramarkkinointi(?:kielto| kielletty)/i,
  /\b(?:ikke|ingen) (?:u[øo]nsket |uoppfordret )?(?:reklame|markedsf[øo]ring|salgshenvendelser)\b/i,
];

export function refusesSales(text: string) {
  const line = text.replace(/\s+/g, " ");
  return refusals.some(pattern => pattern.test(line));
}

function escaped(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const legalForm = /(?:[,\s]+\(?(?:inc|incorporated|corp|corporation|llc|llp|ltd|limited|plc|pvt|private|gmbh|oyj?|asa?|sas|sarl)\b\.?\)?)+$/i;

function plainLetters(text: string) {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("&", " and ").toLowerCase();
}

// A post can link to a stranger with a similar name, and the stranger's address looks just as similar.
// So the pages must write the full name on one line, somewhere other than in an address.
export function namesCompany({ id, company }: Pick<Prospect, "id" | "company">, pages: SitePage[]) {
  if (company.toLowerCase() === id) return true; // The post gave no name besides the website itself
  const letters = plainLetters(company.replace(legalForm, "")).match(/[\p{L}\p{N}]/gu);
  if (!letters) return false;
  const name = new RegExp(`(?<![\\p{L}\\p{N}])${letters.join("[^\\p{L}\\p{N}\\n]{0,5}")}(?![\\p{L}\\p{N}])`, "u");
  const address = new RegExp(`(?<!\\S)\\S{1,64}@\\S+|\\bhttps?://\\S+|(?:www\\.)?${escaped(id)}`, "g");
  return pages.some(page => name.test(plainLetters(page.title + "\n" + page.text).replace(address, "\n")));
}

const mailboxes = ["hello", "hi", "hey", "contact", "info", "sales", "team", "office", "mail", "founders", "partnerships", "business"];
const departments = /^(?:abuse|accounts?|billing|careers?|help|hr|jobs|legal|media|no-?reply|press|privacy|security|support)$/;

// Only an address that a page publishes, on the company's own domain, in a general mailbox. Everything else is for the user.
export function chooseContact(host: string, pages: SitePage[]): { contact?: Prospect["contact"]; held?: string } {
  const published = pages.flatMap(page => page.emails.map(to => ({ to, page: page.url })));
  const domains = siteDomains(host);
  for (const box of mailboxes) {
    const contact = published.find(({ to }) => domains.some(domain => to === box + "@" + domain));
    if (contact) return { contact };
  }
  const personal = published.find(({ to }) => domains.some(domain => to.endsWith("@" + domain)) && !departments.test(to.split("@")[0]!));
  if (personal) {
    return { contact: { form: personal.page }, held: "This website only lists a person’s address. Open the page to write to them yourself." };
  }
  const form = pages.find(page => isTopic(contactTopic, "", page.url));
  if (form) return { contact: { form: form.url }, held: "This website lists no general address like hello@. Open the contact page to write to them yourself." };
  return { held: "This website lists no general address like hello@. Open it to look for another way to reach them." };
}

// Where one relevant sales email to a company's published general address needs no prior consent, as long as it
// says who writes and how to refuse. Kite writes nowhere else. Checked in December 2026:
const allowed = new Set([
  "US", // CAN-SPAM Act, 15 U.S.C. 7704
  "CA", // Anti-spam law, S.C. 2010 c. 23, s. 10(9)(b), unless the page refuses such messages
  "NZ", // Unsolicited Electronic Messages Act 2007, s. 4, deemed consent
  "IE", // S.I. 336/2011, reg. 13(4), subscribers other than natural persons
  "FR", // CNIL guidance on commercial prospecting, general company addresses
  "FI", // Act 917/2014, ss. 200 and 202, legal persons
  "NO", // Marketing Control Act, s. 15, which protects natural persons
  "GB", // PECR 2003, reg. 22, corporate subscribers only
]);

const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const english = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
// These names are also US places, people or everyday words.
const ambiguous = new Set(["GE", "JE", "JO", "TD"]);

// Every country by its English name and the name in its main language, such as Germany and Deutschland.
let names: Map<string, string> | undefined;
function countryNames() {
  return names ??= new Map(letters.flatMap(a => letters.map(b => a + b)).flatMap(code => {
    const name = english.of(code);
    const locale = new Intl.Locale("und-" + code);
    if (!name || locale.region !== code || ambiguous.has(code)) return [];
    const local = new Intl.DisplayNames(locale.maximize().language, { type: "region", fallback: "none" }).of(code);
    return [name, local ?? name].map(value => [clean(value), code] as const);
  }));
}

// Addresses and company registers often leave the country out.
const countryMarks: [string, RegExp][] = [
  ["US", /\bUSA\b|\bU\.S\.|(?:[,(]\s*|\b(?:the|in) )US\b|,\s*(?:CA|FL|NJ|NY|OH|OR|TX|UT)\b/],
  // A German or Italian postcode can follow DE or IT, so a ZIP code needs a state that fits it.
  ["US", /,\s*(?:DE 19\d{3}|(?:A[KLRZ]|C[AOT]|DC|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]) \d{5})(?:-\d{4})?\b/],
  ["US", /\b(?:Arizona|California|Colorado|Delaware|Florida|Illinois|Massachusetts|Michigan|Minnesota|New Jersey|New York|North Carolina|Ohio|Oregon|Pennsylvania|Tennessee|Texas|Utah|Virginia|Washington)\b/],
  ["CA", /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b|,\s*(?:AB|BC|ON|QC)\b|\b(?:Alberta|British Columbia|Ontario|Qu[eé]bec)\b/],
  ["GB", /\bU\.K\.|(?:[,(]\s*|\b(?:the|in) )UK\b|\b(?:England|Scotland|(?<!South )Wales|Northern Ireland)\b|\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b/],
  ["NZ", /\bNZBN\b|,\s*NZ\b/],
  ["FR", /\b(?:SIREN|SIRET|SARL)\b|\bRCS [A-Z]/],
  ["FI", /\bY-tunnus\b|\bOyj?\b/],
  ["NO", /\bOrg\.? ?nr\b.{0,20}\bMVA\b/],
  ["DE", /\bGmbH\b|\bImpressum\b|\bHandelsregister\b|\bUSt-Id|\bDE ?\d{9}\b/], // Also Austria and Switzerland, just as closed to Kite
  ["AU", /\bPty\b|\bABN\b/],
  ["IN", /\b(?:Pvt|Private Limited|GSTIN)\b/],
  ["SG", /\bPte\b/],
  ["NL", /\bB\.V\.|\bKvK\b/],
  ["ES", /\bS\.L\.(?:U\.)?|\bAviso legal\b/],
  ["IT", /\bS\.r\.l\.|\bP\. ?IVA\b/],
  // Common names that differ from the standard ones
  ["AE", /\bUAE\b/], ["CZ", /\bCzech Republic\b/], ["HK", /\bHong Kong\b/], ["TR", /\bTurkey\b/],
];

function countriesIn(text: string) {
  const found = new Set(countryMarks.filter(([, mark]) => mark.test(text)).map(([code]) => code));
  const words = ` ${clean(text)} `.replace(/ (?:northern ireland|new mexico) /g, " ");
  for (const [name, code] of countryNames()) if (words.includes(` ${name} `)) found.add(code);
  return found;
}

const seat = /\b(?:address|based|headquarter(?:s|ed)|hq|incorporated|located|offices?|registered)\b/i;
const postalLine = /\b\d{4,6},?(?:\s\p{Lu}[\p{L}.’'-]*,?)*$/u;

// Customers and markets name countries too. Only a line about the company's own seat, address or register counts.
// The legal form of a company in a country that Kite leaves alone counts anywhere.
function claimedCountries(pages: SitePage[]) {
  const text = pages.map(page => page.text).join("\n");
  const addresses = text.split(/\n+|(?<=[.!?]) (?=\p{Lu})/u).map(line => line.trim())
    .filter(line => countryNames().has(clean(line)) || postalLine.test(line) || seat.test(line));
  return [...countriesIn(addresses.join("\n")), ...countryMarks.filter(([code, mark]) => !allowed.has(code) && mark.test(text)).map(([code]) => code)];
}

// Country endings that companies anywhere use as a plain name. The others say where a company is.
const plainEndings = new Set(["ai", "co", "fm", "io", "me", "tv"]);

function domainCountry(host: string) {
  const ending = host.slice(host.lastIndexOf(".") + 1);
  return ending.length !== 2 || plainEndings.has(ending) ? [] : [ending === "uk" ? "GB" : ending.toUpperCase()];
}

// A sole trader in the UK counts as a person. The name must carry the form of a registered company.
function isUkCompany(company: string, pages: SitePage[]) {
  const name = company.replace(legalForm, "").trim().split(/\s+/).map(escaped).join("\\s+");
  const registered = new RegExp(`(?<![\\p{L}\\d])(?i:${name})(?:\\s+\\p{Lu}[\\p{L}&’'-]*){0,3},?\\s+(?:L(?:td|TD)|L(?:imited|IMITED)(?!\\s+(?:edition|offer|time))|(?:PLC|Plc|plc)|LLP)(?![\\p{L}\\d])`, "u");
  return pages.some(page => registered.test(page.text));
}

export interface CountryClaim {
  code: string;
  quote: string;
  page: string;
}

// Returns why Kite may not write to this company. Without a claim it only reports what the pages already rule out.
export function countryHold({ id, company }: Pick<Prospect, "id" | "company">, pages: SitePage[], claim?: CountryClaim) {
  const named = new Set([...claimedCountries(pages), ...domainCountry(id), ...(claim ? [claim.code] : [])]);
  const closed = [...named].find(code => !allowed.has(code));
  if (closed) return `Kite doesn’t email companies in ${english.of(closed) ?? "this country"}. You can contact them yourself.`;
  if (named.size > 1) return "This website names more than one country. Check where the company is based, then contact them yourself.";
  if (named.has("GB") && !isUkCompany(company, pages)) {
    return "Kite only emails UK companies that show they are Ltd, PLC or LLP. You can contact them yourself.";
  }
  if (!claim) return;
  const quoted = countriesIn(claim.quote);
  if (quoted.size !== 1 || !quoted.has(claim.code)) return unknownCountry;
}

export const unknownCountry = "Kite couldn’t confirm which country this company is in. Check their website, then contact them yourself.";
