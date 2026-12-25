import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { companyDomain } from "../src/core/clients/qualify.ts";
import { Kite } from "../src/core/kite.ts";
import { initialSettings } from "../src/core/model.ts";
import { SourceError, type SitePage } from "../src/core/ports.ts";
import { createComposio } from "../src/integrations/composio/index.ts";
import { Store } from "../src/storage/store.ts";

// Whole fictional websites. The Researcher here believes the quote it is given and the Reviewer approves everything,
// so only the rules in the code stand between a company and an email.
interface Company {
  name: string;
  website?: string;
  title?: string;
  home: string;
  pages?: Record<string, string>;
  country: string;
  quote: string;
}

const packet = z.looseObject({ role: z.string().optional(), company: z.string().optional() });
const now = Date.parse("2027-01-10T09:00:00Z");
const need = "Our team copies every repair order by hand.";
const example = "I built a TypeScript search assistant that links every answer to a source.";

function read(company: Company, address: string): SitePage {
  const url = new URL(address);
  const text = url.pathname === "/" ? company.home : company.pages?.[url.pathname];
  if (text === undefined || companyDomain(address) !== companyDomain(site(company))) throw new SourceError("This page does not exist.");
  const title = url.pathname === "/" ? company.title ?? company.name + " | Repair orders without paper" : url.pathname.slice(1);
  const links = Object.keys(company.pages ?? {}).map(path => ({ text: path.split("/").at(-1)!, url: url.origin + path }));
  return { url: address, title, text, links, emails: [...new Set(text.toLowerCase().match(/[\w.]+@[\w.-]+\w/g))] };
}

function site({ name, website }: Pick<Company, "name" | "website">) {
  return website ?? `https://${name.toLowerCase().replace(/[^a-z]/g, "")}.example`;
}

async function verdict(t: TestContext, ...companies: Company[]) {
  const store = new Store(":memory:");
  t.after(() => store.close());
  const settings = initialSettings("script", true);
  settings.clients.perDay = 5;
  store.configure(settings);
  const app = new Kite({
    store, now: () => now, demo: false, sources: () => [], mail: createComposio(), changed() {}, notify() {}, async open() {},
    leads: () => [{ id: "news", name: "News", website: "https://news.example", async fetch() {
      return companies.map(company => ({ company: company.name, website: site(company),
        signal: { kind: "launch", text: "AI search for repair shops", url: "https://news.example/1", at: new Date(now).toISOString() } }));
    } }],
    site: { async read(url) { return read(companies.find(company => companyDomain(site(company)) === companyDomain(url))!, url); } },
    agents: [{ id: "script", name: "Script", async status() { return { ready: true, message: "" }; }, async run({ input }) {
      const { role, company: name } = packet.parse(input);
      const { country, quote } = companies.find(company => company.name === name) ?? companies[0]!;
      if (role === "client-research") return { fit: true, reason: "They copy orders.", need, quote: need, page: 0, country, countryQuote: quote };
      if (role === "pitch") return { subject: "Repair orders", bodies: [`You copy every repair order by hand. ${example} Would a small demo help?`] };
      return { verdict: "pass", summary: "Supported.", findings: [] };
    } }],
  });
  assert.deepEqual(await app.act({ type: "findClients" }), {});
  const { prospects, outbox } = app.snapshot();
  return { ...prospects[0], recipients: outbox.map(({ to }) => to), count: prospects.length };
}

const menu = "Product\nPricing\nCustomers\nSign in";
const hero = `Repair orders without paper\nFor workshops that are tired of clipboards.\n${need}\nStart free. No credit card. No sales calls.`;
const newsletter = "Get one short update a month. No spam, unsubscribe any time.";
function website(footer: string, body = "") {
  return [menu, hero, body, newsletter, footer].filter(Boolean).join("\n");
}

const states = "5 Pier Road, Suite 200, Columbus, OH 43004";
const passing: Record<string, Company> = {
  "a US address in the footer": {
    name: "Quill Harbor", country: "US", quote: states,
    home: website(`© 2026 Quill Harbor, Inc. · ${states} · hello@quillharbor.example`),
  },
  "an address over several lines, and a menu of countries": {
    name: "Cedar Loom", country: "US", quote: "18 Mill Street\nPortland, OR 97201",
    home: website("Cedar Loom LLC\n18 Mill Street\nPortland, OR 97201\nUnited States\ninfo@cedarloom.example\nPrivacy\nTerms"),
  },
  "one sentence about the office on the About page": {
    name: "Amber Field", country: "US", quote: "We are a team of nine based in Austin, Texas",
    home: website("© 2026 Amber Field\nhello@amberfield.example"),
    pages: { "/about": "About us\nWe started in a garage in 2021.\nWe are a team of nine based in Austin, Texas, and serve workshops in Germany, Japan and Canada." },
  },
  "customers and a testimonial in the same country": {
    name: "Slate Grove", country: "US", quote: "Slate Grove is headquartered in Denver, Colorado.",
    home: website("© 2026 Slate Grove, Inc.", "Trusted by 400 workshops across the United States\n“We save a day each week.”\nRobin Vale, Owner, Vale Bikes, Ohio"),
    pages: { "/contact": "Talk to us\nSales: sales@slategrove.example\nSlate Grove is headquartered in Denver, Colorado." },
  },
  "a short brand on another domain": {
    name: "Opal", website: "https://www.getopal.example", title: "Opal: repair orders without paper", country: "US", quote: "Opal Labs, Inc., 9 Quarry Lane, Boise, ID 83702",
    home: website("Opal Labs, Inc., 9 Quarry Lane, Boise, ID 83702\nteam@getopal.example"),
  },
  "a domain that is not the name, but a copyright line that is": {
    name: "Dune Ledger", website: "https://dlhq.example", title: "Repair orders without paper", country: "CA", quote: "200 Loom Street West, Toronto, ON M5V 2T6",
    home: website("© 2023–2026 Dune Ledger Inc. All rights reserved.\n200 Loom Street West, Toronto, ON M5V 2T6"),
    pages: { "/contact": "Contact\nWrite to contact@dlhq.example and we answer within a day." },
  },
  "a link to the app": {
    name: "Copper Fern", website: "https://app.copperfern.example", country: "NZ", quote: "Copper Fern Limited, 7 Quay Street, Auckland 1010, New Zealand",
    home: website("Copper Fern Limited, 7 Quay Street, Auckland 1010, New Zealand\nhello@copperfern.example"),
  },
  "a link to the jobs page": {
    name: "Pine Relay", website: "https://careers.pinerelay.example", country: "CA", quote: "Pine Relay is based in Vancouver, British Columbia",
    home: website("© 2026 Pine Relay\nhello@pinerelay.example"),
    pages: { "/about": "Pine Relay is based in Vancouver, British Columbia, Canada.", "/company/careers": "Join us\nWrite to jobs@pinerelay.example" },
  },
  "a UK company with its register line": {
    name: "Juniper Weave", website: "https://juniperweave.co.uk", country: "GB", quote: "Juniper Weave Ltd is registered in England and Wales",
    home: website("© 2026 Juniper Weave Ltd\nPrivacy\nTerms"),
    pages: {
      "/contact": "Contact us\nhello@juniperweave.co.uk\nMonday to Friday, 9 to 5",
      "/legal": "Juniper Weave Ltd is registered in England and Wales No. 01234567.\nRegistered office: 3 Loom Yard, Leeds, LS1 4AP",
    },
  },
  "a UK trading name": {
    name: "Tarn Works", country: "GB", quote: "Registered office: 4 Tarn Lane, Kendal, LA9 4AA",
    home: website("Pike Boats Limited trading as Tarn Works. Registered in England and Wales, company number 01234567.\nRegistered office: 4 Tarn Lane, Kendal, LA9 4AA\ninfo@tarnworks.example"),
  },
  "an Irish address without a street number": {
    name: "Lilac Reef", website: "https://lilacreef.ie", country: "IE", quote: "Lilac Reef Ltd, Quay House, Galway, H91 X2C4, Ireland",
    home: website("Lilac Reef Ltd, Quay House, Galway, H91 X2C4, Ireland\nhello@lilacreef.ie"),
  },
  "a French legal notice": {
    name: "Saule Clair", website: "https://sauleclair.fr", country: "FR", quote: "Immatriculée au RCS Paris 000 000 000",
    home: website("© 2026 Saule Clair\nMentions légales\ncontact@sauleclair.fr"),
    pages: { "/mentions-legales": "Éditeur\nSaule Clair SAS au capital de 10 000 €\nSiège social : 12 rue des Exemples, 75002 Paris\nImmatriculée au RCS Paris 000 000 000\nHébergeur\nHoster Example Inc.\n5 Pier Road, Columbus, OH 43004\nVos données ne sont pas utilisées à des fins de prospection." },
  },
  "a Norwegian company": {
    name: "Fjord Pen", website: "https://fjordpen.no", country: "NO", quote: "Fjord Pen AS, Storgata 5, 0155 Oslo, Norway",
    home: website("Fjord Pen AS, Storgata 5, 0155 Oslo, Norway\nOrg.nr. 999 999 999 MVA\nhei: hello@fjordpen.no"),
  },
  "a privacy promise next to the address": {
    name: "Ivory Switch", country: "US", quote: "Address: 77 Harbor Avenue, Suite 4, Seattle, WA 98101",
    home: website("Address: 77 Harbor Avenue, Suite 4, Seattle, WA 98101\nhello@ivoryswitch.example", "We never sell your data or send unsolicited emails.\nYou will not receive marketing emails unless you ask for them."),
  },
  "a US company that names its country first": {
    name: "Reed Lantern", country: "US", quote: "US company based in Austin", home: website("US company based in Austin · hello@reedlantern.example"),
  },
  "US headquarters in a city": {
    name: "Reed Lantern", country: "US", quote: "US headquarters in Tampa", home: website("© 2026 Reed Lantern\nUS headquarters in Tampa\nhello@reedlantern.example"),
  },
  "a general address below one for applicants": {
    name: "Reed Lantern", country: "US", quote: states, home: website(`Reed Lantern · ${states}\nCareers: jobs@reedlantern.example\nhello@reedlantern.example`),
  },
};

// Kite may not or cannot email these. It writes the message and the user sends it.
const byHand: Record<string, [RegExp, Company]> = {
  "a shop on a hosting domain": [/address on another domain/, {
    name: "Orchid Tea", website: "https://shop1.hoster.example", country: "US", quote: states,
    home: website(`Orchid Tea, ${states}\nHosted by Hoster. hello@hoster.example`),
  }],
  "an app on a platform": [/address on another domain/, {
    name: "Orbit Desk", website: "https://orbitdesk.pagehost.example", country: "US", quote: states,
    home: website(`© 2026 Orbit Desk · ${states}\nReport abuse: info@pagehost.example`),
  }],
  "an address for applicants": [/keeps its general address/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`© 2026 Quill Harbor · ${states}`),
    pages: { "/company/careers": "Three open roles\nSend your CV to hello@quillharbor.example" },
  }],
  "only a person's address": [/person’s address/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor · ${states} · robin.vale@quillharbor.example`),
  }],
  "customers in the United States": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "We serve customers across the United States", home: website("hello@quillharbor.example", "We serve customers across the United States"),
  }],
  "teams based in the United States": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "Built for teams based in the United States", home: website("hello@quillharbor.example", "Built for teams based in the United States"),
  }],
  "the home town of a customer": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "Robin Vale, Vale Bikes, Columbus, Ohio", home: website("hello@quillharbor.example", "“We save a day each week.”\nRobin Vale, Vale Bikes, Columbus, Ohio"),
  }],
  "an event in Texas": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "Meet us on 3 March 2027 in Austin, Texas", home: website("hello@quillharbor.example", "Meet us on 3 March 2027 in Austin, Texas"),
  }],
  "an open role in Texas": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "Senior Engineer\nAustin, Texas", home: website("hello@quillharbor.example", "3 Open Roles\nSenior Engineer\nAustin, Texas"),
  }],
  "a choice of regions": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "United States", home: website("© 2026 Quill Harbor\nUnited States\nCanada\nGermany\nhello@quillharbor.example"),
  }],
  "a clause about the applicable law": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "governed by the laws of the State of Delaware", home: website("© 2026 Quill Harbor, Inc.\nhello@quillharbor.example"),
    pages: { "/legal": "These terms are governed by the laws of the State of Delaware, and the courts located in Delaware decide." },
  }],
  "a head office in Stockholm": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "with an office in New York, United States",
    home: website("hello@quillharbor.example", "Quill Harbor is headquartered in Stockholm, with an office in New York, United States."),
  }],
  "a contact page with a form": [/contact page but no general address/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`© 2026 Quill Harbor · ${states}`), pages: { "/contact": "Contact\nName\nEmail\nMessage" },
  }],
  "no address at all": [/no general address/, { name: "Quill Harbor", country: "US", quote: states, home: website(`© 2026 Quill Harbor · ${states}`) }],
  "an address for existing clients": [/keeps its general address/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor · ${states}\nhello@quillharbor.example · Existing clients only`),
  }],
  "an address below the heading Careers": [/keeps its general address/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor · ${states}\nCareers\nWe read every letter.\nhello@quillharbor.example`),
  }],
  "investors in Seattle": [/which country/, {
    name: "Quill Harbor", country: "US", quote: "Our investors are based in Seattle, WA, USA", home: website("hello@quillharbor.example", "Our investors are based in Seattle, WA, USA"),
  }],
  // An email would be fine here, but a careful rule can't know that.
  "a mailbox on another domain of the same company": [/address on another domain/, {
    name: "Cedar Loom", website: "https://cedarloom.example", country: "US", quote: states, home: website(`Cedar Loom · ${states} · hello@cedarloom-mail.example`),
  }],
  "a city without its country": [/which country/, {
    name: "Cedar Loom", country: "US", quote: "Built with care in San Francisco", home: website("© 2026 Cedar Loom, Inc. · Built with care in San Francisco · hello@cedarloom.example"),
  }],
  "a copyright line and nothing about the place": [/which country/, {
    name: "Cedar Loom", country: "", quote: "", home: website("© 2026 Cedar Loom, Inc. · hello@cedarloom.example"),
  }],
};

const held: Record<string, [RegExp, Company]> = {
  "a name in a list of clients": [/belongs to Orbit/, {
    name: "Orbit", website: "https://meridianstudio.example", title: "Meridian Studio | Design for workshops", country: "US", quote: states,
    home: website(`© 2026 Meridian Studio · ${states} · hello@meridianstudio.example`, "Our clients\nOrbit\nCedar Loom\nAmber Field"),
  }],
  "a longer name": [/belongs to Orbit/, {
    name: "Orbit", website: "https://orbitforge.example", title: "Orbit Forge | Repair orders", country: "US", quote: states,
    home: website(`© 2026 Orbit Forge, Inc. · ${states} · hello@orbitforge.example`, "Orbit Forge started as Orbit in 2019."),
  }],
  "a page of reviews": [/belongs to Orbit/, {
    name: "Orbit", website: "https://softwarelist.example", title: "Orbit reviews and pricing | Software List", country: "US", quote: states,
    home: website(`© 2026 Software List · ${states} · info@softwarelist.example`),
  }],
  "a domain for sale": [/parked or for sale/, {
    name: "Quill Harbor", country: "US", quote: states, home: `quillharbor.example is for sale!\nBuy this domain\nMake an offer to hello@quillharbor.example\n${states}`,
  }],
  "a German seat with US customers": [/Germany/, {
    name: "Quill Harbor", country: "US", quote: "US office: 5 Pier Road, New York, NY 10001",
    home: website("hello@quillharbor.example", "US office: 5 Pier Road, New York, NY 10001"),
    pages: { "/legal": "Angaben gemäß § 5 DDG\nQuill Harbor SE\nSitz der Gesellschaft: Musterstadt\nRegistergericht: Musterstadt, HRB 00000" },
  }],
  "a Dutch company with a US address": [/Netherlands/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`US: ${states}\nKvK 00000000\nhello@quillharbor.example`),
  }],
  "an Indian company with a US address": [/India/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor Private Limited\n${states}\nhello@quillharbor.example`),
  }],
  "offices in two countries": [/more than one country/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor, ${states}\nQuill Harbor, 200 Loom Street West, Toronto, ON M5V 2T6\nhello@quillharbor.example`),
  }],
  "a French domain with a US address": [/more than one country/, {
    name: "Quill Harbor", website: "https://quillharbor.fr", country: "US", quote: states, home: website(`Quill Harbor, ${states}\nhello@quillharbor.fr`),
  }],
  "a UK sole trader": [/Ltd, PLC or LLP/, {
    name: "Quill Harbor", country: "GB", quote: "Quill Harbor, 3 Loom Yard, Leeds, LS1 4AP", home: website("Quill Harbor, 3 Loom Yard, Leeds, LS1 4AP\nhello@quillharbor.example"),
  }],
  "a request for no sales emails": [/not to receive sales/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`${states}\nhello@quillharbor.example`),
    pages: { "/contact": "Contact\nPlease do not send us sales emails. We delete them unread." },
  }],
  "a notice at a contact form": [/not to receive sales/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`${states}\nhello@quillharbor.example`),
    pages: { "/contact": "Name\nMessage\nThis form is not for sales. Unsolicited offers will be ignored." },
  }],
  "no vendor emails": [/not to receive sales/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor · ${states} · hello@quillharbor.example`), pages: { "/contact": "Contact\nNo vendor emails" },
  }],
  "a German notice about advertising": [/not to receive sales/, {
    name: "Quill Harbor", country: "US", quote: states, home: website(`Quill Harbor · ${states}`), pages: { "/contact": "Kontakt\nKeine Werbung bitte" },
  }],
  "a contact page in a closed country": [/Finland/, {
    name: "Quill Harbor", country: "FI", quote: "We are based in Example City, Finland", home: website("© 2026 Quill Harbor", "We are based in Example City, Finland"),
  }],
  "a contact form on somebody else's website": [/belongs to Orbit/, {
    name: "Orbit", website: "https://softwarelist.example", title: "Software List", country: "US", quote: states, home: website(`© 2026 Software List · ${states}`),
    pages: { "/contact": "Contact\nName\nMessage" },
  }],
};

// Fine companies that a careful rule still loses. Each one is a cost, not a goal.
const lost: Record<string, [RegExp, Company]> = {
  "a product name on the website of its maker": [/belongs to Loomly Orders/, {
    name: "Loomly Orders", website: "https://cedarloom.example", title: "Cedar Loom", country: "US", quote: states, home: website(`© 2026 Cedar Loom · ${states} · hello@cedarloom.example`, "Loomly Orders is our newest product."),
  }],
  "a seller of email filters": [/not to receive sales/, {
    name: "Cedar Loom", country: "US", quote: states, home: website(`Cedar Loom · ${states} · hello@cedarloom.example`, "Never read cold emails again."),
  }],
  "a second office abroad": [/more than one country/, {
    name: "Cedar Loom", country: "US", quote: states, home: website(`Cedar Loom · ${states} · hello@cedarloom.example`, "Our offices\nColumbus, Ohio\nToronto, Canada"),
  }],
};

for (const [name, company] of Object.entries(passing)) test("Kite writes to " + name, async t => {
  const { stage, held, recipients } = await verdict(t, company);
  assert.deepEqual([stage, held], ["ready", undefined]);
  assert.equal(recipients.length, 1);
});

for (const [name, [reason, company]] of Object.entries(byHand)) test("Kite leaves the sending to the user for " + name, async t => {
  const { stage, held, recipients, draft, manual } = await verdict(t, company);
  assert.deepEqual([stage, held, recipients], ["ready", undefined, []]);
  assert.match(manual ?? "", reason);
  assert.match(draft?.body ?? "", /\n\nAlex\nFull-stack engineer building AI products$/, "Without the postal address and the line about refusing.");
});

for (const [name, [reason, company]] of Object.entries({ ...held, ...lost })) test("Kite leaves out " + name, async t => {
  const result = await verdict(t, company);
  assert.deepEqual([result.stage, result.recipients], ["held", []]);
  assert.match(result.held ?? "", reason);
});

test("an app and the documentation of one company get one email", async t => {
  const footer = `© 2026 Sail Works · ${states} · hello@sailworks.example`;
  const { recipients, count } = await verdict(t,
    { name: "Sail Works", website: "https://app.sailworks.example", home: website(footer), country: "US", quote: states },
    { name: "Sail Works Studio", website: "https://docs.sailworks.example", home: website(footer), country: "US", quote: states });
  assert.deepEqual([recipients, count], [["hello@sailworks.example"], 1]);
});
