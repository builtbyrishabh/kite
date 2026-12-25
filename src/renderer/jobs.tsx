import { useMemo, useState } from "react";
import { Plus } from "lucide-react";
import { projectOpening } from "../core/approach.ts";
import type { Opportunity } from "../core/model.ts";
import { Empty, Heading, Section, current, useActions, useKite, stageLabel } from "./ui.tsx";
import { useData } from "./workspace.ts";
import { counted } from "./words.ts";
import { reviewed } from "./queue.ts";
import { type ListProps, Filters, hasWork, listed, OpeningForm, OpeningRow, Results, searchText, TrackApplication, useFilter } from "./openings.tsx";

function draftTab(job: Opportunity) {
  if (job.draft || job.materials || job.hold) return "Application";
  if (job.introduction || job.followUp || job.introPending) return "Contact";
}

function draftLabel(job: Opportunity) {
  if (draftTab(job) === "Contact") return job.introPending ? "Resume message" : "View message";
  return job.hold ? "Resume brief" : reviewed(job) ? "Read draft" : "Review draft";
}

function AddOpening() {
  const [adding, setAdding] = useState(false);
  return <>
    <button className="button" onClick={() => setAdding(true)}><Plus size={15}/>Add opening</button>
    {adding && <OpeningForm close={() => setAdding(false)}/>}
  </>;
}

function SearchSummary() {
  const { go } = useActions();
  const searches = useData(data => data.settings.searches);
  const active = searches.filter(s => s.enabled);
  return <p className="muted search-summary">
    {active.length ? "Searching for " + active.map(s => s.name).join(" and ") : "No active searches"}.{" "}
    <button className="link" onClick={() => go("You", "searches")}>Edit searches</button>
  </p>;
}

function SearchActivity() {
  const { go } = useActions();
  const latest = useData(data => data.scans[0]);
  const leads = useData(data => data.discovery.community?.leads.length);
  const feeds = latest?.sources.filter(s => !s.failed).length ?? 0;
  if (!latest && !leads) return null;
  return <details className="search-details"><summary>Search activity</summary>
    <div className="inline wrap">
      {latest && <button className="link" onClick={() => go("Team", "log")}>
        {counted(latest.total, "listing")} checked · {counted(feeds, "responding feed")} · See scan details</button>}
      {!!leads && <button className="link" onClick={() => go("You", "reddit")}>Review {counted(leads, "recent request")} from Reddit</button>}
    </div>
  </details>;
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

const tabs: Record<string, string> = {
  all: "All", strong: "Strong", check: "Worth checking", saved: "Saved", drafts: "Drafts", pipeline: "Pipeline", closed: "Dismissed",
};

function groups(job: Opportunity) {
  if (job.stage === "closed") return ["closed"];
  const keys: string[] = [];
  if (job.saved) keys.push("saved");
  if (hasWork(job)) keys.push("drafts");
  if (job.stage !== "new" || hasWork(job)) keys.push("pipeline");
  if (!projectOpening(job) || job.source.id === "application-record") {
    if (listed(job)) keys.push("all");
    if (current(job)) keys.push(job.matches[0]!.bucket);
  }
  return keys;
}

export function Jobs({ view: filter = "all", list }: ListProps) {
  const { go } = useActions();
  const jobs = useData(data => data.jobs);
  const searches = useData(data => data.settings.searches);
  const [tracking, setTracking] = useState(false);
  const stage = list.useHeld("stage") ?? "";
  const setStage = (value: string) => list.hold("stage", value);
  const { needle, input, clear, afterRemoval } = useFilter("Jobs", list);
  const index = useMemo(() => jobs.map(job => ({ job, keys: groups(job), text: searchText(job) })), [jobs]);
  const { rows, counts } = useMemo(() => {
    const counts: Record<string, number> = {};
    const results: Opportunity[] = [];
    for (const { job, keys, text } of index) {
      if (!text.includes(needle)) continue;
      for (const key of keys) counts[key] = (counts[key] ?? 0) + 1;
      if (filter === "pipeline" && stage && job.stage !== stage) continue;
      if (keys.includes(filter) || (!tabs[filter] && current(job) && job.matches.some(m => m.searchId === filter))) results.push(job);
    }
    if (filter === "pipeline") results.sort((a, b) => b.stageAt - a.stageAt);
    if (filter === "drafts") results.sort((a, b) => Number(!!b.hold) - Number(!!a.hold));
    return { counts, rows: results };
  }, [index, filter, stage, needle]);
  const drafts = filter === "drafts";
  return <>
    <Heading title="Jobs">{input}<AddOpening/></Heading>
    <SearchSummary/>
    <Filters page="Jobs" view={filter} tabs={tabs} counts={counts} total={rows.length}/>
    {tracking && <TrackApplication close={() => setTracking(false)} saved={() => { clear(); setStage(""); go("Jobs", "pipeline"); setTracking(false); }}/>}
    <Section title={tabs[filter] ?? searches.find(s => s.id === filter)?.name ?? "Results"} count={rows.length}
      action={filter !== "pipeline" ? <SearchActivity/> : <div className="inline wrap">
        <select aria-label="Filter by stage" className="compact" value={stage} onChange={e => setStage(e.target.value)}>
          <option value="">All stages</option>
          {Object.entries(stageLabel).map(([key, label]) => key === "new" || key === "closed" ? null : <option key={key} value={key}>{label}</option>)}
        </select>
        <button className="button" onClick={() => setTracking(true)}>Track an application</button>
      </div>}>
      <div {...afterRemoval}>{rows.length ? <Results key={JSON.stringify([filter, stage, needle])} list={list} rows={rows}
        render={job => <OpeningRow job={job} key={job.id} label={drafts && job.stage === "new" ? draftLabel(job) : undefined}
          tab={drafts ? draftTab(job) : undefined}/>}/>
        : needle || filter === "pipeline" && stage ? <Empty title="No matching records" copy="Try a different filter or clear your search.">
          <button className="button" onClick={() => { setStage(""); clear(); }}>Clear filters</button>
        </Empty> : filter === "pipeline" ? <Empty title="No applications or pitches yet" copy="Track an application above or prepare a draft from an opening."/>
          : filter === "saved" ? <Empty title="No saved openings" copy="Bookmark a role or project to keep it here."/>
          : filter === "drafts" ? <Empty title="No drafts yet" copy="Open a role or project and start a message or an application."/>
          : filter === "closed" ? <Empty title="No dismissed openings" copy="Openings you dismiss will appear here."/> : <NoMatches/>}</div>
    </Section>
  </>;
}
