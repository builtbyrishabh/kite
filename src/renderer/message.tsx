import { type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, CircleCheck, Pencil, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import type { Outgoing } from "../core/outbox.ts";
import type { Snapshot } from "../core/model.ts";
import type { Review } from "../core/review.ts";
import { useNextSend } from "./status.tsx";
import { date, moment, useActions } from "./ui.tsx";
import { unsaved } from "./unsaved.ts";
import { useData } from "./workspace.ts";
import "./message.css";

export type OutboxItem = Snapshot["outbox"][number];
type Message = Outgoing["messages"][number];

// Emails being edited, by outbox ID. An email in here has text that is not what Kite would send.
export const edits = unsaved<{ version: string; messages: Message[] }>();

export function SubjectField({ value, change }: { value: string; change: (value: string) => void }) {
  return <label>Subject<input name="subject" autoComplete="off" required maxLength={180} value={value}
    onChange={event => change(event.target.value)}/></label>;
}

export function BodyField({ label, value, limit, change }: {
  label: string; value: string; limit: number; change: (value: string) => void;
}) {
  const words = value.trim().split(/\s+/).filter(Boolean).length;
  return <label>{label}<textarea className="mail-field" name="body" required maxLength={limit} value={value}
    onChange={event => change(event.target.value)}/>
    <small>{words} {words === 1 ? "word" : "words"}</small></label>;
}

// Subject and text of one message. The caller keeps the words and passes the buttons as children.
export function MessageEditor({ label, value, limit, change, children }: {
  label: string; value: { subject: string; body: string }; limit: number;
  change: (value: { subject: string; body: string }) => void; children?: ReactNode;
}) {
  const { subject, body } = value;
  return <div className="stack">
    <SubjectField value={subject} change={next => change({ subject: next, body })}/>
    <BodyField label={label} limit={limit} value={body} change={next => change({ subject, body: next })}/>
    {children && <div className="inline wrap">{children}</div>}
  </div>;
}

const verdicts = { pass: "Checked", revise: "Needs changes", needs_context: "Needs a fact from you" };

export function ReviewResult({ review, reason = "The Reviewer compares the text with your facts before you can approve it.", children }: {
  review?: Review; reason?: string; children?: ReactNode;
}) {
  const pass = review?.verdict === "pass";
  const Icon = pass ? ShieldCheck : ShieldAlert;
  return <div className={pass ? "check-result passed" : "check-result"}>
    <Icon size={17} aria-hidden/>
    <div className="grow stack">
      <p><strong>{review ? verdicts[review.verdict] : "Not checked yet"}</strong> · {review ? review.summary : reason}</p>
      {!!review?.findings.length && <ul className="bullets">{review.findings.map((finding, i) =>
        <li key={i}>{finding.issue} {finding.evidence}{finding.fix !== finding.issue && " " + finding.fix}</li>)}</ul>}
      {children}
    </div>
  </div>;
}

function Recipient({ item }: { item: OutboxItem }) {
  const { run } = useActions();
  const demo = useData(data => data.demo);
  const resume = useData(data => data.applicationResume);
  const { id, type } = item.owner;
  return <dl className="recipient">
    <dt>To</dt><dd><strong>{item.to}</strong></dd>
    {item.kind === "reply" ? <><dt>In reply to</dt>
      <dd>Their answer to your email{item.originalTo && ` to ${item.originalTo}`}</dd></> : <><dt>Published at</dt>
      <dd>{item.source.replace(/^https:\/\//, "")} <button type="button" className="link" disabled={demo}
        title={demo ? "Sample links stay offline" : undefined}
        onClick={() => void run(type === "prospect" ? { type: "openProspect", id, target: "contact" } : { type: "open", id, target: "listing" })}>
        Open page<ArrowUpRight size={13} aria-hidden/></button></dd></>}
    {item.attachments && <><dt>Attached</dt>
      <dd>With résumé and cover letter (PDF){resume && resume.id === item.resumeId && ` · ${resume.name}`}</dd></>}
  </dl>;
}

const day = 86_400_000;

// Later than planned when Kite has to try again or the daily limit is reached.
function goesOut(item: OutboxItem, planned: number, nextSend = 0) {
  return Math.max(planned, item.retryAt ?? 0, nextSend);
}

function timing(item: OutboxItem, index: number, nextSend?: number) {
  const sent = item.sent[index];
  if (sent) return "Sent " + date(sent.at);
  if (item.state === "stopped" || item.state === "done") return "Not sent";
  const { after } = item.messages[index]!;
  const last = item.sent[index - 1];
  if (last) return "Goes out " + date(goesOut(item, last.at + after * day, nextSend)) + " if they haven’t replied";
  return (after === 1 ? "1 day" : after + " days") + (index === 1 ? " later" : " after that") + " if they haven’t replied";
}

function SequenceText({ item }: { item: OutboxItem }) {
  const nextSend = useNextSend();
  const [first, ...followUps] = item.messages;
  if (!first) return null;
  return <div className="mail">
    <p className="mail-subject"><span className="muted">Subject</span> {first.subject}</p>
    <p className="mail-body">{first.body}</p>
    {item.sent[0] && <small>{timing(item, 0)}</small>}
    {followUps.map((message, i) => <details key={i}>
      <summary>Follow-up {i + 1} <span className="muted">· {timing(item, i + 1, nextSend)}</span></summary>
      {message.subject !== first.subject && <p className="mail-subject"><span className="muted">Subject</span> {message.subject}</p>}
      <p className="mail-body">{message.body}</p>
    </details>)}
  </div>;
}

function EditSequence({ item, edit }: { item: OutboxItem; edit: { version: string; messages: Message[] } }) {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  const { id } = item;
  const { messages } = edit;
  const [first, ...followUps] = messages;
  const valid = messages.every((message, i) => message.subject.trim() && message.body.trim() &&
    (!i || Number.isInteger(message.after) && message.after >= 1 && message.after <= 365));
  const dirty = JSON.stringify(messages) !== JSON.stringify(item.messages);
  function hold(next: Message[]) { edits.hold(id, { ...edit, messages: next }); }
  function change(index: number, next: Partial<Message>) {
    hold(messages.map((message, i) => i === index ? { ...message, ...next } : message));
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    if (!dirty || await run({ type: "editOutgoing", id, version: item.version, messages }, "Saved. Check it again before you approve it.")) {
      edits.hold(id, undefined);
    }
  }
  if (!first) return null;
  return <form className="stack mail-edit" onSubmit={event => void save(event)}>
    {edit.version !== item.version && <p className="warning" role="status">This email changed while you were editing.
      Save to use your text, or discard it to see the new version.</p>}
    {/* One conversation has one subject. */}
    <MessageEditor label="First email" limit={3000} value={first} change={next => hold(messages.map((message, i) =>
      ({ ...message, subject: next.subject, body: i ? message.body : next.body })))}/>
    {followUps.map((message, i) => <fieldset className="stack" key={i}>
      <legend>Follow-up {i + 1}</legend>
      <BodyField label="Message" limit={3000} value={message.body} change={body => change(i + 1, { body })}/>
      <div className="inline wrap">
        <label className="days">Days after the email before it<input type="number" min={1} max={365} required value={message.after || ""}
          onChange={event => change(i + 1, { after: event.target.valueAsNumber || 0 })}/></label>
        <span className="spacer"/>
        <button type="button" className="link danger-text" onClick={() => hold(messages.filter((_, n) => n !== i + 1))}>
          <Trash2 size={14} aria-hidden/>Remove follow-up {i + 1}</button>
      </div>
    </fieldset>)}
    <div className="inline wrap">
      <button className="primary" disabled={!valid || !!busy}>Save changes</button>
      <button type="button" className="button" onClick={() => {
        if (!dirty || confirm("Discard your edits to this email?")) edits.hold(id, undefined);
      }}>{dirty ? "Discard edits" : "Close editor"}</button>
      {busy && <small>You can save when Kite finishes the current task. Your text stays here.</small>}
    </div>
  </form>;
}

function Waiting({ item }: { item: OutboxItem }) {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  const { id, version, review, problem } = item;
  const pass = review?.verdict === "pass";
  return <>
    <ReviewResult review={review} reason={problem}>
      {item.proof && <details><summary>What the text relies on</summary><p>{item.proof}</p></details>}
    </ReviewResult>
    {pass && problem && <p className="warning">{problem}</p>}
    <div className="inline wrap">
      {!pass && <button className="button" disabled={!!busy}
        onClick={() => void run({ type: "reviewOutgoing", id, version }, "Check finished")}><ShieldCheck size={15} aria-hidden/>Check again</button>}
      <button className="button" onClick={() => edits.hold(id, { version, messages: item.messages })}><Pencil size={14} aria-hidden/>Edit</button>
      <button className="link" onClick={() => {
        if (confirm(`Skip this email to ${item.label}? Kite won’t send it.`)) void run({ type: "stopOutgoing", id }, "Skipped");
      }}>Skip</button>
    </div>
  </>;
}

function Outcome({ item }: { item: OutboxItem }) {
  const { run } = useActions();
  const paused = useData(data => data.paused);
  const nextSend = useNextSend();
  const { id, approval, createdAt } = item;
  const problem = item.problem && <p className="warning">{item.problem}</p>;
  switch (item.state) {
    case "waiting": return <Waiting item={item}/>;
    case "approved": return <>
      {problem}
      <div className="inline wrap">
        <span>Approved. {paused ? "It waits until you resume Kite." : `Sending ${moment(goesOut(item, approval?.sendAt ?? createdAt, nextSend))}.`}</span>
        {!item.pending && <button className="button" onClick={() => void run({ type: "undo", id }, "Not sent. The email is waiting for you again.")}>Undo</button>}
      </div>
    </>;
    case "active": return <>
      {problem}
      <button className="button self" onClick={() => {
        if (confirm(`Stop the follow-ups to ${item.label}?`)) void run({ type: "stopOutgoing", id }, "Follow-ups stopped");
      }}>Stop follow-ups</button>
    </>;
    case "done": return <>{problem}<p className="inline muted"><CircleCheck size={16} aria-hidden/>Everything in this email is sent.</p></>;
    case "stopped": return <p className="muted">{item.stopped}</p>;
  }
}

// One outgoing email with everything there is to know before approving it.
export function Sequence({ item }: { item: OutboxItem }) {
  const edit = edits.useHeld(item.id);
  return <div className="stack sequence">
    {item.warning && <p className="warning">{item.warning}</p>}
    <Recipient item={item}/>
    {edit ? <EditSequence item={item} edit={edit}/> : <><SequenceText item={item}/><Outcome item={item}/></>}
  </div>;
}
