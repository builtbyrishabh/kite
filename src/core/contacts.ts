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

// A label says what follows it, so the rest of its entry goes, or the next column when nothing follows. After a colon
// each kind names what else may stand there: "Mobile: React Native", "LinkedIn: doubled our readership" and
// "Website: Next.js" are work, not contact details. Without a colon only a clear shape counts. A social label with a
// colon and nothing behind it takes any single word that follows, even a heading: a name can be written like one.
const digits = /^[+(]{0,2}\d(?:[() ./\p{Pd}]{0,3}\d){6,14}(?!\d)/u;
const amount = /^(?!(?:\D*\d){10})[1-9]\d{0,2}(?:[ .]?\d{3})*[ .]?000 \p{L}/u;
const site = /^(?!(?:asp|vb|ado)\.net\b|socket\.io\b|[\w-]+\.js\b)(?:[@/]|(?:[\w-]{1,63}\.){1,5}[a-z]{2,}(?![\w.]))/i;
const prose = /^(?!\p{Ll}[\w.]*[-_\d])(?:\p{Lu}[\p{L}+#.]*,|[^\s,(]+ (?!\()(?:\S+ ){0,3}\p{Ll})/u;
const isSite = (value: string) => !/\s/.test(value) && site.test(value);
interface Kind { name: RegExp; clear: (value: string, colon: boolean) => boolean; afterColon?: (value: string) => boolean }
const phones: Kind = {
  name: /(?:phone|telephone|téléphone|telefon|tel|tél|mobile|mobil|mob|handy|cell|ph|fax|whats ?app|signal|call|contact)(?: (?:phone|no|nr|number)\b)?|[mtpc](?=[:.])/,
  clear(value) {
    const number = digits.exec(value)?.[0];
    return !!number && !dates.test(number) && !amount.test(value);
  },
};
const addresses: Kind = { name: /address|adresse|anschrift/, clear: value => /\d/.test(value) && !dates.test(value), afterColon: () => true };
const kinds: Kind[] = [
  phones,
  { name: /(?:e-?mail|mail|courriel)|e(?=:)/, clear: value => /^.{0,60}?(?:\S@|@\S|[([](?:dot|punkt)[)\]])/i.test(value),
    afterColon: value => /^.{0,60}? (?:dot|punkt) /i.test(value) || /^[\w-]*[._\d][\w.-]*$/.test(value) },
  { name: /linked ?in|github|gitlab|bitbucket|twitter|instagram|facebook|telegram|skype|discord|behance|dribbble|kaggle|medium|codepen/,
    clear: (value, colon) => colon ? !/\s/.test(value) : isSite(value) || /^\p{Ll}[\w.-]*_[\w.-]+$/u.test(value), afterColon: value => site.test(value) || !prose.test(value) },
  { name: /portfolio|web ?site|web ?page|home ?page|web|site|blog|url|w(?=:)/, clear: isSite, afterColon: value => site.test(value) },
  addresses,
];
const label = new RegExp(String.raw`(?<![\p{L}\d])(?:${kinds.map(({ name }) => `(${name.source})`).join("|")})(?!\p{L})\.?(?: ?\([^()]{1,20}\))? ?([:：]?) *`, "giu");
const town = /^(?:\d{5,6} \p{Lu}[\p{L} .'-]{1,40}|\p{Lu}[\p{L} ,.'-]{1,60} (?:\d{5,6}|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}))$/u;

function withoutLabelled(text: string) {
  let open: { kind: Kind; colon: boolean; row: number }[] = []; // Labels at the end of a column. Their values follow.
  let addressed = false; // The entry before ended an address
  return text.split("\n").map((line, row) => {
    if (!line.trim()) { open = []; addressed = false; }
    return line.split(/([|•·\t]| {3,})/).map((entry, i) => {
      const value = entry.trim(), from = entry.length - entry.trimStart().length;
      if (i % 2 && /[•·]/.test(entry)) open = open.filter(({ kind }) => kind === addresses); // A list, not a table
      if (i % 2 || !value) return entry;
      function hide(start: number, kind: Kind) {
        addressed = kind === addresses && !value.endsWith(",");
        if (kind === addresses && !addressed) open = [{ kind, colon: true, row }];
        return entry.slice(0, start) + omitted + /\s*$/.exec(entry)![0];
      }
      const found = [...entry.matchAll(label)].map(match => ({
        kind: kinds[match.slice(1, 1 + kinds.length).findIndex(name => name !== undefined)]!,
        colon: !!match.at(-1), before: entry.slice(0, match.index).trim(), start: match.index + match[0].length,
        rest: entry.slice(match.index + match[0].length).trim(),
      }));
      if (addressed && town.test(value)) return hide(from, addresses);
      addressed = false;
      const isLabel = found[0] && !found[0].before && (found[0].colon || !found[0].rest);
      if (!isLabel) {
        const at = open.findIndex(({ kind, colon, row: labelled }) => value === omitted || kind.clear(value, colon) ||
          colon && (value.startsWith(omitted) || (labelled === row || kind === addresses) && kind.afterColon?.(value)));
        const kind = open[at]?.kind;
        open = kind ? open.toSpliced(at, 1) : [];
        if (kind) return hide(from, kind);
      }
      for (const { kind, colon, before, start, rest } of found) {
        const named = colon || kind === phones;
        if (rest && (named && rest.startsWith(omitted) || (named || !before && kind !== addresses) && kind.clear(rest, colon) ||
          colon && kind.afterColon?.(rest))) return hide(start, kind);
        if (!rest && (colon || !before.includes(" "))) open.push({ kind, colon, row });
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
