import assert from "node:assert/strict";
import test from "node:test";
import { SourceError } from "../src/core/ports.ts";
import { siteReader } from "../src/integrations/web/site-reader.ts";

const signal = new AbortController().signal;
const home = "https://example.org/";

function read(body: string, url = home, type: "text/html" | "text/plain" = "text/html") {
  return siteReader(async () => ({ url, type, body })).read(url, signal);
}

async function text(body: string) {
  return (await read(body)).text;
}

async function emails(body: string) {
  return (await read(body)).emails;
}

async function links(body: string, url = home) {
  return (await read(body, url)).links;
}

test("a contact page gives its visible text, the footer address and the site's own links", async () => {
  assert.deepEqual(await read(`<!DOCTYPE html>
<html lang="en"><head>
  <meta charset="utf-8"><title>Contact &amp; directions |
    Alder Joinery</title>
  <script type="application/ld+json">{"@type":"LocalBusiness","email":"schema@example.org"}</script>
  <style>.nav > a::after { content: "styles@example.org" }</style>
</head><body>
<!-- old address: retired@example.org -->
<header><a href="/" aria-label="Alder Joinery home"><svg viewBox="0 0 9 9"><title>Logo</title><path d="M0 0"/></svg></a>
  <nav><ul><li><a href="/about">About us</a></li><li><a href="/work?type=stairs#top">Our
    <b>work</b></a></li><li><a href="https://social.test/alder">Follow us</a></li></ul></nav></header>
<main><h1>Visit the workshop</h1>
  <p>We build stairs&nbsp;and kitchens.<br>Open Monday&ndash;Friday.</p>
  <iframe src="https://maps.test/embed">Map</iframe>
  <noscript><img src="/pixel"> Enable JavaScript</noscript>
  <form action="/send"><label>Your message</label><textarea name="m"></textarea><button>Send</button></form>
</main>
<div class="menu" aria-hidden="true"><a href="/draft">Draft</a> menu@example.org</div>
<template><p>template@example.org</p></template>
<footer><address>12 Mill Lane, Elmford</address>
  <a href="mailto:Hello@Example.org?subject=Hi&amp;cc=copy@example.org">Write to us</a> · Accounts: accounts@example.org.</footer>
</body></html>`, "https://example.org/contact"), {
    url: "https://example.org/contact",
    title: "Contact & directions | Alder Joinery",
    text: "About us\nOur work\nFollow us\nVisit the workshop\nWe build stairs and kitchens.\nOpen Monday–Friday.\nYour messageSend\n"
      + "12 Mill Lane, Elmford\nWrite to us · Accounts: accounts@example.org.",
    emails: ["hello@example.org", "accounts@example.org"],
    links: [
      { text: "Alder Joinery home", url: "https://example.org/" },
      { text: "About us", url: "https://example.org/about" },
      { text: "Our work", url: "https://example.org/work?type=stairs" },
    ],
  });
});

test("an old imprint with table layout, unclosed tags and http links stays readable", async () => {
  assert.deepEqual(await read(`<HTML><HEAD><TITLE>Impressum</TITLE><BASE HREF="http://www.example.org/de/"></HEAD>
<BODY BGCOLOR=#ffffff><CENTER><TABLE BORDER=0><TR><TD><FONT SIZE=2>Holz&shy;werkstatt Beispiel GmbH<TD>Musterstra&szlig;e 1
<TR><TD>E-Mail:<TD><A HREF=mailto:info%40example.org>info@example.org</A><TR><TD>Telefon<TD>030 000000</TABLE></CENTER>
<P>Gesch&auml;ftsf&uuml;hrerin: Erika Muster<P><A HREF="kontakt.html">Kontakt</A> | <A HREF="HTTP://example.org/agb.html">AGB</A>
<!--[if IE]> ie@example.org <![endif]--></BODY></HTML>`, "https://www.example.org/de/impressum.html"), {
    url: "https://www.example.org/de/impressum.html",
    title: "Impressum",
    text: "Holzwerkstatt Beispiel GmbH\nMusterstraße 1\nE-Mail:\ninfo@example.org\nTelefon\n030 000000\n"
      + "Geschäftsführerin: Erika Muster\nKontakt | AGB",
    emails: ["info@example.org"],
    links: [
      { text: "Kontakt", url: "https://www.example.org/de/kontakt.html" },
      { text: "AGB", url: "https://example.org/agb.html" },
    ],
  });
});

test("an about page built from bare spans keeps the published address whole", async () => {
  assert.deepEqual(await read('<title>About</title><div id="root"><div><span>Email</span><span>studio@example.org</span><span>Elmford</span></div>'
    + "<p>We are <!-- -->4<!-- --> people.</p><a href=/team><span>Meet</span> <span>the team</span></a></div><script>window.x={\"a\":\"</div>\"}</script>"), {
    url: home,
    title: "About",
    text: "Emailstudio@example.orgElmford\nWe are 4 people.\nMeet the team",
    emails: ["studio@example.org"],
    links: [{ text: "Meet the team", url: "https://example.org/team" }],
  });
});

test("malformed markup never turns comments, code or attributes into text", async () => {
  for (const [body, expected] of [
    ["a<!-- b -- > c -->d", "ad"],
    ["a<!-->b", "ab"],
    ["a<!--->b", "ab"],
    ["a<!-- b --!>c", "ac"],
    ["a<!-- never closed b", "a"],
    ["a<!b>c<?php echo 1 ?>d</ e>f", "acdf"],
    ["a<![CDATA[b]]>c", "ac"],
    ['a<b title="x > y">c</b>', "ac"],
    ["a<b title='<p>x</p>'>c</b>", "ac"],
    ["a<b title=x>y>c</b>", "ay>c"],
    ['a<img alt="b>c" src=x onerror="d">e', "ae"],
    ['a<b class="c', "a"],
    ["a</b c", "a"],
    ["a<br/", "a"],
    ["a<scr", "a"],
    ['a<b "c" =d>e</b>', "ae"],
    ["a<b/title=c>d", "ad"],
    ["a<", "a<"],
    ["1 < 2 && 3 > 2", "1 < 2 && 3 > 2"],
    ["a<script>b</script >c", "ac"],
    ["a<SCRIPT SRC=x>b</ScRiPt>c", "ac"],
    ["a<script>'</scripty>' b</script>c", "ac"],
    ["a<script>b", "a"],
    ["a<style><b>c</b></style>d", "ad"],
    ["a<svg><text>b</text><script>c</script></svg>d", "ad"],
    ["a<svg/>b", "ab"],
    ["a<noscript><p>b</noscript>c", "ac"],
    ["a<iframe><p>b</p></iframe>c", "ac"],
    ["<frameset><frame src=x><noframes><body><p>a</p></body></noframes></frameset>", ""],
    ["a<title>b</title>c", "ac"],
    ["<p>a<p>b</b></i>c</div>d", "a\nbcd"],
    ["<ul><li>a<li>b</ul>c", "a\nb\nc"],
    ["<table><tr><td>a<td>b<tr><td>c</table>", "a\nb\nc"],
    ["<select><option>a<option>b</select>", "a\nb"],
    ["&lt;b&gt; &#60;i&#62; &amp;amp; &unknown; &copy 2026", "<b> <i> &amp; &unknown; © 2026"],
    ["  a \r\n\t b&nbsp;&nbsp; c<br><br> <br>d  ", "a b c\nd"],
    ["Web&shy;ent\u200bwick<wbr>lung", "Webentwicklung"],
    ["", ""],
  ] as const) assert.equal(await text(body), expected, body);
  const page = await read("<svg><title>a</title></svg><title></title><title>b</title>c<title>d</title>");
  assert.deepEqual([page.title, page.text], ["b", "c"]);
});

test("hidden elements stay hidden until they end, also in malformed markup", async () => {
  for (const [body, expected] of [
    ["a<div hidden>b<div>c</div>d</div>e", "ae"],
    ["a<div HIDDEN=''>b</div>c", "ac"],
    ["a<div hidden=until-found>b</div>c", "ac"],
    ["a<div aria-hidden=TRUE>b</div>c", "ac"],
    ["a<b aria-hidden=false>b</b>c", "abc"],
    ["a<b aria-hidden>b</b>c", "abc"],
    ["a<b data-hidden title=hidden>b</b>c", "abc"],
    ["a<input hidden>b<br hidden>c<img hidden/>d", "abcd"],
    ["<p hidden>a<p>b", "b"],
    ["<ul><li hidden>a<li>b</ul>", "b"],
    ["<div><span hidden>a</div>b", "b"],
    ["a<div hidden>b</span></p>c</div>d", "ad"],
    ["a<div hidden><script></div></script>b</div>c", "ac"],
    ["a<div hidden><!-- </div> -->b</div>c", "ac"],
    ["a<div hidden>b", "a"],
    ["<body hidden>a", ""],
  ] as const) assert.equal(await text(body), expected, body);
  assert.deepEqual(await read("<div hidden><title>a</title><base href=/x/><a href=b>c</a><a href=mailto:d@example.org>e</a>f@example.org</div><a href=g>h</a>"), {
    url: home, title: "", text: "h", emails: [], links: [{ text: "h", url: "https://example.org/g" }],
  });
});

test("only complete addresses that a reader can see are published", async () => {
  for (const [body, expected] of [
    ["Info@Example.org, <b>info@example.org</b> <a href=mailto:INFO@example.org>x</a>", ["info@example.org"]],
    ["(a@example.org) <b@example.org> \"c@example.org\" 'd@example.org' „e@example.org“ f@example.org… Mail:g@example.org!",
      ["a@example.org", "c@example.org", "d@example.org", "e@example.org", "f@example.org", "g@example.org"]],
    ["<b>jo.doe+web@mail.example.org</b>. Thanks", ["jo.doe+web@mail.example.org"]],
    ["&#105;nfo&#64;example&period;org", ["info@example.org"]],
    ["info@<wbr>example.org info<!-- x -->2@example.org sa&shy;les@example.org", ["info@example.org", "info2@example.org", "sales@example.org"]],
    // Obfuscated, incomplete or not an address
    ["name [at] example.org, name(at)example.org, name @ example.org, name@example[dot]org, name@example, @example.org, react@19.3.1", []],
    ["info<span hidden>x</span>.a@example.org<br>info<i>@</i>example.org<br>info@<br>example.org", ["info.a@example.org"]],
    // A part of a longer name would be somebody else's address
    ["ändre@example.org jo.é@example.org o'hara@example.org r&d@example.org .a@example.org a..b@example.org", []],
    ["first.<b>last@example.org</b><br><b>last@example</b>.org<br><b>info@mail.example</b>.org", []],
    ["info@example.orgé info@example.org_x a@b@example.org @name@example.org https://user@example.org/", []],
    ["info@example.org<svg></svg>Elmford", ["info@example.org"]],
    ["<table><tr><td>info@example.org<td>Elmford</table>", ["info@example.org"]],
    ["<img alt=a@example.org title=b@example.org><input value=c@example.org><a href=/ aria-label=d@example.org></a>", []],
    // Links
    ["<a href=' MailTo:a@example.org,%62@example.org ?to=c@example.org&body=d@example.org'>x</a>", ["a@example.org", "b@example.org"]],
    ["<a href='mailto:?subject=a@example.org'>Share</a><a href=mailto:>x</a><a href=mailto:%zz@example.org>x</a><a href=mailto:%FF@example.org>x</a>", []],
    ["<a href=mailto:a%2Cb@example.org>x</a><a href='mailto:Jo <c@example.org>'>x</a><a href=mailto:" + "a".repeat(250) + "@example.org>x</a>", []],
  ] as const) assert.deepEqual(await emails(body), expected, body);
});

test("links stay on the site, use https and carry a name", async () => {
  assert.deepEqual(await links(`<a href="team">Team</a> <a href="/team#jo">Jo</a> <a href="?page=2">Next</a> <a href="#top">Top</a>
    <a href="HTTP://WWW.example.org:80/old page">Old</a> <a href="//example.org/x"><img alt="y"></a> <a href="/shop" aria-label=" Our&#10;shop "><i></i></a>
    <a href="/both" aria-label="Label">Text</a> <a href="/a/../b" hidden>Hidden</a> <a name="anchor">Anchor</a>`, "https://example.org/about/us?page=1"), [
    { text: "Team", url: "https://example.org/about/team" },
    { text: "Jo", url: "https://example.org/team" },
    { text: "Next", url: "https://example.org/about/us?page=2" },
    { text: "Top", url: "https://example.org/about/us?page=1" },
    { text: "Old", url: "https://www.example.org/old%20page" },
    { text: "", url: "https://example.org/x" },
    { text: "Our shop", url: "https://example.org/shop" },
    { text: "Text", url: "https://example.org/both" },
  ]);
  assert.deepEqual(await links(["https://other.org/", "//other.org/", "https://shop.example.org/", "https://example.org.other.org/", "https://example.org:8443/",
    "http://example.org:8080/", "https://user@example.org/", "https://example.org@other.org/", "https://127.0.0.1/", "https://localhost/", "ftp://example.org/",
    "javascript:alert(1)", "java&#10;script:alert(1)", "data:text/html,x", "tel:+490000", "https://", "/" + "a".repeat(2048)]
    .map(href => `<a href="${href}">x</a>`).join("")), []);
});

test("a repeated link appears once, with its first name", async () => {
  assert.deepEqual(await links("<a href=/><img></a><a href=/#a>Home</a><a href=/>Start</a>"), [{ text: "Home", url: home }]);
  assert.deepEqual(await links("<a href=/a>A<p><a href=/b>B</a>C</p><a href=/c>D"), [
    { text: "A", url: "https://example.org/a" }, { text: "B", url: "https://example.org/b" }, { text: "D", url: "https://example.org/c" },
  ]);
});

test("the first base address counts, unless it leaves the site", async () => {
  for (const [base, expected] of [
    ["<base href=/de/>", "https://example.org/de/a"],
    ["<base target=_blank><base href=http://www.example.org/x/><base href=/y/>", "https://www.example.org/x/a"],
    ["<base href=https://other.org/><base href=/y/>", "https://example.org/en/a"],
    ["<base href=javascript:x>", "https://example.org/en/a"],
    ["<noscript><base href=/x/></noscript>", "https://example.org/en/a"],
  ] as const) assert.equal((await links(base + "<a href=a>A</a>", "https://example.org/en/"))[0]?.url, expected, base);
});

test("long pages are cut, but the footer address is still found", async () => {
  const items = Array.from({ length: 1500 }, (_, i) => `<li><a href=/${i}>${"n".repeat(400)}</a>`).join("");
  const page = await read(`<title>${"t".repeat(299)}😀</title><ul>${items}</ul><footer>info@example.org <a href=mailto:jo@example.org>Jo</a>`);
  assert.equal(page.title, "t".repeat(299) + "\ufffd");
  assert.equal(page.text.length, 20_000);
  assert.deepEqual(page.emails, ["jo@example.org", "info@example.org"]);
  assert.equal(page.links.length, 200);
  assert.deepEqual(page.links.at(-1), { text: "n".repeat(300), url: "https://example.org/199" });
  assert.equal((await emails(Array.from({ length: 300 }, (_, i) => `a${i}@example.org`).join(" "))).length, 200);
});

test("a page nested deeper than 512 elements is refused without quoting it", async () => {
  assert.equal(await text("<div>".repeat(511) + "<b>deep</b>"), "deep");
  await assert.rejects(read("private " + "<div>".repeat(513)), (error: unknown) =>
    error instanceof SourceError && error.message === "This page is too complex to read.");
});

test("a hostile page stays fast and lets the app respond", async () => {
  const fill = (unit: string, head = "", tail = "") => head + unit.repeat((1024 * 1024 - head.length - tail.length) / unit.length) + tail;
  for (const body of [
    fill("</xa>", "<xb>".repeat(511)), fill("<a href=b>", `<base href="/${"a".repeat(2000)}/">`), fill(" a", "<a", ">"),
    fill("a<b></b>."), fill("a."), fill("a''"), fill(" \n"),
  ]) {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const start = process.cpuUsage();
    await read(body);
    const { user, system } = process.cpuUsage(start);
    clearInterval(timer);
    // Processor time, because a busy machine makes everything wait. A quadratic step would take minutes.
    assert.ok(user + system < 3_000_000, body.slice(0, 40));
    assert.ok(ticks > 0, body.slice(0, 40));
  }
});

test("cancelling stops between two chunks", async () => {
  const reading = new AbortController();
  const reader = siteReader(async () => ({ url: home, type: "text/html", body: "<p>".repeat(300_000) }));
  setImmediate(() => reading.abort());
  await assert.rejects(reader.read(home, reading.signal), { name: "AbortError" });
});

test("a plain text page gives text and addresses, but no links", async () => {
  assert.deepEqual(await read("Alder  Joinery\r\n\r\n<b>Stairs</b> &amp; doors\nHello@example.org\nhttps://example.org/team\n", home, "text/plain"), {
    url: home, title: "", text: "Alder Joinery\n<b>Stairs</b> &amp; doors\nHello@example.org\nhttps://example.org/team",
    emails: ["hello@example.org"], links: [],
  });
});

test("the reader uses the checked network and passes its errors on", async () => {
  await assert.rejects(siteReader().read("http://example.org/", signal), { message: "Kite only reads public HTTPS websites." });
  const failure = new SourceError("This website returned HTTP 404.");
  await assert.rejects(siteReader(async () => { throw failure; }).read(home, signal), failure);
});
