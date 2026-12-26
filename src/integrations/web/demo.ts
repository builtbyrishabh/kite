import { SourceError, type SitePage, type SiteReader } from "../../core/ports.ts";

type Page = Pick<SitePage, "title" | "text"> & { emails?: string[]; links?: Record<string, string> };

// Each fictional company shows another way a website can answer "may Kite write to them?".
const sites: Record<string, Record<string, Page>> = {
  trellisbay: {
    "/": {
      title: "Trellis Bay · Booking for independent marinas", links: { "Contact us": "/contact" },
      text: "Trellis Bay lets skippers book a berth in minutes.\nOur harbour staff still search 400 harbour guides by hand to answer questions about depth and power.",
    },
    "/contact": {
      title: "Contact", emails: ["hello@trellisbay.example.test"],
      text: "Write to hello@trellisbay.example.test.\nTrellis Bay, 18 Quay Street, Example City, Oregon, United States",
    },
  },
  pinerelay: {
    "/": {
      title: "Pine Relay", emails: ["info@pinerelay.example.test"], links: { About: "/about" },
      text: "Dispatch for small fleets.\nWhen a planned route fails, dispatchers find the failed step and restart it by hand.\ninfo@pinerelay.example.test",
    },
    "/about": { title: "About Pine Relay", text: "Pine Relay Inc. is based at 7 Depot Road, Example City, Ontario, Canada." },
  },
  juniperweave: {
    "/": {
      title: "Juniper Weave", links: { "Legal notice": "/legal", Contact: "/contact" },
      text: "Reporting for textile mills.\nMill managers search last season's loom reports by hand before they plan a new order.",
    },
    "/legal": { title: "Legal notice", text: "Juniper Weave Ltd is registered in England and Wales. Registered office: 3 Loom Yard, Example City, United Kingdom." },
    "/contact": { title: "Contact", emails: ["team@juniperweave.example.test"], text: "team@juniperweave.example.test" },
  },
  marblenest: {
    "/": {
      title: "Marble Nest", links: { Impressum: "/impressum" },
      text: "Plan museum exhibits together.\nCurators search the archive by hand.",
    },
    "/impressum": {
      title: "Impressum", emails: ["info@marblenest.example.test"],
      text: "Marble Nest GmbH, Musterweg 5, 00000 Musterstadt, Deutschland\ninfo@marblenest.example.test",
    },
  },
  lumensails: {
    "/": {
      title: "Lumen Sails", links: { Team: "/team" },
      emails: ["hello@lumensails.example.test"],
      text: "Lumen Sails plans voyages around the wind.\nLumen Sails, 4 Harbour Street, Example City, United Kingdom\nhello@lumensails.example.test",
    },
    "/team": { title: "Team", text: "Robin Vale, founder" },
  },
  duneledger: {
    "/": {
      title: "Dune Ledger", links: { Contact: "/contact" },
      text: "Invoicing for builders.\nWhen a builder asks about a payment, our support team looks for the old invoice by hand.\nDune Ledger, Example City, Ireland",
    },
    "/contact": { title: "Contact Dune Ledger", text: "Use the form below. We answer within two days." },
  },
  opal: {
    "/": {
      title: "Opal Grid", emails: ["hello@opal.example.test"],
      text: "Solar forecasts for schools.\nPlease do not send unsolicited sales emails to hello@opal.example.test.\nOpal Grid, Example City, New Zealand",
    },
  },
  fern: {
    "/": {
      title: "Copper Fern", emails: ["hello@fern.example.test"],
      text: "Track field repairs offline.\nTechnicians copy failed jobs into a second list by hand.\nCopper Fern, 2 Mill Road, Example City, New Zealand\nhello@fern.example.test",
    },
  },
  ivory: {
    "/": {
      title: "Ivory Interiors", emails: ["hello@ivory.example.test"],
      text: "Curtains and switches for old houses.\nIvory Interiors, Example City, Ireland\nhello@ivory.example.test",
    },
  },
};

export function demoSite(): SiteReader {
  return {
    async read(address, signal) {
      signal.throwIfAborted();
      const url = new URL(address);
      const page = sites[url.hostname.replace(/\.example\.test$/, "")]?.[url.pathname];
      if (!page) throw new SourceError("This sample page does not exist.");
      const { title, text, emails = [], links = {} } = page;
      return { url: url.href, title, text, emails, links: Object.entries(links).map(([label, path]) => ({ text: label, url: url.origin + path })) };
    },
  };
}
