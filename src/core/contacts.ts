export const omitted = "[contact omitted]";
export const textLimit = 30_000; // Characters in one text: a résumé or a description
export const briefLimit = 2 * textLimit + 2; // Both, with an empty line between them

const email = /(?<![\p{L}\d_.+'%-])[\p{L}\d_.+'%-]{1,100}(?:[@＠]|[ \t]*(?:\[at\]|\(at\))[ \t]*)(?:[\p{L}\d-]{1,63}\.){1,8}\p{L}{2,}/giu;
const link = /\b(?:(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/\s{0,3}|https?:\/\/|www\.)[^\s|•·]*/gi;
const path = /(?<![\w-])(?:[\w-]{1,63}\.){1,5}(?!js\/)[a-z]{2,}\/[^\s|•·]*/g;
const phone = /(?<![\p{L}\d+.,/-])(?:(?:\+|\(|0)(?:[()./\t\p{Zs}\p{Pd}]{0,3}\d){6,15}|(?:\d{1,2}[ .-])?\d{3}[ .-]\d{3}[ .-]\d{4})(?!\d)/gu;
const mobile = /(?<![\p{L}\d+.,/$€£₹-]|[$€£₹] )[6-9]\d{4}[ -]?\d{2}(?!000)\d{3}(?!\d)/gu; // India, often without a label
const alone = /(?<=^|[|•·,])([ \t]*)(?:@[\w.-]+|(?:[A-Za-z\d-]{1,63}\.){1,5}(?!js\b)[a-z]{2,}|\d[\d() .\t\p{Pd}]{5,24}\d)(?=[ \t]*(?:$|[|•·,]))/gmu;
const date = /(?:\d{1,2}[./ -]){1,2}(?:\d{2}|\d{4})|(?:19|20)\d\d(?:[./-]\d{1,2}){0,2}/;
const dates = new RegExp(String.raw`^\(?(${date.source})(?: *[-–—] *(${date.source}))?$`);

// A label says what follows it, so the rest of its entry goes. Each kind names what else may follow the same word:
// "Mobile: React Native", "LinkedIn: doubled our readership" and "Website: Next.js" are work, not contact details.
const digits = /^[+(]{0,2}\d(?:[() ./\p{Pd}]{0,3}\d){6,14}(?!\d)/u;
const amount = /^(?!(?:\D*\d){10})[1-9]\d{0,2}(?:[ .]?\d{3})*[ .]?000 \p{L}/u;
const site = /^(?!(?:asp|vb|ado)\.net\b|socket\.io\b|[\w-]+\.js\b)(?:[@/]|(?:[\w-]{1,63}\.){1,5}[a-z]{2,}(?![\w.]))/i;
const prose = /^(?!\p{Ll}[\w.]*[-_\d])(?:\p{Lu}[\p{L}+#.]*,|[^\s,(]+ (?!\()(?:\S+ ){0,3}\p{Ll})/u;
const gone = (rest: string) => rest.startsWith(omitted);
const labels: [name: RegExp, isContact: (rest: string) => boolean][] = [
  [/(?:phone|telephone|téléphone|telefon|tel|tél|mobile|mobil|mob|handy|cell|ph|fax|whats ?app|signal|call|contact)(?: (?:phone|no|nr|number)\b)?|[mtpc](?=[:.])/, rest => {
    const number = digits.exec(rest)?.[0];
    return gone(rest) || !!number && !dates.test(number) && !amount.test(rest);
  }],
  [/(?:e-?mail|mail|courriel)|e(?=:)/, rest => gone(rest) || /^.{0,60}?(?:\S@|@\S|[([ ](?:dot|punkt)[)\] ])/i.test(rest) || /^[\w-]*[._\d][\w.-]*$/.test(rest)],
  [/linked ?in|github|gitlab|bitbucket|twitter|instagram|facebook|telegram|skype|discord|behance|dribbble|kaggle|medium|codepen/,
    rest => gone(rest) || site.test(rest) || !!rest && !prose.test(rest)],
  [/portfolio|web ?site|web ?page|home ?page|web|site|blog|url|w(?=:)/, rest => gone(rest) || site.test(rest)],
  [/address|adresse|anschrift/, () => true],
];
const label = new RegExp(String.raw`(?<![\p{L}\d])(?:${labels.map(([name]) => `(${name.source})`).join("|")})(?!\p{L})\.?(?: ?\([^()]{1,20}\))? ?([:：]?) *`, "giu");
const place = /^\s*(?:\d{5,6} \p{Lu}[\p{L} .'-]{1,40}|\p{Lu}[\p{L} ,.'-]{1,60} (?:\d{5,6}|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}))\s*$/u;

function withoutLabelled(text: string) {
  let address: "none" | "open" | "done" = "none"; // An address may go on in the next lines
  return text.split("\n").map(line => {
    if (line.trim() && address === "open" || address === "done" && place.test(line)) {
      address = /,\s*$/.test(line) ? "open" : "done";
      return omitted;
    }
    address = "none";
    return line.split(/([|•·\t]| {3,})/).map(entry => {
      for (const found of entry.matchAll(label)) {
        const kind = found.slice(1, 1 + labels.length).findIndex(name => name !== undefined);
        const start = found.index + found[0].length, rest = entry.slice(start).trim();
        if (kind && !found.at(-1) || !labels[kind]![1](rest)) continue; // Only a number needs no colon
        if (kind === labels.length - 1) address = !rest || rest.endsWith(",") ? "open" : "done";
        return entry.slice(0, start) + (rest && omitted) + /\s*$/.exec(entry)![0];
      }
      return entry;
    }).join("");
  }).join("\n");
}

// Takes out what is recognisable by its shape or its label. The person checks the rest before anything is sent.
export function withoutContacts(text: string) {
  const known = text.replace(email, omitted).replace(link, omitted).replace(path, omitted)
    .replace(phone, value => dates.test(value) ? value : omitted);
  const top = known.split("\n", 10).join("\n").length;
  return withoutLabelled(known.slice(0, top).replace(mobile, omitted) + known.slice(top))
    .replace(alone, (value, space) => dates.test(value.trim()) || /^ *(?:[1-9]\d{0,2}(?: \d{3})+ 000|(?:\d{4} )+\d{4})$/.test(value) ? value : space + omitted);
}
