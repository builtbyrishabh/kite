import { Fragment, useMemo, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { Check, FileUp, Plus } from "lucide-react";
import { Accounts } from "./accounts.tsx";
import { AgentLeads } from "./agent-leads.tsx";
import {
  About, BusinessForm, Examples, Keywords, Offer, PerDay, PostalAddress, ResumeName, SkippedCompanies, Skills, SourceText, WorkHistory,
} from "./business.tsx";
import { addEverything, addReading, check, fromSettings, somethingWaits, whatIsNew, type Business } from "./business-draft.ts";
import { edits } from "./edits.ts";
import { FirstProblem, focusHere, focusProblem } from "./fields.tsx";
import { Continue, Describe, Read, useIntake, type Intake, type Reading } from "./intake.tsx";
import { Reddit } from "./reddit.tsx";
import { Searches } from "./searches.tsx";
import { SourceSettings } from "./source-settings.tsx";
import { Heading, Section, Sheet, useActions, useKite } from "./ui.tsx";
import { WebResearch } from "./web-research.tsx";
import { latest, useData } from "./workspace.ts";
import "./you.css";

const useBusiness = edits<Business>();
const plural = (count: number, thing: string) => `${count} ${thing}${count === 1 ? "" : "s"}`;

function UpdateSheet({ intake, close, done }: { intake: Intake; close: () => void; done: (reading: Reading) => void }) {
  const [step, setStep] = useState<"describe" | "read">("describe");
  return <Sheet title="Update from a résumé" close={close}><div className="sheet-body stack">
    {step === "describe" ? <Fragment key="describe">
      <h3 ref={focusHere} tabIndex={-1}>What is new?</h3>
      <p>Kite lists what it finds. New skills, examples and lines of work wait until you add them, and what you confirmed before stays as it is.</p>
      <Describe intake={intake}/>
      <Continue intake={intake} next={() => setStep("read")}/>
    </Fragment> : <Fragment key="read">
      <h3 ref={focusHere} tabIndex={-1}>Who should read it?</h3>
      <Read intake={intake} done={done}><button className="button" onClick={() => setStep("describe")}>Back</button></Read>
    </Fragment>}
  </div></Sheet>;
}

function BusinessDetails() {
  const { data, run, go } = useKite();
  const { settings, outbox, applicationResume, busy } = data;
  const { profile, clients } = settings;
  const saved = useMemo(() => fromSettings({ profile, clients }), [profile, clients]);
  const { value, changed, edit, discard, save } = useBusiness("business", saved);
  const [tried, setTried] = useState(false);
  const intake = useIntake("update");
  const [updating, setUpdating] = useState(false);
  const [full, setFull] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const update = useRef<HTMLDivElement>(null);
  const { problems, confirmed } = useMemo(() => check(value), [value]);
  const news = useMemo(() => value.sources.length ? whatIsNew(saved, value) : [], [saved, value]);
  const waiting = outbox.filter(item => !item.pending && ["approved", "waiting", "active"].includes(item.state)).length;

  function apply({ business, notes }: Reading) {
    flushSync(() => {
      edit({ ...addReading(value, business), note: notes });
      setUpdating(false);
      setFull(false);
    });
    update.current?.focus();
    update.current?.scrollIntoView(); // The list can be longer than the window
  }
  function addAll() {
    const next = addEverything(saved, value);
    flushSync(() => {
      edit(next);
      setFull(somethingWaits(saved, next));
    });
    update.current?.focus(); // The button goes when nothing waits any more
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed) {
      flushSync(() => setTried(true));
      return focusProblem(form.current);
    }
    const { headline, skills } = settings.profile;
    if (!await save(() => run({ type: "configure", settings: { ...latest().settings, ...confirmed } }, "Your details are saved"))) return;
    // A text that was added or changed since the last reading stays ready.
    if (intake.sources.every(source => value.sources.includes(source))) intake.clear();
    setTried(false);
    setSuggest(headline !== confirmed.profile.headline || skills.join() !== confirmed.profile.skills.join());
  }

  return <><form ref={form} className="form you" noValidate onSubmit={event => void submit(event)}>
    <BusinessForm business={value} problems={tried ? problems : {}} edit={edit}>
      <Section title="About you" action={<button type="button" className="button" onClick={() => setUpdating(true)}><FileUp size={15}/>Update from a résumé</button>}>
        <div className="stack">
          {value.sources.length > 0 && <div ref={update} className="hint" tabIndex={-1}><div>
            <strong>{news.length ? "Check what is new, then save." : "Kite found nothing new in this text."}</strong> {value.note}
            {somethingWaits(saved, value) && <div className="stack">
              <button type="button" className="button self" onClick={addAll}><Plus size={15}/>Add everything new</button>
              <small>{full ? "Kite added what fits: up to 25 examples, 60 skills, 60 words, 4 lines of education and 8 roles with 8 lines each. The rest still waits at its place."
                : "Ticks every new example and adds the rest. Nothing is saved yet, and you can take single things out again."}</small>
            </div>}
            <ul>{news.map(({ text, lines }, i) => <li key={i}>{text}{lines && <ul>{lines.map(line => <li key={line}>{line}</li>)}</ul>}</li>)}</ul>
          </div></div>}
          {suggest && <p className="hint" role="status"><span className="grow">Your work or skills changed. Your searches still use the old terms.</span>
            <button type="button" className="link" onClick={() => go("You", "suggest")}>Review suggested searches</button></p>}
          <About/><Skills/>
          <ResumeName/>
        </div>
      </Section>
      <Section title="Finding clients">
        <div className="stack">
          <label className="check choice"><input type="checkbox" checked={value.clients} onChange={event => edit({ clients: event.target.checked })}/>
            <span>Look for companies that may need you, and prepare an email or a short message to each. Kite sends nothing before you approve it.</span></label>
          <Offer/><Keywords/>
          <div className="row-fields"><PostalAddress/><PerDay/></div>
        </div>
      </Section>
      <Section title="Your work"><div className="stack"><SourceText/><Examples/><WorkHistory/><SkippedCompanies/></div></Section>
    </BusinessForm>
    {changed && <div className="save-bar">
      {waiting > 0 && <p className="warning">{plural(waiting, "prepared or approved email")} and any follow-ups stop if you save a change to your name, what you do,
        your postal address, client finding or an example they use. They were checked against your old details.</p>}
      {applicationResume && value.name.trim() !== settings.profile.name && <p className="warning">Changing your name removes {applicationResume.name}, the résumé for
        applications by email. Add it again under Accounts and limits.</p>}
      {tried && <FirstProblem problems={problems}/>}
      <div className="inline wrap">
        <strong>Unsaved changes</strong><small>{busy ? `You can save when Kite has finished: ${busy}.` : ""}</small><div className="spacer"/>
        <button type="button" className="button" onClick={() => { if (confirm("Discard your unsaved changes?")) { discard(); setTried(false); } }}>Discard</button>
        <button className="primary" disabled={!!busy}><Check size={16}/>Save</button>
      </div>
    </div>}
  </form>{updating && <UpdateSheet intake={intake} close={() => setUpdating(false)} done={apply}/>}</>;
}

const sources = [["searches", "Searches"], ["sources", "Boards and feeds"], ["web", "Web search"], ["reddit", "Reddit"], ["agent", "Bring in results"]] as const;

function SearchesAndSources({ view }: { view: string }) {
  const { go } = useActions();
  const current = ["clients", "jobs"].includes(view) ? "web" : ["add", "suggest"].includes(view) ? "searches" : view;
  return <div className="you">
    <div className="places" role="group" aria-label="Searches and sources">{sources.map(([id, label]) =>
      <button key={id} className="button" aria-pressed={current === id} onClick={() => go("You", id)}>{label}</button>)}</div>
    {current === "searches" && <Searches key={view} view={view}/>}
    {current === "sources" && <SourceSettings/>}
    {current === "web" && <WebResearch key={view} clients={view === "web" ? undefined : view === "clients"}/>}
    {current === "reddit" && <Reddit/>}
    {current === "agent" && <AgentLeads/>}
  </div>;
}

const tabs = [["business", "Business"], ["searches", "Searches and sources"], ["accounts", "Accounts and limits"]] as const;

// A view is a tab, or a place inside Searches and sources: "searches", "add", "suggest", "sources",
// "web", "clients", "jobs", "reddit" or "agent".
export function You({ view = "business" }: { view?: string }) {
  const { go, toast } = useActions();
  const demo = useData(data => data.demo);
  const tab = view === "business" || view === "accounts" ? view : "searches";
  return <>
    <Heading title="You" copy="What Kite knows about you, where it looks and which accounts it may use.">
      <button className="button" onClick={async () => {
        const response = await window.kite.workspace(!demo);
        if (response.error) toast(response.error, true);
      }}>{demo ? "Open my workspace" : "Explore sample workspace"}</button>
    </Heading>
    <div className="tabs">{tabs.map(([id, label]) =>
      <button key={id} aria-pressed={tab === id} onClick={() => go("You", id)}>{label}</button>)}</div>
    {tab === "business" && <BusinessDetails/>}
    {tab === "searches" && <SearchesAndSources view={view}/>}
    {tab === "accounts" && <Accounts/>}
  </>;
}
