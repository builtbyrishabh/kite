import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Plus, Trash2 } from "lucide-react";
import type { Search } from "../core/model.ts";
import { searchPlan, type Goal } from "../core/search-plan.ts";
import { edits } from "./edits.ts";
import { Field, focusProblem, GoalChoice, Input, TextArea } from "./fields.tsx";
import { checkSearch, fromSearch, newSearch, type SearchDraft } from "./search-draft.ts";
import { Section, Sheet, date, useKite } from "./ui.tsx";
import { latest } from "./workspace.ts";

const useSearch = edits<SearchDraft>();
const kinds = { jobs: "Jobs", projects: "Client projects and part-time work", any: "Jobs and client projects" };

function useSaveSearches() {
  const { run } = useKite();
  return (change: (searches: Search[]) => Search[], success: string) =>
    run({ type: "configure", settings: { ...latest().settings, searches: change(latest().settings.searches) } }, success);
}

function SearchForm({ id, form, store, children }: {
  id: string; form: ReturnType<typeof useSearch>; store: (search: Search) => Promise<unknown>; children: ReactNode;
}) {
  const { data, run } = useKite();
  const { value, edit, save } = form;
  const [tried, setTried] = useState(false);
  const element = useRef<HTMLFormElement>(null);
  const { problems, search } = checkSearch(value, id);
  const field = (name: Exclude<keyof SearchDraft, "kind" | "enabled" | "remoteOnly">) => ({
    problem: tried ? problems[name] : undefined,
    control: { value: value[name], onChange: (event: { target: { value: string } }) => edit({ [name]: event.target.value }) },
  });
  const name = field("name"), query = field("publicQuery"), titles = field("titles"), focus = field("keywords"), skills = field("coreSkills"),
    skip = field("exclude"), monthly = field("minMonthly"), hourly = field("minHourly"), score = field("minScore");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!search) {
      flushSync(() => setTried(true));
      return focusProblem(element.current);
    }
    if (!await save(() => store(search))) return;
    if (search.enabled && data.settings.agents.scout.autonomy !== "off") await run({ type: "scan" });
  }
  return <form ref={element} className="stack form" noValidate onSubmit={event => void submit(event)}>
    <Field label="Search name" problem={name.problem}><Input placeholder="e.g. Developer tools" {...name.control}/></Field>
    <div className="inline wrap">
      <label className="check"><input type="checkbox" checked={value.enabled} onChange={e => edit({ enabled: e.target.checked })}/>Active</label>
      <label className="check"><input type="checkbox" checked={value.remoteOnly} onChange={e => edit({ remoteOnly: e.target.checked })}/>Remote only</label>
      <select className="compact" aria-label="Kind of work" value={value.kind} onChange={e => {
        const kind = (["jobs", "projects", "any"] as const).find(option => option === e.target.value);
        if (kind) edit({ kind });
      }}>{Object.entries(kinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select>
    </div>
    <Field label="Titles to look for" problem={titles.problem} hint="An opening must have one of these in its title. Separate them with commas."><TextArea rows={2} {...titles.control}/></Field>
    <Field label="Focus areas" problem={focus.problem} hint="Any of these anywhere in the listing. Leave empty for all areas."><Input {...focus.control}/></Field>
    <Field label="Required skills" problem={skills.problem} hint="The opening must mention at least one. Leave empty to use the skills under You → Business."><Input {...skills.control}/></Field>
    <Field label="Skip titles containing" problem={skip.problem}><TextArea rows={1} {...skip.control}/></Field>
    <div className="form-grid">
      <Field label="USD per month" problem={monthly.problem}><Input inputMode="numeric" {...monthly.control}/></Field>
      <Field label="USD per hour" problem={hourly.problem}><Input inputMode="numeric" {...hourly.control}/></Field>
      <Field label="Minimum fit" problem={score.problem}><Input inputMode="numeric" {...score.control}/></Field>
    </div>
    <small>Annual pay counts as 12 months. Openings without a stated pay stay in. Other currencies need your own check.</small>
    <Field label="Extra board search (optional)" problem={query.problem} hint={data.demo ? "Sample searches stay offline."
      : "Kite sends this phrase and your country to Himalayas with every scan. Use a role or skill, or leave it empty."}>
      <Input placeholder="e.g. AI automation" {...query.control}/></Field>
    <div className="inline wrap">{children}</div>
  </form>;
}

function SearchRow({ search, only }: { search: Search; only: boolean }) {
  const { data, go } = useKite();
  const form = useSearch(search.id, fromSearch(search));
  const store = useSaveSearches();
  return <details className="search">
    <summary><span className="grow"><strong>{search.name}</strong><span className="secondary">{kinds[search.kind]} · {search.titles.slice(0, 4).join(", ")}
      {search.titles.length > 4 && ` and ${search.titles.length - 4} more`}</span></span>
      {form.changed ? <span className="state">Unsaved changes</span> : !search.enabled && <span className="state">Off</span>}</summary>
    <SearchForm id={search.id} form={form} store={next => store(rows => rows.map(row => row.id === next.id ? next : row), "Search saved")}>
      <button className="primary" disabled={!!data.busy || !form.changed}>Save search</button>
      {form.changed && <button type="button" className="button" onClick={form.discard}>Discard changes</button>}
      <button type="button" className="link" onClick={() => go("Jobs", search.id)}>See matches</button>
      <div className="spacer"/>
      {!only && <button type="button" className="link danger-text" disabled={!!data.busy} onClick={() => {
        if (confirm(`Remove “${search.name}”? Saved openings and notes stay on this device.`)) void store(rows => rows.filter(row => row.id !== search.id), "Search removed");
      }}><Trash2 size={15}/>Remove</button>}
    </SearchForm>
  </details>;
}

function NewSearch({ close }: { close: () => void }) {
  const { data } = useKite();
  const form = useSearch("new", newSearch);
  const store = useSaveSearches();
  const [id] = useState(() => crypto.randomUUID());
  return <div className="panel"><SearchForm id={id} form={form} store={async next => {
    const saved = await store(rows => [...rows, next], "Search added");
    if (saved) close();
    return saved;
  }}>
    <button className="primary" disabled={!!data.busy}>Add search</button>
    <button type="button" className="button" onClick={() => { form.discard(); close(); }}>Cancel</button>
  </SearchForm></div>;
}

function Suggestions({ close }: { close: () => void }) {
  const { data, run } = useKite();
  const { settings, demo } = data;
  const store = useSaveSearches();
  const [goal, setGoal] = useState<Goal>("both");
  const [phrase, setPhrase] = useState("");
  const { suggestion, searches } = searchPlan(settings.profile, goal, phrase, settings.searches);
  const full = settings.searches.length + searches.length > 20;
  const off = settings.agents.scout.autonomy === "off";
  return <Sheet title="Searches from your profile" close={close}>
    <form className="sheet-body form stack" onSubmit={async event => {
      event.preventDefault();
      if (!await store(rows => [...rows, ...searches], "Searches added")) return;
      close();
      if (!off) await run({ type: "scan" });
    }}>
      <p>The searches you have stay as they are. {off ? "New ones run once you turn the Scout on." : "Adding these starts a scan."}</p>
      <GoalChoice goal={goal} choose={setGoal}/>
      {searches.map(search => <div key={search.id}><strong>{kinds[search.kind]}</strong><p className="secondary">{search.titles.join(" · ")}</p></div>)}
      <small>{searches.length ? "Remote only, with at least one of your skills and no minimum pay. You can change this later." : "You already have these searches."}</small>
      <Field label="Extra board search (optional)" hint={demo ? "Sample searches stay offline." : "Kite sends this phrase and your country to Himalayas with every scan."}>
        <Input maxLength={60} pattern="[^@]*" value={phrase} onChange={event => setPhrase(event.target.value)}/></Field>
      {suggestion && !phrase && <button type="button" className="link self" onClick={() => setPhrase(suggestion)}>Use “{suggestion}”</button>}
      {full && <p role="alert" className="danger-text">You can keep up to 20 searches. Remove one first, or choose only jobs or clients.</p>}
      <div className="inline wrap"><button className="primary" disabled={!!data.busy || !searches.length || full}>Add searches</button>
        <button className="button" type="button" onClick={close}>Cancel</button></div>
    </form>
  </Sheet>;
}

export function Searches({ view }: { view: string }) {
  const { data, run, go } = useKite();
  const { settings, nextScan } = data;
  const [adding, setAdding] = useState(view === "add");
  const [suggesting, setSuggesting] = useState(view === "suggest");
  const full = settings.searches.length >= 20;
  return <>
    <Section title="Searches" count={settings.searches.length} action={<div className="inline wrap">
      <button className="button" disabled={full} onClick={() => setSuggesting(true)}>Suggest from profile</button>
      <button className="button" disabled={full || adding} onClick={() => setAdding(true)}><Plus size={15}/>New search</button>
    </div>}>
      <div className="stack">
        {adding && <NewSearch close={() => setAdding(false)}/>}
        <div className="list">{settings.searches.map(search => <SearchRow key={search.id} search={search} only={settings.searches.length === 1}/>)}</div>
        <details><summary>How fit works</summary>
          <p className="muted fold">40 points for the role and focus, up to 30 for shared skills, 15 for location, and 5 each for remote work, a recent post and project work.
            Unclear eligibility, a gap in seniority or a pay concern puts an opening under Worth checking. All of this happens on your device.</p></details>
      </div>
    </Section>
    <Section title="Schedule"><div className="panel inline wrap">
      <span className="grow">{nextScan ? `Next scan ${date(nextScan)}` : "Scheduled scans are paused."}</span>
      <label className="check">While Kite is open <select className="compact" value={settings.intervalHours} disabled={!!data.busy}
        onChange={e => void run({ type: "configure", settings: { ...settings, intervalHours: Number(e.target.value) } }, "Schedule updated")}>
        {[1, 3, 6, 12, 24, 48].map(hours => <option key={hours} value={hours}>every {hours === 1 ? "hour" : hours + " hours"}</option>)}
      </select></label>
      <button className="link" onClick={() => go("Team", "scout")}>Scout settings</button>
      <button className="link" onClick={() => go("Team", "log")}>What each source returned</button>
    </div></Section>
    {suggesting && <Suggestions close={() => setSuggesting(false)}/>}
  </>;
}
