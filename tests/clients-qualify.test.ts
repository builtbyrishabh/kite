import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseContact, companyDomain, countryHold, isParked, ownsWebsite, pagesToRead, rankSignal, refusesSales, unknownCountry } from "../src/core/clients/qualify.ts";
import type { SitePage } from "../src/core/ports.ts";

const id = "quillharbor.example";
function page(text: string, changes: Partial<SitePage> = {}): SitePage {
  return { url: `https://${id}/`, title: "", text, emails: [], links: [], ...changes };
}

test("a company has one domain, and only the usual parts of its website lead to it", () => {
  for (const host of ["quill.example", "www.quill.example", "app.quill.example.", "docs.quill.example", "en.quill.example", "www.shop.quill.example"]) {
    assert.equal(companyDomain(`https://${host}/x`), "quill.example", host);
  }
  for (const host of ["shop1.hoster.example", "quill.hoster.example", "app.example", "app.co.uk", "quill.co.uk"]) {
    assert.equal(companyDomain("https://" + host), host);
  }
});

test("only a general mailbox on the company's own domain is a contact", () => {
  const recipient = (host: string, ...emails: string[]) => {
    const { contact, held } = chooseContact(host, [page("", { emails })]);
    assert.equal(!!held, !contact || !("to" in contact), "Everything but an address needs a reason.");
    return contact && "to" in contact ? contact.to : undefined;
  };
  assert.equal(recipient(id, "careers@" + id, "info@" + id, "hello@" + id), "hello@" + id);
  assert.equal(recipient("quill." + id, "hello@" + id), undefined, "The parent domain belongs to somebody else.");
  for (const email of [
    "hello@other.example", "hello@quillharbor.example.other.example", "hello@notquillharbor.example", "hello@mail." + id,
    "hello@quіllharbor.example", "hello@xn--qullharbor-vej.example", "hello+sales@" + id, "robin.vale@" + id,
    "careers@" + id, "jobs@" + id, "press@" + id, "privacy@" + id, "support@" + id, "noreply@" + id,
  ]) assert.equal(recipient(id, email), undefined, email);
  for (const changes of [{ url: `https://${id}/company/careers` }, { url: `https://jobs.${id}/` }, { url: `https://${id}/team`, title: "We are hiring" }]) {
    assert.equal(chooseContact(id, [page("", { emails: ["hello@" + id], ...changes })]).contact, undefined, "Applicants write to this address.");
  }
});

test("without a general address the user gets the page that helps", () => {
  const about = page("", { url: `https://${id}/about`, emails: ["robin.vale@" + id] });
  const contact = page("", { url: `https://${id}/contact`, emails: ["careers@" + id] });
  assert.deepEqual(chooseContact(id, [about, contact]).contact, { form: about.url });
  assert.deepEqual(chooseContact(id, [contact]).contact, { form: contact.url });
  assert.equal(chooseContact(id, [page("")]).contact, undefined);
});

test("a website belongs to the company if its domain, title or copyright line is the whole name", () => {
  const belongs = (company: string, host: string, text = "", title = "") => ownsWebsite({ id: host, company }, [page(text, { title }), page("Contact")]);
  for (const host of ["quillharbor.example", "quill-harbor.example", "getquillharbor.example", "quillharborhq.example", "quillharbor.co.example"]) {
    assert.ok(belongs("Quill Harbor, Inc.", host), host);
  }
  assert.ok(belongs("Quill.ai", "quill.ai"));
  assert.ok(belongs("app.quill.example", "quill.example"), "The post named nothing but the website.");
  for (const title of ["Quill Harbor", "Welcome to Quill Harbor – Boats", "Boats | QuillHarbor Ltd."]) {
    assert.ok(belongs("Quill Harbor", "qh.example", "", title), title);
  }
  assert.ok(belongs("Quill & Härbor Pvt. Ltd.", "qh.example", "", "Quill and Harbor: Boats"));
  for (const text of [
    "© 2026 Quill Harbor", "Copyright © 2019–2026 Quill Harbor, Inc. All rights reserved.", "(c) Quill Harbor®. Boats", "Quill Harbor © 2026",
    "This website is operated by Quill Harbor LLC.",
  ]) assert.ok(belongs("Quill Harbor", "qh.example", "Boats\n" + text), text);

  for (const title of ["Quill Harbor Forge", "How Quill Harbor saved a week", "Reviews of Quill Harbor"]) {
    assert.equal(belongs("Quill Harbor", "forge.example", "", title), false, title);
  }
  for (const text of [
    "Trusted by Quill Harbor and Cedar Loom", "Quill Harbor", "© 2026 Quill Harbor Forge, Inc.", "© 2026 Cedar Loom. Quill Harbor is a customer.",
    "Website by Quill Harbor", "Quill Harbor is a trademark of its owner.",
  ]) assert.equal(belongs("Quill Harbor", "forge.example", text), false, text);
  assert.equal(belongs("★", "forge.example", "★"), false);
});

test("a parked domain is nobody's website", () => {
  for (const text of ["quillharbor.example is for sale", "Buy this domain", "This domain is parked free of charge.", "This domain may be for sale!"]) {
    assert.ok(isParked([page(text)]), text);
  }
  assert.equal(isParked([page("Boats for sale. Parked boats are safe with us.")]), false);
});

test("a notice to senders closes a company, a promise to customers does not", () => {
  for (const text of [
    "No soliciting.", "No unsolicited sales emails, please.", "Please do not send unsolicited\ncommercial email.", "We do not accept unsolicited offers.",
    "This address is not for marketing.", "Please do not send us sales emails.", "Cold emails will be deleted.", "We don't respond to sales inquiries.",
    "No cold calls.", "Please never send marketing offers to this address.", "Do not solicit.", "Solicitations are not welcome.", "Pas de démarchage commercial", "Ingen uønsket reklame",
  ]) assert.ok(refusesSales(text), text);
  for (const text of [
    "We never send unsolicited email.", "We do not solicit information from children.", "Your data will not be used for marketing.", "Try it. No sales calls.",
    "No spam, unsubscribe anytime.", "You will never receive marketing emails.", "Don't hesitate to write to us with sales inquiries.", "Sales inquiries: hello@quill.example",
    "This does not constitute an offer to sell or a solicitation of an offer to buy securities.", "We do not share your address\nSales inquiries",
  ]) assert.equal(refusesSales(text), false, text);
});

const hold = (text: string, code?: string, { host = id, quote = text.split("\n")[0]!, company = "Quill Harbor" } = {}) =>
  countryHold({ id: host, company }, [page(text)], code === undefined ? undefined : { code, quote, page: "" });

test("a country counts if a line says where the company itself is", () => {
  for (const [text, code] of [
    ["Quill Harbor, 5 Pier Road, Example City, Ohio, United States", "US"], ["Our office is in Example City, Canada.", "CA"],
    ["Based in Example City, Ireland. Customers in Germany, India and Japan trust us.", "IE"],
    ["We are based in Austin, Texas, and serve teams in Germany.", "US"], ["Quill Harbor, Inc.\nColumbus, Ohio", "US"],
    ["5 Pier Road\nSuite 200\nColumbus, OH 43004\nUnited States", "US"], ["Write to us at 5 Pier Road, Columbus, OH 43004", "US"],
    ["200 Loom Street West, Toronto, ON M5V 2T6", "CA"], ["Registered office: 7 Quay Street, Auckland 1010, New Zealand", "NZ"],
    ["Quill Harbor Ltd is registered in England and Wales No. 01234567.", "GB"], ["Quay House, Dublin 2, D02 X285", "IE"],
    ["SARL Quill Harbor, 12 rue des Exemples, 75002 Paris, France", "FR"], ["Storgata 5, 0155 Oslo, Norway", "NO"],
  ] as const) {
    assert.equal(hold(text), undefined, text);
    assert.equal(hold(text, code), undefined, text);
  }
});

test("a country in any other line stays unknown", () => {
  for (const text of [
    "We serve customers across the United States", "We help teams based in the United States", "Our customers are based in Canada.",
    "Dentists located in Ohio love us.", "Quill Harbor is a registered trademark in the United States", "Based in the United States? Call us.",
    "Address validation for the United States", "Governed by the laws of the State of Delaware", "Jane Roe, Columbus, Ohio", "United States", "Trusted by 500 Dentists, Ohio",
    "Meet us on 3 March in Austin, Texas", "3 Open Roles\nSenior Engineer\nAustin, Texas", "Quill Harbor\nPricing\nUnited States", "Loved by Air Canada",
    "Headquartered in Stockholm, with an office in New York", "Offices in New York and Berlin",
    "Hosted by Hoster Example Inc., 5 Pier Road, Columbus, OH 43004", "Our prices are in US dollars.",
    "Our customer Vale Bikes, 5 Pier Road, Columbus, OH 43004",
  ]) assert.equal(hold(text, text.includes("Canada") ? "CA" : "US"), unknownCountry, text);
  const both = "We are based in Austin, Texas.\nWe serve customers across the United States";
  assert.equal(hold(both, "US"), undefined);
  assert.equal(hold(both, "US", { quote: "customers across the United States" }), unknownCountry, "The quote is about customers.");
  assert.equal(hold(both, "CA"), unknownCountry);
});

test("one sign of a closed or second country holds the company", () => {
  const office = "Quill Harbor, 5 Pier Road, New York, NY 10001\n";
  assert.equal(hold(office, "US"), undefined);
  for (const [text, country] of [
    ["Quill Harbor GmbH", /Germany/], ["Impressum", /Germany/], ["Sitz der Gesellschaft: Musterstadt", /Germany/], ["Registergericht: Musterstadt", /Germany/], ["HRB 12345", /Germany/],
    ["Quill Harbor Pvt Ltd", /India/], ["Quill Harbor Pty Ltd", /Australia/], ["KvK 12345678", /Netherlands/], ["Quill Harbor sp. z o.o.", /Poland/],
    ["Quill Harbor OÜ", /Estonia/], ["Quill Harbor Oy, Example City", /Finland/], ["Our office is in Example City, India", /India/], ["We are based in Finland.", /Finland/],
  ] as const) assert.match(hold(office + text, "US") ?? "", country, text);
  assert.equal(hold("Our office is in Example City, Finland"), "Kite doesn’t email companies in Finland. You can contact them yourself.");
  assert.match(hold(office, "US", { host: "quill.de" }) ?? "", /Germany/, "The domain disagrees.");
  for (const text of ["Our office is in Example City, Canada", "Toronto, Canada", "Berlin, Germany", "Blog · Berlin, Germany · Jobs"]) {
    assert.match(hold(office + text, "US") ?? "", /more than one country/, text);
  }
});

test("a page written to be slow doesn't stop Kite", () => {
  const begin = performance.now();
  for (const part of [" ", "\t", "|", "A\n", "copyright ", "copyright 2 | ", "Quill Harbor\n", "1 Mill Street, A\n", "no sales ", ". A", "A,"]) {
    const pages = [page(part.repeat(100_000 / part.length))];
    ownsWebsite({ id: "inkwell.example", company: "Quill Harbor" }, pages);
    isParked(pages);
    refusesSales(pages[0]!.text);
    hold(pages[0]!.text);
  }
  assert.ok(performance.now() - begin < 10_000);
});

test("a UK company has to show that it isn't one person", () => {
  for (const text of ["Quill Harbor, Example City, United Kingdom", "Quill Harbor, Example City, United Kingdom\nHosted by Other Example Ltd"]) {
    assert.match(hold(text, "GB") ?? "", /Ltd, PLC or LLP/, text);
  }
  assert.equal(hold("Quill Harbor Ltd, Example City, United Kingdom", "GB"), undefined);
  assert.equal(hold("Pier Boats Ltd t/a Quill Harbor\nRegistered in England and Wales", "GB", { quote: "Registered in England and Wales" }), undefined);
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
