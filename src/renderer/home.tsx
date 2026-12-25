import { stale } from "../core/freshness.ts";
import { useMemo, useState } from "react";
import { ArrowRight, Plus, Search as Magnifier } from "lucide-react";
import { channels, type Opportunity } from "../core/model.ts";
import { existingOpening, publicOpeningUrl } from "../core/opening-key.ts";
import { Empty, Heading, Row, Save, Section, Sheet, useKite, stageLabel } from "./ui.tsx";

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
      <button className="primary" onClick={() => go(off ? "Team" : "You", off ? "scout" : "searches")}>{off ? "Open Team" : "Edit searches"}</button>
    </Empty>;
  }
  const reason = latest && Object.entries(latest.excluded).sort((a, b) => b[1] - a[1])[0];
  const retry = !latest || latest.state === "failed";
  const copy = !latest ? "Kite will check the boards using your search criteria." :
    latest.state === "failed" ? "No boards responded. See the scan details before trying again." :
    checking ? "See Worth checking for openings with details you need to confirm." :
    reason ? mainExclusion(reason) :
      "Try a keyword search or follow an employer board with your current filters.";
  return <Empty title={busy || "No strong matches yet"} copy={copy}>
    <button className="button" onClick={() => go("You", "searches")}>Edit searches</button>
    {latest && <button className="button" onClick={() => go("Team", "log")}>See scan details</button>}
    {retry ? <button className="primary" disabled={!!busy} onClick={() => void run({ type: "scan" })}>Search now</button>
      : <button className="primary" onClick={() => go("You", "sources")}>Try more sources</button>}
  </Empty>;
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

export function Jobs({ initial }: { initial?: string }) {
  const { data, go, show } = useKite();
  const [tracking, setTracking] = useState(false);
  const [filter, setFilter] = useState(initial ?? "all");
  const [stage, setStage] = useState("");
  const [query, setQuery] = useState("");
  const tabs = [
    ["all", "All"], ["strong", "Strong"], ["check", "Worth checking"], ["saved", "Saved"], ["drafts", "Drafts"], ["pipeline", "Pipeline"], ["closed", "Dismissed"],
  ] as const;
  const rows = data.jobs.filter(job => {
    if (!`${job.company} ${job.title} ${job.location} ${job.matches.flatMap(m => m.skills).join(" ")}`.toLowerCase().includes(query.toLowerCase())) return false;
    if (filter === "closed") return job.stage === "closed";
    if (filter === "saved") return job.saved;
    if (job.stage === "closed") return false;
    if (filter === "pipeline") return stage ? job.stage === stage : job.stage !== "new" || hasWork(job);
    if (filter === "drafts") return hasWork(job);
    if (filter === "all") return current(job) || job.stage !== "new" || job.saved || hasWork(job) || job.source.id === "manual-opening";
    return current(job) && (filter === job.matches[0]?.bucket || job.matches.some(m => m.searchId === filter));
  });
  if (filter === "pipeline") rows.sort((a, b) => b.stageAt - a.stageAt);
  if (filter === "drafts") rows.sort((a, b) => Number(!!b.hold) - Number(!!a.hold));
  return <>
    <Heading title="Jobs" copy="Openings that fit your searches, and every application you track.">
      <label className="filter-input"><Magnifier size={16}/><input aria-label="Filter jobs" placeholder="Company, skill or title" value={query} onChange={e => setQuery(e.target.value)}/></label>
      <AddOpening/>
    </Heading>
    <div className="tabs">{tabs.map(([value, label]) => <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
    {tracking && <TrackApplication close={() => setTracking(false)} saved={() => { setQuery(""); setStage(""); setFilter("pipeline"); setTracking(false); }}/>}
    <Section title={tabs.find(([t]) => filter === t)?.[1] ?? data.settings.searches.find(s => s.id === filter)?.name ?? "Results"} count={rows.length}
      action={filter === "pipeline" && <div className="inline wrap">
        <select aria-label="Filter by stage" className="compact" value={stage} onChange={e => setStage(e.target.value)}>
          <option value="">All stages</option>
          {Object.entries(stageLabel).map(([key, label]) => key === "new" || key === "closed" ? null : <option key={key} value={key}>{label}</option>)}
        </select>
        <button className="button" onClick={() => setTracking(true)}>Track an application</button>
      </div>}>
      {rows.length ? <div className="list">{rows.map(job => <div className="row-wrap" key={job.id}>
        <Row job={job} label={filter === "drafts" && job.stage === "new" ? draftLabel(job) : undefined}
          action={() => show(job, filter === "drafts" ? draftTab(job) : undefined)}/><Save job={job}/>
      </div>)}</div>
        : filter === "pipeline" && stage ? <Empty title="No matching records" copy="Try another stage or clear the company search.">
          <button className="button" onClick={() => { setStage(""); setQuery(""); }}>Clear filters</button>
        </Empty> : filter === "strong" && !query ? <EmptyShortlist checking={data.jobs.some(job => current(job) && job.matches[0]?.bucket === "check")}/>
        : <Empty title="No openings here" copy={filter === "saved" ? "Bookmark a role to keep it here." : "Try another filter or refine your searches."}>
          <button className="button" onClick={() => go("You", "searches")}>Edit searches</button>
        </Empty>}
    </Section>
  </>;
}
