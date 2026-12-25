import { AgentLeads } from "./agent-leads.tsx";
import { Reddit } from "./discover.tsx";
import { Profile, Searches } from "./profile.tsx";
import { Connections } from "./settings.tsx";
import { SourceSettings } from "./source-settings.tsx";
import { Heading, useActions } from "./ui.tsx";
import { WebResearch } from "./web-research.tsx";
import { useData } from "./workspace.ts";

const sources = [["searches", "Searches"], ["reddit", "Reddit"], ["web", "Web search"], ["agent", "From an agent"], ["sources", "Boards"]] as const;
const tabs = [["business", "Business"], ["searches", "Searches and sources"], ["accounts", "Accounts and limits"]] as const;

function SearchesAndSources({ view }: { view: string }) {
  const { go } = useActions();
  const web = view === "clients" || view === "jobs" || view === "web";
  const current = web ? "web" : view === "add" || view === "suggest" ? "searches" : view;
  return <>
    <div className="tabs">{sources.map(([id, label]) =>
      <button key={id} aria-pressed={current === id} onClick={() => go("You", id)}>{label}</button>)}</div>
    {current === "searches" ? <Searches key={view} initial={view === "searches" ? undefined : view}/> : <div className="narrow">
      {current === "reddit" && <Reddit/>}
      {current === "web" && <WebResearch key={view} clients={view === "web" ? undefined : view === "clients"}/>}
      {current === "agent" && <AgentLeads/>}
      {current === "sources" && <SourceSettings/>}
    </div>}
  </>;
}

// A view is a tab, or a place inside Searches and sources: "searches", "add", "suggest",
// "reddit", "web", "clients", "jobs", "agent" or "sources".
export function You({ view = "business" }: { view?: string }) {
  const { go, toast } = useActions();
  const demo = useData(data => data.demo);
  const tab = view === "business" || view === "accounts" ? view : "searches";
  return <>
    <Heading title="You" copy="What Kite knows about you, where it looks and which accounts it may use.">
      <button className="button" onClick={async () => {
        const response = await window.kite.workspace(!demo);
        if (response.error) toast(response.error, true);
      }}>{demo ? "Open my workspace" : "Explore sample workspace"}</button>
    </Heading>
    <div className="tabs">{tabs.map(([id, label]) =>
      <button key={id} aria-pressed={tab === id} onClick={() => go("You", id)}>{label}</button>)}</div>
    {tab === "business" && <Profile/>}
    {tab === "searches" && <SearchesAndSources view={view}/>}
    {tab === "accounts" && <Connections/>}
  </>;
}
