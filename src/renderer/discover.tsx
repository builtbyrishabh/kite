import { ArrowRight, ArrowUpRight, RefreshCw, Settings2 } from "lucide-react";
import { useState } from "react";
import { approach } from "../core/approach.ts";
import type { CommunityLead } from "../core/leads.ts";
import { current, TrackApplication } from "./home.tsx";
import { SourceSettings } from "./source-settings.tsx";
import { Empty, Heading, Row, Section, Time, useKite } from "./ui.tsx";
import { AgentLeads } from "./agent-leads.tsx";
import { WebResearch } from "./web-research.tsx";

function Matches() {
  const { data, go, show } = useKite();
  const openings = data.jobs.filter(current);
  const projects = new Set(openings.filter(job => approach(job).project));
  const searches = data.settings.searches.filter(s => s.enabled);
  const latest = data.scans[0];
  const leads = data.discovery.community?.leads;
  return <>
    <div className="panel stack">
      <div className="inline wrap">
        <strong>{searches.length ? searches.map(s => s.name).join(" · ") : "No active searches"}</strong>
        <div className="spacer"/>
        <button className="link" onClick={() => go("Searches")}><Settings2 size={14}/>Edit searches</button>
      </div>
      {latest && <p className="muted">{latest.total} listings checked across {latest.sources.filter(s => !s.failed).length} responding feeds. <button className="link" onClick={() => go("Activity")}>See scan details<ArrowRight size={14}/></button></p>}
      {!!leads?.length && <button className="link self" onClick={() => go("Discover", "reddit")}>
        Review {leads.length} recent {leads.length === 1 ? "request" : "requests"} from Reddit<ArrowRight size={14}/>
      </button>}
    </div>
    {([true, false] as const).map(project => {
      if (!searches.some(s => s.kind === "any" || s.kind === (project ? "projects" : "jobs"))) return null;
      const rows = openings.filter(job => projects.has(job) === project);
      return <Section key={String(project)} title={project ? "Client projects and part-time work" : "Job openings"} count={rows.length}>
        {rows.length ? <div className="list">{rows.map(job => {
          const contact = approach(job);
          const next = job.matches[0]?.concerns[0] ?? contact.evidence ?? contact.instruction;
          const pitch = project && contact.directAllowed && contact.limit !== "personal" && !job.verificationFailed;
          return <Row key={job.id} job={job} action={() => show(job, pitch ? "Contact" : undefined)} label={pitch ? "Plan pitch" : "View role"} subtitle={job.title + " · " + next}/>;
        })}</div> : <Empty title={project ? "No matching projects yet" : "No matching roles yet"}
          copy="Try another source or check which filters ruled out listings.">
          <button className="button" onClick={() => go("Discover", project ? "clients" : "jobs")}>Search the web</button>
          <button className="button" onClick={() => go("Activity")}>See exclusions</button>
        </Empty>}
      </Section>;
    })}
  </>;
}

function Lead({ lead, index, session }: { lead: CommunityLead; index: number; session: string }) {
  const { data, run, go } = useKite();
  const [tracking, setTracking] = useState(false);
  const search = data.settings.searches.find(s => s.id === lead.match.searchId);
  return <article className="result">
    <div className="inline wrap">
      <span className="state">{lead.kind === "projects" ? "Client request" : "Job opening"}</span>
      <strong>r/{lead.channel}</strong><Time at={Date.parse(lead.publishedAt)}/>
    </div>
    <h3>{lead.title}</h3>
    <p>{lead.evidence === lead.title ? lead.text.slice(0, 350) : lead.evidence}</p>
    <div className="tags">{lead.match.skills.slice(0, 5).map(skill => <span key={skill}>{skill}</span>)}</div>
    <p><strong>Next step</strong> · {lead.nextStep}</p>
    <details><summary>Why it matches {search?.name}</summary>
      <p>{lead.match.reasons.join(" · ")}</p>
      {lead.match.concerns.map(c => <p key={c}>{c}</p>)}
    </details>
    <div className="inline wrap">
      <button className="button" disabled={data.demo || !!data.busy} onClick={() => void run({ type: "openResult", session, index })}>
        Open original post<ArrowUpRight size={14}/>
      </button>
      <button className="link" onClick={() => setTracking(true)}>Track my response</button>
    </div>
    {tracking && <TrackApplication channel={lead.kind === "projects" ? "Client pitch" : "Community reply"}
      close={() => setTracking(false)} saved={() => go("Opportunities", "pipeline")}/>}
  </article>;
}

function Reddit() {
  const { data, run, go } = useKite();
  const { community, reddit } = data.discovery;
  const configured = reddit === "configured" && data.settings.communities.length > 0;
  const read = community?.channels.reduce((sum, channel) => sum + channel.count, 0);
  return <>
    <div className="panel stack">
      <div className="inline wrap">
        <strong>{configured ? data.settings.communities.map(s => "r/" + s).join(" · ") : "Connect a Reddit app approved for this use"}</strong>
        <div className="spacer"/>
        <button className="link" onClick={() => go("Discover", "sources")}>{configured ? "Edit sources" : "Set up Reddit"}<ArrowRight size={14}/></button>
      </div>
      <p className="muted">Kite checks recent posts for people hiring or requesting work. It keeps matches in memory for an hour. Open the original to check the rules and respond yourself.</p>
      {configured && <div className="inline wrap">
        <button className="button" disabled={!!data.busy || data.settings.agents.scout.autonomy === "off"} onClick={() => void run({ type: "scanCommunities" })}>
          <RefreshCw size={14}/>Refresh Reddit
        </button>
        {community && <><small>{read} public posts checked</small><Time at={community.at}/></>}
      </div>}
      {community?.channels.filter(c => c.error).map(c => <p className="warning" key={c.name}>r/{c.name} · {c.error}</p>)}
    </div>
    {community && <Section title="Requests from the last seven days" count={community.leads.length}>
      {community.leads.length ? <div className="list">{community.leads.map((lead, index) => <Lead key={lead.id} lead={lead} index={index} session={community.id}/>)}</div>
        : community.channels.some(c => !c.error) && <Empty title="No matching requests" copy="Kite skips self-promotion, older posts and requests outside your searches."/>}
    </Section>}
  </>;
}

export function Discover({ tab }: { tab?: string }) {
  const { data, go, show } = useKite();
  const items = [["matches", "Matches"], ["reddit", "Reddit"], ["web", "Web search"], ["agent", "From an agent"], ["sources", "Sources"]] as const;
  const view = tab === "clients" || tab === "jobs" ? "web" : tab ?? "matches";
  return <div className="narrow">
    <Heading title="Discover" copy={data.demo ? "Try the search with fictional jobs and client requests. Everything stays offline."
      : "Scout checks your sources against the searches you’ve enabled."}/>
    <div className="tabs">{items.map(([id, label]) =>
      <button key={id} aria-pressed={view === id} onClick={() => go("Discover", id)}>{label}</button>)}</div>
    {view === "matches" && <Matches/>}
    {view === "reddit" && <Reddit/>}
    {view === "web" && <WebResearch key={tab} clients={tab === "clients" ? true : tab === "jobs" ? false : undefined}/>}
    {view === "agent" && <AgentLeads/>}
    {view === "sources" && <SourceSettings/>}
  </div>;
}
