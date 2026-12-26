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

test("an about page built from bare spans never joins or splits an address", async () => {
  assert.deepEqual(await read('<title>About</title><div id="root"><div><span>Email</span><span>studio@example.org</span><span>Elmford</span></div>'
    + "<p>Write to <b>team@example.org</b>.</p><p>We are <!-- -->4<!-- --> people.</p><a href=/team><span>Meet</span> <span>the team</span></a></div><script>window.x={\"a\":\"</div>\"}</script>"), {
    url: home,
    title: "About",
    text: "Emailstudio@example.orgElmford\nWrite to team@example.org.\nWe are 4 people.\nMeet the team",
    emails: ["team@example.org"],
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
    ["a<noframes><body><p>b</p></body></noframes>c", "ac"],
    ["a<title>b</title>c", "ac"],
    ["<p>a<p>b</b></i>c</div>d", "a\nbcd"],
    ["<ul><li>a<li>b</ul>c", "a\nb\nc"],
    ["<table><tr><td>a<td>b<tr><td>c</table>", "a\nb\nc"],
    ["<select><option>a<option>b</select>", "a\nb"],
    ["&lt;b&gt; &#60;i&#62; &amp;amp; &unknown; &copy 2026", "<b> <i> &amp; &unknown; © 2026"],
    ["  a \r\n\t b&nbsp;&nbsp; c<br><br> <br>d  ", "a b c\nd"],
    ["Web&shy;ent\u200bwi\u2060c\ufeffk<wbr>lung", "Webentwicklung"],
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
    ["a<p style='color:red; DISPLAY : none!important'>b</p><p style=visibility:hidden>c</p><p style='display:block'>d</p>", "a\nd"],
    ["a<video>b</video><audio>c</audio><object>d</object><canvas>e</canvas><datalist><option>f</datalist><details>g</details>", "a\ng"],
    ["a<dialog>b</dialog><dialog open>c</dialog><div popover>d</div>", "a\nc"],
  ] as const) assert.equal(await text(body), expected, body);
  assert.deepEqual(await read("<div hidden><title>a</title><base href=/x/><a href=b>c</a><a href=mailto:d@example.org>e</a>f@example.org</div><a href=/i style=display:none>i</a><a href=g>h</a>"), {
    url: home, title: "", text: "h", emails: [], links: [{ text: "h", url: "https://example.org/g" }],
  });
});

test("an address that an inline style hides is not published", async () => {
  for (const [style, hidden] of [
    ["display:none", true], ["visibility:hidden", true], ["Visibility :\n hidden ! important", true],
    ["font-size:0", true], ["font-size:0px", true], ["color:red;FONT-SIZE :\t0.0em !important;top:0", true], ["font-size:.0rem", true], ["font-size:0%", true],
    ["font-size:0.9em", false], ["font-size:.5rem", false], ["font-size:0.05em", false], ["font-size:10px", false], ["--font-size:0", false],
    ["visibility:visible", false], ["display:block", false],
  ] as const) {
    const page = await read(`<p>Orbit</p><div style="${style}"><a href=mailto:trap@example.org>Mail</a> team@example.org</div>`);
    assert.deepEqual([page.text, page.emails], hidden ? ["Orbit", []] : ["Orbit\nMail team@example.org", ["trap@example.org", "team@example.org"]], style);
  }
});

test("a section that fades in keeps its text and its links, but gives no address", async () => {
  for (const [style, faded] of [
    ["opacity:0", true], ["opacity: 0.0", true], ["opacity:0;transform:translateY(20px)", true], ["OPACITY :\n 0 !important", true], ["opacity:0%", true],
    ["opacity:0.9", false], ["opacity:.05", false], ["opacity:1", false], ["fill-opacity:0", false],
  ] as const) {
    const page = await read(`<section style="${style}">No solicitation. info@example.org <a href=mailto:a@example.org>Mail</a> <a href=/team>Team</a></section>`);
    assert.deepEqual([page.text, page.emails, page.links], ["No solicitation. info@example.org Mail Team",
      faded ? [] : ["a@example.org", "info@example.org"], [{ text: "Team", url: "https://example.org/team" }]], style);
  }
  for (const [body, expected] of [
    // The same address where everybody sees it
    ["<p style=opacity:0>a@example.org <a href=mailto:b@example.org>Mail</a></p>a@example.org <a href=mailto:b@example.org>Mail</a>", ["b@example.org", "a@example.org"]],
    ["<a href=mailto:b@example.org style=opacity:0>a@example.org</a> a@example.org", ["a@example.org"]],
    // A link that shows nothing
    ["<a href=mailto:a@example.org><b style=opacity:0>Mail</b></a> <a href=mailto:b@example.org><img src=x style=opacity:0></a>x", []],
    ["<a href=mailto:a@example.org style=opacity:0><svg></svg></a><i style=opacity:0><a href=mailto:b@example.org><img src=x></a></i>x", []],
    ["<a href=mailto:a@example.org>Mail <b style=opacity:0>b@example.org</b></a>", ["a@example.org"]],
    // It ends with its own element, whatever that contains
    ["<div style=opacity:0><p style=opacity:1>a@example.org</p><i hidden>x</i><i style=opacity:0>x</i> b@example.org</div>c@example.org", ["c@example.org"]],
    ["<b style=opacity:0 aria-hidden=true>x</b> <img src=x style=opacity:0> a@example.org", ["a@example.org"]],
    ["<span><div style=opacity:0>x</span>a@example.org</div>", []],
    ["info@example.org<b style=opacity:0>.uk</b>", []],
  ] as const) assert.deepEqual(await emails(body), expected, body);
});

test("only a complete address that a reader can see is published", async () => {
  for (const [body, expected] of [
    ["Info@Example.org, <b>info@example.org</b> <a href=mailto:INFO@example.org>x</a>", ["info@example.org"]],
    ["(a@example.org) &lt;b@example.org&gt; \"c@example.org\" 'd@example.org' „e@example.org“ f@example.org… Mail:g@example.org! 📧h@example.org",
      ["a", "b", "c", "d", "e", "f", "g", "h"].map(name => name + "@example.org")],
    ["<b>jo.doe+web@mail.example.org</b>. Thanks", ["jo.doe+web@mail.example.org"]],
    ["&#105;nfo&#64;example&period;org o'hara@example.org", ["info@example.org", "o'hara@example.org"]],
    ["<table><tr><td>info@example.org<td>Elmford</table>", ["info@example.org"]],
    // Obfuscated, incomplete or not an address
    ["name [at] example.org, name(at)example.org, name @ example.org, name@example[dot]org, name@example, @example.org, react@19.3.1", []],
    ["info@example.org_x a@b@example.org @name@example.org https://user@example.org/ .a@example.org -b@example.org a..b@example.org", []],
    ["<img alt=a@example.org title=b@example.org><input value=c@example.org><a href=/ aria-label=d@example.org></a>x", []],
    // Something touches it, so a reader may see a longer name
    ["sales<b>team@example.org</b> <b>info@example.org</b>anic <b>info@mail.example</b>.org first.<b>last@example.org</b>", []],
    ["Email<svg></svg>info@example.org<br>info<i>@</i>example.org<br>info@<wbr>example.org<br>sales<i hidden>x</i>team@example.org", []],
    ["ändre@example.org jo.é@example.org r&d@example.org d’arcy@example.org info@example.orgé с" + "ontact@example.org", []],
    [["\u200d", "\u2060", "\u200b", "\u00ad", "\ufeff", "\u202e", "\ufe0f", "\u0001"].map(joiner => `old${joiner}team@example.org info@example.org${joiner}.uk`).join(" "), []],
  ] as const) assert.deepEqual(await emails(body), expected, body);
});

test("a mail link counts when its visible content agrees", async () => {
  for (const [body, expected] of [
    ["<a href=' MailTo:%61@example.org ?to=b@example.org&body=c@example.org'>Write</a>", ["a@example.org"]],
    // The text shows an address, so what surrounds the link decides
    ["<a href=mailto:A@example.org>a@example.org</a>", ["a@example.org"]],
    ["<a href=mailto:a@example.org>a@example.org</a>.uk sales<a href=mailto:b@example.org>b@example.org</a>", []],
    ["<a href=mailto:a@example.org><b>a@</b><wbr>example.org</a>", []],
    ["<a href=mailto:a@example.org>Email<b>a@example.org</b></a> a@example.org", ["a@example.org"]],
    ["<a href=mailto:a@example.org><svg aria-hidden=true></svg></a> <a href=mailto:b@example.org><img src=x></a>x", ["a@example.org", "b@example.org"]],
    // Nobody sees these
    ["<a href=mailto:a@example.org></a> <a href=mailto:b@example.org> <i></i>&nbsp;</a><a href=mailto:c@example.org aria-label=Mail></a>x", []],
    ["<a href=mailto:a@example.org><b hidden>Mail</b><img hidden><svg style=display:none></svg></a>x", []],
    ["<a href=mailto:a@example.org hidden>Mail</a><dialog><a href=mailto:b@example.org>Mail</a></dialog>x", []],
    // A hidden element without an end tag may still go on
    ["a@example.org <span><div hidden>x</span>b@example.org</div> <a href=mailto:c@example.org>Mail</a>", ["a@example.org"]],
    ["<span>a@example.org<i hidden></span>.uk <p>b@example.org", []],
    ["<input hidden><br hidden><p hidden>x</p>a@example.org", ["a@example.org"]],
    // The text names somebody else
    ["<a href=mailto:a@example.org>b@example.org</a>", []],
    ["<a href=mailto:a@example.org>a@example.org or b@example.org</a>", []],
    ["<a href=mailto:team@example.org>sales<b>team@example.org</b></a>", []],
    ["<a href=mailto:a@example.org>b@example.org</a> a@example.org b@example.org <a href=mailto:c@example.org>Mail</a>", ["c@example.org"]],
    // An empty link says nothing about the same address elsewhere
    ["<a href=mailto:a@example.org><i class=icon></i></a> a@example.org", ["a@example.org"]],
    // Not one address
    ["<a href='mailto:?subject=a@example.org'>Share</a><a href=mailto:>x</a><a href=mailto:%zz@example.org>x</a><a href=mailto:%FF@example.org>x</a>", []],
    ["<a href=mailto:a@example.org,b@example.org>x</a><a href=mailto:a%2Cb@example.org>x</a><a href='mailto:Jo <c@example.org>'>x</a>", []],
  ] as const) assert.deepEqual(await emails(body), expected, body);
});

test("small company sites in different styles give the right address or none", async () => {
  for (const [style, body, expected, contact] of [
    ["entity in the footer", "<nav><a href=/about>About</a> <a href=/contact>Contact</a></nav><h1>Elm Press</h1><footer>hello&#64;example.org</footer>", ["hello@example.org"], "/contact"],
    ["table layout", "<table><tr><td>Impressum<td>M&uuml;hle GmbH<tr><td>Büro<td>info@example.org</table>", ["info@example.org"]],
    ["cookie banner", "<main>Oak Studio</main><div class=cookie>We use cookies <button>Accept</button></div><footer><a href='mailto:hi@example.org?subject=Hi'>Write</a></footer>", ["hi@example.org"]],
    ["split by a tag", "<section>Book repairs</section><footer>Parts: sales<b>team@example.org</b></footer>", []],
    ["hidden menu", "<header>Mill Works</header><nav hidden><a href=/old>Old</a></nav><footer>mail@example.org</footer>", ["mail@example.org"]],
    ["site builder with a trap", "<div class=w-nav><a href=/services>Services</a></div><p>New: framing</p><span style='display:none'>sales@example.org</span><footer>team@example.org</footer>", ["team@example.org"], "/services"],
    ["closed dialog", "<main>Atelier</main><dialog>Old branch: office@example.org</dialog><address>Paris, France</address>", []],
    ["empty mail link", "<h1>Orbit Carpentry</h1><a href=mailto:business@example.org></a><a href=/form>Contact form</a>", [], "/form"],
    ["copied mail link", "<p>Made in Cork</p><footer><a href=mailto:hello@example.org>support@example.org</a></footer>", []],
    ["calendar with many views", Array.from({ length: 1100 }, (_, i) => `<a href="?q=${i}">More</a>`).join("") + "<a href=/contact>Contact</a>", [], "/contact"],
  ] as [string, string, string[], string?][]) {
    const page = await read(body);
    assert.deepEqual(page.emails, expected, style);
    assert.equal(page.links.at(-1)?.url, contact && "https://example.org" + contact, style);
  }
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

test("links follow the first base address, also when it leaves the site", async () => {
  for (const [base, expected] of [
    ["<base href=/de/>", "https://example.org/de/a"],
    ["<base target=_blank><base href=http://www.example.org/x/><base href=/y/>", "https://www.example.org/x/a"],
    ["<base href=https://other.org/><base href=/y/>", undefined],
    ["<base href=https://other.org/><a href=/b>B</a><a href=https://example.org/c>C</a>", "https://example.org/c"],
    ["<noscript><base href=/x/></noscript>", "https://example.org/en/a"],
  ] as const) assert.equal((await links(base + "<a href=a>A</a>", "https://example.org/en/"))[0]?.url, expected, base);
});

test("long pages keep their whole text, and every list has a limit", async () => {
  const items = Array.from({ length: 1500 }, (_, i) => `<li><a href=/${i}>${"n".repeat(400)}</a>`).join("");
  const page = await read(`<title>${"t".repeat(299)}😀</title><ul>${items}</ul><footer>info@example.org <a href=mailto:jo@example.org>Jo</a> No solicitation.`);
  assert.equal(page.title, "t".repeat(299) + "\ufffd");
  assert.equal(page.text, ("n".repeat(400) + "\n").repeat(1500) + "info@example.org Jo No solicitation.");
  assert.deepEqual(page.emails, ["jo@example.org", "info@example.org"]);
  assert.equal(page.links.length, 200);
  assert.deepEqual(page.links.at(-1), { text: "n".repeat(300), url: "https://example.org/199" });
  assert.equal((await emails(Array.from({ length: 300 }, (_, i) => `a${i}@example.org`).join(" "))).length, 200);
});

test("the last allowed address length and link target still count", async () => {
  const name = "a".repeat(254 - "@example.org".length);
  assert.deepEqual(await emails(`${name}@example.org a${name}@example.org <a href=mailto:b${name}@example.org>x</a>`), [name + "@example.org"]);
  const outside = (count: number) => Array.from({ length: count }, (_, i) => `<a href=//b${i}.org>x</a>`).join("");
  assert.equal((await links(outside(999) + "<a href=/contact>Contact</a>")).length, 1);
  assert.equal((await links(outside(1000) + "<a href=/contact>Contact</a>")).length, 0);
});

test("a page without readable text is refused", async () => {
  for (const body of [
    "<div id=root></div><noscript>Please enable JavaScript</noscript><script src=/bundle.js></script>", "", " <img src=a>&nbsp;&shy;", "<body hidden>a",
    "<frameset><frame src=x><noframes><body><p>a</p></body></noframes></frameset>",
  ]) await assert.rejects(read(body), (error: unknown) =>
    error instanceof SourceError && error.message === "This page has no readable text. It may need JavaScript.", body);
});

test("a page nested deeper than 256 elements is refused without quoting it", async () => {
  assert.equal(await text("<div>".repeat(255) + "<b>deep</b>"), "deep");
  await assert.rejects(read("private " + "<div>".repeat(257)), (error: unknown) =>
    error instanceof SourceError && error.message === "This page is too complex to read.");
});

test("a hostile page stays fast and lets the app respond", async () => {
  const fill = (unit: string, head = "", tail = "") => head + "Alder Joinery" + unit.repeat((1024 * 1024 - 13 - head.length - tail.length) / unit.length) + tail;
  for (const body of [
    fill("</xa>", "<xb>".repeat(255)), fill("<a href=b>", `<base href="/${"a".repeat(2000)}/">`), fill(" a", "Alder <a ", ">"),
    fill("a<b></b>."), fill("a@b."), fill("a."), fill("a''"), fill(" \n"),
  ]) {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1).unref();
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
