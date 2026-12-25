import { Fragment, memo, useEffect, useLayoutEffect, useState, type FormEvent, type ReactNode } from "react";
import { ArrowUpRight, Send, Undo2 } from "lucide-react";
import { dailySends, type Conversation } from "../core/model.ts";
import { latest, refresh, useData } from "./workspace.ts";
import { headingOf, useFocusAfter } from "./focus.ts";
import { edits, reason, Sequence, type OutboxItem } from "./message.tsx";
import { batches, batchSize, chosen, missing, newChoices, nextSend, undone, wanted, type Choice } from "./queue.ts";
import { day, moment, useActions } from "./ui.tsx";
import { kept, unsaved } from "./unsaved.ts";
import { counted, displaySite } from "./words.ts";
import "./approvals.css";

// A tick belongs to the version that was on screen. When an email changes, the tick is gone.
const choices = kept<Choice>();

function Tick({ item }: { item: OutboxItem }) {
  const { id, fingerprint, canApprove, label } = item;
  const choice = choices.useHeld(id);
  const editing = !!edits.useHeld(id);
  const changed = !!choice && choice.fingerprint !== fingerprint;
  const possible = canApprove && !editing;
  return <>
    <h3><label className="check"><input type="checkbox" disabled={!possible} checked={possible && !changed && !!choice?.ticked}
      onChange={event => choices.hold(id, { fingerprint, ticked: event.target.checked })}/>{label}</label></h3>
    {possible && changed && <p className="warning" role="status">This email changed after you first saw it. Read it again, then tick it.</p>}
  </>;
}

export function SignalReason({ id }: { id: string }) {
  const { run } = useActions();
  const signal = useData(data => data.prospects.find(row => row.id === id)?.signal);
  const at = signal && Date.parse(signal.at);
  return signal && <p className="why"><strong>Why now</strong> <bdi>{displaySite(signal.text)}</bdi>
    {!!at && <span className="muted"> · {day(at)}</span>} <button className="link" onClick={() => void run({ type: "openProspect", id, target: "signal" })}>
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
    <Tick item={item}/>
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
    <Tick item={item}/>
    {prospect?.reply && <figure><figcaption className="muted">They wrote {moment(prospect.reply.at)} · <button className="link" onClick={() => openClient(id)}>Open client</button></figcaption>
      <blockquote dir="auto">{prospect.reply.text}</blockquote></figure>}
    {!!decide.length && <div className="hint"><div><strong>This answer leaves out what only you can decide</strong>
      <ul className="bullets">{decide.map(point => <li key={point}>{point}</li>)}</ul>
      <p>Choose Edit to add it, or tick the answer to send it as it is.</p></div></div>}
    <Sequence item={item}/>
  </li>;
});

function ChatCard({ item: { id, at, skill, status, request } }: { item: Conversation }) {
  const { run } = useActions();
  const paused = useData(data => data.paused);
  const sending = status === "sending";
  const later = request?.later ?? [];
  const about = "chat-" + id; // Every card has the same buttons. A screen reader also says which request they belong to.
  const described = later.length ? about + " " + about + "-later" : about;
  return <li className="approval">
    <h3 id={request ? undefined : about}>{skill} request in {request?.chat ?? "your WhatsApp group"}</h3>
    {request ? <>
      <figure><figcaption className="muted">They wrote {moment(at)}</figcaption><blockquote dir="auto" id={about}>{request.text}</blockquote></figure>
      {!!later.length && <figure id={about + "-later"}><figcaption className="muted">They also wrote</figcaption>
        {later.map(({ id, text }) => <blockquote dir="auto" key={id}>{text}</blockquote>)}</figure>}
      <figure><figcaption className="muted">Kite would reply, for everyone in the group to see</figcaption><blockquote>{request.reply}</blockquote></figure>
    </> : <p>{status === "handoff" ? "Someone answered Kite’s reply. Read it in the group and answer there."
      : "WhatsApp didn’t confirm Kite’s reply. Check the group. Kite won’t send it again."}</p>}
    {/* New text gets new buttons, so the focus goes to the heading and the next press can't act on what nobody has read. */}
    <div className="inline wrap" key={request?.fingerprint}>
      {request && <button className="primary" aria-describedby={described} disabled={sending || paused}
        onClick={() => void run({ type: "sendReply", id, fingerprint: request.fingerprint }, "Reply sent")}>
        <Send size={15} aria-hidden/>{sending ? "Sending" : "Send reply"}</button>}
      <button className="button" aria-describedby={described} disabled={sending} onClick={() => void run({ type: "endConversation", id, fingerprint: request?.fingerprint })}>{request ? "Not relevant" : "Done"}</button>
      {request && paused && !sending && <small>Kite is paused. Resume to send.</small>}
    </div>
  </li>;
}

export function Chats({ items }: { items: Conversation[] }) {
  // The next card gets the focus, not its button: the same key pressed twice must not send a reply that nobody has read.
  const focus = useFocusAfter<HTMLUListElement>((list, row) => headingOf(list.children[row] ?? list.lastElementChild));
  return items.length > 0 && <div className="approvals"><ul className="list" {...focus}>{items.map(item => <ChatCard key={item.id} item={item}/>)}</ul></div>;
}

const addresses = unsaved<string>();

export function AddressForm({ children }: { children?: ReactNode }) {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  const value = addresses.useHeld("address") ?? "";
  async function save(event: FormEvent) {
    event.preventDefault();
    const { settings } = latest();
    if (await run({ type: "configure", settings: { ...settings, clients: { ...settings.clients, address: value.trim() } } }, "Address saved")) {
      addresses.clear("address", value);
    }
  }
  return <form className="stack" onSubmit={event => void save(event)}>
    <label>Your postal address<input name="address" autoComplete="street-address" required maxLength={200} value={value}
      placeholder="Street, city, country" onChange={event => addresses.hold("address", event.target.value || undefined)}/>
      {children}</label>
    <button className="button self" disabled={!!busy || !value.trim()}>Save address</button>
    {busy && <small>You can save when Kite finishes the current task. Your text stays here.</small>}
  </form>;
}

export function BeforeSending({ address, mailbox }: ReturnType<typeof missing>) {
  const { go } = useActions();
  // What was typed while the first version was saving still waits to be saved.
  const typing = addresses.useHeld("address") !== undefined;
  if (!address && !mailbox && !typing) return null;
  return <div className="panel before-sending stack">
    <h3>Before Kite can send</h3>
    {mailbox && <div className="inline wrap"><p className="grow">Connect the Gmail account your emails should come from. Do this before you edit the emails below. Kite writes them again for the account you connect.</p>
      <button className="button" onClick={() => go("You", "accounts")}>Connect Gmail</button></div>}
    {(address || typing) && <AddressForm><small>Laws on sales email ask for it. It appears below your name in every email to a new client. Until then, Kite prepares messages that you send yourself, and companies it could email wait.</small></AddressForm>}
  </div>;
}

function Consequence({ items, noun }: { items: OutboxItem[]; noun: Noun }) {
  const demo = useData(data => data.demo);
  const paused = useData(data => data.paused);
  const used = useData(data => data.sentToday);
  const deliveries = useData(data => data.deliveries);
  const account = useData(data => data.mail.account);
  const outbox = useData(data => data.outbox);
  if (!items.length) return <p>Tick {noun === "answer" ? "an answer" : "an email"} to send it.</p>;
  const now = Date.now();
  const free = nextSend(deliveries, now);
  const room = Math.max(0, dailySends - used - wanted(outbox.filter(item => item.state === "approved"), now));
  const followUps = Math.max(0, ...items.map(item => item.messages.length - item.sent.length - 1));
  return <p role="status">From {account ? <strong>{account}</strong> : "your connected Gmail account"}. {noun === "answer" ? "Sent in the same conversation." : followUps
    ? `Then up to ${counted(followUps, "follow-up")}${items.length === 1 ? "" : " each"}. Any answer ends them.` : "No follow-ups."}
    {paused ? " Kite is paused, so approved emails wait until you resume."
      : free !== undefined ? ` The limit of ${dailySends} sends is reached, so the next one can go ${moment(free)}.`
      : room < wanted(items, now) ? ` The daily limit leaves room for ${room} now. The rest wait.`
      : demo ? " Sending is only simulated here." : " You have at least ten minutes to undo."}</p>;
}

type Noun = "answer" | "email";

export function Approvals({ items, noun, approved, children }: {
  items: OutboxItem[]; noun: Noun; approved: (ids: string[]) => void; children: ReactNode;
}) {
  const { run } = useActions();
  const sender = useData(data => data.mail.account) ?? undefined;
  const held = choices.useAll();
  const editing = edits.useAll();
  const [sending, setSending] = useState(false);
  const [first] = useState(items);
  useLayoutEffect(() => {
    for (const [id, choice] of newChoices(items, held, items === first)) choices.hold(id, choice);
  }, [first, items, held]);
  const ticked = chosen(items, held, editing);
  const [next] = ticked;
  const tooMany = ticked.length > batchSize;
  const idle = !next || tooMany || sending;
  async function approve() {
    if (idle) return;
    setSending(true);
    // The versions and the sender drawn on screen, not whatever the workspace holds by now.
    const sent = ticked.map(({ id, fingerprint }) => ({ id, fingerprint }));
    if (await run({ type: "approve", sender, items: sent }, `${counted(sent.length, noun)} approved`)) {
      // After Undo, an email waits for a new tick.
      for (const { id, fingerprint } of sent) choices.hold(id, { fingerprint, ticked: false });
      approved(sent.map(({ id }) => id));
    }
    setSending(false);
  }
  return <div className="approvals">
    <ul className="list" {...useFocusAfter<HTMLUListElement>((list, row) =>
      (list.children[row] ?? list.lastElementChild)?.querySelector<HTMLElement>("input:enabled, button:enabled"))}>{children}</ul>
    {items.some(item => item.canApprove) && <div className="approve-bar">
      {tooMany ? <p>Kite takes {batchSize} at a time. Untick {ticked.length - batchSize} and approve them afterwards.</p> : <Consequence items={ticked} noun={noun}/>}
      <button className="primary" aria-disabled={idle} onClick={() => void approve()}>
        <Send size={15} aria-hidden/>Approve and send{next && ` ${counted(ticked.length, noun)}`}</button>
    </div>}
  </div>;
}

// Follows the clock instead of counting down, so it is right after the computer slept. An email that still waits then,
// for example for the daily limit, can be stopped until Kite claims it.
function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.ceil((until - now) / 1000);
  return <span className="countdown">{left > 0 && left < 3600 ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left to undo` : "You can still undo"}</span>;
}

const names = (items: OutboxItem[]) => items.map(item => item.label).join(", ");

function Batch({ id, open, leaving, sendAt }: ReturnType<typeof batches>[number]) {
  const { toast } = useActions();
  const noun = [...open, ...leaving].every(item => item.kind === "reply") ? "answer" : "email";
  const groups = [...Map.groupBy(open.toReversed(), reason)]; // In the order in which they go out
  const held = groups.some(([problem]) => problem);
  async function undo() {
    const results = await Promise.all(open.map(({ id }) => window.kite.act({ type: "undo", id })
      .then(({ error }) => ({ id, error }), () => ({ id, error: "Kite couldn’t complete this action." }))));
    // The screen can be older than the answer.
    const { outbox } = await refresh() ?? latest();
    toast(undone(results, outbox, noun), results.every(({ error }) => error));
  }
  return <>
    {leaving.length > 0 && <li className="batch"><div className="grow"><p><strong>Sending {counted(leaving.length, noun)} now.</strong></p>
      <p className="muted">{names(leaving)}</p></div></li>}
    {open.length > 0 && <li className="batch">
      <div className="grow"><p><strong>{held ? `${counted(open.length, noun)} approved.` : `Sending ${counted(open.length, noun)} ${moment(sendAt)}.`}</strong></p>
        {groups.map(([problem, items]) => <Fragment key={problem ?? ""}><p className="muted">{names(items)}</p>
          {held && <p className={problem ? "problem" : ""}>{problem ?? `Sending ${moment(sendAt)}.`}</p>}</Fragment>)}</div>
      {/* The time above is enough for a screen reader. A ticking text would never stop talking. */}
      <span aria-hidden><Countdown until={sendAt}/></span>
      <button className="button" data-batch={id} aria-label={`Undo sending to ${names(open)}`} onClick={() => void undo()}><Undo2 size={15} aria-hidden/>Undo</button>
    </li>}
  </>;
}

export function Batches() {
  const rows = batches(useData(data => data.outbox));
  return rows.length > 0 && <ul className="list batches">{rows.map(row => <Batch key={row.id} {...row}/>)}</ul>;
}
