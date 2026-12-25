import { memo, useEffect, useLayoutEffect, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, Send, Undo2 } from "lucide-react";
import type { Conversation } from "../core/model.ts";
import { latest, useData } from "./workspace.ts";
import { edits, outdated, Sequence, type OutboxItem } from "./message.tsx";
import { dailySends, missing } from "./queue.ts";
import { useNextSend } from "./status.tsx";
import { moment, useActions } from "./ui.tsx";
import { unsaved } from "./unsaved.ts";
import { counted } from "./words.ts";
import "./approvals.css";

// A tick belongs to the version that was on screen. When an email changes, the tick is gone.
const choices = unsaved<{ fingerprint: string; ticked: boolean }>();
const batchSize = 20;

function Choice({ item, ticked }: { item: OutboxItem; ticked: boolean }) {
  const { id, fingerprint, canApprove, label } = item;
  const choice = choices.useHeld(id);
  const editing = !!edits.useHeld(id);
  useLayoutEffect(() => {
    if (!choice) choices.hold(id, { fingerprint, ticked });
  }, [choice, id, fingerprint, ticked]);
  const changed = !!choice && choice.fingerprint !== fingerprint;
  const possible = canApprove && !editing;
  return <>
    <h3><label className="check"><input type="checkbox" disabled={!possible} checked={possible && !changed && !!choice?.ticked}
      onChange={event => choices.hold(id, { fingerprint, ticked: event.target.checked })}/>{label}</label></h3>
    {possible && changed && <p className="warning" role="status">This email changed after you first saw it. Read it again, then tick it.</p>}
    {item.review?.verdict === "pass" && !canApprove && !editing && !outdated(item) && <CannotSend/>}
  </>;
}

function useSetup() {
  const demo = useData(data => data.demo);
  const mail = useData(data => data.mail);
  const outbox = useData(data => data.outbox);
  const settings = useData(data => data.settings);
  return missing({ demo, mail, outbox, settings });
}

function CannotSend() {
  const { address, mailbox } = useSetup();
  if (address || mailbox) return null; // Said once for all of them, above the queue
  return <p className="warning">Kite can’t send this one as it is. It may have written to this company before, or your settings changed. Skip it, or write to them yourself.</p>;
}

function SignalReason({ id }: { id: string }) {
  const { run } = useActions();
  const signal = useData(data => data.prospects.find(row => row.id === id)?.signal);
  const demo = useData(data => data.demo);
  const at = signal && Date.parse(signal.at);
  return signal && <p className="why"><strong>Why now</strong> {signal.text}
    {!!at && <span className="muted"> · {new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>} <button className="link" disabled={demo}
      title={demo ? "Sample links stay offline" : undefined} onClick={() => void run({ type: "openProspect", id, target: "signal" })}>
      Open source<ArrowUpRight size={13} aria-hidden/></button></p>;
}

function OpeningReason({ id }: { id: string }) {
  const { show } = useActions();
  const job = useData(data => data.jobs.find(row => row.id === id));
  return job && <p className="why"><strong>Application</strong> {job.title} <button className="link" onClick={() => show(job)}>Open job</button></p>;
}

export const EmailCard = memo(function EmailCard({ item }: { item: OutboxItem }) {
  const { owner } = item;
  return <li className="approval">
    <Choice item={item} ticked/>
    {owner.type === "prospect" ? <SignalReason id={owner.id}/> : <OpeningReason id={owner.id}/>}
    <Sequence item={item}/>
  </li>;
});

export const AnswerCard = memo(function AnswerCard({ item }: { item: OutboxItem }) {
  const { openClient } = useActions();
  const { id, type } = item.owner;
  const prospect = useData(data => type === "prospect" ? data.prospects.find(row => row.id === id) : undefined);
  const decide = prospect?.decide ?? [];
  return <li className="approval">
    {/* An answer that leaves something open goes out only when the user says so. */}
    <Choice item={item} ticked={!decide.length}/>
    {prospect?.reply && <figure><figcaption className="muted">They wrote {moment(prospect.reply.at)} · <button className="link" onClick={() => openClient(id)}>Open client</button></figcaption>
      <blockquote>{prospect.reply.text}</blockquote></figure>}
    {!!decide.length && <div className="hint"><div><strong>This answer leaves out what only you can decide</strong>
      <ul className="bullets">{decide.map(point => <li key={point}>{point}</li>)}</ul>
      <p>Choose Edit to add it, or tick the answer to send it as it is.</p></div></div>}
    <Sequence item={item}/>
  </li>;
});

export function ChatCard({ item: { id, at, skill, status, request } }: { item: Conversation }) {
  const { run } = useActions();
  const paused = useData(data => data.paused);
  const sending = status === "sending";
  // Every card has the same buttons. A screen reader also says which request they belong to.
  const about = { "aria-describedby": `chat-${id} chat-${id}-at` };
  return <li className="approval">
    <h3 id={`chat-${id}`}>{skill} request in {request?.chat ?? "your WhatsApp group"}</h3>
    {request ? <>
      <figure><figcaption className="muted" id={`chat-${id}-at`}>They wrote {moment(at)}</figcaption><blockquote>{request.text}</blockquote></figure>
      <figure><figcaption className="muted">Kite would reply, for everyone in the group to see</figcaption><blockquote>{request.reply}</blockquote></figure>
    </> : <p>{status === "handoff" ? "Someone answered Kite’s reply. Read it in the group and answer there."
      : "WhatsApp didn’t confirm Kite’s reply. Check the group. Kite won’t send it again."}</p>}
    <div className="inline wrap">
      {request && <button className="primary" {...about} disabled={sending || paused}
        onClick={() => void run({ type: "sendReply", id, fingerprint: request.fingerprint }, "Reply sent")}>
        <Send size={15} aria-hidden/>{sending ? "Sending" : "Send reply"}</button>}
      <button className="button" {...about} disabled={sending} onClick={() => void run({ type: "endConversation", id })}>{request ? "Not relevant" : "Done"}</button>
      {request && paused && !sending && <small>Kite is paused. Resume to send.</small>}
    </div>
  </li>;
}

const addresses = unsaved<string>();

function AddressForm() {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  const value = addresses.useHeld("address") ?? "";
  async function save(event: FormEvent) {
    event.preventDefault();
    const { settings } = latest();
    if (await run({ type: "configure", settings: { ...settings, clients: { ...settings.clients, address: value.trim() } } }, "Address saved")) {
      addresses.hold("address", undefined);
    }
  }
  return <form className="stack" onSubmit={event => void save(event)}>
    <label>Your postal address<input name="address" autoComplete="street-address" required maxLength={200} value={value}
      placeholder="Street, city, country" onChange={event => addresses.hold("address", event.target.value || undefined)}/>
      <small>Laws on sales email ask for it. It appears below your name in every email to a new client.</small></label>
    <button className="button self" disabled={!!busy || !value.trim()}>Save address</button>
    {busy && <small>You can save when Kite finishes the current task. Your text stays here.</small>}
  </form>;
}

export function BeforeSending({ address, mailbox }: ReturnType<typeof missing>) {
  const { go } = useActions();
  return <div className="panel before-sending stack">
    <h3>Before Kite can send</h3>
    {mailbox && <div className="inline wrap"><p className="grow">Connect the Gmail account your emails should come from. Do this before you work on the emails below. They are written for one mailbox and stop when it changes.</p>
      <button className="button" onClick={() => go("You", "accounts")}>Connect Gmail</button></div>}
    {address && <AddressForm/>}
  </div>;
}

function Consequence({ chosen, noun }: { chosen: OutboxItem[]; noun: Noun }) {
  const demo = useData(data => data.demo);
  const paused = useData(data => data.paused);
  const used = useData(data => data.sentToday);
  const queued = useData(data => data.outbox).filter(item => item.state === "approved").length;
  const next = useNextSend();
  const room = Math.max(0, dailySends - used - queued);
  const followUps = Math.max(0, ...chosen.map(item => item.messages.length - 1));
  const one = chosen.length === 1;
  if (!chosen.length) return <p>Tick {noun === "answer" ? "an answer" : "an email"} to send it.</p>;
  return <p>Kite sends {one ? "it" : "them"}{demo ? "" : " from your connected Gmail account"}
    {noun === "answer" ? " in the same conversation." : followUps ? `, then up to ${counted(followUps, "follow-up")}${one ? "" : " each"}. It stops if they reply.` : "."}
    {demo ? " In this sample, sending is only simulated." : " You have ten minutes to undo."}
    {paused ? " Kite is paused, so approved emails wait until you resume."
      : next !== undefined ? ` The limit of ${dailySends} sends is reached, so the next one can go ${moment(next)}.`
      : room < chosen.length ? ` The daily limit leaves room for ${room} now. The rest wait.` : ""}</p>;
}

type Noun = "answer" | "email";

export function Approvals({ items, noun, children }: { items: OutboxItem[]; noun: Noun; children: ReactNode }) {
  const { run } = useActions();
  const held = choices.useAll();
  const editing = edits.useAll();
  const { mailbox } = useSetup();
  const [sending, setSending] = useState(false);
  const ticked = items.filter(({ id, fingerprint, canApprove }) => {
    const choice = held.get(id);
    return canApprove && !editing.has(id) && choice?.ticked && choice.fingerprint === fingerprint;
  });
  const chosen = ticked.slice(0, batchSize);
  async function approve() {
    setSending(true);
    // The versions drawn on screen, not whatever the workspace holds by now.
    await run({ type: "approve", items: chosen.map(({ id, fingerprint }) => ({ id, fingerprint })) },
      `${counted(chosen.length, noun)} approved`);
    setSending(false);
  }
  return <div className="approvals">
    <ul className="list">{children}</ul>
    {!mailbox && items.some(item => item.canApprove) && <div className={chosen.length ? "approve-bar ready" : "approve-bar"}>
      <Consequence chosen={chosen} noun={noun}/>
      <button className="primary" disabled={sending || !chosen.length} onClick={() => void approve()}>
        <Send size={15} aria-hidden/>Approve and send{chosen.length > 0 && ` ${counted(chosen.length, noun)}`}</button>
      {ticked.length > batchSize && <p>Kite takes {batchSize} at a time. Approve the others afterwards.</p>}
    </div>}
  </div>;
}

function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  const over = left === 0;
  useEffect(() => {
    if (over) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [over]);
  return <span className="countdown">{over ? "Sending now" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left to undo`}</span>;
}

function Batch({ items, sendAt }: { items: OutboxItem[]; sendAt: number }) {
  const { run, toast } = useActions();
  const paused = useData(data => data.paused);
  const next = useNextSend();
  const later = Math.max(0, next ?? 0, ...items.map(item => item.waitUntil ?? 0));
  const limited = later > sendAt;
  const open = items.filter(item => !item.pending);
  const noun = items.every(item => item.kind === "reply") ? "answer" : "email";
  const what = counted(items.length, noun);
  async function undo() {
    const results = await Promise.all(open.map(({ id }) => run({ type: "undo", id })));
    if (results.every(Boolean)) toast(`Not sent. ${open.length === 1 ? `The ${noun} waits` : `The ${open.length} ${noun}s wait`} for you again.`);
  }
  return <li className="batch">
    <div className="grow"><p><strong>{paused ? `${what} approved. Waiting until you resume.`
      : limited ? `${what} approved. The daily limit is reached, so sending goes on ${moment(later)}.` : `Sending ${what} ${moment(sendAt)}.`}</strong></p>
      <p className="muted">{items.map(item => item.label).join(", ")}</p></div>
    {/* The time above is enough for a screen reader. A ticking text would never stop talking. */}
    {!paused && !limited && <span aria-hidden><Countdown until={sendAt}/></span>}
    {open.length > 0 && <button className="button" onClick={() => void undo()}><Undo2 size={15} aria-hidden/>Undo</button>}
  </li>;
}

// Approved together, sent together, undone together.
export function Batches({ items }: { items: OutboxItem[] }) {
  const batches = Map.groupBy(items, item => item.approval?.at);
  return items.length > 0 && <ul className="list batches">{[...batches].map(([at, batch]) =>
    <Batch key={at} items={batch} sendAt={Math.min(...batch.map(item => item.approval?.sendAt ?? item.createdAt))}/>)}</ul>;
}
