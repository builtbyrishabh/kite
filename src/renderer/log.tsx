import { memo, useMemo } from "react";
import type { Notice, Opportunity, Scan } from "../core/model.ts";
import { date, Empty, Row, Section, Time, useActions } from "./ui.tsx";
import { counted } from "./words.ts";
import { useData } from "./workspace.ts";

const Shortlist = memo(function Shortlist({ notice }: { notice: Notice }) {
  const { run, show } = useActions();
  const jobs = useData(data => data.jobs);
  const mode = useData(data => data.mail.mode);
  const recipient = useData(data => data.mail.recipient);
  const busy = useData(data => data.busy);
  const { id, title, at, read, opportunityIds } = notice;
  const live = mode === "live";
  return <article className="shortlist">
    <div className="inline"><h3>{title}</h3>{!read && <span className="state good">New</span>}<span className="spacer"/><Time at={at}/></div>
    {jobs.filter(job => opportunityIds.includes(job.id)).map(job => <Row job={job} key={job.id} action={() => {
      if (!read) void run({ type: "read", id });
      show(job);
    }}/>)}
    <div className="inline wrap">
      {!read && <button className="button" onClick={() => void run({ type: "read", id })}>Mark read</button>}
      <button className="button" disabled={mode === "unavailable" || !!busy} onClick={() => {
        if (!live || confirm(`Email this shortlist to ${recipient}?`)) void run({ type: "digest", id }, live ? "Digest sent" : "Digest simulated. No email sent.");
      }}>{live ? "Email this to me" : "Simulate email digest"}</button>
    </div>
  </article>;
});

function ScanDetails({ scan, open }: { scan: Scan; open: boolean }) {
  return <details className="audit" open={open}>
    <summary>{date(scan.at)} · {scan.state}<span>{counted(scan.total, "listing")} checked · {scan.added} new · {scan.strong} strong</span></summary>
    <div className="audit-columns"><div><h3>Sources</h3>{scan.sources.map(source => <div className="audit-line" key={source.id}>{source.name}
      <span className={source.failed ? "danger-text" : ""}>{source.failed ? "Unavailable" : source.count}</span></div>)}</div>
    <div><h3>Filtered out</h3>{Object.entries(scan.excluded).map(([label, count]) => <div className="audit-line" key={label}>{label}<span>{count}</span></div>)}</div></div>
  </details>;
}

const contacted = new Set<Opportunity["stage"]>(["applied", "pitch", "screening", "reply", "interview", "offer", "paid", "declined"]);
const answered = new Set<Opportunity["stage"]>(["reply", "interview", "offer", "paid"]);

function Sources() {
  const jobs = useData(data => data.jobs);
  const sources = useMemo(() => [...Map.groupBy(jobs, job => job.source.name)].map(([name, rows]) => {
    const at = (stage: Opportunity["stage"]) => rows.filter(job => job.stage === stage).length;
    return { name, tracked: rows.length, contacted: rows.filter(job => contacted.has(job.stage)).length, answered: rows.filter(job => answered.has(job.stage)).length,
      network: at("network"), screening: at("screening"), bounced: at("bounced"), declined: at("declined"), offers: at("offer"), paid: at("paid") };
  }), [jobs]);
  if (!sources.length) return null;
  return <Section title="Outreach by source">
    <div className="list">{sources.map(row => <div className="service" key={row.name}><div className="grow"><strong>{row.name}</strong>
      <p className="muted">{row.tracked} tracked · {row.contacted} contacted · {row.answered} replies or later · {row.network} network · {row.screening} screening · {row.bounced} bounced · {row.declined} declined</p></div>
      <span className="state">{row.offers} offers · {row.paid} paid</span></div>)}</div>
    <p className="footnote">Each live scan tests another board or public hashtag. Replies and interviews carry more weight than matches when choosing which source to revisit.</p>
  </Section>;
}

export function Log() {
  const activity = useData(data => data.activity);
  const shortlists = useData(data => data.inbox).filter(notice => notice.opportunityIds.length);
  const scans = useData(data => data.scans);
  return <>
    <Section title="Work log">{activity.length ? <div className="log log-list">{activity.map(row => <div key={`${row.at} ${row.title} ${row.detail}`} className="log-entry">
      <span className={row.error ? "dot amber" : "dot"} aria-hidden/>
      <div className="grow"><strong>{row.title}</strong><p className="muted">{row.detail}</p></div><Time at={row.at}/></div>)}</div>
      : <p className="muted">Nothing yet. Every scan, draft, check and send is recorded here.</p>}</Section>
    {!!shortlists.length && <Section title="Shortlists"><div className="list">{shortlists.map(notice => <Shortlist key={notice.id} notice={notice}/>)}</div></Section>}
    <Section title="Recent scans">{scans.length ? <div className="list">{scans.slice(0, 7).map((scan, i) => <ScanDetails key={scan.id} scan={scan} open={i === 0}/>)}</div>
      : <Empty title="No scans yet" copy="Run your first search to see which boards answered and why openings were left out."/>}</Section>
    <Sources/>
  </>;
}
