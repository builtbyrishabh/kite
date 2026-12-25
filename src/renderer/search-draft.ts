import { searchSchema, type Search } from "../core/model.ts";
import { values } from "./business-draft.ts";
import type { Problems } from "./fields.tsx";

export type Typed = Exclude<keyof Search, "id" | "kind" | "enabled" | "remoteOnly">;
// A search as its form holds it. Lists and numbers are the text someone types.
export type SearchDraft = Pick<Search, "kind" | "enabled" | "remoteOnly"> & Record<Typed, string>;

export function fromSearch({ id: _, ...search }: Search): SearchDraft {
  return {
    ...search, titles: search.titles.join(", "), keywords: search.keywords.join(", "), coreSkills: search.coreSkills.join(", "),
    exclude: search.exclude.join(", "), minMonthly: String(search.minMonthly), minHourly: String(search.minHourly), minScore: String(search.minScore),
  };
}

export const newSearch: SearchDraft = {
  name: "", publicQuery: "", kind: "any", enabled: true, remoteOnly: true, titles: "", keywords: "", coreSkills: "", exclude: "",
  minMonthly: "0", minHourly: "0", minScore: "55",
};

const terms = "Use up to 60 terms of up to 140 characters each.";
const wrong: Record<Typed, string> = {
  name: "Name this search.", publicQuery: "Use up to 60 characters without an email address.", titles: "Add at least one title.",
  keywords: terms, coreSkills: terms, exclude: terms,
  minMonthly: "Enter whole dollars, or 0 for any pay.", minHourly: "Enter whole dollars, or 0 for any pay.", minScore: "Enter 0 to 100.",
};

export function checkSearch(draft: SearchDraft, id: string) {
  const number = (text: string) => text.trim() ? Number(text) : undefined;
  const { data, error } = searchSchema.safeParse({
    ...draft, id, titles: values(draft.titles), keywords: values(draft.keywords), coreSkills: values(draft.coreSkills), exclude: values(draft.exclude),
    minMonthly: number(draft.minMonthly), minHourly: number(draft.minHourly), minScore: number(draft.minScore),
  });
  const refused = new Set(error?.issues.map(issue => issue.path[0]));
  const problems: Problems = Object.fromEntries(Object.entries(wrong).filter(([field]) => refused.has(field)));
  return { problems, search: data };
}
