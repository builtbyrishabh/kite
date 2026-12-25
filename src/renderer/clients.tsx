import { ArrowLeft, ArrowUpRight, Plus } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { projectOpening } from "../core/approach.ts";
import type { Prospect } from "../core/clients/model.ts";
import type { Opportunity } from "../core/model.ts";
import { type ListProps, canPitch, Filters, listed, OpeningForm, OpeningRow, Results, searchText, useFilter } from "./openings.tsx";
import { AddressForm } from "./approvals.tsx";
import { MailText, Sequence, type OutboxItem } from "./message.tsx";
import { headingOf, useFocusAfter } from "./focus.ts";
import { hasMessage } from "./queue.ts";
import { Avatar, Empty, Heading, Section, date, pay, stageLabel, useActions } from "./ui.tsx";
import { counted, displaySite } from "./words.ts";
import { useData } from "./workspace.ts";
import { ContactPage, SendActions, SentYourself } from "./yourself.tsx";
import "./clients.css";

const stages = { found: "Found", drafting: "Drafting", ready: "Ready", contacted: "Contacted", replied: "Replied", won: "Won", held: "Held", closed: "Not a fit" };
const filters = { all: "All", projects: "Projects", ready: "Ready", contacted: "Contacted", replied: "Replied", won: "Won", held: "Held", closed: "Not a fit" };

function projectStage(job: Opportunity) {
  switch (job.stage) {
    case "bounced": return "held";
    case "declined": case "closed": return "closed";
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
  return <div className="row-wrap" data-id={client.id}><button className="job-row" onClick={() => openClient(client.id)}>
    <Avatar company={client.company}/>
    <span className="grow"><strong>{client.company}</strong> <span className="secondary">{displaySite(client.signal.text)}</span>
      {byHand && <small className="client-hold">Send it yourself</small>}
      {client.held && <small className="client-hold">{client.held}</small>}</span>
    <span className="client-event"><span className="state">{stages[client.stage]}</span><small>{event}</small></span>
  </button></div>;
});

export function Clients({ view = "all", list }: ListProps) {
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
  const { needle, input, clear, afterRemoval } = useFilter("Clients", list);
  const [adding, add] = useState(false);
  const { rows, counts, sent } = useMemo(() => {
    const sent = new Map<string, number>();
    for (const { owner, sent: receipts } of outbox) {
      const at = receipts.at(-1)?.at;
      if (owner.type === "prospect" && at) sent.set(owner.id, Math.max(at, sent.get(owner.id) ?? 0));
    }
    const counts: Record<string, number> = {};
    function include(stage: string, project = false) {
      if (project && stage !== "closed") counts.projects = (counts.projects ?? 0) + 1;
      if (stage !== "closed") counts.all = (counts.all ?? 0) + 1;
      counts[stage] = (counts[stage] ?? 0) + 1;
      return view === "projects" ? project && stage !== "closed" : view === "all" ? stage !== "closed" : stage === view;
    }
    const companies = prospects.filter(p => (!needle || [p.company, p.website, p.signal.text, p.research?.need]
      .join(" ").toLowerCase().includes(needle)) && include(p.stage));
    const projects = jobs.filter(job => job.source.id !== "application-record" && projectOpening(job) &&
      (job.stage === "closed" || listed(job) || job.verificationFailed) && searchText(job).includes(needle) && include(projectStage(job), true));
    return { counts, rows: [...companies, ...projects], sent };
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
      last && <p className="muted client-search">Last search · {date(last.at)} · {last.state} · {counted(last.ready - byHand, "email")}
        {byHand > 0 && " and " + counted(byHand, "message") + " to send yourself"} · {last.held} held</p>}
    {last?.full && <div className="warning"><p>Five messages are still unsent. Review them on{" "}
      <button className="link client-link" onClick={() => go("Today")}>Today</button> before Kite looks for more companies.</p></div>}
    {!!last?.waitingForAddress && !address && <div className="warning stack">
      <p>{counted(last.waitingForAddress, "company is", "companies are")} waiting for your postal address. Until then, Kite prepares messages you send yourself.</p>
      <AddressForm/>
    </div>}
    {!automatic && <p>Client searches won’t start on their own. Set Researcher, Writer and Reviewer to automatic in{" "}
      <button className="link" onClick={() => go("Team")}>Team</button>.</p>}
    <Filters page="Clients" view={view} tabs={filters} counts={counts} total={rows.length}/>
    <div {...afterRemoval}>{rows.length ? <Results key={JSON.stringify([view, needle])} list={list} rows={rows} render={row => {
      if ("signal" in row) return <Company key={row.id} client={row} sent={row.contactedAt ?? sent.get(row.id)}/>;
      const pitch = canPitch(row);
      const label = pitch ? row.introduction ? "View pitch" : "Plan pitch" : "View project";
      return <OpeningRow job={row} key={row.id} detail={projectDetail(row)} label={label} tab={pitch ? "Contact" : undefined}/>;
    }}/> :
      needle ? <Empty title="No matching clients" copy="Try a different name, title or skill.">
        <button className="button" onClick={clear}>Clear filters</button></Empty> :
      <Empty title={view === "all" ? "No clients yet" : "No clients in this stage"}
        copy="Find clients now or add a project from a public listing.">
        <button className="button" onClick={() => go("You", "clients")}>Search the web</button>
        <button className="button" onClick={() => go("Team", "log")}>See exclusions</button>
      </Empty>}</div>
  </>;
}

function Timeline({ client, messages }: { client: Prospect; messages: OutboxItem[] }) {
  const events = [{ at: client.firstSeen, label: "Found on " + client.source.name },
    ...messages.flatMap(item => item.sent.map(({ at }, i) => ({ at, label:
      item.kind === "reply" ? "Sent your answer" : i ? "Sent follow-up " + i : "Sent the pitch" })))];
  if (client.contactedAt) events.push({ at: client.contactedAt, label: "You sent the message" });
  if (client.draft) events.push({ at: client.draft.at, label: "Prepared your message" });
  if (client.reply) events.push({ at: client.reply.at, label: "Received a reply" });
  return <Section title="Timeline"><ol className="client-history">
    {events.sort((a, b) => b.at - a.at).map(({ at, label }, i) => <li key={i}><small>{date(at)}</small> {label}</li>)}
  </ol></Section>;
}

export function ClientPage({ prospect: client, back }: { prospect: Prospect; back: () => void }) {
  const { run, go } = useActions();
  const busy = useData(data => data.busy);
  const { id, signal, research, contact, stage, reply, decide } = client;
  const own = hasMessage(client) ? client : undefined;
  const ready = stage === "ready" && !!own;
  const recipient = contact && "to" in contact ? contact.to : undefined;
  const messages = useData(data => data.outbox).filter(item => item.owner.type === "prospect" && item.owner.id === id);
  // A second answer could reach them twice.
  const unconfirmed = messages.some(item => item.id === client.answer && item.unconfirmedAt !== undefined);
  function link(target: "website" | "signal", label: string) {
    return <button className="link"
      onClick={() => void run({ type: "openProspect", id, target })}>{label}<ArrowUpRight size={14} aria-hidden/></button>;
  }
  function recordContact() {
    if (!own && !confirm("Record that you contacted this company yourself? Kite won’t email them. This can’t be undone.")) return;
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
      <Sequence item={item}>
        <button className="link client-link" onClick={() => go("Today")}>Review for approval on Today</button>
      </Sequence>
    </div></Section>;
  }
  return <div className="client-page stack" {...useFocusAfter<HTMLDivElement>(headingOf, true)}>
    <div className="inline wrap"><button className="link" onClick={back}><ArrowLeft size={15} aria-hidden/>Back</button>
      <span className="spacer"/><span className="state">{stages[stage]}</span>
      {stage !== "won" && <button className="button" onClick={() => mark("won")}>Won</button>}
      {stage !== "closed" && <button className="button" onClick={() => mark("closed")}>Not a fit</button>}
    </div>
    <Heading title={client.company}>{link("website", displaySite(client.website))}</Heading>
    {client.held && <div className="warning stack"><p>{client.held}</p>
      <div className="inline wrap">
        <ContactPage prospect={client}/>
        {stage === "held" && <button className="button" onClick={recordContact}>I sent it</button>}
        {(stage === "held" || (stage === "replied" && !unconfirmed)) && <button className="button" disabled={!!busy}
          onClick={() => void run({ type: "prospect", id, stage: "found" }, "Kite will try again on the next search.")}>Try again</button>}
      </div>
    </div>}
    <div className="two-pane">
      <div className="stack">
        {reply && <Section title="Their reply"><small>{reply.from !== recipient && reply.from + " · "}{date(reply.at)}</small><blockquote className="mail-body">{reply.text}</blockquote></Section>}
        {messages.filter(item => item.kind === "reply").map(message)}
        {own && <Section title={ready ? "Ready to send yourself" : "Your message"}>
          <div className="stack">
            {client.manual && <p className="muted">{client.manual}</p>}
            {ready && <SendActions prospect={own}/>}
            {stage === "contacted" && <SentYourself prospect={own}/>}
            <div className="mail"><MailText {...own.draft}/></div>
          </div>
        </Section>}
        {messages.filter(item => item.kind !== "reply").map(message)}
        <Section title="Why now">
          <p>{displaySite(signal.text)}</p>{link("signal", client.source.name)} <small>{date(Date.parse(signal.at))} · {displaySite(signal.url)}</small>
        </Section>
        {research && <Section title="What they may need">
          <p>{research.need}</p><blockquote>{research.quote}</blockquote><small>{displaySite(research.page)}</small>
        </Section>}
      </div>
      <aside className="aside">
        {contact && <div className="panel stack"><h2>Contact</h2>
          {"to" in contact && <strong>{contact.to}</strong>}<small>{displaySite("to" in contact ? contact.page : contact.form)}</small>
          {!client.held && !ready && <ContactPage prospect={client}/>}</div>}
        <Timeline client={client} messages={messages}/>
      </aside>
    </div>
  </div>;
}
