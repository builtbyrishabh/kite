import { copy } from "./clipboard.ts";
import { canPrepare, stale } from "../core/freshness.ts";
import { Contact, useMessage } from "./contact.tsx";
import { planFor, canPitch, directContact } from "./openings.tsx";
import { MessageEditor, ReviewResult } from "./message.tsx";
import { headingOf, useFocusAfter } from "./focus.ts";
import { unsaved } from "./unsaved.ts";
import { useState } from "react";
import { ArrowLeft, ArrowUpRight, Check, CircleCheck, Clipboard, FileText, Mail, MapPin, MessageCircle, ScanSearch, ShieldCheck, TriangleAlert } from "lucide-react";
import { stageSchema, type Opportunity, type Stage } from "../core/model.ts";
import { Avatar, FitLabel, Save, Section, date, day, pay, stageLabel, useKite } from "./ui.tsx";
import { ApplicationDocuments } from "./documents.tsx";
import { defaultRequest, requests } from "./requests.ts";

function Overview({ job, contact }: { job: Opportunity; contact: () => void }) {
  const plan = planFor(job);
  const person = job.contact ?? plan.person;
  const { data, run, chat } = useKite();
  const fit = job.matches[0];
  const { scout, researcher } = data.settings.agents;
  return <div className="two-pane">
    <div>
      {fit && <Section title="Why it surfaced">
        <ul className="reasons">{fit.reasons.map(reason => <li key={reason}><Check size={16}/>{reason}</li>)}</ul>
        {fit.concerns.map(c => <p className="warning" key={c}><TriangleAlert size={15}/>{c}</p>)}
      </Section>}
      {job.source.id !== "application-record" && <Section title={plan.project ? "How to approach the client" : "How to apply"}>
        <p>{person && <strong>{person.name} · {person.role}<br/></strong>}{plan.instruction}</p>
        {plan.evidence && <blockquote>{plan.evidence}</blockquote>}
        {(!plan.project || job.stage !== "new") && <button className="link" onClick={contact}>
          {directContact(job) ? "Contact and introduction" : "See contact instructions"}
        </button>}
      </Section>}
      {(["scout", "researcher"] as const).map(role => {
        const insight = job.insights?.[role];
        return insight && <Section key={role} title={role === "scout" ? "Qualification" : "Research brief"}>
          <p>{insight.summary}</p><blockquote>{insight.quote}</blockquote>
          <ul className="bullets">{insight.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </Section>;
      })}
      <Section title={job.source.id === "application-record" ? "Application record" : "Original listing"} action={<button className="link" onClick={() => void run({ type: "open", id: job.id, target: "listing" })}>{job.source.name}<ArrowUpRight size={14}/></button>}>
        <p className="listing">{job.description}</p>
      </Section>
    </div>
    <aside className="aside">
      <div className="panel stack">
        <h3>About this opening</h3>
        <dl className="facts">
          <dt>Source</dt><dd><button className="link" onClick={() => void run({ type: "open", id: job.id, target: "source" })}>{job.source.name}<ArrowUpRight size={13}/></button></dd>
          <dt>Type</dt><dd>{job.kind === "unknown" ? "Unspecified" : job.kind}</dd>
          <dt>Workplace</dt><dd>{job.workMode}</dd>
          <dt>Found</dt><dd>{date(job.firstSeen)}</dd>
          {(job.publishedAt || job.updatedAt) && <><dt>{job.publishedAt ? "Posted" : "Updated"}</dt><dd>{day(Date.parse(job.publishedAt ?? job.updatedAt!))}</dd></>}
          {job.expiresAt && <><dt>Expires</dt><dd>{day(Date.parse(job.expiresAt))}</dd></>}
        </dl>
        {job.source.checkable && <><small>{job.withdrawn ? "Closed by the board" : job.verificationFailed ? "Availability unconfirmed" : job.verifiedAt ? "Confirmed open " + date(job.verifiedAt) : "Availability from the search feed"}</small>
          <button className="button" disabled={!!data.busy} onClick={() => void run({ type: "recheck", id: job.id }, "Opening confirmed")}>Recheck availability</button></>}
        {fit && <div className="tags">{fit.skills.map(skill => <span key={skill}>{skill}</span>)}</div>}
        {job.matches.map(match => <div key={match.searchId} className="muted">{data.settings.searches.find(s => s.id === match.searchId)?.name} · {match.score}/100</div>)}
      </div>
      {job.source.id !== "application-record" && <div className="panel stack">
        <h3>Ask your specialists</h3>
        <button className="button" disabled={!!data.busy || scout.autonomy === "off"} onClick={() => void run({ type: "analyze", role: "scout", id: job.id }, "Qualification ready")}><CircleCheck size={16}/>Check fit</button>
        <button className="button" disabled={!!data.busy || researcher.autonomy === "off"} onClick={() => void run({ type: "analyze", role: "researcher", id: job.id }, "Research brief ready")}><ScanSearch size={16}/>Research this role</button>
        <button className="button" onClick={() => chat()}><MessageCircle size={16}/>Ask about this job</button>
        <small>{data.demo ? "Simulated responses in this workspace." : "Each request uses your selected CLI. No employer is contacted."}</small>
      </div>}
    </aside>
  </div>;
}

const recipients = unsaved<string>();
const notesEdits = unsaved<string>();

function DraftPanel({ job }: { job: Opportunity }) {
  const { data, run, toast, go } = useKite();
  const to = recipients.useHeld(job.id) ?? "";
  const { settings, mail, applicationResume } = data;
  const { id, draft, review } = job;
  const { subject, body, dirty, change, saved } = useMessage(id, draft, job.stage === "new");
  const disabled = Boolean(data.busy);
  const active = canPrepare(job, Date.now());
  const canWrite = active && settings.agents.writer.autonomy !== "off";
  if (!draft) return <div className="draft-intro panel">
    <FileText size={28}/><h2>Write a note for {job.company}</h2>
    <p>Kite will pair one specific requirement with one of your confirmed examples. The draft stays here until you decide what to do with it.</p>
    {settings.profile.evidence.length ?
      <button className="primary" disabled={!canWrite || disabled} onClick={() => void run({ type: "write", id })}>Prepare draft</button>
      : <button className="primary" onClick={() => go("You", "business")}>Add an example</button>}
  </div>;
  const verdict = active && !dirty ? review : undefined;
  const pass = verdict?.verdict === "pass";
  async function save() {
    if (!draft) return;
    if (await run({ type: "edit", id, draft: { ...draft, subject, body } }, "Draft saved. Run review on the new text.")) saved();
  }
  return <div className="two-pane draft-view">
    <div className="stack">
      <h2>Application note</h2>
      {job.stage === "new" ? <MessageEditor value={{ subject, body }} change={change} label="Your message" limit={5000}/> :
        <div className="mail"><strong>{subject}</strong><p className="mail-body">{body}</p></div>}
      <div className="inline wrap">
        {dirty && job.stage === "new" && <button className="primary" disabled={disabled || !body.trim() || !subject.trim()} onClick={() => void save()}>Save changes</button>}
        {!dirty && <button className="primary" disabled={!active || disabled || settings.agents.reviewer.autonomy === "off"} onClick={() => void run({ type: "review", id })}><ShieldCheck size={16}/>Run review</button>}
        <button className="button" onClick={async () => {
          try { await copy(body); toast("Message copied"); }
          catch { toast("Could not copy. Select the text manually.", true); }
        }}><Clipboard size={15}/>Copy text</button>
        <button className="link" disabled={!canWrite || disabled || dirty} onClick={() => {
          const revise = verdict?.verdict === "revise";
          if (confirm(revise ? "Share this draft and the review findings with your Writer and replace this version?" : "Replace this draft with a new one?")) {
            void run({ type: "write", id, revise });
          }
        }}>{verdict?.verdict === "revise" ? "Revise with feedback" : "Rewrite"}</button>
      </div>
      {applicationResume && active && <div className="panel stack">
        <h3><FileText size={16}/>Employer forms</h3>
        <small>One ZIP with separate PDFs and a combined copy, résumé first. Review the files before uploading.</small>
        <button className="button" disabled={disabled || !pass} onClick={() => {
          if (pass) void run({ type: "applicationFiles", id, resumeId: applicationResume.id, fingerprint: verdict.fingerprint });
        }}>Download application PDFs</button>
      </div>}
      {directContact(job) ? <div className="panel stack">
        <h3><Mail size={16}/>{mail.mode === "emulator" ? "Try a Gmail draft" : "Save to Gmail"}</h3>
        {applicationResume
          ? <small>{applicationResume.name} and a PDF cover letter using the reviewed note</small>
          : <button className="link" onClick={() => go("You", "accounts")}>Choose an application résumé</button>}
        <small>{!pass ? "Pass review on this version to create a Gmail draft." : mail.mode === "emulator" ? "Runs locally with a simulated Gmail response. Nothing is sent." : "Saves an unsent draft in your connected mailbox. You send it yourself."}</small>
        <form className="inline wrap" onSubmit={e => {
          e.preventDefault();
          if (!pass) return;
          if (mail.mode === "live" && (!applicationResume || !confirm(`Create an unsent Gmail draft to ${to} with ${applicationResume.name} and your cover letter through Composio?`))) return;
          void run({ type: "mailDraft", to, id, fingerprint: verdict.fingerprint, resumeId: applicationResume?.id }, mail.mode === "live" ? "Gmail draft created" : "Draft simulated. Nothing sent.");
        }}>
          <input type="email" name="recipient" autoComplete="off" spellCheck={false} className="grow" placeholder="Recipient email…" aria-label="Recipient email" value={to} required disabled={!pass || disabled} onChange={e => recipients.hold(id, e.target.value)}/>
          <button className="button" disabled={!pass || disabled || !to || mail.mode === "unavailable" || (mail.mode === "live" && !applicationResume)}>{mail.mode === "emulator" ? "Simulate draft" : "Create Gmail draft"}</button>
        </form>
      </div> : <p className="warning">This listing restricts direct contact. Use the employer’s application route.</p>}
    </div>
    <aside className="aside">
      {job.matches[0]?.concerns.map(c => <p className="warning" key={c}><TriangleAlert size={15}/>{c}</p>)}
      <ReviewResult review={verdict}>
        {dirty && <p>Save your changes and run review again.</p>}
        {verdict && <small>{verdict.reviewer} · {verdict.fingerprint.slice(0, 10)}</small>}
      </ReviewResult>
      <div className="panel stack"><h3>From the job post</h3><blockquote>{draft.quote}</blockquote>
        <h3>From your profile</h3><p>{draft.proof}</p>
      </div>
    </aside>
  </div>;
}

function Notes({ job }: { job: Opportunity }) {
  const { run } = useKite();
  const notes = notesEdits.useHeld(job.id) ?? job.notes;
  return <section className="stack narrow">
    <label>Private notes<textarea value={notes} rows={9} placeholder="Add a recruiter’s reply, next step or interview date…" onChange={e => notesEdits.hold(job.id, e.target.value)} maxLength={6000}/></label>
    <small>Saved on your device. These notes aren’t sent to the specialists.</small>
    <button className="primary self" disabled={job.notes === notes} onClick={async () => { if (await run({ type: "notes", id: job.id, notes }, "Notes saved")) notesEdits.clear(job.id, notes); }}>Save notes</button>
  </section>;
}

function StagePicker({ job, apply }: { job: Opportunity; apply: (stage: Stage) => void }) {
  const [stage, select] = useState(job.stage);
  const { data } = useKite();
  return <>
    <select aria-label="Application stage" className="compact" disabled={!!data.busy} value={stage}
      onChange={event => { const next = stageSchema.options.find(id => id === event.target.value); if (next) select(next); }}>
      {Object.entries(stageLabel).map(([id, label]) => id === "new" && job.source.id === "application-record" ? null :
        <option key={id} value={id}>{label}</option>)}
    </select>
    {stage !== job.stage && <button className="button" disabled={!!data.busy} onClick={() => apply(stage)}>Update stage</button>}
  </>;
}

export function Detail({ job, back, initialTab }: { job: Opportunity; back: () => void; initialTab?: "Application" | "Contact" }) {
  const { data, run } = useKite();
  const [selected, setTab] = useState<string>(initialTab ?? "Overview");
  const pending = job.stage === "new";
  const request = requests.useHeld(job.id);
  const [email, setEmail] = useState(Boolean(job.draft && !job.materials && !job.hold && !request));
  const hasWork = job.draft || job.materials || job.hold;
  const manual = job.source.id === "manual-opening";
  const plan = planFor(job);
  const canApply = (hasWork || pending) && plan.limit !== "personal";
  const [undo, setUndo] = useState<{ from: Stage; at: number; to: Stage }>();
  async function changeStage(stage: Stage) {
    if (await run({ type: "stage", id: job.id, stage }, "Stage updated")) setUndo({ from: job.stage, at: job.stageAt, to: stage });
  }
  const tabs = canApply ? ["Overview", "Contact", "Application", "Notes"] : ["Overview", "Contact", "Notes"];
  const tab = tabs.includes(selected) ? selected : "Overview";
  const disabled = Boolean(data.busy);
  const expired = stale(job, Date.now());
  async function select(next: string) {
    if (next === "Application" && pending && !hasWork && !manual && canPrepare(job, Date.now())) {
      if (!await run({ type: "saveBrief", id: job.id, request: defaultRequest })) return;
      if (job.source.checkable && !job.verifiedAt && !await run({ type: "recheck", id: job.id })) return;
    }
    setTab(next);
  }
  async function openDocuments() {
    if (job.automaticDraft && !job.hold && !job.materials && canPrepare(job, Date.now()) &&
      !await run({ type: "saveBrief", id: job.id, request: defaultRequest })) return;
    setEmail(false);
  }
  return <div {...useFocusAfter<HTMLDivElement>(headingOf, true)}>
    <div className="inline wrap detail-bar"><button className="link" onClick={back}><ArrowLeft size={15}/>Back</button><div className="spacer"/>
      <Save job={job}/>
      <StagePicker key={job.stage} job={job} apply={changeStage}/>
      {undo?.to === job.stage && <button className="link" disabled={disabled} title={"Restore " + stageLabel[undo.from]}
        onClick={async () => { if (await run({ type: "stage", id: job.id, stage: undo.from, at: undo.at }, "Stage restored")) setUndo(undefined); }}>Undo</button>}
      <button className="button" disabled={pending && expired} title={data.demo ? "Sample job" : new URL(pending ? job.applyUrl ?? job.url : job.url).hostname} onClick={() => void run({ type: "open", id: job.id, target: pending ? "apply" : "listing" })}>Open listing<ArrowUpRight size={15}/></button>
    </div>
    <div className={tab === "Application" ? "detail-head preparing" : "detail-head"}>
      <Avatar company={job.company}/>
      <div className="grow"><strong>{job.company}</strong><h1>{job.title}</h1>
        <div className="inline wrap subfacts"><span><MapPin size={14}/>{job.location}</span><span>{pay(job)}</span>{pending ? <FitLabel job={job}/> : <span className="state">{stageLabel[job.stage]}</span>}</div>
      </div>
      {plan.project && pending ? tab === "Overview" && <button className="primary" onClick={() => setTab("Contact")}>
        {canPitch(job) ? job.introduction ? "View pitch" : "Plan a pitch" : "See contact instructions"}</button> :
        tab !== "Application" && canApply && <button className="primary" disabled={disabled || (!hasWork && !canPrepare(job, Date.now()))} onClick={() => void select("Application")}>{hasWork ? "View application" : "Prepare application"}</button>}
    </div>
    {((pending && (expired || !job.matches.length && !manual)) || job.stage === "closed") && <p className="warning">{job.withdrawn ? "The source closed this opening." : expired ? "This listing is stale or expired." : job.stage === "closed" ? "This opening is dismissed." : "This opening no longer matches your filters."} Your notes and drafts are kept for reference.</p>}
    {manual && pending && <p className="muted">You added this listing. Check that it’s still open and that you’re eligible before applying.</p>}
    {job.notes && tab !== "Notes" && <button className="job-note" onClick={() => setTab("Notes")}><FileText size={15}/>{job.notes.split("\n")[0]}</button>}
    <div className="tabs" role="group" aria-label="Opening details">{tabs.map(t => <button key={t} aria-pressed={tab === t} onClick={() => void select(t)}>{t}</button>)}</div>
    {tab === "Overview" && <Overview job={job} contact={() => setTab("Contact")}/>}
    <div hidden={tab !== "Contact"}><Contact job={job} changeStage={changeStage} prepare={() => void select("Application")}/></div>
    <div hidden={tab !== "Application"}>
    {email ? <div className="stack">
      {(pending || job.materials) && <button className="link self" onClick={() => void openDocuments()}><ArrowLeft size={15}/>CV, letter and form answers</button>}
      <DraftPanel job={job}/>
    </div> : <ApplicationDocuments job={job} key={job.materials?.version ?? "first"} contact={() => setTab("Contact")} email={manual ? undefined : () => setEmail(true)}/>}
    </div>
    {tab === "Notes" && <Notes job={job}/>}
  </div>;
}
