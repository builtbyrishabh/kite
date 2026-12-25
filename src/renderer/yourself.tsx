import { memo, useCallback, useState } from "react";
import { ArrowUpRight, Clipboard, Undo2 } from "lucide-react";
import type { Prospect } from "../core/clients/model.ts";
import { SignalReason } from "./approvals.tsx";
import { useFocusAfter } from "./focus.ts";
import { hasMessage, type Message } from "./queue.ts";
import { useActions } from "./ui.tsx";
import { useData } from "./workspace.ts";

// Many sites have no contact page. Then the same command opens their home page.
export function ContactPage({ prospect: { id, contact }, className = "button" }: { prospect: Prospect; className?: string }) {
  const { run } = useActions();
  const demo = useData(data => data.demo);
  return <button className={className} disabled={demo} title={demo ? "Sample links stay offline" : undefined}
    onClick={() => void run({ type: "openProspect", id, target: "contact" })}>
    {contact ? "Open contact page" : "Open website"}<ArrowUpRight size={14} aria-hidden/></button>;
}

// A message to a company that Kite may not email. In order: copy it, open the page, paste it there, confirm.
export function SendYourself({ prospect, sent }: { prospect: Message; sent?: (id: string) => void }) {
  const { run, toast } = useActions();
  const { id, company, contact, draft, manual, website } = prospect;
  const page = contact && ("form" in contact ? contact.form : contact.page);
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); toast("Message copied"); }
    catch { toast("Kite couldn’t copy it. Select the text and copy it yourself.", true); }
  }
  return <div className="stack">
    <p>{manual} {page ? "Send the message through" : "Look for a way to write to them on"} <bdi>{(page || website).replace(/^https:\/\//, "")}</bdi>.</p>
    <div className="mail">
      <p className="mail-subject"><span className="muted">Subject</span> <bdi>{draft.subject}</bdi></p>
      <p className="mail-body" dir="auto">{draft.body}</p>
    </div>
    <div className="inline wrap">
      <button className="primary" aria-label={`Copy message to ${company}`} onClick={() => void copy(draft.body)}><Clipboard size={15} aria-hidden/>Copy</button>
      <ContactPage prospect={prospect}/>
      <button className="button" aria-label={`I sent it to ${company}`} onClick={() => { sent?.(id); void run({ type: "prospect", id, stage: "contacted" }); }}>I sent it</button>
      <button className="link" aria-label={`Not a fit: ${company}`} onClick={() => {
        if (confirm(`Mark ${company} as not a fit? This message goes away.`)) void run({ type: "prospect", id, stage: "closed" }, "Marked as not a fit");
      }}>Not a fit</button>
    </div>
  </div>;
}

function Sent({ prospect: { id, company } }: { prospect: Prospect }) {
  const { run } = useActions();
  return <div className="inline wrap">
    <p className="grow muted">You sent this one. Kite won’t email them.</p>
    <button className="button" aria-label={`Undo: I didn’t send it to ${company}`}
      onClick={() => void run({ type: "prospect", id, stage: "ready" }, "The message is back.")}><Undo2 size={15} aria-hidden/>Undo</button>
  </div>;
}

const Card = memo(function Card({ prospect, sent }: { prospect: Message; sent: (id: string) => void }) {
  return <li className="approval">
    <h3>{prospect.company}</h3>
    {prospect.stage === "ready" ? <><SignalReason id={prospect.id}/><SendYourself prospect={prospect} sent={sent}/></> : <Sent prospect={prospect}/>}
  </li>;
});

// What was just marked as sent stays in its place until you leave the page, so that you can take it back.
export function Yourself({ messages }: { messages: Message[] }) {
  const prospects = useData(data => data.prospects);
  const [marked, setMarked] = useState<readonly string[]>([]);
  const mark = useCallback((id: string) => setMarked(ids => [...ids, id]), []);
  const focus = useFocusAfter<HTMLUListElement>((list, row) =>
    (list.children[row] ?? list.lastElementChild)?.querySelector<HTMLElement>("button:enabled"));
  const sent = prospects.filter(row => row.stage === "contacted" && marked.includes(row.id)).filter(hasMessage);
  const rows = [...messages, ...sent].sort((a, b) => a.draft.at - b.draft.at);
  return rows.length > 0 && <><h3>Ready to send yourself</h3>
    <div className="approvals"><ul className="list" {...focus}>{rows.map(row => <Card key={row.id} prospect={row} sent={mark}/>)}</ul></div></>;
}
