import { ArrowLeft, ArrowUpRight, Clipboard, Plus } from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { Prospect } from "../core/clients/model.ts";
import type { Opportunity } from "../core/model.ts";
import { canPitch, Filters, listed, OpeningForm, OpeningRow, planFor, searchText, useFilter } from "./openings.tsx";
import { BeforeSending } from "./approvals.tsx";
import { Sequence, type OutboxItem } from "./message.tsx";
import { Avatar, Empty, Heading, Section, date, pay, stageLabel, useActions, useKeepFocus } from "./ui.tsx";
import { counted } from "./words.ts";
import { useData } from "./workspace.ts";
import "./clients.css";

const stages = { found: "Found", drafting: "Drafting", ready: "Ready", contacted: "Contacted", replied: "Replied", won: "Won", held: "Held", closed: "Not a fit" };
const filters = { all: "All", ready: "Ready", contacted: "Contacted", replied: "Replied", won: "Won", held: "Held", closed: "Not a fit" };

function projectStage(job: Opportunity) {
  switch (job.stage) {
    case "closed": return "closed";
    case "paid": return "won";
    case "applied": case "pitch": case "network": return "contacted";
    case "new": return job.verificationFailed ? "held" : canPitch(job) ? "ready" : "found";
    case "reply": case "screening": case "interview": case "offer": return "replied";
    default: return "found";
  }
}

function projectDetail(job: Opportunity) {
  const match = job.matches[0]?.bucket;
  return ["Posted project", pay(job), match && (match === "check" ? "Worth checking" : "Strong match"),
    stageLabel[job.stage], date(job.stageAt)].filter(Boolean).join(" · ");
}

const Company = memo(function Company({ client, sent }: { client: Prospect; sent?: number }) {
  const { openClient } = useActions();
  const reply = client.reply?.at;
  const byHand = client.stage === "ready" && client.draft;
  const event = reply && reply > (sent ?? 0) ? "Reply · " + date(reply) : sent ? "Sent · " + date(sent) : "Found · " + date(client.firstSeen);
  return <div className="row-wrap"><button className="job-row" onClick={() => openClient(client.id)}>
    <Avatar company={client.company}/>
    <span className="grow"><strong>{client.company}</strong> <span className="secondary">{client.signal.text}</span>
      {byHand && <small className="client-hold">Send it yourself</small>}
      {client.held && <small className="client-hold">{client.held}</small>}</span>
    <span className="client-event"><span className="state">{stages[client.stage]}</span><small>{event}</small></span>
  </button></div>;
});

export function Clients({ view = "all" }: { view?: string }) {
  const { run, go } = useActions();
  const prospects = useData(data => data.prospects);
  const jobs = useData(data => data.jobs);
  const outbox = useData(data => data.outbox);
  const busy = useData(data => data.busy);
  const paused = useData(data => data.paused);
  const enabled = useData(data => data.settings.clients.enabled);
  const last = useData(data => data.clientRun);
  const byHand = last?.byHand ?? 0;
  const address = useData(data => data.settings.clients.address);
  const automatic = useData(({ settings: { agents } }) =>
    [agents.researcher, agents.writer, agents.reviewer].every(agent => agent.autonomy === "automatic"));
  const { needle, input, clear } = useFilter("Clients");
  const [adding, add] = useState(false);
  const { rows, counts } = useMemo(() => {
    const sent = new Map<string, number>();
    for (const { owner, sent: receipts } of outbox) {
      const at = receipts.at(-1)?.at;
      if (owner.type === "prospect" && at) sent.set(owner.id, Math.max(at, sent.get(owner.id) ?? 0));
    }
    const counts: Record<string, number> = {};
    function include(stage: string) {
      if (stage !== "closed") counts.all = (counts.all ?? 0) + 1;
      counts[stage] = (counts[stage] ?? 0) + 1;
      return view === "all" ? stage !== "closed" : stage === view;
    }
    const companies = prospects.filter(p => (!needle || [p.company, p.website, p.signal.text, p.research?.need]
      .join(" ").toLowerCase().includes(needle)) && include(p.stage));
    const projects = jobs.filter(job => job.source.id !== "application-record" && planFor(job).project &&
      (job.stage === "closed" || listed(job) || job.verificationFailed) && searchText(job).includes(needle) && include(projectStage(job)));
    const rows = companies.map(p => <Company key={p.id} client={p} sent={sent.get(p.id)}/>);
    for (const job of projects) {
      const pitch = canPitch(job);
      const label = pitch ? job.introduction ? "View pitch" : "Plan pitch" : "View project";
      rows.push(<OpeningRow job={job} key={job.id} detail={projectDetail(job)} label={label} tab={pitch ? "Contact" : undefined}/>);
    }
    return { counts, rows };
  }, [prospects, jobs, outbox, view, needle]);
  return <>
    <Heading title="Clients">
      {input}
      <div className="inline client-actions">
        <button className="button" onClick={() => add(true)}><Plus size={15} aria-hidden/>Add a client</button>
        <button className="primary" disabled={!!busy || paused} onClick={() => void run({ type: "findClients" })}>Find clients now</button>
      </div>
    </Heading>
    {adding && <OpeningForm close={() => add(false)} initial={{ project: true, title: "", url: "" }}/>}
    {paused ? <button className="link" onClick={() => go("Today")}>Kite is paused. Resume on Today</button> :
      !enabled ? <button className="link" onClick={() => go("You", "business")}>Turn on client finding in You</button> :
      last && <p className="muted">Last search · {date(last.at)} · {last.state} · {counted(last.ready - byHand, "email")}
        {byHand > 0 && " and " + counted(byHand, "message") + " to send yourself"} · {last.held} held</p>}
    {last?.full && <p className="warning">Five messages are still unsent. Review them on{" "}
      <button className="link" onClick={() => go("Today")}>Today</button> before Kite looks for more companies.</p>}
    {last?.collected && !address && <div className="warning stack">
      <p>Add your postal address so Kite can prepare emails. You can still send messages yourself.</p>
      <details><summary className="link">Add your postal address</summary><BeforeSending address mailbox={false}/></details>
    </div>}
    {!automatic && <p>Client searches won’t start on their own. Set Researcher, Writer and Reviewer to automatic in{" "}
      <button className="link" onClick={() => go("Team")}>Team</button>.</p>}
    <Filters page="Clients" view={view} tabs={filters} counts={counts} total={rows.length}/>
    {rows.length ? <div className="list">{rows}</div> :
      needle ? <Empty title="No matching clients" copy="Try a different name, title or skill.">
        <button className="button" onClick={clear}>Clear filters</button></Empty> :
      <Empty title={view === "all" ? "No clients yet" : "No clients in this stage"}
        copy="Find clients now or add a project from a public listing.">
        <button className="button" onClick={() => go("You", "clients")}>Search the web</button>
        <button className="button" onClick={() => go("Team", "log")}>See exclusions</button>
      </Empty>}
  </>;
}

function Timeline({ client, messages }: { client: Prospect; messages: OutboxItem[] }) {
  const events = [{ at: client.firstSeen, label: "Found on " + client.source.name },
    ...messages.flatMap(item => item.sent.map(({ at }, i) => ({ at, label:
      item.kind === "reply" ? "Sent your answer" : i ? "Sent follow-up " + i : "Sent the pitch" })))];
  if (client.draft) events.push({ at: client.draft.at, label: "Prepared your message" });
  if (client.reply) events.push({ at: client.reply.at, label: "Received a reply" });
  return <Section title="Timeline"><ol className="client-history">
    {events.sort((a, b) => b.at - a.at).map(({ at, label }, i) => <li key={i}><small>{date(at)}</small> {label}</li>)}
  </ol></Section>;
}

export function ClientPage({ prospect: client, back }: { prospect: Prospect; back: () => void }) {
  const { run, go, toast } = useActions();
  const busy = useData(data => data.busy);
  const { id, signal, research, contact, stage, reply, decide } = client;
  const draft = client.draft;
  const ready = stage === "ready" && draft;
  const recipient = contact && "to" in contact ? contact.to : undefined;
  const messages = useData(data => data.outbox).filter(item => item.owner.type === "prospect" && item.owner.id === id);
  function link(target: "website" | "signal" | "contact", label: string) {
    return <button className="link"
      onClick={() => void run({ type: "openProspect", id, target })}>{label}<ArrowUpRight size={14} aria-hidden/></button>;
  }
  const openContact = link("contact", contact ? "Open contact page" : "Open website");
  function recordContact() {
    if (!draft && !confirm("Record that you contacted this company yourself? Kite won’t email them. This can’t be undone.")) return;
    void run({ type: "prospect", id, stage: "contacted" }, "Contact recorded");
  }
  function mark(stage: "won" | "closed") {
    if (confirm(`Mark ${client.company} as ${stages[stage].toLowerCase()}? This stops any remaining emails.`))
      void run({ type: "prospect", id, stage });
  }
  function message(item: OutboxItem) {
    return <Section key={item.id} title={item.kind === "reply" ? "Your answer" : "Pitch"}><div className="stack">
      {item.id === client.answer && !!decide?.length && <div className="panel"><strong>For you to decide</strong>
        <ul className="bullets">{decide.map((point, i) => <li key={i}>{point}</li>)}</ul></div>}
      <Sequence item={item}/>
      {item.state === "waiting" && <button className="link" onClick={() => go("Today")}>Review for approval on Today</button>}
    </div></Section>;
  }
  return <div className="client-page stack" {...useKeepFocus<HTMLDivElement>()}>
    <div className="inline wrap"><button className="link" onClick={back}><ArrowLeft size={15} aria-hidden/>Back</button>
      <span className="spacer"/><span className="state">{stages[stage]}</span>
      {stage !== "won" && <button className="button" disabled={!!busy} onClick={() => mark("won")}>Won</button>}
      {stage !== "closed" && <button className="button" disabled={!!busy} onClick={() => mark("closed")}>Not a fit</button>}
    </div>
    <Heading title={client.company}>{link("website", client.website)}</Heading>
    {client.held && <div className="warning stack"><p>{client.held}</p>
      <div className="inline wrap">
        {openContact}
        {stage === "held" && <button className="button" disabled={!!busy} onClick={recordContact}>I sent it</button>}
        {(stage === "held" || stage === "replied") && <button className="button" disabled={!!busy}
          onClick={() => void run({ type: "prospect", id, stage: "found" }, "Kite will try again on the next search.")}>Try again</button>}
      </div>
    </div>}
    <div className="two-pane">
      <div className="stack">
        {reply && <Section title="Their reply"><small>{reply.from !== recipient && reply.from + " · "}{date(reply.at)}</small><blockquote className="mail-body">{reply.text}</blockquote></Section>}
        {messages.filter(item => item.kind === "reply").map(message)}
        {draft && <Section title={ready ? "Ready to send yourself" : "Your message"}>
          <div className="stack">
            {client.manual && <p className="muted">{client.manual}</p>}
            {ready && <div className="inline wrap">
              <button className="primary" onClick={async () => {
                try { await navigator.clipboard.writeText(draft.body); toast("Message copied"); }
                catch { toast("Couldn’t copy. Select the message and copy it yourself.", true); }
              }}><Clipboard size={15} aria-hidden/>Copy</button>
              {openContact}
              <button className="button" disabled={!!busy} onClick={recordContact}>I sent it</button>
            </div>}
            {stage === "contacted" && <div className="inline wrap">You marked this message as sent.
              <button className="link" disabled={!!busy}
                onClick={() => void run({ type: "prospect", id, stage: "ready" }, "Message returned to Ready")}>Undo</button>
            </div>}
            <div className="mail"><strong>{draft.subject}</strong><p className="mail-body">{draft.body}</p></div>
          </div>
        </Section>}
        <Section title="Why now">
          <p>{signal.text}</p>{link("signal", client.source.name)} <small>{date(Date.parse(signal.at))} · {signal.url}</small>
        </Section>
        {research && <Section title="What they may need">
          <p>{research.need}</p><blockquote>{research.quote}</blockquote><small>{research.page}</small>
        </Section>}
        {messages.filter(item => item.kind !== "reply").map(message)}
      </div>
      <aside className="aside">
        {contact && <div className="panel stack"><h2>Contact</h2>
          {"to" in contact && <strong>{contact.to}</strong>}<small>{"to" in contact ? contact.page : contact.form}</small>
          {!client.held && !ready && openContact}</div>}
        <Timeline client={client} messages={messages}/>
      </aside>
    </div>
  </div>;
}
