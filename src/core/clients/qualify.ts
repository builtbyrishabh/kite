import { contains } from "../match.ts";
import { clean, escaped } from "../opening-key.ts";
import type { Lead, SitePage } from "../ports.ts";
import type { Settings } from "../model.ts";
import type { Prospect } from "./model.ts";

export const day = 86_400_000;

// A page can hold a megabyte of text. Between two parts of a check, the window gets its turn.
export function pause() {
  return new Promise<void>(resolve => setImmediate(resolve));
}

export const signalDays = 45;

// Usual parts of one company's website. Any other subdomain can belong to a customer of the domain above it.
const section = /^(?:www\d?|about|app|blog|careers?|demo|docs?|get|help|hire|hiring|home|info|jobs|news|shop|store|support|try|cs|da|de|en|es|fi|fr|it|ja|ko|nb|nl|no|pl|pt|sv|zh|ca|eu|uk|us)\.(?!(?:ac|co|com|edu|gov|ltd|net|or|org|plc)\.[a-z]{2}$)(?=[^.]+\.)/;

// The company's own domain. It identifies the company, for its website as well as its mailboxes.
export function companyHost(host: string) {
  host = host.replace(/\.$/, "");
  while (section.test(host)) host = host.replace(section, "");
  return host;
}

export function companyDomain(url: string) {
  return companyHost(new URL(url).hostname);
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
const topics: [RegExp, RegExp, ...RegExp[]] = [
  /\b(?:contact|kontakt|yhteystiedot)\b/i,
  /\b(?:imprint|impressum|legal|mentions[- ]l[eé]gales)\b/i,
  /\b(?:about|company|qui[- ]sommes[- ]nous|a[- ]propos)\b/i,
  /\b(?:services?|products?|solutions)\b/i,
  /\bteam\b/i,
];
const [contactTopic, legalTopic] = topics;
const isTopic = (topic: RegExp, text: string, url: string) =>
  text.length <= 60 && topic.test(text) || topic.test(new URL(url).pathname.replaceAll("_", "-"));

export function pagesToRead(home: SitePage) {
  const chosen = new Map<string, RegExp>();
  const links = home.links.filter(link => companyDomain(link.url) === companyDomain(home.url)).map(({ text, url }) => ({ text, url: url.split("#")[0]! }))
    .filter(({ url }) => new URL(url).pathname !== new URL(home.url).pathname)
    .sort((a, b) => a.url.length - b.url.length);
  for (const topic of topics) {
    const link = links.find(({ text, url }) => !chosen.has(url) && isTopic(topic, text, url));
    if (link) chosen.set(link.url, topic);
  }
  // A contact or legal page can refuse sales messages, so Kite must have read it.
  return [...chosen].slice(0, 4).map(([url, topic]) => ({ url, required: topic === contactTopic || topic === legalTopic }));
}

// Only a notice to senders counts. Many companies promise their own customers "we never send marketing emails".
const salesMessage = String.raw`(?:(?:unsolicited|cold|commercial|marketing|promotional|sales|advertising|vendor)[ -](?:\w+ )?(?:approaches|e-?mails?|enquiries|inquiries|mail|messages?|offers?|outreach|pitch(?:es)?|proposals?|solicitations?)|cold[ -]call(?:s|ing)?|unsolicited)`;
const refusals = [
  new RegExp(String.raw`(?<!\b(?:we|you)(?:['’]ll| will)? )\b(?:no|not|don['’]t|never|avoid|refrain)\b(?! hesitate)[^\n.!?]{0,60}?\b` + salesMessage + String.raw`\b`, "i"),
  new RegExp(String.raw`\b(?:not|don['’]t|never|cannot|can['’]t) (?:accept|answer|consider|read|reply to|respond to|want|welcome)\b[^\n.!?]{0,40}?\b(?:` + salesMessage + String.raw`|solicitations?)\b`, "i"),
  new RegExp(String.raw`\b(?:` + salesMessage + String.raw`|solicitations?)\b[^\n.!?]{0,40}\b(?:(?:not|never) (?:be )?(?:accepted|answered|considered|permitted|read|welcome)|deleted|ignored|prohibited|unwelcome)\b`, "i"),
  /(?<!\bwe )\b(?:do not|don['’]t|never) (?:solicit|cold[- ](?:call|e-?mail)|(?:pitch|spam) us|pitch(?: [\w'’]+){1,3} to us|(?:market|sell) to)\b|\bno (?:\w+ )?(?:soliciting|solicitors?|solicitations?)\b|\bnot for (?:advertising|marketing|sales|solicitations?)\b/i,
  /\b(?:marketers|salespeople|suppliers|vendors)\b[^\n.!?]{0,30}\b(?:avoid|don['’]t|never|not|refrain)\b(?! hesitate)[^\n.!?]{0,20}\b(?:approach|call|contact|e-?mail|messag|pitch|writ)\w*(?: to)? us\b/i,
  // France, Germany and Norway
  /\b(?:pas de|aucune?) (?:d[ée]marchage|prospection|sollicitations?)\b|\bd[ée]marchage (?:commercial )?(?:interdit|refus[ée])/i,
  /\bkeine (?:unaufgeforderte |unerwünschte )?(?:werbe\w*|werbung|akquise\w*|kaltakquise)\b/i,
  /\b(?:ikke|ingen) (?:u[øo]nsket |uoppfordret )?(?:reklame|markedsf[øo]ring|salgshenvendelser)\b/i,
];

export function refusesSales(text: string) {
  return refusals.some(pattern => pattern.test(text));
}

const form = String.raw`(?:[,\s]+\(?(?:inc|incorporated|corp|corporation|co|llc|llp|ltd|limited|plc|pvt|private|gmbh|oyj?|asa?|sas|sarl)\b\.?\)?)`;
const legalForm = new RegExp(form + "+$", "i");

function plain(text: string) {
  return text.replace(/[™®℠]/g, "").normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("&", " and ").toLowerCase();
}

function letters(text: string) {
  return plain(text).replace(/[^\p{L}\p{N}]/gu, "");
}

// "Sable Port", "SablePort" and "Sable Port, Inc." are one name.
export function companyName(company: string) {
  return letters(company.replace(legalForm, "")) || company;
}

// Matches the company's name in plain text, however it is spaced.
function namePattern(company: string) {
  return [...letters(company.replace(legalForm, ""))].join("[^\\p{L}\\p{N}\\n]{0,5}") + form + "*";
}

// A page can mention any company. The website belongs to this one if its domain or its title is the name,
// or if a line that says who runs it names the company alone, not as part of a longer name.
export function isNamed({ id, company }: Pick<Prospect, "id" | "company">, title: string) {
  const name = companyName(company);
  const label = letters(id.split(".")[0]!);
  return letters(id) === name || company.toLowerCase().endsWith("." + id) ||
    [label, label.replace(/^(?:get|go|join|my|the|try|use)/, ""), label.replace(/(?:app|hq)$/, "")].includes(name) ||
    title.split(/\s*[|·•»:–—]\s*|\s+-\s+/).some(part => letters(part.replace(/^welcome to /i, "").replace(legalForm, "")) === name);
}

export function isRunBy(company: string, text: string) {
  if (!letters(company)) return false;
  const name = namePattern(company), mark = "(?:©|\\(c\\)|copyright)";
  return new RegExp(`(?:(?:${mark}[\\s\\d.,|·•–-]{0,40}(?:present )?){1,3}(?:by )?|\\b(?:app|service|(?:web)?site) is (?:operated|owned|published|run) by )(?:the )?${name}\\s*(?=$|[.,;|·•–(-]|all rights)|^${name}\\s*${mark}`, "mu").test(plain(text));
}

const forSale = /\b(?:buy|purchase|acquire|make an offer (?:for|on)|interested in) this (?:domain|website)\b|\b(?:domain(?: name)?|[\w-]+\.[a-z]{2,}) (?:is|may be) (?:for sale|available for (?:purchase|sale)|parked)\b|\bdomain for sale\b|\bparked (?:domain|free|page)\b/i;

export function isParked(text: string) {
  return forSale.test(text);
}

const mailboxes = ["hello", "hi", "hey", "contact", "info", "sales", "team", "office", "mail", "founders", "partnerships", "business"];
const departments = /^(?:abuse|accounts?|billing|careers?|help|hr|jobs|legal|media|no-?reply|press|privacy|security|support)$/;

// These words give a mailbox to somebody else.
const limits = /\b(?:only|careers?|jobs?|hiring|join[- ]us|vacanc(?:y|ies)|applicants?|(?:current|existing) (?:clients?|customers?)|press|support)\b/i;
// These also stand in most menus. They count as a heading, or if the line says that the address is for them.
const topicLimits = /^(?:billing|legal|media|privacy|security)$|\b(?:billing|legal|media|privacy|security)\b(?:\s*:|[^\n.·]{0,25}\b(?:concerns|enquiries|inquiries|issues|matters|questions|requests)\b)/im;

// The title of a page, the heading above an address or its own line can limit it.
function limitedAddresses({ url, title, text, links, emails }: SitePage, id: string) {
  const { hostname, pathname } = new URL(url);
  if (limits.test(hostname.replace(id, "") + pathname.replaceAll("_", "-")) || (pathname !== "/" && limits.test(title))) return emails;
  const own = "@" + id;
  if (!emails.some(email => email.endsWith(own))) return [];
  const menu = new Set(links.map(link => link.text.toLowerCase()));
  const lines = text.toLowerCase().split("\n");
  const limited = new Set<string>();
  for (const [i, line] of lines.entries()) {
    if (!line.includes(own)) continue;
    // Up to the first line that isn't a sentence. A link belongs to the menu, not to the address.
    let start = i;
    while (start > Math.max(0, i - 3) && (start === i || /[.!?]$/.test(lines[start]!)) && !/@/.test(lines[start - 1]!)) start--;
    const heading = lines.slice(start, i).filter(above => above.length <= 160 && !menu.has(above)).join("\n");
    const parts = line.split(/\s*[·|•]\s*/);
    for (const email of mailboxes.map(box => box + own).filter(email => line.includes(email))) {
      const words = parts.filter(part => !menu.has(part) && (part.includes(email) || !part.includes("@"))).join(" · ");
      const around = heading + "\n" + words.replaceAll(email, "");
      if (limits.test(around) || topicLimits.test(around)) limited.add(email);
    }
  }
  return [...limited];
}

// Only an address that a page publishes, on the company's own domain, in a general mailbox that is open to everyone.
// Otherwise the user writes to them, from the page that helps most.
export async function chooseContact(id: string, pages: SitePage[]) {
  const limited = new Set<string>();
  for (const page of pages) {
    await pause();
    for (const email of limitedAddresses(page, id)) limited.add(email);
  }
  const published = pages.flatMap(page => page.emails.map(to => ({ to, page: page.url })));
  const general = mailboxes.flatMap(box => published.find(({ to }) => to === box + "@" + id) ?? []);
  const address = general.find(({ to }) => !limited.has(to));
  const personal = published.find(({ to }) => to.endsWith("@" + id) && !limited.has(to) && !departments.test(to.split("@")[0]!));
  const foreign = published.find(({ to }) => !to.endsWith("@" + id));
  const page = pages.find(({ url }) => isTopic(contactTopic, "", url))?.url;
  const url = page ?? (address ?? personal ?? foreign)?.page;
  return {
    address,
    form: url === undefined ? undefined : { form: url },
    manual: address ? undefined
      : general.length ? "This website keeps its general address for other messages."
      : personal ? "This website only lists a person’s address."
      : foreign ? "This website only lists an address on another domain."
      : page ? "This website has a contact page but no general address like hello@."
      : "This website lists no general address like hello@.",
  };
}

// Where one relevant sales email to a company's published general address needs no prior consent, as long as it
// says who writes and how to refuse. Kite writes nowhere else. Checked in December 2026:
const allowed = new Set([
  "US", // CAN-SPAM Act, 15 U.S.C. 7704
  "CA", // Anti-spam law, S.C. 2010 c. 23, s. 10(9)(b), unless the page refuses such messages
  "NZ", // Unsolicited Electronic Messages Act 2007, s. 4, deemed consent
  "IE", // S.I. 336/2011, reg. 13(4), subscribers other than natural persons
  "FR", // CNIL guidance on commercial prospecting, general company addresses
  "NO", // Marketing Control Act, s. 15, which protects natural persons
  "GB", // PECR 2003, reg. 22, corporate subscribers only
]);

const alphabet = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const english = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
// These names are also US places, people or everyday words.
const ambiguous = new Set(["GE", "JE", "JO", "TD"]);

// Every country by its English name and the name in its main language, such as Germany and Deutschland.
let names: Map<string, string> | undefined;
function countryNames() {
  return names ??= new Map(alphabet.flatMap(a => alphabet.map(b => a + b)).flatMap(code => {
    const name = english.of(code);
    const locale = new Intl.Locale("und-" + code);
    if (!name || locale.region !== code || ambiguous.has(code)) return [];
    const local = new Intl.DisplayNames(locale.maximize().language, { type: "region", fallback: "none" }).of(code);
    return [name, local ?? name].map(value => [clean(value), code] as const);
  }));
}

// Addresses and company registers often leave the country out.
const countryMarks: [string, RegExp][] = [
  ["US", /\bUSA\b|\bU\.S\.(?:A\.?)?|(?:[,(]\s*|\b(?:the|in) )US\b|,\s*(?:CA|FL|NJ|NY|OH|OR|TX|UT)\b/],
  // A German or Italian postcode can follow DE or IT, so a ZIP code needs a state that fits it.
  ["US", /,\s*(?:DE 19\d{3}|(?:A[KLRZ]|C[AOT]|DC|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]) \d{5})(?:-\d{4})?\b/],
  ["US", /\b(?:Arizona|California|Colorado|Delaware|Florida|Illinois|Massachusetts|Michigan|Minnesota|New Jersey|New York(?: City)?|North Carolina|Ohio|Oregon|Pennsylvania|Tennessee|Texas|Utah|Virginia|Washington)\b/],
  ["CA", /\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b|,\s*(?:AB|BC|ON|QC)\b|\b(?:Alberta|British Columbia|Ontario|Qu[eé]bec)\b/],
  ["GB", /\bU\.K\.|(?:[,(]\s*|\b(?:the|in) )UK\b|\b(?:England(?: (?:and|&) Wales)?|Scotland|(?<!South )Wales|Northern Ireland)\b|\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b/],
  ["IE", /\b[AC-FHKNPRTV-Y]\d[\dW] [AC-FHKNPRTV-Y\d]{4}\b/],
  ["NZ", /\bNZBN\b|,\s*NZ\b/],
  ["FR", /\b(?:SIREN|SIRET)\b|\bRCS (?!Lux)[A-Z]/],
  ["NO", /\bOrg\.? ?nr\b.{0,20}\bMVA\b/],
];

// The legal form or register of a company in a country that Kite leaves alone. Written anywhere, it closes the company.
const closedMarks: [string, RegExp][] = [
  // Also Austria and Switzerland
  ["DE", /\bGmbH\b|\bImpressum\b|\bHandelsregister\b|\bRegistergericht\b|\bAmtsgericht\b|\bSitz der Gesellschaft\b|\bHR[AB] ?\d|\bUSt-Id|\bDE ?\d{9}\b|\bUG \(haftungsbeschr|\bFirmenbuch|\bCHE-\d{3}/],
  ["AU", /\bPty\b|\bA[BC]N:? ?\d/],
  ["BE", /\bBE ?0\d{3}[. ]?\d{3}[. ]?\d{3}\b/],
  ["BR", /\bCNPJ\b/],
  ["CZ", /\bs\.\s?r\.\s?o\.|\bCzech Republic\b/], // Also Slovakia
  ["DK", /\bApS\b|\bCVR\b/],
  ["EE", /\bOÜ(?!\p{L})/u],
  ["ES", /\bS\.L\.(?:U\.)?|\bAviso legal\b|\bRegistro Mercantil\b/],
  ["FI", /\bY-tunnus\b|\bOyj?\b/],
  ["IN", /\b(?:Pvt|Private Limited|GSTIN)\b/],
  ["IT", /\bS\.r\.l\.|\bP\. ?IVA\b|\bPartita IVA\b|\bSede legale\b/],
  ["JP", /株式会社/],
  ["NL", /\bB\.V\.|\bKvK\b|\bBTW\b/],
  ["PL", /\b[Ss]p\. ?z ?o\. ?o\.|\bKRS\b|\bREGON\b/],
  ["PT", /\bLda\b|\bNIPC\b/],
  ["SE", /\bOrg\.? ?nr\.?:? ?\d{6}-\d{4}\b|\b[Oo]rganisationsnummer\b/],
  ["SG", /\bPte\b/],
  // Common names that differ from the standard ones
  ["AE", /\bUAE\b/], ["HK", /\bHong Kong\b/], ["TR", /\bTurkey\b/],
];

function markedCountries(marks: typeof countryMarks, text: string) {
  return marks.filter(([, mark]) => mark.test(text)).map(([code]) => code);
}

function countriesIn(text: string) {
  const found = new Set(markedCountries([...countryMarks, ...closedMarks], text));
  const words = ` ${clean(text)} `.replace(/ (?:northern ireland|new mexico) /g, " ");
  for (const [name, code] of countryNames()) if (words.includes(` ${name} `)) found.add(code);
  return found;
}

const holders = "(?:funders?|owners?(?!-)|parent (?:company|firm|group|organi[sz]ation))";
// From one of these words on, a sentence is about somebody else.
const others = new RegExp(String.raw`\b(?:${holders}|(?:acquired|backed|funded|owned)(?: and \w+)? by|across|clients?|customers?|for|investors?|helps?|helping|partners?|serv(?:e|es|ing)|ships?|shipping|supporting|supports|teams|trusted|users?|work(?:s|ing)? with)\b`, "i");
const seat = /\b(?:based|headquartered|located|incorporated|registered(?: (?:business|company|office))?) (?:as|at|in|under)\b|\b(?:address|headquarters|hq|offices?)(?: (?:is|are))?(?::| at\b| in\b)/i;
const itself = /^(?!(?:their|your)\b)(?:we\b|(?:our |the )?(?:\w+ ){0,2}(?:address|agency|company|headquarters|hq|offices?|startup|studio|team)\b|founded|established|proudly|based|headquartered|incorporated|located|registered in\b)/i;
// "A US company based in Austin" and "US headquarters in Tampa" name the country first.
const origin = /^(?:we(?: are|['’]re) )?(?:an? |the |our )?((?:\p{Lu}\S* ){0,2}\p{Lu}[^\s-]*)[ -](?:based )?(?:agency|business|company|corporation|headquarters|hq|startup|studio)\b(?=[,.:]|$| (?:based|headquartered|in|located|registered)\b)/iu;
const street = /\b\d+\p{L}? (?:\S+ ){0,4}(?i:ave(?:nue)?|b(?:oulevard|lvd)|broadway|court|ct|dr(?:ive)?|floor|highway|hwy|lane|ln|parkway|pkwy|pl(?:ace|aza)?|quay|r(?:oa)?d|row|sq(?:uare)?|st(?:reet)?|suite|terrace|way|wharf|yard|all[ée]e|chemin|cours|quai|rue)\b|\p{L}(?:gata|gaten|gate|veien|vei|plass) \d|\bP\.? ?O\.? Box \d/u;
const postcode = /\b[A-Z]{2} \d{5}\b|\b[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}\b|\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b|\b[A-Z]\d[\dW] [A-Z\d]{4}\b|\b(?!(?:19|20)\d\d )\d{4,5} \p{Lu}\p{Ll}+/u;

const wholeMark = new RegExp(`^(?:, )?(?:${[...countryMarks, ...closedMarks].map(([, mark]) => mark.source).join("|")})$`, "u");

// The words that name a place start with a capital letter or a digit.
const placeWords = /^(?:(?:[\p{Lu}\d(][^\s]*|of|and|the|&)(?:\s+|$))*/u;

// The country at the end of an address, if nothing but the country, state or postcode stands there.
function placeAtEnd(address: string) {
  const last = address.replace(/(?:[\s.,&]|\b(?:and|of|the)\b)+$/, "").split(/,\s*/).at(-1)!.replace(/^the /i, "");
  return countryNames().has(clean(last)) || wholeMark.test(", " + last) || postcode.test(last) ? countriesIn(", " + last) : new Set<string>();
}

const register = /\b(?:NZBN|SIREN|SIRET)\b|\bRCS (?!Lux)[A-Z]|\bOrg\.? ?nr\b.{0,20}\bMVA\b/;
// The next lines give the address of a holder or of the company that runs the server.
const elsewhere = new RegExp(String.raw`\b(?:hosted by|hosting|h[ée]berg)|^(?:our |the )?${holders}\b`, "im");

interface Place {
  line: string;
  countries: Iterable<string>;
  own: boolean;
}

const longest = 160; // Of a line in an address

// Customers, markets and events name countries too. The company's own places are the lines in which it says where it is,
// and its register and address, which can take up several lines. Other lines that only name a place are uncertain.
function placeAt(lines: string[], i: number, name: RegExp): Place | undefined {
  const line = lines[i]!;
  if (elsewhere.test(lines.slice(Math.max(0, i - 3), i + 1).join("\n"))) return;
  if (register.test(line)) return { line, countries: countriesIn(line), own: true };
  const named = name.exec(plain(line));
  const about = line.split(others, 1)[0]!;
  const country = origin.exec(named ? about.replace(/^.*? is (?=an? )/, "") : about);
  const countries = country ? placeAtEnd(country[1]!) : new Set<string>();
  if (countries.size) return { line, countries, own: true };
  const phrase = seat.exec(about);
  if (phrase && !line.endsWith("?") && (named || itself.test(about))) {
    const [words] = placeWords.exec(about.slice(phrase.index + phrase[0].length).trimStart().slice(0, longest))!;
    return { line, countries: placeAtEnd(words.split(/,? \(?(?:Company|No|Nr|Number|Reg)\b/)[0]!), own: true };
  }
  const start = street.test(line) || postcode.test(line);
  for (let end = i + 1; (start || named) && end <= Math.min(i + 4, lines.length) && lines[end - 1]!.length <= longest; end++) {
    const address = lines.slice(i, end).join(", ");
    if (others.test(address)) break;
    const countries = placeAtEnd(address);
    // Below a name, the next line is part of an address only if it names a place within the country.
    if (countries.size && (street.test(address) || postcode.test(address) || (end <= i + 2 && /,/.test(line + lines[end - 1]!)))) {
      return { line: address, countries, own: true };
    }
  }
  if (line.length <= longest && placeWords.exec(line)![0] === line) return { line, countries: placeAtEnd(line), own: false };
}

// Country endings that companies anywhere use as a plain name. The others say where a company is.
const plainEndings = new Set(["ac", "ai", "cc", "co", "fm", "gg", "gl", "im", "io", "la", "ly", "me", "sh", "so", "st", "to", "tv", "vc", "ws"]);

function domainCountry(host: string) {
  const ending = host.slice(host.lastIndexOf(".") + 1);
  return ending.length !== 2 || plainEndings.has(ending) ? [] : [ending === "uk" ? "GB" : ending.toUpperCase()];
}

// A sole trader in the UK counts as a person. The name must carry the form of a registered company.
function isUkCompany(company: string, text: string) {
  const name = company.replace(legalForm, "").trim().split(/\s+/).map(escaped).join("\\s+");
  return new RegExp(`(?:Ltd|Limited|PLC|LLP),? (?:t/a|trading as) (?i:${name})|(?<![\\p{L}\\d])(?i:${name})(?:\\s+\\p{Lu}[\\p{L}&’'-]*){0,3},?\\s+(?:L(?:td|TD)|L(?:imited|IMITED)(?!\\s+(?:edition|offer|time))|(?:PLC|Plc|plc)|LLP)(?![\\p{L}\\d])`, "u").test(text);
}

export interface Places {
  lines: Place[];
  closed: string[];
  ukCompany: boolean;
}

export async function readPlaces({ company }: Pick<Prospect, "company">, pages: SitePage[]): Promise<Places> {
  const name = new RegExp(`^(?:(?:©|\\(c\\)|copyright)[\\s\\d.,–-]*)*(?:the )?${namePattern(company)}`, "u");
  const places: Places = { lines: [], closed: [], ukCompany: false };
  for (const { text } of pages) {
    await pause();
    places.closed.push(...markedCountries(closedMarks, text));
    places.ukCompany ||= isUkCompany(company, text);
    const lines = text.split(/[\n·|•]|(?<=[.!?]) (?=\p{Lu})/u).map(line => line.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      if (i % 2000 === 0) await pause();
      const place = placeAt(lines, i, name);
      if (place) places.lines.push(place);
    }
  }
  return places;
}

export interface CountryClaim {
  code: string;
  quote: string;
  page: string;
}

export const unknownCountry = "Kite couldn’t confirm which country this company is in.";

// Whether Kite may email this company, leaves the message to the user or leaves the company alone.
// Without a claim it only reports what the pages already rule out.
export function checkCountry(id: string, { lines, closed, ukCompany }: Places, claim?: CountryClaim): Pick<Prospect, "held" | "manual"> {
  const own = lines.filter(place => place.own);
  const named = new Set([...own.flatMap(({ countries }) => [...countries]), ...domainCountry(id), ...closed]);
  const forbidden = [...named, ...claim ? [claim.code] : []].find(code => !allowed.has(code));
  if (forbidden) return { held: `Kite doesn’t email companies in ${english.of(forbidden) ?? "this country"}. You can contact them yourself.` };
  const quote = claim && clean(claim.quote);
  const proof = own.filter(({ line }) => quote === undefined || clean(line).includes(quote) || quote.includes(clean(line)));
  const countries = new Set(proof.flatMap(place => [...place.countries]));
  if (claim ? !countries.has(claim.code) : !countries.size) return { manual: unknownCountry };
  // A line like "Berlin, Germany" is no proof of a seat, but it is a reason to doubt another country.
  if (new Set([...named, ...lines.flatMap(place => [...place.countries])]).size > 1) {
    return { held: "This website names more than one country. Check where the company is based, then contact them yourself." };
  }
  if (named.has("GB") && !ukCompany) {
    return { held: "Kite only emails UK companies that show they are Ltd, PLC or LLP. You can contact them yourself." };
  }
  return {};
}
