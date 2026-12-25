import { ArrowRight, ArrowUpRight, RefreshCw } from "lucide-react";
import { useState } from "react";
import { approach } from "../core/approach.ts";
import type { CommunityLead } from "../core/leads.ts";
import { current, TrackApplication } from "./home.tsx";
import { Empty, Row, Section, Time, useKite } from "./ui.tsx";

export function PostedProjects() {
  const { data, go, show } = useKite();
  const rows = data.jobs.filter(current).filter(job => approach(job).project);
  return <Section title="Client projects and part-time work" count={rows.length}>
    {rows.length ? <div className="list">{rows.map(job => {
      const contact = approach(job);
      const next = job.matches[0]?.concerns[0] ?? contact.evidence ?? contact.instruction;
      const pitch = contact.directAllowed && contact.limit !== "personal" && !job.verificationFailed;
      return <Row key={job.id} job={job} action={() => show(job, pitch ? "Contact" : undefined)} label={pitch ? "Plan pitch" : "View role"} subtitle={job.title + " · " + next}/>;
    })}</div> : <Empty title="No matching projects yet" copy="Try another source or check which filters ruled out listings.">
      <button className="button" onClick={() => go("You", "clients")}>Search the web</button>
      <button className="button" onClick={() => go("Team", "log")}>See exclusions</button>
    </Empty>}
  </Section>;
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
      close={() => setTracking(false)} saved={() => go("Jobs", "pipeline")}/>}
  </article>;
}

export function Reddit() {
  const { data, run, go } = useKite();
  const { community, reddit } = data.discovery;
  const configured = reddit === "configured" && data.settings.communities.length > 0;
  const read = community?.channels.reduce((sum, channel) => sum + channel.count, 0);
  return <>
    <div className="panel stack">
      <div className="inline wrap">
        <strong>{configured ? data.settings.communities.map(s => "r/" + s).join(" · ") : "Connect a Reddit app approved for this use"}</strong>
        <div className="spacer"/>
        <button className="link" onClick={() => go("You", "sources")}>{configured ? "Edit sources" : "Set up Reddit"}<ArrowRight size={14}/></button>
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
