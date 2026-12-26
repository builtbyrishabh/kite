import { createContext, use, useId, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowUp, Plus, Trash2 } from "lucide-react";
import {
  addFound, addWaiting, changeExample, changeJob, leftBehind, lines, waitingAt, waitingIn, type Business, type Example, type Job, type Listed,
} from "./business-draft.ts";
import { CountrySelect, Field, Input, ListProblem, TextArea, type Problems } from "./fields.tsx";

type Form = {
  business: Business;
  problems: Problems; // Shown only after the first try to save
  edit: (change: Partial<Business>) => void;
  suggested?: { by?: string; headline: string; offer: string }; // The words a reading proposed, and who wrote them
};
const FormContext = createContext<Form | null>(null);

export function BusinessForm({ children, ...form }: Form & { children: ReactNode }) {
  return <FormContext value={form}>{children}</FormContext>;
}

// These two are not quotes, so they need a closer look than the examples.
function useSuggested(field: "headline" | "offer") {
  const { suggested, business } = useForm();
  if (!suggested?.[field] || suggested[field] !== business[field]) return;
  return `${suggested.by ? suggested.by + " wrote this" : "Kite took this from your text"}. Check that it is right.`;
}

function useForm() {
  const form = use(FormContext);
  if (!form) throw new Error("Missing business form.");
  return form;
}

type TextField = { [K in keyof Business]: Business[K] extends string ? K : never }[keyof Business];

function useText(field: TextField) {
  const { business, problems, edit } = useForm();
  return {
    problem: problems[field],
    control: { value: business[field], onChange: (event: { target: { value: string } }) => edit({ [field]: event.target.value }) },
  };
}

// What an update found stays below its field until the person adds it.
function Found({ items, thing, add }: { items: string[]; thing: string; add: () => void }) {
  return items.length > 0 && <div className="found">
    <small>In your text, not added yet:</small>
    <ul className={thing === "line" ? undefined : "terms"}>{items.map(item => <li key={item}>{item}</li>)}</ul>
    <button type="button" className="button" onClick={event => {
      event.currentTarget.parentElement?.previousElementSibling?.querySelector("textarea")?.focus(); // This button goes with the list
      add();
    }}><Plus size={15}/>Add {items.length === 1 ? `this ${thing}` : `these ${items.length} ${thing}s`}</button>
  </div>;
}

function FoundIn({ field, thing }: { field: Listed; thing: string }) {
  const { business, edit } = useForm();
  return <Found items={waitingIn(business, field)} thing={thing} add={() => edit(addFound(business, field))}/>;
}

export function ResumeName() {
  const { business: { resumeName }, edit } = useForm();
  return resumeName && <small>Last résumé read: {resumeName}. Kite keeps only the name of the file. <button type="button" className="link"
    onClick={event => {
      event.currentTarget.parentElement?.previousElementSibling?.querySelector<HTMLElement>("textarea, summary, button")?.focus(); // This button goes with the name
      edit({ resumeName: "" });
    }}>Remove filename</button></small>;
}

export function About() {
  const name = useText("name"), country = useText("country"), years = useText("years"), headline = useText("headline");
  return <>
    <div className="row-fields">
      <Field label="Name" problem={name.problem}><Input autoComplete="off" {...name.control}/></Field>
      <Field label="Country" problem={country.problem}><CountrySelect {...country.control}/></Field>
      <Field label="Years of experience" problem={years.problem}><Input inputMode="numeric" autoComplete="off" {...years.control}/></Field>
    </div>
    <Field label="What you do" problem={headline.problem} hint={useSuggested("headline")}>
      <Input placeholder="e.g. Product designer" {...headline.control}/>
    </Field>
  </>;
}

export function Offer() {
  const offer = useText("offer");
  return <Field label="What you offer, and for whom" problem={offer.problem} hint={[useSuggested("offer"), "Emails and messages to clients start from this."].filter(Boolean).join(" ")}>
    <TextArea rows={2} placeholder="e.g. I redesign checkouts for small online shops." {...offer.control}/>
  </Field>;
}

export function Skills() {
  const { problem, control } = useText("skills");
  return <>
    <Field label="Skills" problem={problem} hint="Separate them with commas.">
      <TextArea rows={2} placeholder="e.g. Figma, UX research, Webflow" {...control}/>
    </Field>
    <FoundIn field="skills" thing="skill"/>
  </>;
}

export function Keywords() {
  const { problem, control } = useText("keywords");
  return <>
    <Field label="Words that show a company may need you" problem={problem}
      hint="Kite picks a company only when its public news or posts share at least one of them. Separate them with commas.">
      <TextArea rows={2} placeholder="e.g. Shopify, checkout, redesign" {...control}/>
    </Field>
    <FoundIn field="keywords" thing="word"/>
  </>;
}

export function PerDay() {
  const { problem, control } = useText("perDay");
  return <Field label="Companies per day" problem={problem} hint="1 to 5. Each gets one email with up to two follow-ups, or one message you send yourself.">
    <Input type="number" min={1} max={5} {...control}/>
  </Field>;
}

export function PostalAddress() {
  const { problem, control } = useText("address");
  return <Field label="Postal address (optional)" problem={problem}
    hint="Every sales email has to show it. Add it so Kite can also email companies. Until then it prepares messages you send yourself.">
    <TextArea rows={2} autoComplete="off" placeholder="Street, city, postal code, country" {...control}/>
  </Field>;
}

export function SkippedCompanies() {
  const { business } = useForm();
  const { problem, control } = useText("excludedCompanies");
  const count = lines(business.excludedCompanies).length;
  return <details><summary>Companies to skip <small>· {count || "None"}</small></summary>
    <Field label="One company per line" problem={problem} hint="Checked on this device. Your specialists never see this list.">
      <TextArea rows={4} {...control}/>
    </Field>
  </details>;
}

function ExampleRow({ row, index }: { row: Example; index: number }) {
  const { business, problems, edit } = useForm();
  const problem = problems["example " + row.id];
  const change = (next?: Partial<Example>) => edit(changeExample(business, row, next));
  const changed = row.from && row.from.text !== row.text;
  const note = useId();
  return <div className="proof">
    <input type="checkbox" aria-label={"Use this example: " + row.text.slice(0, 60)} checked={row.use} onChange={e => change({ use: e.target.checked })}/>
    <textarea className="grows" id={"example " + row.id} rows={1} aria-label={`Example ${index + 1}`} aria-invalid={problem ? true : undefined} aria-describedby={problem || row.from ? note : undefined}
      value={row.text} onChange={e => change({ text: e.target.value })}/>
    <button type="button" className="icon" aria-label={`Remove example ${index + 1}`} title="Remove example"
      onClick={event => {
        event.currentTarget.closest("fieldset")?.querySelector<HTMLElement>(":scope > button")?.focus(); // This button goes with its row
        change();
      }}><Trash2 size={15}/></button>
    {problem ? <small id={note} className="danger-text">{problem}</small> : row.from &&
      <small id={note}>{row.from.place}{changed && <> · It said “{row.from.text}”</>}</small>}
  </div>;
}

// A reading can stop where a line wraps, and an example names its line. This is the whole text, line by line.
export function SourceText() {
  const { business: { sources } } = useForm();
  const [open, setOpen] = useState(false);
  return sources.length > 0 && <details onToggle={event => setOpen(event.currentTarget.open)}><summary>Compare with your text</summary>
    {open && <div className="stack fold">
      <small>An example or a role can miss the end of a line that wraps. Complete it before you save.</small>
      {sources.map(({ name, text }, i) => <div key={i}><strong>{name}</strong>
        <ol className="source-text" tabIndex={0} aria-label={name}>{text.split("\n").map((line, n) => <li key={n}>{line}</li>)}</ol></div>)}
    </div>}
  </details>;
}

export function Examples() {
  const { business, problems, edit } = useForm();
  function add() {
    const id = crypto.randomUUID();
    flushSync(() => edit({ examples: [...business.examples, { id, text: "", use: true }] }));
    document.getElementById("example " + id)?.focus();
  }
  return <fieldset className="stack"><legend>Proof of your work</legend>
    <small>Kite quotes only the examples you tick. Unticking or correcting one does the same to that line in your work history.</small>
    <div>{business.examples.map((row, index) => <ExampleRow key={row.id} row={row} index={index}/>)}</div>
    <ListProblem>{problems.evidence}</ListProblem>
    <button type="button" className="button self" onClick={add}><Plus size={15}/>Add an example</button>
  </fieldset>;
}

// Below its role, or below them all when the role is gone.
function LeftBehind({ job }: { job?: Job }) {
  const { business, edit } = useForm();
  return leftBehind(business, job).map(row => <p className="hint" key={row.id}>
    <span className="grow" role="status">No longer in {job ? "this role" : "your work history"}, but still an example above. Correct or untick it if it isn’t true: “{row.text}”</span>
    <button type="button" className="link" aria-label={"Untick this example: " + row.text.slice(0, 60)} onClick={event => {
      event.currentTarget.closest("fieldset, details")?.querySelector<HTMLElement>("textarea, summary")?.focus(); // This button goes with its example
      edit(changeExample(business, row, { use: false }));
    }}>Untick</button></p>);
}

function JobRow({ job, index }: { job: Job; index: number }) {
  const { business, problems, edit } = useForm();
  const { jobs, examples } = business;
  const waiting = examples.filter(row => !row.use && row.out?.some(place => place.job === job.id)).length;
  const change = (next?: Partial<Job>) => edit(changeJob(business, job, next));
  return <fieldset className="stack" id={"job " + job.id}><legend>Role {index + 1}</legend>
    <Field label="Role, employer and dates" problem={problems[`job ${job.id} heading`]}>
      <Input placeholder="Designer · Example Studio · 2023–2025" value={job.heading} onChange={e => change({ heading: e.target.value })}/>
    </Field>
    <Field label="What you did" problem={problems[`job ${job.id} bullets`]} hint={[
      job.emptied ? "This role has no text, so your CV leaves it out." : "One fact per line, up to eight lines.",
      waiting > 0 && `Tick its ${waiting === 1 ? "example" : "examples"} above to bring back ${waiting === 1 ? "1 line" : waiting + " lines"}.`,
    ].filter(Boolean).join(" ")}>
      <TextArea rows={2} value={job.bullets} onChange={e => change({ bullets: e.target.value, emptied: undefined })}/>
    </Field>
    <LeftBehind job={job}/>
    <Found items={waitingAt(business, job)} thing="line" add={() => change(addWaiting(business, job))}/>
    <div className="inline">
      {index > 0 && <button type="button" className="link" aria-label={`Move role ${index + 1} up`}
        onClick={() => edit({ jobs: jobs.toSpliced(index - 1, 2, job, jobs[index - 1]!) })}><ArrowUp size={14}/>Move up</button>}
      <div className="spacer"/>
      <button type="button" className="link danger-text" aria-label={`Remove role ${index + 1}`}
        onClick={event => {
          event.currentTarget.closest("details")?.querySelector("summary")?.focus(); // This button goes with its role
          change();
        }}><Trash2 size={14}/>Remove role</button>
    </div>
  </fieldset>;
}

export function WorkHistory() {
  const { business: { jobs, sources, waiting }, problems, edit } = useForm();
  const contact = useText("contact"), education = useText("education");
  // Whatever a reading put here must not hide in a closed part. It then stays open, also when the person empties it.
  const [open, setOpen] = useState(false);
  if (!open && sources.length && (jobs.length || education.control.value || waiting.education.length)) setOpen(true);
  const out = jobs.filter(job => job.emptied).length;
  function add() {
    const id = crypto.randomUUID();
    flushSync(() => edit({ jobs: [...jobs, { id, heading: "", bullets: "" }] }));
    document.getElementById("job " + id)?.querySelector("input")?.focus();
  }
  return <details open={open}>
    <summary>Work history for tailored CVs <small>· {jobs.length ? `${jobs.length} ${jobs.length === 1 ? "role" : "roles"}${out ? `, ${out} left out` : ""}` : "Optional"}</small></summary>
    <div className="stack fold">
      <small>Used only when you ask for a CV. Put your most recent role first.</small>
      {jobs.map((job, index) => <JobRow key={job.id} job={job} index={index}/>)}
      <LeftBehind/>
      <ListProblem>{problems.experience}</ListProblem>
      {jobs.length < 8 && <button type="button" className="button self" onClick={add}><Plus size={15}/>Add a role</button>}
      <Field label="Education" hint="Up to four lines." problem={education.problem}>
        <TextArea rows={2} placeholder="Degree · Institution · Year" {...education.control}/>
      </Field>
      <FoundIn field="education" thing="line"/>
      <Field label="Contact line on the CV" problem={contact.problem} hint="Kite adds this to the PDF on your device. No specialist sees it.">
        <Input autoComplete="off" placeholder="Email · Location · Portfolio" {...contact.control}/>
      </Field>
    </div>
  </details>;
}
