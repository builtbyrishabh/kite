import { stale } from "../core/freshness.ts";
import { useState } from "react";
import { ArrowRight, CloudMoon, CloudSun, Search as Magnifier, Sun, TriangleAlert } from "lucide-react";
import type { Opportunity } from "../core/model.ts";
import { Avatar, Empty, FitLabel, Heading, More, Row, Save, Section, Time, date, pay, since, useKite, stageLabel } from "./ui.tsx";

export function current(j: Opportunity) {
  return j.stage === "new" && j.matches.length > 0 && !stale(j, Date.now());
}

function Card({ job }: { job: Opportunity }) {
  const { show } = useKite();
  const fit = job.matches[0]!;
  return <article className="match">
    <button className="cover" onClick={() => show(job)} aria-label={`Open ${job.company} opportunity`}/>
    <div className="inline"><Avatar company={job.company}/><strong className="truncate">{job.company}</strong>
      <span className="origin">{job.source.name.split(" · ")[0]}</span><Save job={job}/></div>
    <h3>{job.title}</h3>
    <div className="secondary">{pay(job)} · {job.location || job.workMode}</div>
    <div className="tech truncate">{fit.skills.slice(0, 4).join(" · ")}</div>
    {job.notes && <div className="card-note">{job.notes.split("\n")[0]}</div>}
    <div className="card-footer"><FitLabel job={job}/>
      {job.draft && <button className="button read-note" onClick={() => show(job, true)}>{job.review?.verdict === "pass" ? "Read draft" : "Review draft"}<ArrowRight size={14}/></button>}
    </div>
  </article>;
}

export function Today() {
  const { data, go, show, run } = useKite();
  const { jobs, settings, scans, nextScan, busy } = data;
  const latest = scans[0];
  const active = jobs.filter(current);
  const best = active.filter(job => job.matches[0]?.bucket === "strong");
  const questions = active.filter(job => job.matches[0]?.bucket === "check");
  const tasks = jobs.filter(job => job.stage === "reply" || job.stage === "interview" ||
    (job.stage === "applied" && Date.now() - job.stageAt > 6 * 86_400_000));
  const ready = active.filter(job => job.review?.verdict === "pass").length;
  const hour = new Date().getHours();
  const Weather = hour < 6 || hour >= 18 ? CloudMoon : hour < 12 ? Sun : CloudSun;
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const first = settings.profile.name.split(" ")[0];
  const briefing = !latest ? "Your search is ready. Start the first scan when you’re ready."
    : latest.state === "running" ? "Checking your sources and screening the results."
    : latest.state === "failed" ? "I couldn’t refresh the boards. Your saved work is here."
    : questions.length ? "A few openings need a closer look before you apply." : "No new matches yet. I’ll keep your filters in place.";
  const banner = best.length && latest?.state !== "running" && latest?.state !== "failed"
    ? [best.length === 1 ? "One strong match" : best.length + " strong matches",
      questions.length ? questions.length + " worth checking" : "", ready ? ready + (ready === 1 ? " reviewed draft" : " reviewed drafts") : ""].filter(Boolean).join(" · ") : briefing;
  return <>
    <div className="hero">
      <div className="dateline"><Weather size={16}/>{new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</div>
      <h1>{greeting}, {first}.</h1><p>{banner}</p>
    </div>
    {latest?.sources.some(s => s.failed) && <button className="attention" onClick={() => go("Activity")}><TriangleAlert size={16}/> Some boards didn’t refresh. See the scan details.<ArrowRight size={15}/></button>}
    {!!tasks.length && <Section title="Follow-ups" count={tasks.length} action={<More label="View pipeline" onClick={() => go("Opportunities", "pipeline")}/>}>
      <div className="list">{tasks.slice(0, 3).map(job => {
        const label = job.stage === "reply" ? "Review reply" : job.stage === "interview" ? "Prepare" : "Follow up";
        return <Row key={job.id} job={job} label={label} subtitle={`${job.title} · ${stageLabel[job.stage]} ${since(job.stageAt)}`}/>;
      })}</div>
    </Section>}
    <Section title="Top matches" count={best.length} action={<More onClick={() => go("Opportunities", "strong")}/>}>
      {best.length ? <div className={`cards count-${Math.min(best.length, 3)}`}>{best.slice(0, 3).map(job => <Card job={job} key={job.id}/>)}</div>
        : <Empty title={busy || "No strong matches yet"} copy={latest ? "Only jobs that clear all your filters appear here." : "Kite will check the boards using your search criteria."}>
          <button className="button" onClick={() => go("Searches")}>Edit searches</button>
          <button className="primary" disabled={Boolean(busy)} onClick={() => void run({ type: "scan" })}>Search now</button>
        </Empty>}
    </Section>
    {!!questions.length && <Section title="Worth checking" count={questions.length} action={<More onClick={() => go("Opportunities", "check")}/>}>
      <div className="list">{questions.sort((a, b) => Number(!!b.draft) - Number(!!a.draft)).slice(0, 3).map(j => <Row key={j.id} job={j}
        subtitle={`${j.title} · ${j.matches[0]?.concerns[0]}`} label={j.draft ? "View draft" : "See details"} action={() => show(j, !!j.draft)}/>)}</div>
    </Section>}
    {latest && <button className="scan-note" onClick={() => go("Activity")}>
      {latest.total} listings checked {since(latest.at)}. {nextScan ? `Next scan ${date(nextScan)}.` : "Scheduled scans are paused."} <ArrowRight size={14}/>
    </button>}
  </>;
}

export function Jobs({ saved, initial }: { saved: boolean; initial?: string }) {
  const { data, go } = useKite();
  const [filter, setFilter] = useState(initial ?? "all");
  const [query, setQuery] = useState("");
  const all = data.jobs.filter(j => !saved || j.saved);
  const tabs = [
    ["all", "All"], ["strong", "Strong"], ["check", "Worth checking"], ["drafts", "Drafts"], ["pipeline", "Pipeline"], ["closed", "Dismissed"],
  ] as const;
  const rows = all.filter(job => {
    if (!`${job.company} ${job.title} ${job.location} ${job.matches.flatMap(m => m.skills).join(" ")}`.toLowerCase().includes(query.toLowerCase())) return false;
    if (filter === "closed") return job.stage === "closed";
    if (job.stage === "closed") return false;
    if (filter === "pipeline") return job.stage !== "new" || Boolean(job.draft);
    if (filter === "drafts") return Boolean(job.draft);
    if (filter === "all") return saved || current(job) || job.stage !== "new" || job.saved || job.draft;
    return current(job) && (filter === job.matches[0]?.bucket || job.matches.some(m => m.searchId === filter));
  });
  return <>
    <Heading title={saved ? "Saved" : "Opportunities"} copy={saved ? "Openings you bookmarked for later." : "From your first shortlist through to an offer."}>
      <label className="filter-input"><Magnifier size={16}/><input aria-label="Filter opportunities" placeholder="Company, skill or title" value={query} onChange={e => setQuery(e.target.value)}/></label>
    </Heading>
    <div className="tabs">{tabs.map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
    <Section title={tabs.find(([t]) => filter === t)?.[1] ?? data.settings.searches.find(s => s.id === filter)?.name ?? "Results"} count={rows.length}>
      {rows.length ? <div className="list">{rows.map(job => <div className="row-wrap" key={job.id}><Row job={job}/><Save job={job}/></div>)}</div>
        : <Empty title="No openings here" copy={saved ? "Bookmark a role on the Today page to keep it here." : "Try another filter or refine your searches."}>
          <button className="button" onClick={() => go(saved ? "Today" : "Searches")}>{saved ? "Go to Today" : "Edit searches"}</button>
        </Empty>}
    </Section>
  </>;
}

export function Inbox() {
  const { data, run, show, go } = useKite();
  return <>
    <Heading title="Inbox" copy="Your shortlists and alerts, kept on this device."><button className="button" onClick={() => go("Connections")}>Notifications</button></Heading>
    {!data.inbox.length && <Empty title="Nothing new yet" copy="You’ll see a digest when a new opening clears your filters."/>}
    {data.inbox.map(item => <section key={item.id} className="panel notice">
      <div className="inline"><h2>{item.title}</h2>{!item.read && <span className="state good">New</span>}<span className="spacer"/><Time at={item.at}/></div>
      {item.opportunityIds.map(id => {
        const job = data.jobs.find(j => j.id === id);
        return job && <Row job={job} key={id} action={() => { if (!item.read) void run({ type: "read", id: item.id }); show(job); }}/>;
      })}
      <div className="inline">
        {!item.read && <button className="button" onClick={() => void run({ type: "read", id: item.id })}>Mark read</button>}
        <button className="button" disabled={data.mail.mode === "unavailable" || !!data.busy} onClick={() => {
          if (data.mail.mode !== "live" || confirm(`Email this shortlist to ${data.mail.recipient}?`))
            void run({ type: "digest", id: item.id }, data.mail.mode === "live" ? "Digest sent" : "Digest simulated. No email sent.");
        }}>{data.mail.mode === "live" ? "Email this to me" : "Simulate email digest"}</button>
      </div>
    </section>)}
  </>;
}

export function Activity() {
  const { data } = useKite();
  return <>
    <Heading title="Activity" copy="See which sources responded, why openings were filtered out and what each specialist did."/>
    <Section title="Recent scans">
      {!!data.scans.length ? <div className="list">{data.scans.slice(0, 7).map((scan, i) => <details className="audit" open={i === 0} key={scan.id}>
        <summary>{date(scan.at)} · {scan.state}<span>{scan.total} checked · {scan.added} new · {scan.strong} strong</span></summary>
        <div className="audit-columns"><div><h3>Sources</h3>{scan.sources.map(s => <div className="audit-line" key={s.id}>{s.name}<span className={s.failed ? "danger-text" : ""}>{s.failed ? "Unavailable" : s.count}</span></div>)}</div>
        <div><h3>Filtered out</h3>{Object.entries(scan.excluded).map(([label, count]) => <div className="audit-line" key={label}>{label}<span>{count}</span></div>)}</div></div>
      </details>)}</div> : <Empty title="No scans yet" copy="Run your first search to see source health and filtering decisions."/>}
    </Section>
    <Section title="Work log"><div className="log">{data.activity.map((e, i) => <div key={i} className="log-entry"><span className={e.error ? "dot amber" : "dot"}/>
      <div className="grow"><strong>{e.title}</strong><p className="muted">{e.detail}</p></div><Time at={e.at}/></div>)}</div></Section>
  </>;
}
