import type { Transport } from "../sources/http.ts";

export const demoTransport: Transport = async url => {
  const { pathname, searchParams } = new URL(url);
  const now = new Date();
  const ago = (days: number) => Math.floor(now.getTime() / 1000) - days * 86400;
  const month = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const thread = { title: `Ask HN: Who is hiring? (${month})`, author: "whoishiring" };
  if (pathname.endsWith("/items/80")) {
    const children = [
      'Lumen Sails | Product designer | Remote<p>Help redesign our voyage planner. <a href="https://lumensails.example.test/jobs">Roles</a>',
      "Juniper Weave | Data engineer | Hybrid<p>Build reporting for textile mills. https://juniperweave.example.test",
      "Dune Ledger | QA lead | Remote<p>Test invoicing for builders. https://duneledger.example.test",
      "Slate Grove | Support engineer | Remote<p>Apply at https://jobs.lever.co/slate-grove",
    ].map((text, i) => ({
      id: 81 + i, type: "comment", parent_id: 80, text, created_at: new Date(ago(i + 1) * 1000).toISOString(),
    }));
    return Response.json({ ...thread, id: 80, children });
  }
  const query = searchParams.get("query");
  if (query === "who is hiring") return Response.json({ hits: [{ ...thread, objectID: "80", created_at_i: ago(7) }] });
  const show = query === "Show HN";
  const entries = show ? [
    ["Opal Grid", "Solar forecasts for schools", "opal"],
    ["Copper Fern", "Track field repairs offline", "fern"],
    ["Ivory Switch", "Test billing migrations", "ivory"],
  ] : [
    ["Trellis Bay", "Booking for independent marinas", "trellisbay"],
    ["Pine Relay", "Dispatch for small fleets", "pinerelay"],
    ["Marble Nest", "Plan museum exhibits", "marblenest"],
    ["Pine Relay", "Fleet scheduling pilot", "pinerelay"],
    ["Lilac Reef", "Reef survey tools"],
  ];
  const hits = entries.map(([company, pitch, host], i) => ({
    objectID: String((show ? 20 : 10) + i), created_at_i: ago(i + 1), points: 12 + i,
    title: `${query}: ${company} – ${pitch}`,
    url: show ? `https://${host}.example.test/start` : undefined,
    story_text: !show && host ? `Try our beta at <a href="https://${host}.example.test">our site</a>.` : null,
  }));
  return Response.json({ hits });
};
