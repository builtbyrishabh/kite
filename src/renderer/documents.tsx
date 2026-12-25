import { headingOf, useFocusAfter } from "./focus.ts";
import { copy } from "./clipboard.ts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Clipboard, Download, FileText, FileUser, Mail, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { directContact, planFor } from "./openings.tsx";
import { unsaved, useSaving } from "./unsaved.ts";
import { canPrepare } from "../core/freshness.ts";
import { formQuestionIssue, type MaterialRequest } from "../core/brief.ts";
import type { Materials } from "../core/materials.ts";
import type { Opportunity } from "../core/model.ts";
import { AgentBrief } from "./agent-brief.tsx";
import { useKite } from "./ui.tsx";
import { latest, refresh } from "./workspace.ts";
import { defaultRequest, interruptedBrief, requests } from "./requests.ts";

type Props = { job: Opportunity; contact: () => void; email?: () => void };
const copies = unsaved<Materials["copy"]>();
const blankQuestion = { text: "", limit: 500 };

function EmailOption({ job, email }: Pick<Props, "job" | "email">) {
  const { data, run } = useKite();
  if (!email || (!job.draft && !canPrepare(job, Date.now()))) return null;
  if (job.draft) return <button className="button self" onClick={email}><Mail size={16}/>View email note</button>;
  if (!directContact(job)) return <p className="muted">This listing restricts direct contact. Use the employer’s application route.</p>;
  if (data.settings.agents.writer.autonomy === "off" || !data.settings.profile.evidence.length) return null;
  return <div className="stack">
    <h3><Mail size={16}/>Just need an email?</h3>
    <p>Write a short note with one work example. You can save it to Gmail separately.</p>
    <button className="button self" disabled={!!data.busy} onClick={async () => {
      if (await run({ type: "write", id: job.id })) email();
    }}>Prepare draft</button>
  </div>;
}

function EmployerForm({ form, request, change }: {
  form: NonNullable<Opportunity["form"]>; request: MaterialRequest; change: (request: MaterialRequest) => void;
}) {
  const entered = request.questions.filter(q => q.text.trim());
  const refresh = entered.some(q => (q.fromForm || form.questions.some(item => item.text === q.text.trim())) &&
    formQuestionIssue(form, q));
  const retained = entered.flatMap(q => {
    const current = form.questions.find(item => item.text === q.text.trim());
    if (!current) return q.fromForm ? [] : [q];
    return [{ ...q, limit: Math.min(q.limit, current.limit ?? q.limit) }];
  });
  const known = new Set(retained.map(q => q.text.trim()));
  const available = form.questions.filter(q => !known.has(q.text)).slice(0, 6 - retained.length);
  const requirements = [form.cv && "CV " + form.cv, form.letter && "Cover letter " + form.letter].filter(Boolean);
  const manual = form.manual === 1 ? "1 other field" : form.manual + " other fields";
  if (!requirements.length && !form.questions.length && !form.manual && !refresh) return null;
  return <section className="panel stack employer-form">
    <h3>Employer form</h3>
    {!!requirements.length && <p>{requirements.join(" · ")}</p>}
    {!!form.questions.length && <ul>{form.questions.map(({ text, required }, i) =>
      <li key={i}>{text} <small>{required ? "Required" : "Optional"}</small></li>)}</ul>}
    {refresh && <p className="warning">Your questions differ from the current form. Updating replaces outdated employer questions and applies shorter limits. Your own questions stay in the brief.</p>}
    {(refresh || !!available.length) && <>
      <button type="button" className="button self" onClick={() => change({ ...request,
        questions: [...retained, ...available.map(q => ({ text: q.text, limit: q.limit ?? 500, fromForm: true as const }))],
      })}><Plus size={15}/>{refresh ? "Update employer questions" : "Add employer questions"}</button>
      {available.some(q => !q.limit) && <small>When the form gives no character limit, Kite starts at 500. You can change it below.</small>}
    </>}
    {form.questions.length > 6 && <small>You can prepare up to six answers at a time.</small>}
    <small>{form.manual ? "Complete " + manual + " on the employer’s site. " : ""}Check the live form before submitting.</small>
  </section>;
}

function RequestForm({ job, email, back }: Props & { back?: () => void }) {
  const { data, run, go } = useKite();
  const { agents, profile } = data.settings;
  const { saving, save } = useSaving(job.id);
  const request = requests.useHeld(job.id) ?? job.hold?.request ?? job.materials?.request ?? defaultRequest;
  const setRequest = (next: MaterialRequest) => requests.hold(job.id, next);
  const [addingFact, setAddingFact] = useState(Boolean(request.fact));
  const [wantIntro, setWantIntro] = useState(!!job.hold?.includeIntro);
  const plan = planFor(job);
  const canAddIntro = !job.introduction && directContact(job) && profile.evidence.length > 0;
  const includeIntro = canAddIntro && wantIntro;
  const [keepOthers, setKeepOthers] = useState(job.hold?.keep ?? true);
  const [confirming, setConfirming] = useState(false);
  const firstQuestion = useRef<HTMLTextAreaElement>(null);
  const { letter, cv, questions } = request;
  const writing = letter || questions.length > 0;
  const prior = job.materials;
  const omitted = [!letter && prior?.letter && "cover letter", !cv && prior?.cv && "CV",
    !questions.length && prior?.answers && "form answers"].filter(Boolean).join(" and ");
  const keepAllowed = !prior?.outdated && (!prior?.request.fact || request.fact?.trim() === prior.request.fact);
  const keep = !!omitted && keepAllowed && keepOthers;
  const needsExample = !profile.evidence.length && (writing || !profile.cv?.experience.length);
  const needsProof = needsExample && !request.fact?.trim();
  const paused = !data.busy && job.hold?.question && job.hold;
  const previous = paused && !paused.retry && paused.request;
  const held = previous && letter === previous.letter && cv === previous.cv && request.brief.trim() === previous.brief &&
    (request.fact?.trim() || undefined) === previous.fact && questions.length === previous.questions.length &&
    questions.every((q, i) => q.text.trim() === previous.questions[i]!.text && q.limit === previous.questions[i]!.limit);
  const canWrite = !(writing || includeIntro) || agents.writer.autonomy !== "off";
  const canMakeCv = !cv || agents.cv.autonomy !== "off";
  const automatic = agents.reviewer.autonomy === "automatic";
  const count = Number(writing) + Number(cv) + Number(automatic) + (includeIntro ? 1 + Number(automatic) : 0);
  const formIssues = questions.map(q => formQuestionIssue(job.form, q));
  const invalid = (!writing && !cv) || formIssues.some(Boolean) || questions.some(q => !q.text.trim() || !Number.isInteger(q.limit) || q.limit < 1 || q.limit > 5000);
  const fields = { id: job.id, version: prior?.version, keep, includeIntro, request: { ...request, fact: request.fact?.trim() || undefined } };
  async function saveBrief(open?: () => void) {
    if (await run({ type: "saveBrief", ...fields }, "Brief saved in Jobs → Drafts")) { requests.clear(job.id, request); open?.(); }
  }
  function changeQuestion(index: number, change: Partial<typeof blankQuestion>) {
    setRequest({ ...request, questions: questions.map((q, i) => index === i ? { ...q, ...change } : q) });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (data.busy || invalid || held || needsProof || !canWrite || !canMakeCv) return;
    if (prior && !confirming) { setConfirming(true); return; }
    setConfirming(false);
    // Materials can arrive before review finishes. Let that snapshot open the documents.
    requests.hold(job.id, undefined);
    if (!await save(() => run({ type: "prepareMaterials", ...fields }))) {
      const current = await refresh() ?? latest();
      const version = current.jobs.find(row => row.id === job.id)?.materials?.version;
      const brief = interruptedBrief(request, prior?.version, version);
      if (brief) requests.restore(job.id, brief);
    }
  }
  return <div className="two-pane">
    <form className="stack brief-form" inert={saving} aria-busy={saving} onChange={() => setConfirming(false)} onSubmit={event => void submit(event)}>
      <div className="inline wrap"><h2>What should Kite prepare?</h2><div className="spacer"/>
        {!!questions.length && <button type="button" className="link" onClick={() => firstQuestion.current?.focus()}>
          {questions.length} form {questions.length === 1 ? "question" : "questions"} ↓</button>}
      </div>
      <div className="two-fields">
        <label className="check choice"><input type="checkbox" checked={letter} onChange={e => setRequest({ ...request, letter: e.target.checked })}/>
          <FileText size={18}/>Cover letter</label>
        <label className="check choice"><input type="checkbox" checked={cv} onChange={e => setRequest({ ...request, cv: e.target.checked })}/>
          <FileUser size={18}/>Tailored CV</label>
      </div>
      {canAddIntro && <label className="check">
        <input type="checkbox" checked={includeIntro} onChange={e => setWantIntro(e.target.checked)}/>
        Also draft {plan.project ? "a client pitch" : "an introduction"}
      </label>}
      {omitted && (keepAllowed ? <label className="check">
        <input type="checkbox" checked={keepOthers} onChange={e => setKeepOthers(e.target.checked)}/>
        Keep my current {omitted} unchanged
      </label> : <p className="warning">Your facts or the listing changed. Include your {omitted} above to prepare it again.</p>)}
      {paused && <div className="warning" role="status">
        <div><strong>Writing paused</strong><p>{paused.question}</p>
          {job.materials && <p>Your previous documents are unchanged.</p>}
        </div>
      </div>}
      {(addingFact || needsExample || request.fact || paused && !paused.retry && !formIssues.some(Boolean)) && <label>Confirmed fact for this opening
        <textarea rows={2} value={request.fact ?? ""} maxLength={1200}
          onChange={e => setRequest({ ...request, fact: e.target.value || undefined })}
          placeholder="What did you do, and what happened?"/>
        <small>Only share facts the writers and reviewer can use for this opening. This stays out of your reusable profile.</small>
      </label>}
      {job.form && <EmployerForm form={job.form} request={request} change={next => { setRequest(next); setConfirming(false); }}/>}
      <label>Instructions for this job
        <textarea data-brief-focus rows={3} value={request.brief} maxLength={2000} onChange={e => setRequest({ ...request, brief: e.target.value })}
          placeholder="Lead with what an operator can do after a failed run. Keep the letter under 150 words."/>
        <small>Use this for tone, focus and length. Only confirmed facts can support claims.</small>
      </label>
      {questions.map((q, i) => <fieldset className="stack" key={i}>
        <legend>Form question {i + 1}</legend>
        <textarea ref={!i ? firstQuestion : undefined} rows={2} aria-label={"Question " + (i + 1)} value={q.text} readOnly={q.fromForm} placeholder="Paste the employer’s exact question" required maxLength={1000}
          onChange={e => changeQuestion(i, { text: e.target.value })}/>
        {formIssues[i] && <small role="alert" className="danger-text">{formIssues[i]}</small>}
        <div className="inline wrap"><label>Character limit
          <input type="number" min={1} max={5000} required value={q.limit || ""} onChange={e => changeQuestion(i, { limit: Number(e.target.value) })}/>
        </label><div className="spacer"/>
          <button className="button" type="button" onClick={() => setRequest({ ...request, questions: questions.filter((_, n) => n !== i) })}><Trash2 size={15}/>Remove question</button>
        </div>
      </fieldset>)}
      <div className="inline wrap">
        {questions.length < 6 && <button type="button" className="button" onClick={() => setRequest({ ...request, questions: [...questions, blankQuestion] })}>
          <Plus size={15}/>Add a form question</button>}
        {!addingFact && !needsExample && !request.fact && (!paused || paused.retry) && <button type="button" className="button" onClick={() => setAddingFact(true)}>
          <Plus size={15}/>Add a fact for this job</button>}
      </div>
      {/* The question gets the focus, not its button: the same key pressed twice must not replace the documents. */}
      <div className="brief-actions" {...useFocusAfter<HTMLDivElement>(root => headingOf(root) ?? root.querySelector<HTMLElement>("button.primary"))}>
      {confirming ? <div className="stack">
        <div><h3>Replace the selected parts?</h3> Writers can use their previous text. The new version needs a fresh review.</div>
        {omitted && <strong>This will {keep ? "keep" : "remove"} your current {omitted}.</strong>}
        <div className="inline"><button className="primary" disabled={!!data.busy}>Confirm rewrite</button>
          <button className="button" type="button" onClick={() => setConfirming(false)}>Cancel</button></div>
      </div> : !cv && !writing ? <p className="muted">Choose a document or add a form question.</p>
        : !canWrite || !canMakeCv ? <button type="button" className="button self" disabled={invalid || !!data.busy} onClick={() => void saveBrief(() => go("Team", canWrite ? "cv" : "writer"))}>Enable {!canWrite ? "Writer" : "CV writer"} in Team</button>
        : <div className="inline wrap">
          <button className="primary" disabled={!!data.busy || !!held || needsProof || invalid}>
            {job.materials ? "Rewrite documents" : cv && writing ? "Prepare documents" : cv ? "Prepare CV" :
              letter && questions.length ? "Prepare letter and answers" : letter ? "Prepare cover letter" : "Prepare answers"}
          </button>
          <button className="button" type="button" disabled={!!data.busy || !!held || invalid} onClick={() => void saveBrief()}>Save brief</button>
          <small>{formIssues.some(Boolean) ? "Check the employer questions above." : needsProof ? "Add a confirmed fact above to start." : held ? "Add a fact or change the request to continue." :
            (data.demo ? "Simulated locally" : "Up to " + count + " provider request" + (count === 1 ? "" : "s")) + " · Nothing sent to employers"}</small>
        </div>}
      </div>
      {back && <button type="button" className="button self" onClick={back}>Back to current documents</button>}
    </form>
    <aside className="aside">
      {!!prior?.review?.findings.length && <div className="panel stack">
        <h3>Reviewer feedback</h3>
        {prior.review.findings.map(({ issue, fix }, index) => <div key={index} className="stack">
          <p>{issue}</p>{fix !== issue && <p>{fix}</p>}
          <button type="button" className="link self" disabled={request.brief.includes(fix) || request.brief.length + fix.length + 1 > 2000}
            onClick={() => setRequest({ ...request, brief: [request.brief, fix].filter(Boolean).join("\n") })}>Add fix to instructions</button>
        </div>)}
      </div>}
      <div className="panel stack">
        <h3>Who works on this</h3>
        {data.outreach.email && <p>Kite won’t queue an application while you work on this brief.</p>}
        {writing && <p><strong>Writer</strong> uses confirmed examples for {letter && questions.length ? "the letter and form answers" : letter ? "the letter" : "each form answer"}.</p>}
        {includeIntro && <p>The short message uses a confirmed profile example. Review it separately in Contact.</p>}
        {cv && <p><strong>CV writer</strong> picks skills and achievements for this opening. Your contact line stays on this device.</p>}
        <p><strong>Reviewer</strong> {automatic ? "checks the drafts independently before download." : agents.reviewer.autonomy === "off" ? "is off. Turn it on before downloading." : "will wait for you to request a review."}</p>
        {cv && (!profile.cv?.experience.length || !profile.cv.contact) && <div className="warning">
          <div>Your CV will omit {!profile.cv?.experience.length && !profile.cv?.contact ? "work history and contact details" : !profile.cv?.experience.length ? "work history" : "contact details"}.
            <br/><button className="link" disabled={!!data.busy || invalid} onClick={() => void saveBrief(() => go("You", "business"))}>Save brief and open Business</button></div>
        </div>}
        <small>{data.demo ? "Sample responses illustrate the workflow." : "Your selected providers receive the listing, instructions and permitted facts. Keep private details out of this brief."}</small>
        <AgentBrief job={job} request={fields.request} disabled={invalid || !!data.busy}/>
      </div>
      <EmailOption job={job} email={email}/>
    </aside>
  </div>;
}

function CopyButton({ text }: { text: string }) {
  const { toast } = useKite();
  return <button className="button self" onClick={async () => {
    try { await copy(text); toast("Copied"); }
    catch { toast("Couldn’t copy. Select the text manually.", true); }
  }}><Clipboard size={15}/>Copy text</button>;
}

function Prepared({ job, materials: m, revise, email, contact }: Pick<Props, "job" | "email" | "contact"> & { materials: Materials; revise: () => void }) {
  const { data, run, go } = useKite();
  const { profile, agents } = data.settings;
  const active = canPrepare(job, Date.now());
  const edit = copies.useHeld(m.version);
  const copy = active && edit ? edit : m.copy;
  const setCopy = (next: Materials["copy"]) => copies.hold(m.version, next);
  const verdict = useRef<HTMLDivElement>(null);
  const [letterFirst, setLetterFirst] = useState(false);
  const [tab, setTab] = useState(m.copy.letter ? "Cover letter" : m.cv ? "CV" : "Form answers");
  const dirty = JSON.stringify(copy) !== JSON.stringify(m.copy);
  const review = !dirty ? m.review : undefined;
  const pass = review?.verdict === "pass";
  const { saving, save } = useSaving(m.version);
  const blocked = !!data.busy || saving;
  const valid = (!m.request.letter || copy.letter.trim()) && (!m.cv || copy.summary.trim()) && copy.answers.every(a => a.trim());
  const tabs = [m.request.letter && "Cover letter", m.cv && "CV", copy.answers.length > 0 && "Form answers"];
  function download(part: "letter" | "cv" | "both") {
    if (review && pass) void run({ type: "downloadMaterials", id: job.id, version: m.version, fingerprint: review.fingerprint, part, letterFirst });
  }
  return <div className="two-pane">
    <div className="stack">
      {job.hold && <p className="warning">These are the previous documents. Choose Change brief to resume the new request.</p>}
      {m.outdated && <p className="warning">Your facts or the listing changed. Choose Change brief to prepare fresh documents.</p>}
      <div className="inline wrap" role="group" aria-label="Documents">
        {tabs.map(t => t && <button className="button" aria-pressed={tab === t} key={t} onClick={() => setTab(t)}>{t}</button>)}
        <div className="spacer"/>
        {!dirty && <button className={"review-link state" + (pass ? " good" : "")} onClick={() =>
          verdict.current?.scrollIntoView({ block: "start" })}><ShieldCheck size={15}/>
          {pass && active && (m.cv || m.letter) ? "Review & download" : "View review"}</button>}
        {active && <button className="link" data-brief-focus disabled={blocked || dirty} onClick={revise}>Change brief</button>}
      </div>
      {tab === "Cover letter" && <>
        <label>Letter body<textarea rows={12} value={copy.letter} maxLength={6000} readOnly={!active || blocked}
          onChange={e => setCopy({ ...copy, letter: e.target.value })}/></label>
        <div className="inline wrap"><CopyButton text={copy.letter}/><small>{copy.letter.trim().split(/\s+/).filter(Boolean).length} words · The PDF adds your name and sign-off.</small></div>
      </>}
      {tab === "CV" && m.cv && <div className="stack">
        <div><h2>{profile.name}</h2><p>{m.cv.headline}</p><small>{profile.cv?.contact || "No contact line under Business"}</small></div>
        <label>CV summary<textarea rows={3} value={copy.summary} maxLength={700} readOnly={!active || blocked}
          onChange={e => setCopy({ ...copy, summary: e.target.value })}/></label>
        <div><h3>Skills</h3><p>{m.cv.skills.join(" · ")}</p></div>
        {m.cv.experience.map((role, i) => <div key={i}><h3>{role.heading}</h3>
          <ul className="bullets">{role.bullets.map((b, j) => <li key={j}>{b}</li>)}</ul></div>)}
        {!!m.cv.projects.length && <div><h3>Selected work</h3><ul className="bullets">{m.cv.projects.map((p, i) => <li key={i}>{p}</li>)}</ul></div>}
        {!!m.cv.education.length && <div><h3>Education</h3>{m.cv.education.map((e, i) => <p key={i}>{e}</p>)}</div>}
        <small>These details come from Business. Update them there, then prepare a new CV.</small>
      </div>}
      {tab === "Form answers" && m.request.questions.map((q, i) => {
        const answer = copy.answers[i]!;
        return <div className="stack" key={i}><label>{q.text}
          <textarea rows={4} value={answer} maxLength={5000} readOnly={!active || blocked}
            onChange={e => setCopy({ ...copy, answers: copy.answers.map((a, n) => n === i ? e.target.value : a) })}/>
        </label>
          <div className="inline"><CopyButton text={answer}/><small className={answer.length > q.limit ? "danger-text" : ""}>
            {answer.length} / {q.limit} characters</small></div>
        </div>;
      })}
      {dirty && active && <div className="inline wrap">
        <button className="primary" disabled={!valid || blocked} onClick={async () => {
          if (await save(() => run({ type: "editMaterials", id: job.id, version: m.version, copy }, "Edits saved. Review this version before downloading.")))
            copies.clear(m.version, copy);
        }}>Save edits</button>
        <button className="button" disabled={blocked} onClick={() => copies.hold(m.version, undefined)}>Discard edits</button>
      </div>}
      {m.request.brief && <details><summary>Writing instructions</summary><p className="listing">{m.request.brief}</p></details>}
    </div>
    <aside className="aside">
      <div ref={verdict} className={"panel stack verdict" + (pass ? " passed" : "")}>
        <h3><ShieldCheck size={18}/>{pass ? "Documents reviewed" : review?.verdict === "revise" ? "Needs edits" : review ? "Needs evidence" : "Review required"}</h3>
        <p>{review?.summary ?? (dirty ? "Save the edits and review them again to download." : "Check the text and supporting facts before downloading.")}</p>
        {review?.findings.map((f, i) => <div className="finding" key={i}><strong>{f.issue}</strong><p>{f.evidence}</p>{f.fix !== f.issue && <p>{f.fix}</p>}</div>)}
        {review && <small>{review.reviewer} · {data.demo ? "Simulated review" : "Text review only"}</small>}
        {active && !pass && !dirty && !m.outdated && (agents.reviewer.autonomy === "off" ?
          <button className="button" onClick={() => go("Team", "reviewer")}>Enable Reviewer</button> :
          <button className="primary" disabled={blocked} onClick={() => void run({ type: "reviewMaterials", id: job.id, version: m.version })}>Review documents</button>)}
        {active && pass && <>
          {m.cv && m.request.letter && <>
            <label>Combined PDF order<select value={letterFirst ? "letter" : "cv"} onChange={e => setLetterFirst(e.target.value === "letter")}>
              <option value="cv">CV first</option><option value="letter">Letter first</option>
            </select></label>
            <button className="primary" disabled={blocked} onClick={() => download("both")}><Download size={15}/>Download PDF bundle</button>
            <small>ZIP with both PDFs and a combined copy. Copy form answers separately.</small>
          </>}
          {m.cv && <button className="button" disabled={blocked} onClick={() => download("cv")}>Download CV</button>}
          {m.request.letter && <button className="button" disabled={blocked} onClick={() => download("letter")}>Download cover letter</button>}
          <small>Nothing has been submitted. Update the stage after the employer confirms.</small>
        </>}
      </div>
      <div className="stack">
        {(job.introduction || job.introPending) && <button className="button self" onClick={contact}>
          {job.introduction ? job.introduction.kind === "pitch" ? "View client pitch" : "View introduction" : "Finish message in Contact"}
        </button>}
        <h3>What the writers used</h3>
        {[...new Set([m.letter?.quote, m.answers?.quote, m.cv?.quote])].map(q => q && <blockquote key={q}>{q}</blockquote>)}
        {[...new Set([...(m.letter?.proofs ?? []), ...(m.answers?.proofs ?? [])])].map((p, i) => <p key={i}>{p}</p>)}
        <EmailOption job={job} email={email}/>
      </div>
    </aside>
  </div>;
}

export function ApplicationDocuments(props: Props) {
  const { job } = props;
  const held = requests.useHeld(job.id);
  const [editing, setEditing] = useState(!!job.hold || !!held);
  const existing = job.materials;
  const writing = !existing || editing && canPrepare(job, Date.now());
  const shown = useRef(writing);
  const focus = useFocusAfter<HTMLDivElement>(root => shown.current === writing ? null : root.querySelector<HTMLElement>("[data-brief-focus]"));
  useEffect(() => { shown.current = writing; });
  if (!existing && !canPrepare(job, Date.now())) return <p className="muted">An active opening is required to prepare documents.</p>;
  if (writing) {
    return <div {...focus}><RequestForm {...props}
      back={existing ? () => {
        if (held && !confirm("Discard your unsaved brief and return to the current documents?")) return;
        requests.hold(job.id, undefined);
        setEditing(false);
      } : undefined}/></div>;
  }
  return <div {...focus}><Prepared job={job} materials={existing} contact={props.contact} email={props.email} revise={() => setEditing(true)}/></div>;
}
