import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseContact, countryHold, namesCompany, pagesToRead, rankSignal, refusesSales, unknownCountry } from "../src/core/clients/qualify.ts";
import type { SitePage } from "../src/core/ports.ts";

const id = "quillharbor.example";
function page(text: string, changes: Partial<SitePage> = {}): SitePage {
  return { url: `https://${id}/`, title: "", text, emails: [], links: [], ...changes };
}

test("only a general mailbox on the company's own domain is a contact", () => {
  const recipient = (host: string, ...emails: string[]) => {
    const { contact, held } = chooseContact(host, [page("", { emails })]);
    assert.equal(!!held, !contact || !("to" in contact), "Everything but an address needs a reason.");
    return contact && "to" in contact ? contact.to : undefined;
  };
  assert.equal(recipient(id, "careers@" + id, "info@" + id, "hello@" + id), "hello@" + id);
  assert.equal(recipient("app." + id, "hello@" + id), "hello@" + id, "The parent domain is the same company.");
  for (const email of [
    "hello@other.example", "hello@quillharbor.example.other.example", "hello@notquillharbor.example", "hello@mail." + id,
    "hello@quіllharbor.example", "hello@xn--qullharbor-vej.example", "hello+sales@" + id, "robin.vale@" + id,
    "careers@" + id, "jobs@" + id, "press@" + id, "privacy@" + id, "support@" + id, "noreply@" + id,
  ]) assert.equal(recipient(id, email), undefined, email);
  assert.equal(recipient("quill.co.uk", "hello@co.uk"), undefined, "A shared ending is nobody's parent domain.");
});

test("without a general address the user gets the page that helps", () => {
  const about = page("", { url: `https://${id}/about`, emails: ["robin.vale@" + id] });
  const contact = page("", { url: `https://${id}/contact`, emails: ["careers@" + id] });
  assert.deepEqual(chooseContact(id, [about, contact]).contact, { form: about.url });
  assert.deepEqual(chooseContact(id, [contact]).contact, { form: contact.url });
  assert.equal(chooseContact(id, [page("")]).contact, undefined);
});

test("a website belongs to the company only if a page writes the whole name", () => {
  const belongs = (company: string, text: string, changes?: Partial<SitePage>) => namesCompany({ id, company }, [page("Welcome"), page(text, changes)]);
  assert.ok(belongs("Quill Harbor, Inc.", "© QuillHarbor. All rights reserved."));
  assert.ok(belongs("QuillHarbor", "Quill-Harbor builds boats."));
  assert.ok(belongs("Quill & Härbor Pvt. Ltd.", "", { title: "Quill and Harbor – Boats" }));
  assert.ok(belongs(id, "Boats"), "The post named nothing but the website.");
  for (const text of [
    "Quill sells pens.", "Quill Harborside Hotel", "The Tranquill Harbor Inn", "Quill\nHarbor tours", // A logo beside a menu entry
    `Write to hello@${id} or visit www.${id} and https://quill-harbor.other.example.`,
  ]) assert.equal(belongs("Quill Harbor", text), false, text);
  assert.equal(belongs("★", "★"), false);
});

test("a notice to senders closes a company, a promise to customers does not", () => {
  for (const text of [
    "No soliciting.", "No unsolicited sales emails, please.", "Please do not send unsolicited\ncommercial email.", "We do not accept unsolicited offers.",
    "This address is not for marketing.", "Pas de démarchage commercial", "Ingen uønsket reklame",
  ]) assert.ok(refusesSales(text), text);
  for (const text of [
    "We never send unsolicited email.", "We do not solicit information from children.", "Your data will not be used for marketing.", "Try it. No sales calls.",
  ]) assert.equal(refusesSales(text), false, text);
});

test("Kite writes only where the pages agree on one country that allows it", () => {
  const verdict = (text: string, code: string, { host = id, quote = text.split(". ")[0]!, company = "Quill Harbor" } = {}) =>
    countryHold({ id: host, company }, [page(text)], { code, quote, page: "" });
  for (const [text, code] of [
    ["Quill Harbor, 5 Pier Road, Example City, Ohio, United States", "US"], ["Our office is in Example City, Canada.", "CA"],
    ["Registered office: Example City, New Zealand", "NZ"], ["Quill Harbor Ltd, Example City, United Kingdom", "GB"],
    ["Based in Example City, Ireland. Customers in Germany, India and Japan trust us.", "IE"],
  ] as const) assert.equal(verdict(text, code), undefined, text);

  assert.match(verdict("Quill Harbor GmbH, Musterweg 5, 00000 Musterstadt", "US", { quote: "Quill Harbor GmbH, Musterweg" }) ?? "", /Germany/);
  assert.match(verdict("Impressum\nOur office is in Example City, Ohio, United States", "US") ?? "", /Germany/);
  assert.match(verdict("Our office is in Example City, India", "IN") ?? "", /India/);
  assert.equal(verdict("Our office is in Example City, Finland", "FI"), "Kite doesn’t email companies in Finland. You can contact them yourself.");
  assert.match(verdict("Quill Harbor Oy, Example City", "US") ?? "", /Finland/);
  assert.match(verdict("Based in Example City, Ireland", "IE", { host: "quill.de" }) ?? "", /Germany/, "The domain disagrees.");
  assert.match(verdict("Offices in Example City, Ohio, United States\nOffice in Example City, Canada", "US") ?? "", /more than one country/);
  assert.match(verdict("Quill Harbor, Example City, United Kingdom", "GB") ?? "", /Ltd, PLC or LLP/, "A sole trader is a person.");
  assert.match(verdict("Example City, United Kingdom. Hosted by Other Example Ltd", "GB") ?? "", /Ltd, PLC or LLP/);
  assert.equal(verdict("Our prices are in US dollars.", "CA"), unknownCountry, "The quote does not name the country.");
  assert.equal(verdict("Join teams in Canada and Ireland", "CA"), unknownCountry);
});

test("a current post needs one of the user's own keywords", () => {
  const now = Date.parse("2027-01-31");
  const clients = { enabled: true, offer: "I build search tools.", keywords: ["AI", "Next.js"], address: "", perDay: 3 };
  const rank = (text: string, at = "2027-01-30", kind: "launch" | "hiring" = "launch") => rankSignal({ kind, text, at, url: "" }, clients, now);
  assert.equal(rank("We maintain boats for a living."), undefined, "No keyword, not even inside another word.");
  assert.equal(rank("AI for boats", "2026-12-01"), undefined);
  assert.equal(rank("AI for boats", "yesterday"), undefined);
  const plain = rank("AI for boats")!.score;
  assert.ok(rank("AI for boats in Next.js")!.score > plain);
  assert.ok(rank("AI search for boats")!.score > plain);
  assert.ok(rank("AI for boats", "2027-01-30", "hiring")!.score > plain);
  assert.ok(rank("AI for boats", "2026-12-25")!.score < plain);
});

test("a pass reads at most four other pages, all on the same website", () => {
  const link = (text: string, path: string) => ({ text, url: new URL(path, `https://${id}/`).href });
  const links = [
    link("Blog", "/blog"), link("Contact", "https://other.example/contact"), link("Contact", "/contact#form"), link("Contact us", "/contact"),
    link("Our team", "/people"), link("Services", "/services"), link("Impressum", "/impressum"), link("About", "/about"), link("Home", "/"),
  ];
  assert.deepEqual(pagesToRead(page("", { links })), ["contact", "impressum", "about", "services"].map(path => `https://${id}/${path}`));
});
