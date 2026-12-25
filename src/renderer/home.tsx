import { approach } from "../core/approach.ts";
import { canPrepare, followUpDue, stale } from "../core/freshness.ts";
import { useMemo, useState } from "react";
import { ArrowRight, CloudMoon, CloudSun, Plus, Search as Magnifier, Sun, TriangleAlert } from "lucide-react";
import { channels, type Opportunity } from "../core/model.ts";
import { existingOpening, publicOpeningUrl } from "../core/opening-key.ts";
import { Avatar, Empty, FitLabel, Heading, More, Row, Save, Section, Sheet, Time, date, pay, since, sourceLabel, useKite, stageLabel } from "./ui.tsx";

export function current(j: Opportunity) {
  return j.stage === "new" && j.matches.length > 0 && !stale(j, Date.now());
}

function hasWork(job: Opportunity) {
  return Boolean(job.draft || job.materials || job.hold || job.introduction || job.followUp || job.introPending);
}

function reviewed(job: Opportunity) {
  return !job.hold && (job.materials ? job.materials.review : job.review)?.verdict === "pass";
}

function draftTab(job: Opportunity) {
  if (job.draft || job.materials || job.hold) return "Application";
  if (job.introduction || job.followUp || job.introPending) return "Contact";
}

function draftLabel(job: Opportunity) {
  if (draftTab(job) === "Contact") return job.introPending ? "Resume message" : "View message";
  return job.hold ? "Resume brief" : reviewed(job) ? "Read draft" : "Review draft";
}

export function OpeningForm({ close, initial }: { close: () => void; initial?: { url: string; title: string; project: boolean; company?: string; description?: string } }) {
  const { data, run, show } = useKite();
  const [company, setCompany] = useState(initial?.company ?? "");
  const [title, setTitle] = useState(initial?.title.slice(0, 200) ?? "");
  const [url, setUrl] = useState(initial?.url ?? "");
  const [project, setProject] = useState(initial?.project ?? false);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [checkLink, setCheckLink] = useState(false);
  const validLink = publicOpeningUrl(url.trim());
  const tooLong = description.trim().length > 16_000;
  const existing = useMemo(() => existingOpening({ company, title, url }, data.jobs), [company, title, url, data.jobs]);
  return <Sheet title="Add opening" close={close}>
    <form id="add-opening" className="sheet-body stack" onSubmit={async event => {
      event.preventDefault();
      setCheckLink(true);
      if (existing || !validLink || tooLong) return;
      if (await run({ type: "addOpening", company, title, url, description, project }, "Opening saved")) close();
    }}>
      <p className="muted">Bookmark a job before applying. If you’ve already applied, use <strong>Track an application</strong> in Pipeline.</p>
      <div className="two-fields">
        <label>Company<input autoFocus required maxLength={200} value={company} onChange={e => setCompany(e.target.value)}/></label>
        <label>Job title<input required maxLength={200} value={title} onChange={e => setTitle(e.target.value)}/></label>
      </div>
      <label className="check"><input type="checkbox" checked={project} onChange={e => setProject(e.target.checked)}/>Client project or contract</label>
      <label>Public listing URL<input required type="url" maxLength={2000} placeholder="https://…" value={url}
        aria-describedby="listing-link-help" aria-invalid={checkLink && !!url && !validLink}
        onBlur={() => setCheckLink(true)} onChange={e => { setUrl(e.target.value); setCheckLink(false); }}/></label>
      <small id="listing-link-help" className={checkLink && url && !validLink ? "danger-text" : ""}>Use a public HTTPS link. Leave out private invitations and sign-in links.</small>
      {existing && <div className="hint" role="status">
        <div className="grow"><strong>{existing.company} is already in Kite</strong>
          <p>{existing.title} · {stageLabel[existing.stage]}</p>
          <button type="button" className="link" onClick={() => { close(); show(existing); }}>Open existing<ArrowRight size={14}/></button>
        </div>
      </div>}
      <label>Job description<textarea required rows={8} minLength={12} value={description} aria-invalid={tooLong}
        placeholder="Paste the responsibilities, requirements and application instructions…" onChange={e => setDescription(e.target.value)}/></label>
      {tooLong && <small className="danger-text" role="alert">Shorten the description by {description.trim().length - 16_000} characters. Keep the application instructions.</small>}
      <small>Kite saves the text on this device without visiting the link or applying. Your selected providers receive the listing only when you ask for help.</small>
    </form>
    <div className="sheet-foot inline"><span className="spacer"/>
      <button className="button" onClick={close}>Cancel</button>
      <button className="primary" form="add-opening" disabled={!!data.busy || !!existing || tooLong}>Save opening</button>
    </div>
  </Sheet>;
}

function AddOpening() {
  const [adding, setAdding] = useState(false);
  return <>
    <button className="button" onClick={() => setAdding(true)}><Plus size={15}/>Add opening</button>
    {adding && <OpeningForm close={() => setAdding(false)}/>}
  </>;
}

function Card({ job }: { job: Opportunity }) {
  const { show } = useKite();
  const fit = job.matches[0]!;
  const plan = approach(job);
  const pitch = plan.project && plan.directAllowed && plan.limit !== "personal" && !job.verificationFailed;
  return <article className="match">
    <button className="cover" onClick={() => show(job)} aria-label={`Open ${job.company} opportunity`}/>
    <div className="inline"><Avatar company={job.company}/><strong className="truncate">{job.company}</strong>
      <span className="origin">{sourceLabel(job)}</span><Save job={job}/></div>
    <h3>{job.title}</h3>
    <div className="secondary">{pay(job)} · {job.location || job.workMode}</div>
    <div className="tech truncate">{fit.skills.slice(0, 4).join(" · ")}</div>
    {job.notes && <div className="card-note">{job.notes.split("\n")[0]}</div>}
    <div className="card-footer"><FitLabel job={job}/>
      {hasWork(job) ? <button className="button read-note" onClick={() => show(job, draftTab(job))}>{draftLabel(job)}<ArrowRight size={14}/></button> :
        <button className="link read-note" onClick={() => show(job, pitch ? "Contact" : undefined)}>
          {pitch ? "Plan pitch" : "View role"}<ArrowRight size={14}/>
        </button>}
    </div>
  </article>;
}

function mainExclusion([reason, count]: [string, number]) {
  const listings = count + (count === 1 ? " listing" : " listings");
  switch (reason) {
    case "Role": return listings + " fell outside your title filters. Try another name for the same work.";
    case "Location restriction": return listings + " had location restrictions. Check your country code or try a different source.";
    case "No matching skills": return listings + " had no skills in common with your profile. Check your skills or try a different source.";
    case "Work type": return listings + " fell outside your chosen work type. Check whether you’re looking for jobs, clients or both.";
    case "On-site or hybrid": return listings + " required time on site. Try a remote job board or review your remote-only filter.";
    default: return "The top reason for skipping listings was “" + reason + "” (" + count + "). See the scan details or try another source.";
  }
}

function EmptyShortlist({ checking }: { checking: boolean }) {
  const { data, go, run } = useKite();
  const { busy, settings, scans: [latest] } = data;
  const off = settings.agents.scout.autonomy === "off";
  if (off || !settings.searches.some(search => search.enabled)) {
    return <Empty title={off ? "Scout is off" : "All searches are paused"}
      copy={off ? "Enable Scout to check your sources." : "Enable a search to start finding openings."}>
      <button className="primary" onClick={() => go(off ? "Specialists" : "Searches")}>{off ? "Open Specialists" : "Edit searches"}</button>
    </Empty>;
  }
  const reason = latest && Object.entries(latest.excluded).sort((a, b) => b[1] - a[1])[0];
  const retry = !latest || latest.state === "failed";
  const copy = !latest ? "Kite will check the boards using your search criteria." :
    latest.state === "failed" ? "No boards responded. Check Activity before trying again." :
    checking ? "See Worth checking below for openings with details you need to confirm." :
    reason ? mainExclusion(reason) :
      "Try a keyword search or follow an employer board with your current filters.";
  return <Empty title={busy || "No strong matches yet"} copy={copy}>
    <button className="button" onClick={() => go("Searches")}>Edit searches</button>
    {latest && <button className="button" onClick={() => go("Activity")}>See scan details</button>}
    {retry ? <button className="primary" disabled={!!busy} onClick={() => void run({ type: "scan" })}>Search now</button>
      : <button className="primary" onClick={() => go("Discover", "sources")}>Try more sources</button>}
  </Empty>;
}

export function Today() {
  const { data, go, show } = useKite();
  const { jobs, settings, scans, nextScan, busy } = data;
  const latest = scans[0];
  const active = jobs.filter(current);
  const best = active.filter(job => job.matches[0]?.bucket === "strong");
  const questions = active.filter(job => job.matches[0]?.bucket === "check");
  const tasks = jobs.filter(job => ["screening", "reply", "interview", "offer"].includes(job.stage) ||
    followUpDue(job, Date.now()));
  const priority = ["offer", "interview", "reply", "screening", "pitch", "applied"];
  tasks.sort((a, b) => priority.indexOf(a.stage) - priority.indexOf(b.stage) || b.stageAt - a.stageAt);
  const ready = active.filter(reviewed).length;
  const paused = jobs.filter(job => job.hold && canPrepare(job, Date.now()));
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
    {!!data.discovery.community?.leads.length && <button className="scan-note community-link" onClick={() => go("Discover", "reddit")}>
      Review {data.discovery.community.leads.length} recent Reddit {data.discovery.community.leads.length === 1 ? "request" : "requests"} matching your searches<ArrowRight size={14}/>
    </button>}
    {data.discovery.community?.channels.some(c => c.error) && <button className="attention" onClick={() => go("Discover", "reddit")}>
      <TriangleAlert size={16}/>Some communities didn’t refresh. Check Reddit access.<ArrowRight size={15}/>
    </button>}
    {data.outreach.conversations.some(c => c.status === "handoff" || c.status === "unknown") &&
      <button className="attention" onClick={() => go("Connections")}><TriangleAlert size={16}/>Check WhatsApp conversations awaiting you<ArrowRight size={15}/></button>}
    {latest?.sources.some(s => s.failed) && <button className="attention" onClick={() => go("Activity")}><TriangleAlert size={16}/> Some boards didn’t refresh. See the scan details.<ArrowRight size={15}/></button>}
    {!busy && !!paused.length && <button className="attention" onClick={() => paused.length === 1 ? show(paused[0]!, "Application") : go("Opportunities", "drafts")}>
      <TriangleAlert size={16}/>{paused.length === 1 ? "Resume your application for " + paused[0]!.company : paused.length + " applications need your input"}<ArrowRight size={15}/>
    </button>}
    {!!tasks.length && <Section title="Follow-ups" count={tasks.length} action={<More label="View pipeline" onClick={() => go("Opportunities", "pipeline")}/>}>
      <div className="list">{tasks.slice(0, 3).map(job => {
        const label = job.stage === "screening" ? "Review screening" : job.stage === "offer" ? "Review offer" : job.stage === "reply" ? "Review reply" : job.stage === "interview" ? "Prepare" : "Follow up";
        return <Row key={job.id} job={job} label={label} action={() => show(job, followUpDue(job, Date.now()) ? "Contact" : undefined)} subtitle={`${job.title} · ${stageLabel[job.stage]} ${since(job.stageAt)}`}/>;
      })}</div>
    </Section>}
    <Section title="Top matches" count={best.length} action={<div className="inline"><AddOpening/><More onClick={() => go("Opportunities", "strong")}/></div>}>
      {best.length ? <div className={`cards count-${Math.min(best.length, 3)}`}>{best.slice(0, 3).map(job => <Card job={job} key={job.id}/>)}</div>
        : <EmptyShortlist checking={!!questions.length}/>}
    </Section>
    {!!questions.length && <Section title="Worth checking" count={questions.length} action={<More onClick={() => go("Opportunities", "check")}/>}>
      <div className="list">{questions.sort((a, b) => Number(hasWork(b)) - Number(hasWork(a))).slice(0, 3).map(j => <Row key={j.id} job={j}
        subtitle={`${j.title} · ${j.matches[0]?.concerns[0]}`} label={hasWork(j) ? draftLabel(j) : "See details"} action={() => show(j, draftTab(j))}/>)}</div>
    </Section>}
    {latest && <button className="scan-note" onClick={() => go("Activity")}>
      {latest.total} listings checked {since(latest.at)}. {nextScan ? `Next scan ${date(nextScan)}.` : "Scheduled scans are paused."} <ArrowRight size={14}/>
    </button>}
  </>;
}

export function TrackApplication({ close, saved, channel }: {
  close: () => void; saved: () => void; channel?: typeof channels[number];
}) {
  const { data, run } = useKite();
  const today = new Date();
  const dateString = new Date(today.getTime() - today.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return <Sheet title="Track an application" close={close}>
    <form id="track-application" className="sheet-body stack form" onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const field = (name: string) => String(form.get(name) ?? "");
      const channel = channels.find(c => c === field("channel"));
      if (!channel) return;
      const stage = channel === "Freelance network" ? "network" : channel === "Client pitch" ? "pitch" : "applied";
      const at = field("date") === dateString ? Date.now() : new Date(field("date") + "T00:00:00").getTime();
      if (await run({ type: "track", company: field("company"), title: field("title"), url: field("url"),
        stage, channel, at, notes: field("notes") }, "Added to pipeline")) saved();
    }}>
      <p className="muted">{channel
        ? "Record a response you already sent. Use a public company link and leave out post text, usernames and private messages."
        : "Record a job application, talent network signup or client pitch. Kite won’t send anything."}</p>
      <div className="two-fields">
        <label>Company<input name="company" required maxLength={200}/></label>
        <label>Role or project<input name="title" required maxLength={200}/></label>
      </div>
      <label>Public listing or employer link<input type="url" name="url" placeholder="https://" required maxLength={2000}/></label>
      <div className="two-fields">
        <label>Applied through<select name="channel" defaultValue={channel}>{channels.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Application date<input type="date" name="date" defaultValue={dateString} max={dateString} required/></label>
      </div>
      <label>Notes<textarea name="notes" rows={2} maxLength={6000}/></label>
    </form>
    <div className="sheet-foot inline"><span className="spacer"/>
      <button className="button" onClick={close}>Cancel</button>
      <button className="primary" form="track-application" disabled={!!data.busy}>Add to pipeline</button>
    </div>
  </Sheet>;
}

export function Jobs({ saved, initial }: { saved: boolean; initial?: string }) {
  const { data, go, show } = useKite();
  const [tracking, setTracking] = useState(false);
  const [filter, setFilter] = useState(initial ?? "all");
  const [stage, setStage] = useState("");
  const [query, setQuery] = useState("");
  const all = data.jobs.filter(j => !saved || j.saved);
  const tabs = [
    ["all", "All"], ["strong", "Strong"], ["check", "Worth checking"], ["drafts", "Drafts"], ["pipeline", "Pipeline"], ["closed", "Dismissed"],
  ] as const;
  const rows = all.filter(job => {
    if (!`${job.company} ${job.title} ${job.location} ${job.matches.flatMap(m => m.skills).join(" ")}`.toLowerCase().includes(query.toLowerCase())) return false;
    if (filter === "closed") return job.stage === "closed";
    if (job.stage === "closed") return false;
    if (filter === "pipeline") return stage ? job.stage === stage : job.stage !== "new" || hasWork(job);
    if (filter === "drafts") return hasWork(job);
    if (filter === "all") return saved || current(job) || job.stage !== "new" || job.saved || hasWork(job) || job.source.id === "manual-opening";
    return current(job) && (filter === job.matches[0]?.bucket || job.matches.some(m => m.searchId === filter));
  });
  if (filter === "pipeline") rows.sort((a, b) => b.stageAt - a.stageAt);
  if (filter === "drafts") rows.sort((a, b) => Number(!!b.hold) - Number(!!a.hold));
  return <>
    <Heading title={saved ? "Saved" : "Opportunities"} copy={saved ? "Openings you bookmarked for later." : "Track applications and client work through to payment."}>
      <label className="filter-input"><Magnifier size={16}/><input aria-label="Filter opportunities" placeholder="Company, skill or title" value={query} onChange={e => setQuery(e.target.value)}/></label>
      {!saved && <AddOpening/>}
    </Heading>
    <div className="tabs">{tabs.map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
    {tracking && <TrackApplication close={() => setTracking(false)} saved={() => { setQuery(""); setStage(""); setFilter("pipeline"); setTracking(false); }}/>}
    <Section title={tabs.find(([t]) => filter === t)?.[1] ?? data.settings.searches.find(s => s.id === filter)?.name ?? "Results"} count={rows.length}
      action={filter === "pipeline" && <div className="inline wrap">
        <select aria-label="Filter by stage" className="compact" value={stage} onChange={e => setStage(e.target.value)}>
          <option value="">All stages</option>
          {Object.entries(stageLabel).map(([key, label]) => key === "new" || key === "closed" ? null : <option key={key} value={key}>{label}</option>)}
        </select>
        {!saved && <button className="button" onClick={() => setTracking(true)}>Track an application</button>}
      </div>}>
      {rows.length ? <div className="list">{rows.map(job => <div className="row-wrap" key={job.id}>
        <Row job={job} label={filter === "drafts" && job.stage === "new" ? draftLabel(job) : undefined}
          action={() => show(job, filter === "drafts" ? draftTab(job) : undefined)}/><Save job={job}/>
      </div>)}</div>
        : filter === "pipeline" && stage ? <Empty title="No matching records" copy="Try another stage or clear the company search.">
          <button className="button" onClick={() => { setStage(""); setQuery(""); }}>Clear filters</button>
        </Empty> : <Empty title="No openings here" copy={saved ? "Bookmark a role on the Today page to keep it here." : "Try another filter or refine your searches."}>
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
        {!!item.opportunityIds.length && <button className="button" disabled={data.mail.mode === "unavailable" || !!data.busy} onClick={() => {
          if (data.mail.mode !== "live" || confirm(`Email this shortlist to ${data.mail.recipient}?`))
            void run({ type: "digest", id: item.id }, data.mail.mode === "live" ? "Digest sent" : "Digest simulated. No email sent.");
        }}>{data.mail.mode === "live" ? "Email this to me" : "Simulate email digest"}</button>}
      </div>
    </section>)}
  </>;
}

export function Activity() {
  const { data } = useKite();
  return <>
    <Heading title="Activity" copy="See which sources responded, why openings were filtered out and what each specialist did."/>
    <Section title="Outreach by source">
      <div className="list">{[...new Set(data.jobs.map(job => job.source.name))].map(name => {
        const jobs = data.jobs.filter(job => job.source.name === name);
        const contacted = jobs.filter(job => ["applied", "pitch", "screening", "reply", "interview", "offer", "paid", "declined"].includes(job.stage));
        return <div className="service" key={name}><div className="grow"><strong>{name}</strong>
          <p className="muted">{jobs.length} tracked · {contacted.length} contacted · {contacted.filter(j => ["reply", "interview", "offer", "paid"].includes(j.stage)).length} replies or later
            {" · "}{jobs.filter(j => j.stage === "network").length} network · {jobs.filter(j => j.stage === "screening").length} screening · {jobs.filter(j => j.stage === "bounced").length} bounced · {jobs.filter(j => j.stage === "declined").length} declined</p></div>
          <span className="state">{jobs.filter(j => j.stage === "offer").length} offers · {jobs.filter(j => j.stage === "paid").length} paid</span></div>;
      })}</div>
      <p className="footnote">Each live scan tests another board or public hashtag. Replies and interviews carry more weight than matches when choosing which source to revisit.</p>
    </Section>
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
