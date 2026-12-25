const months = "january february march april may june july august september october november december".split(" ");
const date = String.raw`(?:(?:${months.map(name => name.slice(0, 3)).join("|")})[a-z]*\.? |(?:0?[1-9]|1[012])[./-])?(?:19|20)\d\d(?:[./-](?:0?[1-9]|1[012])\b)?`;
// An end in a month Kite cannot name still marks a period, but counts for nothing.
const end = String.raw`${date}|[a-zà-ÿ]{3,9}\.? (?:19|20)\d\d|present|current|now|today|till date|heute|présent`;
const period = new RegExp(String.raw`\b(?:(?:since|seit|depuis) (${date})|(${date}) *(?:[-–—]|to|bis|à) *(${end}))\b`, "gi");

export const workPeriod = (text: string) => text.match(period)?.[0];

function monthIndex(value: string, current: number) {
  const year = value.match(/(?:19|20)\d\d/)?.[0];
  if (!year) return current;
  const month = value.replace(year, "").replace(/[./-]/g, "").trim().toLowerCase();
  if (!month) return Number(year) * 12;
  const index = Number(month) || months.findIndex(name => name.startsWith(month)) + 1;
  return index ? Number(year) * 12 + index - 1 : NaN;
}

// Completed years of work. Months that two roles share count once.
export function historyYears(history: { heading: string }[], now = new Date()) {
  const worked = new Set<number>();
  const current = now.getFullYear() * 12 + now.getMonth();
  for (const { heading } of history) for (const [, since, start, finish = ""] of heading.matchAll(period)) {
    const end = monthIndex(finish, current);
    const precise = finish.length > 4 && /\d/.test(finish);
    if (end > current || (precise && start?.length === 4)) continue;
    for (let month = monthIndex(since ?? start!, current); month < end + Number(precise); month++) worked.add(month);
  }
  return Math.min(80, Math.floor(worked.size / 12));
}
