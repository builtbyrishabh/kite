import { approach } from "../core/approach.ts";
import { canPrepare } from "../core/freshness.ts";
import { memo, useDeferredValue, useMemo, useState } from "react";
import { ArrowRight, Plus, Search as Magnifier } from "lucide-react";
import { channels, type Opportunity } from "../core/model.ts";
import { existingOpening, publicOpeningUrl } from "../core/opening-key.ts";
import { Empty, Heading, Row, Save, Section, Sheet, current, date, useActions, useKite, stageLabel } from "./ui.tsx";
import { useData } from "./workspace.ts";
import { counted } from "./words.ts";
import "./jobs.css";

const plans = new WeakMap<Opportunity, ReturnType<typeof approach>>();
export function planFor(job: Opportunity) {
  const previous = plans.get(job);
  if (previous) return previous;
  const plan = approach(job);
  plans.set(job, plan);
  return plan;
}

function hasWork(job: Opportunity) {
  return Boolean(job.draft || job.materials || job.hold || job.introduction || job.followUp || job.introPending);
}

export function listed(job: Opportunity) {
  return current(job) || job.stage !== "new" || job.saved || hasWork(job) || job.source.id === "manual-opening";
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
  return <Sheet title={initial?.project ? "Add a client" : "Add opening"} close={close}>
    <form id="add-opening" className="sheet-body stack" onSubmit={async event => {
      event.preventDefault();
      setCheckLink(true);
      if (existing || !validLink || tooLong) return;
      if (await run({ type: "addOpening", company, title, url, description, project }, "Opening saved")) close();
    }}>
      <p className="muted">Save a job or posted project. If you’ve already applied, use <strong>Track an application</strong> in Pipeline.</p>
      <div className="two-fields">
        <label>Company<input autoFocus required maxLength={200} value={company} onChange={e => setCompany(e.target.value)}/></label>
        <label>{project ? "Project title" : "Job title"}<input required maxLength={200} value={title} onChange={e => setTitle(e.target.value)}/></label>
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
      <label>{project ? "Project description" : "Job description"}<textarea required rows={8} minLength={12} value={description} aria-invalid={tooLong}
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

export function TrackApplication({ close, saved, channel, initial }: {
  close: () => void; saved: () => void; channel?: typeof channels[number]; initial?: { title: string; notes: string };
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
        <label>Role or project<input name="title" required maxLength={200} defaultValue={initial?.title}/></label>
      </div>
      <label>Public listing or employer link<input type="url" name="url" placeholder="https://" required maxLength={2000}/></label>
      <div className="two-fields">
        <label>Applied through<select name="channel" defaultValue={channel}>{channels.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Application date<input type="date" name="date" defaultValue={dateString} max={dateString} required/></label>
      </div>
      <label>Notes<textarea name="notes" rows={2} maxLength={6000} defaultValue={initial?.notes}/></label>
    </form>
    <div className="sheet-foot inline"><span className="spacer"/>
      <button className="button" onClick={close}>Cancel</button>
      <button className="primary" form="track-application" disabled={!!data.busy}>Add to pipeline</button>
    </div>
  </Sheet>;
}

export const OpeningRow = memo(function OpeningRow({ job, view }: { job: Opportunity; view: string }) {
  const { show } = useActions();
  const plan = planFor(job);
  const project = view === "projects";
  const pitch = project && canPrepare(job, Date.now()) && plan.directAllowed && plan.limit !== "personal";
  const next = job.matches[0]?.concerns[0] ?? plan.evidence ?? plan.instruction;
  const label = view === "drafts" && job.stage === "new" ? draftLabel(job) : pitch ? "Plan pitch" : undefined;
  return <div className="row-wrap">
    <Row job={job} label={label} action={() => show(job, view === "drafts" ? draftTab(job) : pitch ? "Contact" : undefined)}
      subtitle={job.title + (current(job) ? " · " + next : "")}
      detail={project ? "Posted project · " + stageLabel[job.stage] + " · " + date(job.stageAt) : undefined}/>
    <Save job={job}/>
  </div>;
});

function SearchSummary() {
  const { go } = useActions();
  const searches = useData(data => data.settings.searches);
  const latest = useData(data => data.scans[0]);
  const leads = useData(data => data.discovery.community?.leads.length);
  const feeds = latest?.sources.filter(s => !s.failed).length ?? 0;
  return <div className="inline wrap muted search-summary">
    <span>{searches.filter(s => s.enabled).map(s => s.name).join(" · ") || "No active searches"}</span>
    <button className="link" onClick={() => go("You", "searches")}>Edit searches</button>
    {latest && <button className="link" onClick={() => go("Team", "log")}>
      {counted(latest.total, "listing")} checked · {counted(feeds, "responding feed")} · See scan details</button>}
    {!!leads && <button className="link" onClick={() => go("You", "reddit")}>Review {counted(leads, "recent request")} from Reddit</button>}
  </div>;
}

const remedies: Record<string, string> = {
  Role: "Try another title for the same work.",
  "Location restriction": "Check your country or try another source.",
  "No matching skills": "Check the skills in your profile.",
  "Work type": "Check whether you want jobs, clients or both.",
  "On-site or hybrid": "Review the remote-only filter.",
};

function NoMatches() {
  const { data, run, go } = useKite();
  const latest = data.scans[0];
  const top = latest && Object.entries(latest.excluded).sort((a, b) => b[1] - a[1])[0];
  const off = data.settings.agents.scout.autonomy === "off";
  const retry = !latest || latest.state === "failed";
  if (off || data.paused || !data.settings.searches.some(s => s.enabled)) return <Empty title="Search is paused"
    copy="Resume Kite and enable Scout and at least one search.">
    <button className="button" onClick={() => data.paused ? go("Today") : off ? go("Team", "scout") : go("You", "searches")}>
      {data.paused ? "Open Today" : off ? "Open Team" : "Edit searches"}</button>
  </Empty>;
  return <Empty title={data.busy || "No matches here yet"} copy={!latest ? "Search now to check your sources." :
    retry ? "No boards responded. Check the scan details before trying again." :
    top ? `${top[0]} ruled out ${counted(top[1], "listing")}. ${remedies[top[0]] ?? "Check the scan details."}` : "Try another filter or follow an employer board."}>
    {retry ? <button className="button" disabled={!!data.busy} onClick={() => void run({ type: "scan" })}>Search now</button> :
      <button className="button" onClick={() => go("You", "sources")}>Try more sources</button>}
    <button className="button" onClick={() => go("You", "jobs")}>Search the web</button>
    <button className="button" onClick={() => go("Team", "log")}>See exclusions</button>
  </Empty>;
}

export function Jobs({ initial }: { initial?: string }) {
  const { go } = useActions();
  const jobs = useData(data => data.jobs);
  const searches = useData(data => data.settings.searches);
  const [tracking, setTracking] = useState(false);
  const [filter, setFilter] = useState(initial ?? "all");
  const [stage, setStage] = useState("");
  const [query, setQuery] = useState("");
  const tabs = [
    ["all", "All"], ["strong", "Strong"], ["check", "Worth checking"], ["saved", "Saved"], ["drafts", "Drafts"], ["pipeline", "Pipeline"], ["closed", "Dismissed"],
  ] as const;
  const needle = useDeferredValue(query.trim().toLowerCase());
  const index = useMemo(() => jobs.map(job => ({ job, text:
    [job.company, job.title, job.location, ...job.matches.flatMap(m => m.skills)].join(" ").toLowerCase() })), [jobs]);
  const rows = useMemo(() => {
    const results = index.filter(({ job, text }) => {
      if (!text.includes(needle)) return false;
      if (filter === "closed") return job.stage === "closed";
      if (filter === "saved") return job.saved;
      if (job.stage === "closed") return false;
      if (filter === "pipeline") return stage ? job.stage === stage : job.stage !== "new" || hasWork(job);
      if (filter === "drafts") return hasWork(job);
      if (["all", "strong", "check"].includes(filter) && planFor(job).project && job.source.id !== "application-record") return false;
      if (filter === "all") return listed(job);
      return current(job) && (filter === job.matches[0]?.bucket || job.matches.some(m => m.searchId === filter));
    });
    if (filter === "pipeline") results.sort((a, b) => b.job.stageAt - a.job.stageAt);
    if (filter === "drafts") results.sort((a, b) => Number(!!b.job.hold) - Number(!!a.job.hold));
    return results.map(({ job }) => <OpeningRow job={job} view={filter} key={job.id}/>);
  }, [index, filter, stage, needle]);
  return <>
    <Heading title="Jobs">
      <label className="filter-input"><Magnifier size={16} aria-hidden/><input aria-label="Filter jobs" name="filter" autoComplete="off" placeholder="Company, skill or title…" value={query} onChange={e => setQuery(e.target.value)}/></label>
      <AddOpening/>
    </Heading>
    <SearchSummary/>
    <div className="tabs">{tabs.map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
    {tracking && <TrackApplication close={() => setTracking(false)} saved={() => { setQuery(""); setStage(""); setFilter("pipeline"); setTracking(false); }}/>}
    <Section title={tabs.find(([t]) => filter === t)?.[1] ?? searches.find(s => s.id === filter)?.name ?? "Results"} count={rows.length}
      action={filter === "pipeline" && <div className="inline wrap">
        <select aria-label="Filter by stage" className="compact" value={stage} onChange={e => setStage(e.target.value)}>
          <option value="">All stages</option>
          {Object.entries(stageLabel).map(([key, label]) => key === "new" || key === "closed" ? null : <option key={key} value={key}>{label}</option>)}
        </select>
        <button className="button" onClick={() => setTracking(true)}>Track an application</button>
      </div>}>
      {rows.length ? <div className="list">{rows}</div>
        : needle || filter === "pipeline" && stage ? <Empty title="No matching records" copy="Try a different filter or clear your search.">
          <button className="button" onClick={() => { setStage(""); setQuery(""); }}>Clear filters</button>
        </Empty> : filter === "pipeline" ? <Empty title="No applications or pitches yet" copy="Track an application above or prepare a draft from an opening."/>
          : filter === "saved" ? <Empty title="No saved openings" copy="Bookmark a role or project to keep it here."/>
          : filter === "drafts" ? <Empty title="No drafts yet" copy="Open a role or project and start a message or an application."/>
          : filter === "closed" ? <Empty title="No dismissed openings" copy="Openings you dismiss will appear here."/> : <NoMatches/>}
    </Section>
  </>;
}
