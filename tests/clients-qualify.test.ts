import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCountry, chooseContact, companyDomain, companyName, isNamed, isParked, isRunBy, pagesToRead, rankSignal, readPlaces, refusesSales,
  unknownCountry } from "../src/core/clients/qualify.ts";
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

const recipient = async (host: string, changes: Partial<SitePage>) => {
  const { address, manual } = await chooseContact(host, [page(changes.emails?.join("\n") ?? "", changes)]);
  assert.equal(!!manual, !address, "Everything but an address needs a reason.");
  return address?.to;
};

test("only a general mailbox on the company's own domain is a contact", async () => {
  assert.equal(await recipient(id, { emails: ["careers@" + id, "info@" + id, "hello@" + id] }), "hello@" + id);
  assert.equal(await recipient("quill." + id, { emails: ["hello@" + id] }), undefined, "The parent domain belongs to somebody else.");
  for (const email of [
    "hello@other.example", "hello@quillharbor.example.other.example", "hello@notquillharbor.example", "hello@mail." + id,
    "hello@quіllharbor.example", "hello@xn--qullharbor-vej.example", "hello+sales@" + id, "robin.vale@" + id,
    "careers@" + id, "jobs@" + id, "press@" + id, "privacy@" + id, "support@" + id, "noreply@" + id,
  ]) assert.equal(await recipient(id, { emails: [email] }), undefined, email);
  for (const changes of [{ url: `https://${id}/company/careers` }, { url: `https://jobs.${id}/` }, { url: `https://${id}/team`, title: "We are hiring" }]) {
    assert.equal(await recipient(id, { emails: ["hello@" + id], ...changes }), undefined, "Applicants write to this address.");
  }
  assert.equal(await recipient(id, { emails: ["hello@" + id], title: "Quill Harbor: support for boat yards" }), "hello@" + id, "The title of the home page describes the product.");
});

test("a mailbox doesn't count if its own line or its heading gives it to somebody else", async () => {
  const box = "hello@" + id;
  const write = (text: string, links: string[] = []) =>
    recipient(id, { text, emails: [...new Set(text.toLowerCase().match(/[\w.]+@[\w.-]+\w/g))], links: links.map(name => ({ text: name, url: `https://${id}/x` })) });
  for (const text of [
    box + " · Existing clients only", "Careers only: " + box, "Careers\n" + box, "Jobs\nWe look for people who care.\n" + box, "For press: " + box, "Members only: " + box,
    "Billing inquiries: " + box, "Billing\n" + box, "Media: " + box, "Legal and privacy requests\n" + box, "Security issues? " + box, "For privacy concerns, email " + box,
    "Applicants write to Hello@" + id, "Existing customers | " + box, "Support\n" + box, "Current clients\nWrite to us at any time.\n" + box,
    "Contact\n" + box + "\nCareers\n" + box,
  ]) assert.equal(await write(text), undefined, text);
  for (const text of [
    box, "Careers\nSee our open roles\nContact\n" + box, "Contact · " + box + " · Press: press@" + id, "Support: support@" + id + "\n" + box,
    "We support small teams.\nOur office\n" + box, "Questions? Write to " + box + " and we answer within a day.",
  ]) assert.equal(await write(text), box, text);
  assert.equal(await write(`Careers\n${box}`, ["Careers"]), box, "A link in the menu is not a heading.");
  assert.equal(await write(`Careers · Press · ${box}`, ["Careers", "Press"]), box);
  for (const footer of [`Legal · Privacy · ${box}`, `Legal Privacy ${box}`, `Legal\nPrivacy\n${box}`, `Privacy · Questions? ${box}`, `© 2026 Quill Harbor. Privacy. ${box}`]) {
    assert.equal(await write(footer, ["Legal", "Privacy"]), box, footer);
  }
  assert.equal(await write(`Legal · Privacy · Questions? ${box}`), box, "A row without links.");
  assert.equal(await recipient("quill-jobs.example", { emails: ["hello@quill-jobs.example"] }), "hello@quill-jobs.example", "The domain itself limits nothing.");
  assert.equal(await write(`${box} · Existing clients only\ninfo@${id}`), "info@" + id, "Another general address can still be open.");
});

test("without a general address the user gets the reason and the page that helps", async () => {
  const at = (path: string, ...emails: string[]) => page(emails.join("\n"), { url: `https://${id}/${path}`, emails });
  const about = at("about", "robin.vale@" + id), contact = at("contact", "careers@" + id);
  for (const [pages, manual, form] of [
    [[about, contact], "This website only lists a person’s address.", contact.url],
    [[about], "This website only lists a person’s address.", about.url],
    [[contact], "This website has a contact page but no general address like hello@.", contact.url],
    [[at("", "hello@other.example")], "This website only lists an address on another domain.", `https://${id}/`],
    [[at("careers", "hello@" + id)], "This website keeps its general address for other messages.", undefined],
    [[at("", "careers@" + id)], "This website lists no general address like hello@.", undefined],
  ] as const) assert.deepEqual(await chooseContact(id, [...pages]), { address: undefined, manual, form: form && { form } }, manual);
  const { address, form, manual } = await chooseContact(id, [at("", "hello@" + id), contact]);
  assert.deepEqual([address, form, manual], [{ to: "hello@" + id, page: `https://${id}/` }, { form: contact.url }, undefined]);
});

test("one company has one name, however it is written", () => {
  for (const name of ["Sable Port", "SablePort", "sable-port", "Sable Port, Inc.", "Sáble Port™ Ltd"]) assert.equal(companyName(name), "sableport", name);
  assert.notEqual(companyName("Sable Port Labs"), "sableport");
  assert.notEqual(companyName("★"), companyName("☆"), "Two names without letters are still two names.");
});

test("a website belongs to the company if its domain, title or copyright line is the whole name", () => {
  const belongs = (company: string, host: string, text = "", title = "") => isNamed({ id: host, company }, title) || isRunBy(company, text);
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
  for (const text of ["★", "© 2026", "© 2026 Forge"]) assert.equal(belongs("★", "forge.example", text), false, text);
});

test("a parked domain is nobody's website", () => {
  for (const text of ["quillharbor.example is for sale", "Buy this domain", "This domain is parked free of charge.", "This domain may be for sale!"]) {
    assert.ok(isParked(text), text);
  }
  assert.equal(isParked("Boats for sale. Parked boats are safe with us."), false);
});

test("a notice to senders closes a company, a promise to customers does not", () => {
  for (const text of [
    "No soliciting.", "No unsolicited sales emails, please.", "Please do not send unsolicited\ncommercial email.", "We do not accept unsolicited offers.",
    "This address is not for marketing.", "Please do not send us sales emails.", "Cold emails will be deleted.", "We don't respond to sales inquiries.",
    "No cold calls.", "Please never send marketing offers to this address.", "Do not solicit.", "Solicitations are not welcome.", "Pas de démarchage commercial", "Ingen uønsket reklame",
    "No vendor emails", "No vendor inquiries please.", "Keine Werbung bitte", "Bitte keine Werbeanrufe", "Keine unaufgeforderte Werbung!",
    "We ask vendors to refrain from contacting us.", "Vendors, please don’t email us.", "Please don't pitch your services to us.", "Never pitch us.",
  ]) assert.ok(refusesSales(text), text);
  for (const text of [
    "We never send unsolicited email.", "We do not solicit information from children.", "Your data will not be used for marketing.", "Try it. No sales calls.",
    "No spam, unsubscribe anytime.", "You will never receive marketing emails.", "Don't hesitate to write to us with sales inquiries.", "Sales inquiries: hello@quill.example",
    "This does not constitute an offer to sell or a solicitation of an offer to buy securities.", "We do not share your address\nSales inquiries",
    "No vendor lock-in.", "Never miss an email from a vendor.", "Wir zeigen keine Anzeigen.",
    "We will never sell your data to anyone.", "Our vendors do not contact you.", "Vendors who have questions can contact us.",
    "Recruitment agencies, please do not contact us about this position.", "Vendors, do not hesitate to contact us.", "Don't pitch your idea before you know your customers.",
  ]) assert.equal(refusesSales(text), false, text);
});

const hold = async (text: string, code?: string, { host = id, quote = text.split("\n")[0]!, company = "Quill Harbor" } = {}) => {
  const { held, manual } = checkCountry(host, await readPlaces({ company }, [page(text)]), code === undefined ? undefined : { code, quote, page: "" });
  assert.ok(!held || !manual);
  return held ?? manual;
};

test("a country counts if a line says where the company itself is", async () => {
  for (const [text, code] of [
    ["Quill Harbor, 5 Pier Road, Example City, Ohio, United States", "US"], ["Our office is in Example City, Canada.", "CA"],
    ["Based in Example City, Ireland. Customers in Germany, India and Japan trust us.", "IE"],
    ["We are based in Austin, Texas, and serve teams in Germany.", "US"], ["Quill Harbor, Inc.\nColumbus, Ohio", "US"],
    ["5 Pier Road\nSuite 200\nColumbus, OH 43004\nUnited States", "US"], ["Write to us at 5 Pier Road, Columbus, OH 43004", "US"],
    ["200 Loom Street West, Toronto, ON M5V 2T6", "CA"], ["Registered office: 7 Quay Street, Auckland 1010, New Zealand", "NZ"],
    ["Quill Harbor Ltd is registered in England and Wales No. 01234567.", "GB"], ["Quay House, Dublin 2, D02 X285", "IE"],
    ["SARL Quill Harbor, 12 rue des Exemples, 75002 Paris, France", "FR"], ["US company based in Austin", "US"], ["US headquarters in Tampa", "US"],
    ["Quill Harbor is a US-based company.", "US"], ["We're a Canadian-owned company based in Example City, Canada.", "CA"], ["Storgata 5, 0155 Oslo, Norway", "NO"],
    ["We are a family-owned company based in Austin, Texas.", "US"], ["We are an owner-operated studio based in Austin, Texas.", "US"], ["We are a venture-backed startup based in Austin, Texas.", "US"],
  ] as const) {
    assert.equal(await hold(text), undefined, text);
    assert.equal(await hold(text, code), undefined, text);
  }
});

test("a line above an address takes it away only if it introduces somebody else", async () => {
  const address = "5 Pier Road, Columbus, OH 43004";
  for (const above of ["Built for boat owners", "Backed by Vale Capital", "Owner-operated since 2019"]) {
    assert.equal(await hold(above + "\n" + address, "US", { quote: address }), undefined, above);
  }
  for (const above of ["Our parent company:", "Blog\nParent company\nVale Bikes", "The owner:", "Our funders"]) {
    assert.equal(await hold(above + "\n" + address, "US", { quote: address }), unknownCountry, above);
  }
});

test("a country in any other line stays unknown", async () => {
  for (const text of [
    "We serve customers across the United States", "We help teams based in the United States", "Our customers are based in Canada.",
    "Dentists located in Ohio love us.", "Quill Harbor is a registered trademark in the United States", "Based in the United States? Call us.",
    "Address validation for the United States", "Governed by the laws of the State of Delaware", "Jane Roe, Columbus, Ohio", "United States", "Trusted by 500 Dentists, Ohio",
    "Meet us on 3 March in Austin, Texas", "3 Open Roles\nSenior Engineer\nAustin, Texas", "Quill Harbor\nPricing\nUnited States", "Loved by Air Canada",
    "Headquartered in Stockholm, with an office in New York", "Offices in New York and Berlin",
    "Hosted by Hoster Example Inc., 5 Pier Road, Columbus, OH 43004", "Our prices are in US dollars.",
    "Our customer Vale Bikes, 5 Pier Road, Columbus, OH 43004", "Our investors are based in Seattle, WA, USA", "Our team of investors is based in Austin, Texas", "US company formation made easy", "Investors: based in Austin, Texas",
    "Our backers are based in Columbus, Ohio", "Our users are based in the United States", "Our partners are located in Austin, Texas",
    "We are funded by a company based in Austin, Texas.", "We are owned and operated by Vale Bikes, based in Austin, Texas.", "Our parent company is based in Austin, Texas.",
    "Our parent company, 5 Pier Road, Columbus, OH 43004", "Our owner is a US company based in Austin", "We have a new owner, based in Austin, Texas.", "We have one funder, based in Austin, Texas.", "We were acquired by a US company based in Austin",
    "Their team is based in Austin, Texas", "Vale Bikes is a US company based in Austin", "Every US company needs boats", "Built for a US company", "Our US office: Tampa",
  ]) assert.equal(await hold(text, text.includes("Canada") ? "CA" : "US"), unknownCountry, text);
  const both = "We are based in Austin, Texas.\nWe serve customers across the United States";
  assert.equal(await hold(both, "US"), undefined);
  assert.equal(await hold(both, "US", { quote: "customers across the United States" }), unknownCountry, "The quote is about customers.");
  assert.equal(await hold(both, "CA"), unknownCountry);
});

test("one sign of a closed or second country holds the company", async () => {
  const office = "Quill Harbor, 5 Pier Road, New York, NY 10001\n";
  assert.equal(await hold(office, "US"), undefined);
  for (const [text, country] of [
    ["Quill Harbor GmbH", /Germany/], ["Impressum", /Germany/], ["Sitz der Gesellschaft: Musterstadt", /Germany/], ["Registergericht: Musterstadt", /Germany/], ["HRB 12345", /Germany/],
    ["Quill Harbor Pvt Ltd", /India/], ["Quill Harbor Pty Ltd", /Australia/], ["KvK 12345678", /Netherlands/], ["Quill Harbor sp. z o.o.", /Poland/],
    ["Quill Harbor OÜ", /Estonia/], ["Quill Harbor Oy, Example City", /Finland/], ["Our office is in Example City, India", /India/], ["We are based in Finland.", /Finland/],
  ] as const) assert.match((await hold(office + text, "US")) ?? "", country, text);
  assert.equal(await hold("Our office is in Example City, Finland"), "Kite doesn’t email companies in Finland. You can contact them yourself.");
  assert.match((await hold(office, "US", { host: "quill.de" })) ?? "", /Germany/, "The domain disagrees.");
  for (const text of ["Our office is in Example City, Canada", "Toronto, Canada", "Berlin, Germany", "Blog · Berlin, Germany · Jobs"]) {
    assert.match((await hold(office + text, "US")) ?? "", /more than one country/, text);
  }
});

test("a page written to be slow doesn't stop Kite, and a long one leaves the window its turns", async () => {
  const begin = performance.now();
  for (const part of [" ", "\t", "|", "A\n", "copyright ", "copyright 2 | ", "Quill Harbor\n", "1 Mill Street, A\n", "no sales ", ". A", "A,", "keine ", "US "]) {
    const text = part.repeat(100_000 / part.length);
    isRunBy("Quill Harbor", text);
    isParked(text);
    refusesSales(text);
    await hold(text);
  }
  assert.ok(performance.now() - begin < 10_000);

  let turns = 0;
  let reading = true;
  const turn = () => { turns++; if (reading) setImmediate(turn); };
  setImmediate(turn);
  await hold("Boats\n".repeat(20_000));
  reading = false;
  assert.ok(turns >= 10, `${turns} turns`);
});

test("a UK company has to show that it isn't one person", async () => {
  for (const text of ["Quill Harbor, Example City, United Kingdom", "Quill Harbor, Example City, United Kingdom\nHosted by Other Example Ltd"]) {
    assert.match((await hold(text, "GB")) ?? "", /Ltd, PLC or LLP/, text);
  }
  assert.equal(await hold("Quill Harbor Ltd, Example City, United Kingdom", "GB"), undefined);
  const pages = [page("Quill Harbor Ltd, Example City, United Kingdom"), page("Boats")];
  assert.deepEqual(checkCountry(id, await readPlaces({ company: "Quill Harbor" }, pages)), {}, "One page with the full name is enough.");
  assert.equal(await hold("Pier Boats Ltd t/a Quill Harbor\nRegistered in England and Wales", "GB", { quote: "Registered in England and Wales" }), undefined);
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
  assert.deepEqual(pagesToRead(page("", { links })), ["contact", "impressum", "about", "services"].map((path, i) =>
    ({ url: `https://${id}/${path}`, required: i < 2 })), "Only a contact or legal page can hide a refusal.");
});
