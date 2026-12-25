import { ArrowLeft, ArrowUpRight, Plus } from "lucide-react";
import { memo, useMemo, useState } from "react";
import type { Prospect } from "../core/clients/model.ts";
import { canPrepare } from "../core/freshness.ts";
import { listed, OpeningForm, OpeningRow, planFor } from "./jobs.tsx";
import { Sequence, type OutboxItem } from "./message.tsx";
import { Avatar, Empty, Heading, Section, date, useActions } from "./ui.tsx";
import { useData } from "./workspace.ts";
import "./clients.css";

const stages = { found: "Found", drafting: "Drafting", ready: "Ready", contacted: "Contacted", replied: "Replied", won: "Won", held: "Held", closed: "Not a fit" };
const filters = ["All", "Ready", "Contacted", "Replied", "Won", "Held"];

const Company = memo(function Company({ client, sent }: { client: Prospect; sent?: number }) {
  const { openClient } = useActions();
  const reply = client.reply?.at;
  const event = reply && reply > (sent ?? 0) ? "Reply · " + date(reply) : sent ? "Sent · " + date(sent) : "Found · " + date(client.firstSeen);
  return <div className="row-wrap"><button className="job-row" onClick={() => openClient(client.id)}>
    <Avatar company={client.company}/>
    <span className="grow"><strong>{client.company}</strong><span className="secondary">{client.signal.text}</span>
      {client.held && <small className="client-hold">{client.held}</small>}</span>
    <span className="client-event"><span className="state">{stages[client.stage]}</span><small>{event}</small></span>
  </button></div>;
});

export function Clients() {
  const { run, go } = useActions();
  const prospects = useData(data => data.prospects);
  const jobs = useData(data => data.jobs);
  const outbox = useData(data => data.outbox);
  const busy = useData(data => data.busy);
  const paused = useData(data => data.paused);
  const enabled = useData(data => data.settings.clients.enabled);
  const last = useData(data => data.clientRun);
  const [filter, select] = useState("All");
  const [adding, add] = useState(false);
  const rows = useMemo(() => {
    const sent = new Map<string, number>();
    for (const { owner, sent: receipts } of outbox) {
      const at = receipts.at(-1)?.at;
      if (owner.type === "prospect" && at) sent.set(owner.id, Math.max(at, sent.get(owner.id) ?? 0));
    }
    const companies = prospects.filter(p => filter === "All" || stages[p.stage] === filter);
    const projects = jobs.filter(job => {
      const plan = planFor(job);
      if (job.source.id === "application-record" || !plan.project) return false;
      if (filter === "All") return listed(job);
      if (filter === "Ready") return canPrepare(job, Date.now()) && !job.hold && plan.directAllowed && plan.limit !== "personal";
      if (filter === "Held") return job.stage === "new" && !!(job.hold || job.verificationFailed);
      if (filter === "Won") return job.stage === "paid";
      return (filter === "Contacted" ? ["pitch", "applied", "network"] : ["reply", "screening", "interview", "offer"]).includes(job.stage);
    });
    return [...companies.map(p => <Company key={p.id} client={p} sent={sent.get(p.id)}/>),
      ...projects.map(job => <OpeningRow job={job} key={job.id} view="projects"/>)];
  }, [prospects, jobs, outbox, filter]);
  return <>
    <Heading title="Clients">
      <div className="inline wrap">
        <button className="button" onClick={() => add(true)}><Plus size={15} aria-hidden/>Add a client</button>
        <button className="primary" disabled={!!busy || paused} onClick={() => void run({ type: "findClients" })}>Find clients now</button>
      </div>
    </Heading>
    {adding && <OpeningForm close={() => add(false)} initial={{ project: true, title: "", url: "" }}/>}
    {paused ? <button className="link" onClick={() => go("Today")}>Kite is paused. Resume on Today</button> :
      !enabled ? <button className="link" onClick={() => go("You", "business")}>Turn on client finding in You</button> :
      last && <p className="muted">Last search · {date(last.at)} · {last.state} · {last.ready} ready · {last.held} held</p>}
    <div className="tabs">{filters.map(name => <button key={name} aria-pressed={name === filter} onClick={() => select(name)}>{name}</button>)}</div>
    {rows.length ? <div className="list">{rows}</div> :
      <Empty title={filter === "All" ? "No clients yet" : "No clients in this stage"}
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
  if (client.reply) events.push({ at: client.reply.at, label: "Received a reply" });
  return <Section title="Timeline"><ol className="client-history">
    {events.sort((a, b) => b.at - a.at).map(({ at, label }, i) => <li key={i}><small>{date(at)}</small> {label}</li>)}
  </ol></Section>;
}

export function ClientPage({ prospect: client, back }: { prospect: Prospect; back: () => void }) {
  const { run, go } = useActions();
  const demo = useData(data => data.demo);
  const busy = useData(data => data.busy);
  const { id, signal, research, contact, stage, reply, decide } = client;
  const messages = useData(data => data.outbox).filter(item => item.owner.type === "prospect" && item.owner.id === id);
  function link(target: "website" | "signal" | "contact", label: string) {
    return <button className="link" disabled={demo} title={demo ? "Sample links stay offline" : undefined}
      onClick={() => void run({ type: "openProspect", id, target })}>{label}<ArrowUpRight size={14} aria-hidden/></button>;
  }
  function mark(stage: "won" | "closed") {
    if (confirm(`Mark ${client.company} as ${stages[stage].toLowerCase()}? This stops any remaining emails.`))
      void run({ type: "prospect", id, stage });
  }
  return <div className="client-page">
    <div className="inline wrap"><button className="link" onClick={back}><ArrowLeft size={15} aria-hidden/>Back</button>
      <span className="spacer"/><span className="state">{stages[stage]}</span>
      {stage !== "won" && <button className="button" disabled={!!busy} onClick={() => mark("won")}>Won</button>}
      {stage !== "closed" && <button className="button" disabled={!!busy} onClick={() => mark("closed")}>Not a fit</button>}
    </div>
    <Heading title={client.company}>{link("website", client.website)}</Heading>
    {client.held && <p className="warning">{client.held}</p>}
    <div className="two-pane">
      <div className="stack">
        <Section title="Why now">
          <p>{signal.text}</p>{link("signal", client.source.name)} <small>{date(Date.parse(signal.at))} · {signal.url}</small>
        </Section>
        {research && <Section title="What they may need">
          <p>{research.need}</p><blockquote>{research.quote}</blockquote><small>{research.page}</small>
        </Section>}
        {reply && <Section title="Their reply"><small>{date(reply.at)}</small><blockquote className="mail-body">{reply.text}</blockquote></Section>}
        {messages.sort((a, b) => b.createdAt - a.createdAt).map(item =>
          <Section key={item.id} title={item.kind === "reply" ? "Your answer" : "Pitch"}>
            {item.id === client.answer && !!decide?.length && <div className="panel"><strong>For you to decide</strong>
              <ul className="bullets">{decide.map((point, i) => <li key={i}>{point}</li>)}</ul></div>}
            <Sequence item={item}/>
            {item.state === "waiting" && <button className="link" onClick={() => go("Today")}>Review for approval on Today</button>}
          </Section>)}
      </div>
      <aside className="aside">
        {contact && <div className="panel stack"><h2>Contact</h2>
          {"to" in contact && <strong>{contact.to}</strong>}<small>{"to" in contact ? contact.page : contact.form}</small>
          {link("contact", "Open contact page")}</div>}
        <Timeline client={client} messages={messages}/>
      </aside>
    </div>
  </div>;
}
