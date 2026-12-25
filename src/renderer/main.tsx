import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity as Pulse, ArrowUp, Bookmark, Bot, BriefcaseBusiness, Cable, ChevronDown,
  ChevronRight, CirclePause, CirclePlay, Compass, House, Inbox as InboxIcon, LoaderCircle, PanelLeft,
  Plus, RefreshCw, Search, SearchCheck, Settings2, Square, UserRound, X, type LucideIcon,
} from "lucide-react";
import type { Command } from "../core/commands.ts";
import type { Opportunity, Snapshot } from "../core/model.ts";
import type { Brief } from "./documents.tsx";
import { canPrepare } from "../core/freshness.ts";
import { Activity, Inbox, Jobs, Today } from "./home.tsx";
import { Discover } from "./discover.tsx";
import { Detail } from "./opportunity.tsx";
import { downloadApplication, downloadDocument } from "./resume.ts";
import { Profile, Searches } from "./profile.tsx";
import { Connections, Specialists } from "./settings.tsx";
import { Context, Logo, Row, Sheet, useKite, type Page } from "./ui.tsx";
import "./style.css";

const nav: [Page, LucideIcon][] = [["Today", House], ["Discover", Compass], ["Inbox", InboxIcon], ["Opportunities", BriefcaseBusiness], ["Saved", Bookmark]];
const manage: [Page, LucideIcon][] = [["Activity", Pulse], ["Specialists", Bot], ["Connections", Cable]];

function Side({ current, collapse }: { current: Page; collapse: () => void }) {
  const { data, go } = useKite();
  const badges = data.inbox.filter(x => !x.read).length;
  function item([name, Icon]: [Page, LucideIcon]) {
    return <button key={name} onClick={() => go(name)} aria-current={current === name ? "page" : undefined}>
      <Icon size={17}/>{name}{name === "Inbox" && badges > 0 && <span className="badge">{badges}</span>}
    </button>;
  }
  return <nav className="side" aria-label="Main">
    <div className="brand"><Logo size={34}/><strong>Kite</strong><div className="spacer"/>
      <button className="icon" title="Collapse sidebar" aria-label="Collapse sidebar" onClick={collapse}><PanelLeft size={16}/></button>
    </div>
    <div className="nav-list">{nav.map(item)}</div>
    <div className="search-title">
      <button className="link" onClick={() => go("Searches")}><span>Searches</span><Settings2 size={14}/></button>
      <button className="icon" title="New search" aria-label="New search" onClick={() => go("Searches", "add")}><Plus size={15}/></button>
    </div>
    <div className="nav-list saved-searches">
      {data.settings.searches.map((s, i) => <button key={s.id} onClick={() => go("Opportunities", s.id)}>
        <span className={`dot ${s.enabled ? (["blue", "orange", "purple"][i % 3]) : "off"}`}/><span className="truncate">{s.name}</span>
      </button>)}
    </div>
    <div className="spacer"/>
    <div className="nav-list">{manage.map(item)}</div>
    <button className="profile-btn" onClick={() => go("Profile")}><span aria-hidden className="initial">{data.settings.profile.name.slice(0, 1)}</span>
      <span className="truncate">{data.settings.profile.name}</span><ChevronRight size={14}/></button>
  </nav>;
}

function Top({ page, collapsed, expand, find }: { page: Page; collapsed: boolean; expand: () => void; find: () => void }) {
  const { data, run, toast, go } = useKite();
  const [menu, setMenu] = useState(false);
  const settings = data.settings;
  const active = settings.agents.scout.autonomy === "automatic";
  const available = settings.searches.some(x => x.enabled);
  const toggler = async () => {
    setMenu(false);
    await run({ type: "configure", settings: { ...settings, agents: { ...settings.agents, scout: {
      ...settings.agents.scout, autonomy: active ? "manual" : "automatic",
    } } } }, active ? "Scheduled searches paused" : "Scheduled searches resumed");
  };
  return <header className="top">
    {collapsed && <button aria-label="Show sidebar" className="icon" onClick={expand}><PanelLeft size={17}/></button>}
    <strong>{page}</strong><div className="spacer"/>
    {data.demo && <button className="state" onClick={async () => {
      const response = await window.kite.workspace(false);
      if (response.error) toast(response.error, true);
    }}>Sample workspace</button>}
    {data.busy ? <button className="button stop" title="Stop" onClick={() => void run({ type: "cancel" })}>
      <LoaderCircle className="spinner" size={15}/><span className="truncate">{data.busy}</span><Square size={13}/>
    </button> : <>
      <button className="button scan" disabled={!available || settings.agents.scout.autonomy === "off"}
        onClick={() => void run({ type: "scan" }, "Scan finished")}><RefreshCw size={14}/>Scan now</button>
      <button className="agent-status" aria-expanded={menu} onClick={() => setMenu(!menu)}>
        <span className={`dot ${data.nextScan ? "" : "off"}`}/>{data.nextScan ? "Scout active" : "Scout paused"}<ChevronDown size={14}/>
      </button>
    </>}
    <button className="icon" onClick={find} title="Find an opportunity (⌘K)" aria-label="Find an opportunity"><Search size={17}/></button>
    {menu && <><button className="curtain" aria-label="Close menu" onClick={() => setMenu(false)}/><div className="menu">
      <button disabled={!available} onClick={() => void toggler()}>{active ? <CirclePause size={16}/> : <CirclePlay size={16}/>}{active ? "Pause scheduled scans" : "Resume scheduled scans"}</button>
      <button onClick={() => { setMenu(false); go("Searches"); }}><SearchCheck size={16}/>Edit searches</button>
      <button onClick={() => { setMenu(false); go("Profile"); }}><UserRound size={16}/>Your profile</button>
      <button onClick={async () => {
        setMenu(false);
        const response = await window.kite.workspace(!data.demo);
        if (response.error) toast(response.error, true);
      }}><Logo size={17}/>{data.demo ? "Open my workspace" : "Explore sample workspace"}</button>
    </div></>}
  </header>;
}

function Find({ close }: { close: () => void }) {
  const { data, show } = useKite();
  const [value, set] = useState("");
  const matched = data.jobs.filter(job => `${job.company} ${job.title} ${job.location}`.toLowerCase().includes(value.toLowerCase()));
  return <Sheet title="Find an opportunity" close={close}><div className="sheet-body stack">
    <input autoFocus placeholder="Company, role or location" aria-label="Find by name" value={value} onChange={e => set(e.target.value)}/>
    {matched.length ? <div className="list">{matched.map(job => <Row job={job} key={job.id} action={() => { close(); show(job); }}/>)}</div> : <p>No results for this search.</p>}
  </div></Sheet>;
}

function Composer({ focus, job }: { focus?: boolean; job?: Opportunity }) {
  const { chat, data } = useKite();
  const [text, set] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    if (data.busy || !text.trim()) return;
    chat(text); set("");
  }
  return <form className="ask" onSubmit={submit}>
    <button type="button" aria-label="Open recruiter" className="icon" onClick={() => chat()}><Logo size={25}/></button>
    <input autoFocus={focus} aria-label="Ask Kite" maxLength={2000} value={text} onChange={e => set(e.target.value)} placeholder={job ? `Ask about ${job.company} or request a CV…` : "Ask about a role or request a cover letter…"} />
    {!focus && <button type="button" className="key" onClick={() => chat()}>⌘ J</button>}
    <button type="submit" className="send" aria-label="Send question" disabled={!text.trim() || !!data.busy}><ArrowUp size={18}/></button>
  </form>;
}

function Conversation({ close, job, prepare }: {
  close: () => void; job?: Opportunity; prepare: (id: string, brief: Brief) => void;
}) {
  const { data, chat, run, go, show } = useKite();
  const end = useRef<HTMLDivElement>(null);
  const messages = data.chat.filter(c => c.jobId === job?.id).reverse();
  useEffect(() => { end.current?.scrollIntoView(); }, [data.chat, data.busy]);
  return <Sheet title="Your recruiter" close={close}>
    <div className="sheet-body stack">
      <div className="advisor"><Logo/><p>{job ? "Ask about " + job.company + ", who to contact or what to write." : "Find jobs or clients, check a match or prepare an application."} You review each request before writing starts.{data.demo && " Replies here are simulated."}</p></div>
      {!messages.length && <div className="stack">{(job ? ["What should I confirm before applying?", "Who should I contact for this opening?", "Prepare a CV and cover letter for this role."] :
        ["Which role should I prioritize?", "Find more jobs for my profile.", "Find client projects for my skills.", "Check Reddit for paid work."]).map(q => <button className="button self" key={q} disabled={!!data.busy} onClick={() => chat(q)}>{q}</button>)}</div>}
      {messages.map(c => {
        const next = c.next;
        const contact = next?.tab === "contact" && data.jobs.find(j => j.id === next.id);
        const suggestion = c.suggestion;
        const target = suggestion && data.jobs.find(j => j.id === suggestion.id);
        return <div className="exchange" key={c.at}><p className="question">{c.question}</p>
          <div className="advisor"><Logo size={23}/><div className="stack">
            <p>{c.answer}</p>
            {next && next.tab !== "contact" && <button className="button self" disabled={!!data.busy}
              onClick={() => go("Discover", next.tab)}>
              {{ jobs: "Find openings", clients: "Find client briefs", reddit: "Review Reddit", sources: "Manage sources", agent: "Bring in results" }[next.tab]}
              <ChevronRight size={15}/>
            </button>}
            {contact && <button className="button self" disabled={!!data.busy} onClick={() => { close(); show(contact, "Contact"); }}>
              Contact options for {contact.company}<ChevronRight size={15}/>
            </button>}
            {target && suggestion && canPrepare(target, Date.now()) &&
              <div className="stack">
                <small>{target.title}</small>
                <button className="button self" disabled={!!data.busy} onClick={() => prepare(target.id, suggestion.request)}>
                  Check brief for {target.company}<ChevronRight size={15}/>
                </button>
              </div>}
          </div></div>
        </div>;
      })}
      {data.busy && <button className="button self" onClick={() => void run({ type: "cancel" })}><LoaderCircle className="spinner" size={14}/>{data.busy} · Stop</button>}
      <div ref={end}/>
    </div>
    <div className="sheet-foot"><Composer focus job={job}/></div>
  </Sheet>;
}

function App() {
  const [data, update] = useState<Snapshot>();
  const [page, setPage] = useState<Page>("Today");
  const [filter, setFilter] = useState<string>();
  const [target, setTarget] = useState<{ id: string; tab?: "Application" | "Contact"; brief?: Brief }>();
  const [modal, setModal] = useState<"find" | "chat">();
  const [collapsed, setCollapsed] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [failure, setFailure] = useState(false);
  const main = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const toast = useCallback((text: string, error = false) => {
    window.clearTimeout(timer.current);
    setNotice({ text, error });
    timer.current = window.setTimeout(() => setNotice(undefined), error ? 8500 : 3500);
  }, []);
  useEffect(() => {
    let version = 0;
    async function refresh() {
      const current = ++version;
      try {
        const next = await window.kite.snapshot();
        if (version === current) { update(next); setFailure(false); }
      } catch { setFailure(true); }
    }
    const off = window.kite.onChange(() => void refresh());
    void refresh();
    return () => { version++; off(); };
  }, []);
  useEffect(() => {
    function shortcuts(event: KeyboardEvent) {
      if (!data?.configured) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && (key === "j" || key === "k")) {
        event.preventDefault(); setModal(key === "j" ? "chat" : "find");
      }
    }
    document.addEventListener("keydown", shortcuts);
    return () => document.removeEventListener("keydown", shortcuts);
  }, [data?.configured]);
  useEffect(() => { main.current?.scrollTo({ top: 0 }); }, [page, target, filter]);

  if (failure) return <div className="empty"><p>Kite couldn’t open the workspace.</p><button className="button" onClick={() => location.reload()}>Reload</button></div>;
  if (!data) return <div className="empty"><Logo/>Opening Kite…</div>;
  async function run(command: Command, success?: string) {
    try {
      const result = await window.kite.act(command);
      if (result.error) { toast(result.error, true); return false; }
      if (command.type === "addOpening" && result.openingId) {
        setTarget({ id: result.openingId, tab: "Application" });
      }
      if (command.type === "applicationFiles" || command.type === "downloadMaterials") {
        if (!result.documents) throw new Error("Missing application files");
        if (result.documents.length === 1) downloadDocument(result.documents[0]);
        else await downloadApplication(result.documents, data?.jobs.find(j => j.id === command.id)?.company ?? "Application",
          command.type === "downloadMaterials" && command.letterFirst);
      }
      if (success) toast(success);
      return true;
    } catch { toast("Kite couldn’t complete this action.", true); return false; }
  }
  function go(next: Page, search?: string) {
    setModal(undefined); setTarget(undefined); setPage(next); setFilter(search);
  }
  function show(job: Opportunity, tab?: "Application" | "Contact") { setTarget({ id: job.id, tab }); }
  function chat(question?: string) {
    setModal("chat");
    if (question?.trim()) void run({ type: "chat", question, id: target?.id });
  }
  const job = data.jobs.find(j => j.id === target?.id);
  const content = {
    Today: <Today/>, Inbox: <Inbox/>, Saved: <Jobs key="saved" saved/>,
    Discover: <Discover tab={filter}/>,
    Opportunities: <Jobs key={filter ?? "open"} initial={filter} saved={false}/>,
    Searches: <Searches key={filter ?? "search"} initial={filter}/>, Activity: <Activity/>,
    Specialists: <Specialists/>, Connections: <Connections/>, Profile: <Profile/>,
  }[page];
  return <Context.Provider value={{ data, run, go, show, toast, chat, error: notice?.error ? notice.text : undefined }}>
    {data.configured ? <div className="desktop">
      {!collapsed && <Side current={page} collapse={() => setCollapsed(true)}/>}
      <div className="workspace">
        <Top page={page} collapsed={collapsed} expand={() => setCollapsed(false)} find={() => setModal("find")}/>
        <main ref={main}><div className="content">
          {job && target ? <Detail key={JSON.stringify(target)} job={job} back={() => setTarget(undefined)} initialTab={target.tab} brief={target.brief}/> : content}
        </div></main>
        {(["Today", "Opportunities", "Saved", "Inbox"].includes(page) || job) &&
          <footer><div className="content"><Composer job={job}/></div></footer>}
      </div>
      {modal === "find" && <Find close={() => setModal(undefined)}/>}
      {modal === "chat" && <Conversation close={() => setModal(undefined)} job={job} prepare={(id, brief) => {
        setModal(undefined); setTarget({ id, tab: "Application", brief });
      }}/>}
    </div> : <Profile first/>}
    {notice && <div className={`toast ${notice.error ? "error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}<button className="icon" aria-label="Dismiss" onClick={() => setNotice(undefined)}><X size={14}/></button></div>}
  </Context.Provider>;
}
createRoot(document.getElementById("root")!).render(<App/>);
