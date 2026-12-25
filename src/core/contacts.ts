export const omitted = "[contact omitted]";
export const briefLimit = 60_000; // Characters one reading may send
const email = /(?<![\p{L}\d_.+'%-])[\p{L}\d_.+'%-]{1,100}(?:[@＠]|[ \t]*(?:\[at\]|\(at\))[ \t]*)(?:[\p{L}\d-]{1,63}\.){1,8}\p{L}{2,}/giu;
const link = /(?:\b(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/\s{0,3}|https?:\/\/|www\.|(?<![\w-])(?:[\w-]{1,63}\.){1,5}(?!js\/)[a-z]{2,}\/)[^\s|•·]*/g;
const phone = /(?<![\p{L}\d+.,/-])(?:(?:\+|\(|0)(?:[()./\t\p{Zs}\p{Pd}]{0,3}\d){6,15}|(?:\d{1,2}[ .-])?\d{3}[ .-]\d{3}[ .-]\d{4})(?!\d)/gu;
const alone = /(?<=^|[|•·,])([ \t]*)(?:@[\w.-]+|(?:[A-Za-z\d-]{1,63}\.){1,5}(?!js\b)[a-z]{2,}|\d[\d() .\t\p{Pd}]{5,24}\d)(?=[ \t]*(?:$|[|•·,]))/gmu;
const date = /(?:\d{1,2}[./ -]){1,2}(?:\d{2}|\d{4})|(?:19|20)\d\d(?:[./-]\d{1,2}){0,2}/;
const dates = new RegExp(String.raw`^\(?(${date.source})(?: *[-–—] *(${date.source}))?$`);

export function withoutContacts(text: string) {
  return text.replace(email, omitted).replace(link, omitted)
    .replace(phone, value => dates.test(value) ? value : omitted)
    .replace(alone, (value, space) => dates.test(value.trim()) || /^ *(?:[1-9]\d{0,2}(?: \d{3})+ 000|(?:\d{4} )+\d{4})$/.test(value) ? value : space + omitted);
}
