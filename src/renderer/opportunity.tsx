import { canPrepare, stale } from "../core/freshness.ts";
import { Contact } from "./contact.tsx";
import { approach } from "../core/approach.ts";
import { useState } from "react";
import { ArrowLeft, ArrowUpRight, Check, CircleCheck, Clipboard, FileText, Mail, MapPin, MessageCircle, ScanSearch, ShieldCheck, TriangleAlert } from "lucide-react";
import type { Opportunity, Stage } from "../core/model.ts";
import { Avatar, FitLabel, Save, Section, date, pay, stageLabel, useKite } from "./ui.tsx";
import { ApplicationDocuments, defaultRequest, type Brief } from "./documents.tsx";

function Overview({ job, contact }: { job: Opportunity; contact: () => void }) {
  const plan = approach(job);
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
        <button className="link" onClick={contact}>{plan.directAllowed && plan.limit !== "personal" ? plan.project ? "Plan a pitch" : "Contact and introduction" : "See contact instructions"}</button>
      </Section>}
      {(["scout", "researcher"] as const).map(role => {
        const insight = job.insights?.[role];
        return insight && <Section key={role} title={role === "scout" ? "Qualification" : "Research brief"}>
          <p>{insight.summary}</p><blockquote>{insight.quote}</blockquote>
          <ul className="bullets">{insight.questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </Section>;
      })}
      <Section title={job.source.id === "application-record" ? "Application record" : "Original listing"} action={<button className="link" disabled={data.demo} onClick={() => void run({ type: "open", id: job.id, target: "listing" })}>{job.source.name}<ArrowUpRight size={14}/></button>}>
        <p className="listing">{job.description}</p>
      </Section>
    </div>
    <aside className="aside">
      <div className="panel stack">
        <h3>About this opening</h3>
        <dl className="facts">
          <dt>Source</dt><dd><button className="link" disabled={data.demo} onClick={() => void run({ type: "open", id: job.id, target: "source" })}>{job.source.name}<ArrowUpRight size={13}/></button></dd>
          <dt>Type</dt><dd>{job.kind === "unknown" ? "Unspecified" : job.kind}</dd>
          <dt>Workplace</dt><dd>{job.workMode}</dd>
          <dt>Found</dt><dd>{date(job.firstSeen)}</dd>
          {(job.publishedAt || job.updatedAt) && <><dt>{job.publishedAt ? "Posted" : "Updated"}</dt><dd>{new Date(job.publishedAt ?? job.updatedAt!).toLocaleDateString()}</dd></>}
          {job.expiresAt && <><dt>Expires</dt><dd>{new Date(job.expiresAt).toLocaleDateString()}</dd></>}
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

function DraftPanel({ job }: { job: Opportunity }) {
  const { data, run, toast, go } = useKite();
  const [to, setTo] = useState("");
  const { settings, mail, applicationResume } = data;
  const { id, draft, review } = job;
  const [body, setBody] = useState(draft?.body ?? "");
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const disabled = Boolean(data.busy);
  const active = canPrepare(job, Date.now());
  const canWrite = active && settings.agents.writer.autonomy !== "off";
  if (!draft) return <div className="draft-intro panel">
    <FileText size={28}/><h2>Write a note for {job.company}</h2>
    <p>Kite will pair one specific requirement with one of your confirmed examples. The draft stays here until you decide what to do with it.</p>
    {settings.profile.evidence.length ?
      <button className="primary" disabled={!canWrite || disabled} onClick={() => void run({ type: "write", id })}>Prepare draft</button>
      : <button className="primary" onClick={() => go("Profile")}>Add an example</button>}
  </div>;
  const dirty = body !== draft.body || subject !== draft.subject;
  const verdict = active && !dirty && review;
  const pass = verdict && verdict.verdict === "pass";
  async function save() {
    if (!draft) return false;
    return run({ type: "edit", id, draft: { ...draft, subject, body } }, "Draft saved. Run review on the new text.");
  }
  return <div className="two-pane draft-view">
    <div className="stack">
      <div className="section-title"><h2>Application note</h2><span className="spacer"/><span className="muted">{body.trim().split(/\s+/).filter(Boolean).length} words</span></div>
      <label>Subject<input value={subject} readOnly={job.stage !== "new"} maxLength={180} onChange={e => setSubject(e.target.value)}/></label>
      <label>Your message<textarea rows={10} value={body} readOnly={job.stage !== "new"} maxLength={5000} onChange={e => setBody(e.target.value)}/></label>
      <div className="inline wrap">
        {dirty && job.stage === "new" && <button className="primary" disabled={disabled || !body.trim() || !subject.trim()} onClick={() => void save()}>Save changes</button>}
        {!dirty && <button className="primary" disabled={!active || disabled || settings.agents.reviewer.autonomy === "off"} onClick={() => void run({ type: "review", id })}><ShieldCheck size={16}/>Run review</button>}
        <button className="button" onClick={async () => {
          try { await navigator.clipboard.writeText(body); toast("Message copied"); }
          catch { toast("Could not copy. Select the text manually.", true); }
        }}><Clipboard size={15}/>Copy text</button>
        <button className="link" disabled={!canWrite || disabled || dirty} onClick={() => {
          const revise = !!verdict && verdict.verdict === "revise";
          if (confirm(revise ? "Share this draft and the review findings with your Writer and replace this version?" : "Replace this draft with a new one?")) {
            void run({ type: "write", id, revise });
          }
        }}>{verdict && verdict.verdict === "revise" ? "Revise with feedback" : "Rewrite"}</button>
      </div>
      {applicationResume && active && <div className="panel stack">
        <h3><FileText size={16}/>Employer forms</h3>
        <small>One ZIP with separate PDFs and a combined copy, résumé first. Review the files before uploading.</small>
        <button className="button" disabled={disabled || !pass} onClick={() => {
          if (pass) void run({ type: "applicationFiles", id, resumeId: applicationResume.id, fingerprint: verdict.fingerprint });
        }}>Download application PDFs</button>
      </div>}
      {approach(job).directAllowed ? <div className="panel stack">
        <h3><Mail size={16}/>{mail.mode === "emulator" ? "Try a Gmail draft" : "Save to Gmail"}</h3>
        {applicationResume
          ? <small>{applicationResume.name} and a PDF cover letter using the reviewed note</small>
          : <button className="link" onClick={() => go("Connections")}>Choose an application résumé in Connections</button>}
        <small>{!pass ? "Pass review on this version to create a Gmail draft." : mail.mode === "emulator" ? "Runs locally with a simulated Gmail response. Nothing is sent." : "Saves an unsent draft in your connected mailbox. You send it yourself."}</small>
        <form className="inline wrap" onSubmit={e => {
          e.preventDefault();
          if (!pass) return;
          if (mail.mode === "live" && (!applicationResume || !confirm(`Create an unsent Gmail draft to ${to} with ${applicationResume.name} and your cover letter through Composio?`))) return;
          void run({ type: "mailDraft", to, id, fingerprint: verdict.fingerprint, resumeId: applicationResume?.id }, mail.mode === "live" ? "Gmail draft created" : "Draft simulated. Nothing sent.");
        }}>
          <input type="email" className="grow" placeholder="Recipient email" aria-label="Recipient email" value={to} required disabled={!pass || disabled} onChange={e => setTo(e.target.value)}/>
          <button className="button" disabled={!pass || disabled || !to || mail.mode === "unavailable" || (mail.mode === "live" && !applicationResume)}>{mail.mode === "emulator" ? "Simulate draft" : "Create Gmail draft"}</button>
        </form>
      </div> : <p className="warning">This listing restricts direct contact. Use the employer’s application route.</p>}
    </div>
    <aside className="aside">
      {job.matches[0]?.concerns.map(c => <p className="warning" key={c}><TriangleAlert size={15}/>{c}</p>)}
      <div className={`panel stack verdict ${pass ? "passed" : ""}`}>
        <h3><ShieldCheck size={18}/>{pass ? "Review passed" : verdict ? verdict.verdict === "revise" ? "Needs edits" : "Needs evidence" : "Review required"}</h3>
        <p>{verdict ? verdict.summary : dirty ? "Saving changes clears the previous review." : "Run the Reviewer to check the current text."}</p>
        {verdict && verdict.findings.map((f, i) => <div className="finding" key={i}><strong>{f.issue}</strong><p>{f.evidence}</p>{f.fix !== f.issue && <p>{f.fix}</p>}</div>)}
        {verdict && <small>{verdict.reviewer} · {verdict.fingerprint.slice(0, 10)}</small>}
      </div>
      <div className="panel stack"><h3>From the job post</h3><blockquote>{draft.quote}</blockquote>
        <h3>From your profile</h3><p>{draft.proof}</p>
      </div>
    </aside>
  </div>;
}

function Notes({ job }: { job: Opportunity }) {
  const { run } = useKite();
  const [notes, setNotes] = useState(job.notes);
  return <section className="stack narrow">
    <label>Private notes<textarea value={notes} rows={9} placeholder="Add a recruiter’s reply, next step or interview date…" onChange={e => setNotes(e.target.value)} maxLength={6000}/></label>
    <small>Saved on your device. These notes aren’t sent to the specialists.</small>
    <button className="primary self" disabled={job.notes === notes} onClick={() => void run({ type: "notes", id: job.id, notes }, "Notes saved")}>Save notes</button>
  </section>;
}

export function Detail({ job, back, initialTab, brief }: { job: Opportunity; back: () => void; initialTab?: "Application" | "Contact"; brief?: Brief }) {
  const { data, run } = useKite();
  const [selected, setTab] = useState<string>(initialTab ?? "Overview");
  const pending = job.stage === "new";
  const [email, setEmail] = useState(Boolean(job.draft && !job.materials && !job.hold && !brief));
  const [handoff, setHandoff] = useState(brief);
  const hasWork = job.draft || job.materials || job.hold;
  const manual = job.source.id === "manual-opening";
  const canApply = (hasWork || pending) && approach(job).limit !== "personal";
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
  return <>
    <div className="inline detail-bar"><button className="link" onClick={back}><ArrowLeft size={15}/>Back</button><div className="spacer"/>
      <Save job={job}/>
      <select aria-label="Application stage" className="compact" disabled={disabled} value={job.stage} onChange={e => void run({ type: "stage", id: job.id, stage: e.target.value as Stage }, "Stage updated")}>
        {Object.entries(stageLabel).map(([id, value]) => id === "new" && job.source.id === "application-record" ? null : <option key={id} value={id}>{value}</option>)}
      </select>
      <button className="button" disabled={data.demo || (pending && expired)} title={data.demo ? "Sample job" : new URL(pending ? job.applyUrl ?? job.url : job.url).hostname} onClick={() => void run({ type: "open", id: job.id, target: pending ? "apply" : "listing" })}>Open listing<ArrowUpRight size={15}/></button>
    </div>
    <div className={tab === "Application" ? "detail-head preparing" : "detail-head"}>
      <Avatar company={job.company}/>
      <div className="grow"><strong>{job.company}</strong><h1>{job.title}</h1>
        <div className="inline wrap subfacts"><span><MapPin size={14}/>{job.location}</span><span>{pay(job)}</span>{pending ? <FitLabel job={job}/> : <span className="state">{stageLabel[job.stage]}</span>}</div>
      </div>
      {tab !== "Application" && canApply && <button className="primary" disabled={disabled || (!hasWork && !canPrepare(job, Date.now()))} onClick={() => void select("Application")}>{hasWork ? "View application" : "Prepare application"}</button>}
    </div>
    {((pending && (expired || !job.matches.length && !manual)) || job.stage === "closed") && <p className="warning">{job.withdrawn ? "The source closed this opening." : expired ? "This listing is stale or expired." : job.stage === "closed" ? "This opening is dismissed." : "This opening no longer matches your filters."} Your notes and drafts are kept for reference.</p>}
    {(pending || job.stage === "closed") && data.mailHolds.includes(job.id) && <div className="warning">
      <div className="grow">Kite couldn’t confirm this email. Check Sent in Gmail. Automatic applications for matching openings are paused.</div>
      <button className="link" disabled={disabled} onClick={() => void run({ type: "mailNotSent", id: job.id }, "Hold released")}>I checked, it wasn’t sent</button>
    </div>}
    {manual && pending && <p className="muted">You added this listing. Check that it’s still open and that you’re eligible before applying.</p>}
    {job.notes && tab !== "Notes" && <button className="job-note" onClick={() => setTab("Notes")}><FileText size={15}/>{job.notes.split("\n")[0]}</button>}
    <div className="tabs">{tabs.map(t => <button key={t} aria-pressed={tab === t} onClick={() => void select(t)}>{t}</button>)}</div>
    {tab === "Overview" && <Overview job={job} contact={() => setTab("Contact")}/>}
    <div hidden={tab !== "Contact"}><Contact job={job} prepare={() => void select("Application")}/></div>
    <div hidden={tab !== "Application"}>
    {email ? <div className="stack">
      {(pending || job.materials) && <button className="link self" onClick={() => void openDocuments()}><ArrowLeft size={15}/>CV, letter and form answers</button>}
      <DraftPanel key={JSON.stringify(job.draft)} job={job}/>
    </div> : <ApplicationDocuments job={job} key={job.materials?.version ?? "first"} brief={handoff}
      clearBrief={() => setHandoff(undefined)} contact={() => setTab("Contact")} email={manual ? undefined : () => setEmail(true)}/>}
    </div>
    {tab === "Notes" && <Notes job={job}/>}
  </>;
}
