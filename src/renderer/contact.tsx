import { copy } from "./clipboard.ts";
import { useState } from "react";
import { ArrowRight, ArrowUpRight, Check, Clipboard, MessageSquare, ShieldCheck } from "lucide-react";
import { directContact, planFor } from "./openings.tsx";
import { MessageEditor, ReviewResult } from "./message.tsx";
import { unsaved, useSaving } from "./unsaved.ts";
import { canPrepare, followUpDue, stale } from "../core/freshness.ts";
import type { Introduction } from "../core/introduction.ts";
import type { Opportunity, Stage } from "../core/model.ts";
import { publicOpeningUrl } from "../core/opening-key.ts";
import { Section, Sheet, date, useKite } from "./ui.tsx";
import { WebResearch, type ContactSource } from "./web-research.tsx";

const routes = { form: "Application form", email: "Email invitation", post: "Original post", listing: "Original listing" };
const labels = { introduction: "Introduction", pitch: "Client pitch", "follow-up": "Follow-up" };

function ContactForm({ job, source, close }: { job: Opportunity; source: ContactSource; close: () => void }) {
  const { data, run } = useKite();
  const { saving, save } = useSaving("contact:" + job.id);
  const [url, setURL] = useState(source.url);
  const [verified, setVerified] = useState(false);
  return <Sheet title="Confirm a contact" close={close}>
    <form className="sheet-body stack" inert={saving} onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      if (verified && await save(() => run({ type: "contact", id: job.id, person: {
        name: String(form.get("name")), role: String(form.get("role")), url, verified: true,
      } }, "Contact saved on this device"))) close();
    }}>
      <p>Check the person’s responsibilities on the company’s own site. A leadership title alone doesn’t establish who owns this opening.</p>
      {source.suggestion && <blockquote>{source.suggestion.quote}</blockquote>}
      <label>Name<input onChange={() => setVerified(false)} name="name" autoFocus autoComplete="off" maxLength={100} required defaultValue={source.suggestion?.name ?? job.contact?.name}/></label>
      <label>Role at {job.company}<input onChange={() => setVerified(false)} name="role" maxLength={100} required defaultValue={source.suggestion?.role ?? job.contact?.role} placeholder="e.g. Project owner"/></label>
      <label>Public source link<input type="url" required value={url} onChange={e => { setURL(e.target.value); setVerified(false); }} placeholder="https://…" maxLength={2000}/></label>
      {url && !publicOpeningUrl(url) && <small className="danger-text">Use a public HTTPS page without sign-in details.</small>}
      <label className="check"><input required type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)}/>I verified this person’s role for this opening.</label>
      <small>Use public professional details only. Saved contacts stay in Kite and are excluded from writer requests. Kite won’t queue an application for this opening, even if you remove the contact.</small>
      <button className="primary self" disabled={!verified || !publicOpeningUrl(url) || !!data.busy}>Save contact</button>
    </form>
  </Sheet>;
}

type MessageText = { subject: string; body: string };
const texts = unsaved<MessageText>();
export function useMessage(key: string, original: MessageText | undefined, editable: boolean) {
  const held = texts.useHeld(key);
  const edit = editable ? held : undefined;
  const { subject, body } = edit ?? original ?? { subject: "", body: "" };
  const dirty = !!edit && (subject !== original?.subject || body !== original?.body);
  return { subject, body, dirty, change: (next: MessageText) =>
    texts.hold(key, next.subject === original?.subject && next.body === original.body ? undefined : next),
    saved: () => texts.clear(key, edit) };
}

type ChangeStage = (stage: Stage) => void;
function Message({ job, note, active, changeStage }: { job: Opportunity; note: Introduction; active: boolean; changeStage: ChangeStage }) {
  const { data, run, toast } = useKite();
  const { body, subject, dirty, change, saved } = useMessage(note.version, note.draft, active);
  const review = !dirty && active ? note.review : undefined;
  const pass = review?.verdict === "pass";
  const { version } = note;
  const { saving, save } = useSaving(version);
  const { id } = job;
  return <div className="stack">
    <div className="inline wrap"><h2>{labels[note.kind]}</h2>
      {active && <span className={pass ? "state good" : "state"}>{pass ? "Review passed" : dirty ? "Unsaved edits" : review ? "Needs changes" : "Awaiting review"}</span>}
    </div>
    {active ? <fieldset className="message-fields" disabled={saving}>
      <MessageEditor label="Message body" value={{ subject, body }} change={change} limit={5000}/>
    </fieldset> :
      <div className="mail"><strong>{subject}</strong><p className="mail-body">{body}</p></div>}
    {active && <div className="inline wrap">
      {dirty ? <button className="primary" disabled={saving || !subject.trim() || !body.trim() || !!data.busy}
        onClick={async () => { if (await save(() => run({ type: "editIntro", id, version, body, subject }, "Saved. Review the edited message."))) saved(); }}>Save message</button>
        : <>
          {pass ? <button className="primary" disabled={!!data.busy} onClick={async () => {
            try { await copy(body); toast("Message copied. Nothing sent."); }
            catch { toast("Clipboard unavailable. Select the message text instead.", true); }
          }}><Clipboard size={15}/>Copy message</button> :
            <button className="primary" disabled={!!data.busy || data.settings.agents.reviewer.autonomy === "off"}
              onClick={() => void run({ type: "reviewIntro", id, version })}><ShieldCheck size={15}/>Review message</button>}
          <button className="link" disabled={!!data.busy || data.settings.agents.writer.autonomy === "off"} onClick={() => {
            if (confirm("Replace this message with a new draft?")) void run({ type: "writeIntro", id, version });
          }}>Rewrite</button>
        </>}
    </div>}
    {review && <ReviewResult review={review}/>}
    <details><summary>Check the sources</summary>
      <blockquote>{note.draft.quote}</blockquote><p>{note.draft.proof}</p>
    </details>
    {pass && note.kind !== "follow-up" && <div className="hint">
      <div className="grow"><strong>After you send it yourself</strong><p>Record the {note.kind === "pitch" ? "pitch" : "application"} to track replies and a follow-up in six days.</p></div>
      <button className="button" disabled={!!data.busy} onClick={() => changeStage(note.kind === "pitch" ? "pitch" : "applied")}>{note.kind === "pitch" ? "Mark pitch sent" : "Mark applied"}</button>
    </div>}
    {note.kind === "follow-up" && followUpDue(job, Date.now()) && <RecordFollowUp job={job} dirty={dirty}/>}
  </div>;
}

function RecordFollowUp({ job, dirty = false }: { job: Opportunity; dirty?: boolean }) {
  const { data, run } = useKite();
  return <div className="panel stack">
    <h3>Follow-up due</h3><p>{dirty ? "Save your edits before recording a follow-up." : "Only record this after you’ve followed up yourself."}</p>
    <button className="button self" disabled={dirty || !!data.busy} onClick={() => void run({ type: "followedUp", id: job.id }, "Follow-up recorded")}>
      <Check size={15}/>Record follow-up
    </button>
  </div>;
}

export function Contact({ job, prepare, changeStage }: { job: Opportunity; changeStage: ChangeStage; prepare: () => void }) {
  const { data, run, go } = useKite();
  const [confirmation, setConfirmation] = useState<ContactSource>();
  const plan = planFor(job);
  const person = job.contact ?? plan.person;
  const now = Date.now();
  const pending = job.stage === "new";
  const due = followUpDue(job, now);
  const canWrite = directContact(job) && (pending ? canPrepare(job, now) :
    due && !stale(job, now) && !job.verificationFailed && job.source.id !== "application-record");
  const note = pending ? job.introduction : job.followUp;
  const subject = pending ? plan.project ? "pitch" : "introduction" : "follow-up";
  const logged = job.followedUpAt && job.followedUpAt >= job.stageAt;
  const { agents, profile } = data.settings;
  return <div className="two-pane">
    <div className="stack">
      <div className="contact-summary">
        <strong>{routes[plan.route]}</strong>{person && <span>{person.role} · {person.name}</span>}
      </div>
      {plan.limit === "personal" && <p className="warning">{plan.instruction}</p>}
      {!plan.directAllowed && <p className="warning">This listing restricts direct contact. Follow the original instructions.</p>}
      {note ? <Message key={note.version} job={job} note={note} active={canWrite} changeStage={changeStage}/> :
        canWrite && <div className="panel stack">
          <h2>{pending ? plan.project ? "Pitch the first deliverable" : "Introduce yourself" : "Check in once"}</h2>
          <p>{pending ? plan.project ? "Connect the client’s request to work you’ve shipped and ask one question about scope."
            : "Show what you could contribute with one concrete example and a question about the work."
            : "Ask about next steps in the original conversation. Check your inbox first."}</p>
          {!profile.evidence.length ? <button className="button self" onClick={() => go("You", "business")}>Add a confirmed example<ArrowRight size={14}/></button> :
            agents.writer.autonomy === "off" || agents.reviewer.autonomy === "off"
              ? <button className="button self" onClick={() => go("Team", "writer")}>Check Writer and Reviewer settings</button>
              : <button className="primary self" disabled={!!data.busy}
                onClick={() => void run({ type: "writeIntro", id: job.id })}><MessageSquare size={15}/>Draft {subject}</button>}
          <small>The message stays here. Drafting stops Kite from queuing an application for this opening. Use only a channel the recipient invites.</small>
        </div>}
      {pending && !canWrite && plan.limit !== "personal" && canPrepare(job, now) &&
        <button className="primary self" onClick={prepare}>Prepare documents<ArrowRight size={14}/></button>}
      {pending && !canPrepare(job, now) && <p className="muted">Check the availability and fit of this opening before writing.</p>}
      {due && !note && <RecordFollowUp job={job}/>}
      {!pending && !due && (job.stage === "applied" || job.stage === "pitch") &&
        <p className="hint">{logged ? "Follow-up recorded " + date(job.followedUpAt!) :
          "Check for a reply before following up on " + date(job.stageAt + 6 * 86_400_000) + "."}</p>}
      {!pending && job.introduction && <details><summary>Earlier {labels[job.introduction.kind].toLowerCase()}</summary>
        <blockquote>{job.introduction.draft.body}</blockquote>
      </details>}
      <Section title="Find the right person">
        <p className="muted research-help">Look for the {plan.project ? "project owner" : "hiring manager or recruiter"} on the company’s own team or careers page.</p>
        <WebResearch job={job} confirmPage={setConfirmation}/>
      </Section>
    </div>
    <aside className="aside">
      <div className="panel stack">
        <h3>{person?.name ?? "No named contact"}</h3>
        {person && <p>{person.role}</p>}
        {job.contact ? <>
          <small>You verified this on {date(job.contact.confirmedAt)}.</small>
          {plan.person && plan.person.name !== job.contact.name && <p className="warning">
            The listing names {plan.person.name} as {plan.person.role}. Check who handles this opening before reaching out.
          </p>}
          <button className="link self" onClick={() => void run({ type: "open", id: job.id, target: "contact" })}>
            {new URL(job.contact.url).hostname}<ArrowUpRight size={14}/>
          </button>
          <button className="link self" disabled={!!data.busy} onClick={() => void run({ type: "contact", id: job.id, person: null }, "Contact removed")}>Remove contact</button>
        </> : plan.person ? <blockquote>{plan.person.quote}</blockquote> :
          <small>The listing doesn’t identify a decision maker. Start with the posted instructions.</small>}
        <button className="button self" onClick={() => setConfirmation({ url: job.contact?.url ?? "" })}>{job.contact ? "Edit contact" : "Add verified contact"}</button>
      </div>
      <div className="panel stack">
        <h3>{routes[plan.route]}</h3><p>{plan.instruction}</p>
        {plan.evidence && <blockquote>{plan.evidence}</blockquote>}
        {plan.route === "email" && <strong>{job.invitation}</strong>}
        <button className="button" disabled={!!data.busy || (pending && stale(job, now))}
          onClick={() => void run({ type: "open", id: job.id, target: pending ? "apply" : "listing" })}>
          Check original<ArrowUpRight size={14}/>
        </button>
      </div>
    </aside>
    {confirmation && <ContactForm job={job} source={confirmation} close={() => setConfirmation(undefined)}/>}
  </div>;
}
