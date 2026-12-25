import { createContext, use, useId, type ComponentProps, type ReactNode } from "react";
import type { Goal } from "../core/search-plan.ts";
import { countries } from "./countries.ts";
import "./fields.css";

export type Problems = Partial<Record<string, string>>;

const Labelled = createContext<Pick<ComponentProps<"input">, "id" | "aria-invalid" | "aria-describedby">>({});

// One labelled control. A problem takes the place of the hint, and either is read out with the control.
export function Field({ label, hint, problem, children }: { label: string; hint?: ReactNode; problem?: string; children: ReactNode }) {
  const id = useId();
  const note = problem ?? hint;
  return <Labelled value={{ id, "aria-invalid": problem ? true : undefined, "aria-describedby": note ? id + "-note" : undefined }}>
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {note && <small id={id + "-note"} className={problem && "danger-text"}>{note}</small>}
    </div>
  </Labelled>;
}

export function Input(props: ComponentProps<"input">) { return <input {...use(Labelled)} {...props}/>; }
export function TextArea(props: ComponentProps<"textarea">) { return <textarea {...use(Labelled)} {...props}/>; }

export function CountrySelect(props: ComponentProps<"select">) {
  return <select {...use(Labelled)} {...props}>
    <option value="" disabled>Choose a country</option>
    {countries.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
  </select>;
}

const goals: [Goal, string][] = [["projects", "Clients"], ["jobs", "Jobs"], ["both", "Both"]];

export function GoalChoice({ goal, choose }: { goal: Goal; choose: (goal: Goal) => void }) {
  return <fieldset className="choices"><legend>What should Kite look for?</legend>
    {goals.map(([id, label]) => <label className="check choice" key={id}>
      <input type="radio" name="goal" checked={goal === id} onChange={() => choose(id)}/>{label}</label>)}
  </fieldset>;
}

// A problem with a whole list, such as too many rows.
export function ListProblem({ children }: { children?: string }) {
  return children && <small data-problem tabIndex={-1} className="danger-text">{children}</small>;
}

// As a ref: a new step takes the focus, so that the keyboard and a screen reader follow.
export const focusHere = (node: HTMLElement | null) => node?.focus();

// Stands beside the button. A problem that has no field on this page is said here, so nothing fails without a word.
export function FirstProblem({ problems }: { problems: Problems }) {
  const [first, ...more] = new Set(Object.values(problems));
  return first && <p role="alert" className="danger-text">{first}{more.length > 0 && ` ${more.length} more to correct.`}</p>;
}

// Opens every folded part around the first problem and moves there.
export function focusProblem(form: HTMLElement | null) {
  const control = form?.querySelector<HTMLElement>("[aria-invalid=true], [data-problem]");
  for (let fold = control?.closest("details"); fold; fold = fold.parentElement?.closest("details")) fold.open = true;
  control?.focus();
}
