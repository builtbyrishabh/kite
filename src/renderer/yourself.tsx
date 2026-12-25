import { copy } from "./clipboard.ts";
import { memo, useCallback, useState, type ReactNode } from "react";
import { ArrowUpRight, Clipboard, Undo2 } from "lucide-react";
import type { Prospect } from "../core/clients/model.ts";
import { SignalReason } from "./approvals.tsx";
import { useFocusAfter } from "./focus.ts";
import { MailText } from "./message.tsx";
import { hasMessage, type Message } from "./queue.ts";
import { useActions } from "./ui.tsx";
import { displaySite } from "./words.ts";
import { useData } from "./workspace.ts";

// Many sites have no contact page. Then the same command opens their home page.
export function ContactPage({ prospect: { id, contact }, className = "link" }: { prospect: Prospect; className?: string }) {
  const { run } = useActions();
  return <button className={className} onClick={() => void run({ type: "openProspect", id, target: "contact" })}>
    {contact ? "Open contact page" : "Open website"}<ArrowUpRight size={14} aria-hidden/></button>;
}

// For a message to a company that Kite may not email. In order: copy it, open the page, paste it there, confirm.
export function SendActions({ prospect, sent, children }: { prospect: Message; sent?: (id: string) => void; children?: ReactNode }) {
  const { run, toast } = useActions();
  const { id, company, draft } = prospect;
  async function copyPart(text: string, notice: string) {
    try { await copy(text); toast(notice); }
    catch { toast("Kite couldn’t copy it. Select the text and copy it yourself.", true); }
  }
  return <div className="inline wrap">
    <button className="primary" aria-label={`Copy message to ${company}`} onClick={() => void copyPart(draft.body, "Message copied")}><Clipboard size={15} aria-hidden/>Copy</button>
    <button className="button" aria-label={`Copy subject for ${company}`} onClick={() => void copyPart(draft.subject, "Subject copied")}>Copy subject</button>
    <ContactPage prospect={prospect} className="button"/>
    <button className="button" aria-label={`I sent it to ${company}`} onClick={() => { sent?.(id); void run({ type: "prospect", id, stage: "contacted" }); }}>I sent it</button>
    {children}
  </div>;
}

export function SentYourself({ prospect: { id, company } }: { prospect: Message }) {
  const { run } = useActions();
  return <div className="inline wrap">
    <p className="grow muted">You sent this one. Kite won’t email them.</p>
    <button className="button" aria-label={`Undo: I didn’t send it to ${company}`}
      onClick={() => void run({ type: "prospect", id, stage: "ready" }, "The message is back.")}><Undo2 size={15} aria-hidden/>Undo</button>
  </div>;
}

function Ready({ prospect, sent }: { prospect: Message; sent: (id: string) => void }) {
  const { run } = useActions();
  const { id, company, contact, draft, manual, website } = prospect;
  const page = contact && ("form" in contact ? contact.form : contact.page);
  return <div className="stack">
    <p>{manual} {page ? "Send the message through" : "Look for a way to write to them on"} <bdi>{displaySite(page || website)}</bdi>.</p>
    <div className="mail"><MailText {...draft}/></div>
    <SendActions prospect={prospect} sent={sent}>
      <button className="link" aria-label={`Not a fit: ${company}`} onClick={() => {
        if (confirm(`Mark ${company} as not a fit? This message goes away.`)) void run({ type: "prospect", id, stage: "closed" }, "Marked as not a fit");
      }}>Not a fit</button>
    </SendActions>
  </div>;
}

const Card = memo(function Card({ prospect, sent }: { prospect: Message; sent: (id: string) => void }) {
  return <li className="approval">
    <h3>{prospect.company}</h3>
    {prospect.stage === "ready" ? <><SignalReason id={prospect.id}/><Ready prospect={prospect} sent={sent}/></> : <SentYourself prospect={prospect}/>}
  </li>;
});

// What was just marked as sent stays in its place until you leave the page, so that you can take it back.
export function Yourself({ messages }: { messages: Message[] }) {
  const prospects = useData(data => data.prospects);
  const [marked, setMarked] = useState<readonly string[]>([]);
  const mark = useCallback((id: string) => setMarked(ids => [...ids, id]), []);
  const focus = useFocusAfter<HTMLUListElement>((list, row) =>
    (list.children[row] ?? list.lastElementChild)?.querySelector<HTMLElement>("button:not(.link)"));
  const sent = prospects.filter(row => row.stage === "contacted" && marked.includes(row.id)).filter(hasMessage);
  const rows = [...messages, ...sent].sort((a, b) => a.draft.at - b.draft.at);
  return rows.length > 0 && <><h3>Ready to send yourself</h3>
    <div className="approvals"><ul className="list" {...focus}>{rows.map(row => <Card key={row.id} prospect={row} sent={mark}/>)}</ul></div></>;
}
