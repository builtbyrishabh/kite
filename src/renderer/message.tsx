import { type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, CircleCheck, Pencil, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import type { Outgoing } from "../core/outbox.ts";
import type { Snapshot } from "../core/model.ts";
import type { Review } from "../core/review.ts";
import { useFocusAfter } from "./focus.ts";
import { date, moment, useActions } from "./ui.tsx";
import { unsaved } from "./unsaved.ts";
import { useData } from "./workspace.ts";
import { displaySite } from "./words.ts";
import "./message.css";

export type OutboxItem = Snapshot["outbox"][number];
type Message = Outgoing["messages"][number];

// Emails being edited, by outbox ID. An email in here has text that is not what Kite would send.
type Edit = { version: string; messages: Message[]; saved?: Message[] }; // Saved: the text of the last save, which makes a new version
export const edits = unsaved<Edit>();

export function SubjectField({ value, change }: { value: string; change: (value: string) => void }) {
  return <label>Subject<input name="subject" dir="auto" autoComplete="off" required maxLength={180} value={value}
    onChange={event => change(event.target.value)}/></label>;
}

export function BodyField({ label, value, limit, change }: {
  label: string; value: string; limit: number; change: (value: string) => void;
}) {
  const words = value.trim().split(/\s+/).filter(Boolean).length;
  return <label>{label}<textarea className="mail-field" name="body" dir="auto" required maxLength={limit} value={value}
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

export function ReviewResult({ review, children }: { review?: Review; children?: ReactNode }) {
  const pass = review?.verdict === "pass";
  const Icon = pass ? ShieldCheck : ShieldAlert;
  return <div className={pass ? "check-result passed" : "check-result"}>
    <Icon size={17} aria-hidden/>
    <div className="grow stack">
      <p><strong>{review ? verdicts[review.verdict] : "Not checked yet"}</strong> · {review?.summary ?? "The Reviewer compares the text with your facts before you can approve it."}</p>
      {!!review?.findings.length && <ul className="bullets">{review.findings.map((finding, i) =>
        <li key={i}>{finding.issue} {finding.evidence}{finding.fix !== finding.issue && " " + finding.fix}</li>)}</ul>}
      {children}
    </div>
  </div>;
}

function Recipient({ item }: { item: OutboxItem }) {
  const { run } = useActions();
  const resume = useData(data => data.applicationResume);
  const { id, type } = item.owner;
  return <dl className="recipient">
    <dt>To</dt><dd><strong>{item.to}</strong></dd>
    {item.kind === "reply" ? <><dt>In reply to</dt>
      <dd>Their answer to your email{item.originalTo && ` to ${item.originalTo}`}</dd></> : <><dt>Published at</dt>
      <dd>{displaySite(item.source)} <button type="button" className="link"
        onClick={() => void run(type === "prospect" ? { type: "openProspect", id, target: "contact" } : { type: "open", id, target: "listing" })}>
        Open page<ArrowUpRight size={13} aria-hidden/></button></dd></>}
    {item.attachments && <><dt>Attached</dt>
      <dd>With résumé and cover letter (PDF){resume && resume.id === item.resumeId && ` · ${resume.name}`}</dd></>}
  </dl>;
}

const day = 86_400_000;

// When the next message is planned, or later if something holds it up. A problem without a time of its own leaves that open.
function goesOut({ approval, createdAt, messages, problem, retryAt, sent }: OutboxItem) {
  if (problem && retryAt === undefined) return;
  const last = sent.at(-1);
  const next = messages[sent.length];
  return Math.max(retryAt ?? 0, approval?.sendAt ?? createdAt, last && next ? last.at + next.after * day : 0);
}

// Why an email waits, in the words of the outbox.
export function reason(item: OutboxItem) {
  const at = goesOut(item);
  return item.problem && at && at > Date.now() ? `${item.problem} Kite plans to send ${moment(at)}.` : item.problem;
}

function timing(item: OutboxItem, index: number) {
  const sent = item.sent[index];
  if (sent) return "Sent " + date(sent.at);
  if (item.state === "stopped" || item.state === "done") return "Not sent";
  const { after } = item.messages[index]!;
  const at = goesOut(item);
  if (index === item.sent.length && at) return "Goes out " + date(at) + " if there is no answer";
  return (after === 1 ? "1 day" : after + " days") + (index === 1 ? " later" : " after that") + " if there is no answer";
}

export function MailText({ subject, body }: { subject: string; body: string }) {
  return <><p className="mail-subject"><span className="muted">Subject</span> <bdi>{subject}</bdi></p>
    <p className="mail-body" dir="auto">{body}</p></>;
}

function SequenceText({ item }: { item: OutboxItem }) {
  const [first, ...followUps] = item.messages;
  if (!first) return null;
  return <div className="mail">
    <MailText {...first}/>
    {item.sent[0] && <small>{timing(item, 0)}</small>}
    {followUps.map((message, i) => <details key={i}>
      <summary>Follow-up {i + 1} <span className="muted">· {timing(item, i + 1)}</span></summary>
      {message.subject !== first.subject && <p className="mail-subject"><span className="muted">Subject</span> <bdi>{message.subject}</bdi></p>}
      <p className="mail-body" dir="auto">{message.body}</p>
    </details>)}
  </div>;
}

function EditSequence({ item, edit }: { item: OutboxItem; edit: Edit }) {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  const { id } = item;
  const { messages } = edit;
  const gone = item.sent.length; // The editor leaves out what is already sent.
  const [first] = messages;
  // A removed follow-up hands the keyboard to the text above it.
  const focus = useFocusAfter<HTMLFormElement>(form => [...form.querySelectorAll("textarea")].at(-1));
  const valid = messages.every((message, i) => message.subject.trim() && message.body.trim() &&
    (!i || Number.isInteger(message.after) && message.after >= 1 && message.after <= 365));
  const current = JSON.stringify(item.messages);
  const dirty = JSON.stringify(messages) !== current;
  const outdated = edit.version !== item.version && JSON.stringify(edit.saved) !== current;
  function hold(next: Message[]) { edits.hold(id, { ...edit, messages: next }); }
  function change(index: number, next: Partial<Message>) {
    hold(messages.map((message, i) => i === index ? { ...message, ...next } : message));
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!valid || busy) return;
    const sent = { ...edit, saved: messages };
    edits.hold(id, sent);
    // What is typed while this saves stays in the editor.
    if (!dirty || await run({ type: "editOutgoing", id, version: item.version, messages }, "Saved. Check it again before you approve it.")) edits.clear(id, sent);
  }
  if (!first) return null;
  return <form className="stack mail-edit" onSubmit={event => void save(event)} {...focus}>
    {outdated && <p className="warning" role="status">This email changed while you were editing.
      Save to use your text, or discard it to see the new version.</p>}
    {/* One conversation has one subject. */}
    {!gone && <MessageEditor label="First email" limit={3000} value={first} change={next => hold(messages.map((message, i) =>
      ({ ...message, subject: next.subject, body: i ? message.body : next.body })))}/>}
    {messages.map((message, i) => i > 0 && i >= gone && <fieldset className="stack" key={i}>
      <legend>Follow-up {i}</legend>
      <BodyField label="Message" limit={3000} value={message.body} change={body => change(i, { body })}/>
      <div className="inline wrap">
        <label className="days">Days after the email before it<input type="number" min={1} max={365} required value={message.after || ""}
          onChange={event => change(i, { after: event.target.valueAsNumber || 0 })}/></label>
        <span className="spacer"/>
        {/* "Skip" is there for sending nothing at all. */}
        {messages.length > gone + 1 && <button type="button" className="link danger-text" onClick={() => hold(messages.filter((_, n) => n !== i))}>
          <Trash2 size={14} aria-hidden/>Remove follow-up {i}</button>}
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

function WaitingActions({ item, children }: { item: OutboxItem; children?: ReactNode }) {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  const { id, version, review } = item;
  const email = `${item.kind === "reply" ? "answer" : "email"} to ${item.label}`;
  return <div className="inline wrap">
    {children}
    {review?.verdict !== "pass" && <button className="button" aria-disabled={!!busy} aria-label={`Check again: ${email}`}
      onClick={() => { if (!busy) void run({ type: "reviewOutgoing", id, version }, "Check finished"); }}><ShieldCheck size={15} aria-hidden/>Check again</button>}
    <button className="button edit" aria-label={`Edit ${email}`} onClick={() => edits.hold(id, { version, messages: item.messages })}><Pencil size={14} aria-hidden/>Edit</button>
    <button className="link" aria-label={`Skip ${email}`} onClick={() => {
      if (confirm(`Skip this ${email}? Kite won’t send it.`)) void run({ type: "stopOutgoing", id }, "Skipped");
    }}>Skip</button>
  </div>;
}

function Outcome({ item }: { item: OutboxItem }) {
  const { run } = useActions();
  const { id, label, pending } = item;
  const at = goesOut(item);
  const text = reason(item);
  const problem = text && <p className="problem">{text}</p>;
  switch (item.state) {
    case "waiting": return <>
      <ReviewResult review={item.review}>
        {item.proof && <details><summary>What the text relies on</summary><p dir="auto">{item.proof}</p></details>}
      </ReviewResult>
      {problem}
    </>;
    case "approved": return <>
      {problem}
      <div className="inline wrap">
        <span>{pending ? "Being sent now." : problem || !at ? "Approved." : `Approved. Sending ${moment(at)}.`}</span>
        {!pending && <button className="button" aria-label={`Undo sending to ${label}`}
          onClick={() => void run({ type: "undo", id }, "Not sent. The email is waiting for you again.")}>Undo</button>}
      </div>
    </>;
    case "active": return <>
      {problem}
      <button className="button self" onClick={() => {
        if (confirm(`Stop the follow-ups to ${label}?`)) void run({ type: "stopOutgoing", id }, "Follow-ups stopped");
      }}>Stop follow-ups</button>
    </>;
    case "done": return <>{problem}<p className="inline muted"><CircleCheck size={16} aria-hidden/>Everything in this email is sent.</p></>;
    case "stopped": return <p className="muted">{item.stopped}</p>;
  }
}

// One outgoing email with everything there is to know before approving it.
export function Sequence({ item, children }: { item: OutboxItem; children?: ReactNode }) {
  const edit = edits.useHeld(item.id);
  const actions = item.state === "waiting" && <WaitingActions item={item}>{children}</WaitingActions>;
  return <div className="stack sequence" {...useFocusAfter<HTMLDivElement>(root => root.querySelector<HTMLElement>("textarea, .edit"))}>
    {item.warning && <p className="warning">{item.warning}</p>}
    {!edit && children && actions}
    <Recipient item={item}/>
    {edit ? <EditSequence item={item} edit={edit}/> : <><SequenceText item={item}/><Outcome item={item}/>{!children && actions}</>}
  </div>;
}
