export const omitted = "[contact omitted]";
export const textLimit = 30_000; // Characters in one text: a résumé or a description
export const briefLimit = 2 * textLimit + 2; // Both, with an empty line between them

const email = /[\p{L}\d_.+%'-]{1,64}(?:[@＠]| ?[[(]at[\])] ?)(?:[\p{L}\d-]{1,63}(?:\.| ?[[(]dot[\])] ?)){1,8}\p{L}{2,24}/giu;
const link = /(?<![\p{L}\d@.])(?:https?:\/\/|www\.|(?:x\.com|t\.me)\/)[^\s|•·]+/giu;
// A site and one of its pages, such as “github.com/willow” or “WILLOW.TEST/me”. “B.Tech/M.Tech” is a degree.
const page = /(?<![\p{L}\d@_-])(?:(?:[\p{L}\d-]{2,63}\.){1,5}\p{Ll}{2,24}|(?:[\p{Lu}\d-]{2,63}\.){1,5}\p{Lu}{2,24})\/[^\s|•·]*/gu;
const tool = /^(?:[\w-]+\.js|(?:asp|vb|ado|ml)\.net|socket\.io)\b/i;

// An entry ends at a line break, a separator, a tab or a wide gap. A handle, a site or “willow @ example.test” counts only
// if it fills one, or all that follows a colon. “Booking.com” is written like a name, so it can be an employer.
const end = String.raw`(?= {0,2}(?:$|[|•·\t]| {3}))`;
const site = String.raw`(?:[\p{Ll}\d-]{2,63}\.){1,5}\p{Ll}{2,24}`;
const alone = new RegExp(String.raw`(?<=(?:^|[|•·\t:]| {3}) {0,2})(?:@[\w.-]+|(?:[\p{Ll}\d_.+%-]{1,64} ?@ ?)?${site}|${site.replaceAll("Ll", "Lu")})${end}`, "gmu");
const address = new RegExp(String.raw`((?:address|adresse|anschrift) ?[:：][ \t]*)[^\s|•·].*?${end}`, "gim");

const date = String.raw`0\d(?:[./ -](?:\d\d?[./ -])?(?:19|20)\d\d(?!\d)|[./]\d\d(?:[./]\d\d)?(?![\d./]))`;
const prefixed = String.raw`(?:\+\d|\(\d{2,5}\)|(?!${date})0\d)(?:[()./\p{Zs}\p{Pd}]{0,3}\d){6,13}(?<![ .]000)`; // +44 7700 900123, 030/123456
const grouped = String.raw`(?:\d{1,2}[\p{Zs}\p{Pd}.])?\d{3}[\p{Zs}\p{Pd}.]\d{3}[\p{Zs}\p{Pd}.]\d{4}`; // 202-555-0123
const ten = String.raw`(?!\d+000)[2-9]\d{4}[ -]?\d{5}`; // 9876543210, but not 8000000000
const phone = new RegExp(String.raw`(?<![\p{L}\d+/-]|\d[.,]|[$€£₹] ?)(?:${prefixed}|${grouped}|${ten})(?!\d)`, "gu");

// Takes out only what has the shape of a contact detail. What could also be work stays, and so does a bare name such as
// “willow-fern”: the person checks the text before anything is sent.
export function withoutContacts(text: string) {
  const unlessTool = (found: string) => tool.test(found) ? found : omitted;
  return text.replace(link, omitted).replace(email, omitted).replace(page, unlessTool).replace(alone, unlessTool)
    .replace(phone, omitted).replace(address, "$1" + omitted);
}
