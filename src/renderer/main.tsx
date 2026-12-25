import "./style.css";
import { lazy, startTransition, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import {
  ArrowUp, Bot, BriefcaseBusiness, ChevronRight, CirclePause, Handshake, House, LoaderCircle, MessageCircle,
  PanelLeft, RefreshCw, Search, Square, X, type LucideIcon,
} from "lucide-react";
import type { Command } from "../core/commands.ts";
import type { Opportunity } from "../core/model.ts";
import type { MaterialRequest } from "../core/brief.ts";
import { acceptBrief } from "./requests.ts";
import { canPrepare } from "../core/freshness.ts";
import { QueueBadge, QueueProvider, Today } from "./today.tsx";
import { writing } from "./focus.ts";
import { ActionsContext, Avatar, Logo, Problem, Row, Sheet, useActions, useKite, type Actions, type JobTab, type Page } from "./ui.tsx";
import { kept, somethingUnsaved, unsaved } from "./unsaved.ts";
import { displaySite, shortcut } from "./words.ts";
import { follow, latest, useData, useSnapshot } from "./workspace.ts";

const Clients = lazy(async () => ({ default: (await import("./clients.tsx")).Clients }));
const ClientPage = lazy(async () => ({ default: (await import("./clients.tsx")).ClientPage }));
const Jobs = lazy(async () => ({ default: (await import("./jobs.tsx")).Jobs }));
const Detail = lazy(async () => ({ default: (await import("./opportunity.tsx")).Detail }));
const Team = lazy(async () => ({ default: (await import("./team.tsx")).Team }));
const You = lazy(async () => ({ default: (await import("./you.tsx")).You }));
const FirstRun = lazy(async () => ({ default: (await import("./first-run.tsx")).FirstRun }));

const pages: [Page, LucideIcon][] = [["Today", House], ["Clients", Handshake], ["Jobs", BriefcaseBusiness], ["Team", Bot]];

function Side({ current, collapse }: { current: Page; collapse: () => void }) {
  const { go } = useActions();
  const name = useData(data => data.settings.profile.name);
  return <nav className="side" aria-label="Main">
    <div className="brand"><Logo size={34}/><strong>Kite</strong><div className="spacer"/>
      <button className="icon" title="Collapse sidebar" aria-label="Collapse sidebar" onClick={collapse}><PanelLeft size={16}/></button>
    </div>
    <div className="nav-list">{pages.map(([page, Icon]) =>
      <button key={page} onClick={() => go(page)} aria-current={current === page ? "page" : undefined}>
        <Icon size={17} aria-hidden/>{page}{page === "Today" && <QueueBadge/>}
      </button>)}</div>
    <div className="spacer"/>
    <button className="profile-btn" onClick={() => go("You")} aria-current={current === "You" ? "page" : undefined}>
      <span aria-hidden className="initial">{name.slice(0, 1)}</span>
      <span className="truncate">{name}</span><ChevronRight size={14} aria-hidden/></button>
  </nav>;
}

function Top({ page, collapsed, expand, find }: { page: Page; collapsed: boolean; expand: () => void; find: () => void }) {
  const { run, go, chat, openWorkspace } = useActions();
  const demo = useData(data => data.demo);
  const busy = useData(data => data.busy);
  const paused = useData(data => data.paused);
  const settings = useData(data => data.settings);
  const scannable = !paused && settings.agents.scout.autonomy !== "off" && settings.searches.some(search => search.enabled);
  return <header className="top">
    {collapsed && <button aria-label="Show sidebar" className="icon" onClick={expand}><PanelLeft size={17}/></button>}
    <strong>{page}</strong><div className="spacer"/>
    {demo && <button className="state" onClick={() => void openWorkspace(false)}>Sample workspace</button>}
    {paused && <button className="state" onClick={() => go("Today")}><CirclePause size={14} aria-hidden/>Paused</button>}
    {busy ? <button className="button stop" title="Stop" onClick={() => void run({ type: "cancel" })}>
      <LoaderCircle className="spinner" size={15}/><span className="truncate">{busy}</span><Square size={13}/>
    </button> : (page === "Today" || page === "Jobs") && <button className="button scan" disabled={!scannable}
      onClick={() => void run({ type: "scan" }, "Scan finished")}><RefreshCw size={14}/>Scan now</button>}
    <button className="icon" onClick={() => chat()} title={`Talk to your recruiter (${shortcut("J")})`} aria-label="Talk to your recruiter"><MessageCircle size={17}/></button>
    <button className="icon" onClick={find} title={`Find a job or client (${shortcut("K")})`} aria-label="Find a job or client"><Search size={17}/></button>
  </header>;
}

const resultLimit = 30;

function Find({ close }: { close: () => void }) {
  const { openClient, show } = useActions();
  const jobs = useData(data => data.jobs);
  const prospects = useData(data => data.prospects);
  const [value, set] = useState("");
  const query = value.trim().toLowerCase();
  const clients = prospects.filter(({ company, website }) => `${company} ${website}`.toLowerCase().includes(query));
  const matched = jobs.filter(job => `${job.company} ${job.title} ${job.location}`.toLowerCase().includes(query));
  return <Sheet title="Find a job or client" close={close}><div className="sheet-body stack">
    <input autoFocus placeholder="Company, role or location" aria-label="Find by name" value={value} onChange={e => set(e.target.value)}/>
    {clients.length > 0 && <><h3>Clients</h3><div className="list">{clients.slice(0, resultLimit).map(({ id, company, signal }) =>
      <button className="job-row" key={id} onClick={() => { close(); openClient(id); }}><Avatar company={company}/>
        <span className="grow"><strong>{company}</strong><span className="secondary">{displaySite(signal.text)}</span></span><ChevronRight size={15} aria-hidden/></button>)}</div></>}
    {matched.length > 0 && <><h3>Jobs</h3><div className="list">{matched.slice(0, resultLimit).map(job =>
      <Row job={job} key={job.id} action={() => { close(); show(job); }}/>)}</div></>}
    {(clients.length > resultLimit || matched.length > resultLimit) && <p className="muted">Type more of the name to see the rest.</p>}
    {!clients.length && !matched.length && <p>No job or client with this name.</p>}
  </div></Sheet>;
}

const questions = unsaved<string>();

function hint(page: Page, job?: Opportunity) {
  return job ? `Ask about ${job.company} or request a CV…`
    : page === "Clients" ? "Ask about client work or which project to pitch…" : "Ask about a role or request a cover letter…";
}

function Composer({ focus, job, page }: { focus?: boolean; job?: Opportunity; page: Page }) {
  const { chat } = useActions();
  const busy = useData(data => data.busy);
  const key = job?.id ?? "";
  const text = questions.useHeld(key) ?? "";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    if (await chat(text)) questions.clear(key, text);
  }
  return <form className="ask" onSubmit={event => void submit(event)}>
    <button type="button" aria-label="Open recruiter" className="icon" onClick={() => chat()}><Logo size={25}/></button>
    <input autoFocus={focus} aria-label="Ask Kite" maxLength={2000} value={text} onChange={e => questions.hold(key, e.target.value || undefined)} placeholder={hint(page, job)} />
    {!focus && <button type="button" className="key" onClick={() => chat()}>{shortcut("J")}</button>}
    <button type="submit" className="send" aria-label="Send question" disabled={!text.trim() || !!busy}><ArrowUp size={18}/></button>
  </form>;
}

function Conversation({ close, job, page, prepare }: {
  close: () => void; job?: Opportunity; page: Page; prepare: (target: Opportunity, brief: MaterialRequest) => void;
}) {
  const { data, chat, run, go, show } = useKite();
  const end = useRef<HTMLDivElement>(null);
  const messages = data.chat.filter(c => c.jobId === job?.id).reverse();
  useEffect(() => { end.current?.scrollIntoView(); }, [data.chat, data.busy]);
  return <Sheet title="Your recruiter" close={close}>
    <div className="sheet-body stack">
      <div className="advisor"><Logo/><p>{job ? "Ask about " + job.company + ", who to contact or what to write." : "Find jobs or clients, check a match or prepare an application."} You review each request before writing starts.{data.demo && " Replies here are simulated."}</p></div>
      {!messages.length && <div className="stack">{(job ? ["What should I confirm before applying?", "Who should I contact for this opening?", "Prepare a CV and cover letter for this role."] :
        page === "Clients" ? ["Which client project should I pitch first?", "Find client projects for my skills.", "Check Reddit for paid work."] :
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
              onClick={() => go("You", next.tab)}>
              {{ jobs: "Find openings", clients: "Find client briefs", reddit: "Review Reddit", sources: "Manage sources", agent: "Bring in results" }[next.tab]}
              <ChevronRight size={15}/>
            </button>}
            {contact && <button className="button self" disabled={!!data.busy} onClick={() => { close(); show(contact, "Contact"); }}>
              Contact options for {contact.company}<ChevronRight size={15}/>
            </button>}
            {target && suggestion && canPrepare(target, Date.now()) &&
              <div className="stack">
                <small>{target.title}</small>
                <button className="button self" disabled={!!data.busy} onClick={() => prepare(target, suggestion.request)}>
                  Check brief for {target.company}<ChevronRight size={15}/>
                </button>
              </div>}
          </div></div>
        </div>;
      })}
      {data.busy && <button className="button self" onClick={() => void run({ type: "cancel" })}><LoaderCircle className="spinner" size={14}/>{data.busy} · Stop</button>}
      <div ref={end}/>
    </div>
    <div className="sheet-foot"><Composer focus job={job} page={page}/></div>
  </Sheet>;
}

type Place = { list: ReturnType<typeof kept<string>>; page: Page; view?: string; client?: string; job?: { id: string; tab?: JobTab; revision?: number }; from?: Place };

function Toast({ className, text, dismiss }: { className: string; text: string; dismiss: () => void }) {
  return <div className={className}>{text}<button className="icon" aria-label="Dismiss" onClick={dismiss}><X size={14}/></button></div>;
}

function Failed() {
  return <div className="empty"><p>Kite couldn’t open the workspace.</p><button className="button" onClick={() => location.reload()}>Reload</button></div>;
}

function App() {
  const data = useSnapshot();
  const [place, move] = useState<Place>(() => ({ page: "Today", list: kept<string>() }));
  const [modal, setModal] = useState<"find" | "chat">();
  const [collapsed, setCollapsed] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [failure, setFailure] = useState(false);
  const main = useRef<HTMLElement>(null);
  const shown = useRef(place);
  const timer = useRef<number | undefined>(undefined);
  const toast = useCallback((text: string, error = false) => {
    window.clearTimeout(timer.current);
    setNotice({ text, error });
    timer.current = window.setTimeout(() => setNotice(undefined), error ? 8500 : 3500);
  }, []);
  useEffect(() => follow(window.kite, setFailure), []);
  const configured = !!data?.configured;
  useEffect(() => {
    if (!configured) return;
    function shortcuts(event: KeyboardEvent) {
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && (key === "j" || key === "k")) {
        event.preventDefault(); setModal(key === "j" ? "chat" : "find");
      }
    }
    document.addEventListener("keydown", shortcuts);
    return () => document.removeEventListener("keydown", shortcuts);
  }, [configured]);
  const job = data?.jobs.find(row => row.id === place.job?.id);
  useEffect(() => {
    const previous = shown.current;
    if (previous === place || !main.current) return;
    // The save can finish before the snapshot containing the new opening arrives.
    if (place.job && !job) return;
    shown.current = place;
    if (previous.from === place && document.activeElement?.matches(".row-wrap .job-row")) return;
    main.current.scrollTo({ top: 0 });
    // A tab keeps the focus. A new page, or a control that is gone, hands it to the heading.
    const moved = previous.page !== place.page || previous.client !== place.client || previous.job !== place.job;
    const heading = main.current.querySelector("h1");
    if (!heading || writing() || !moved && document.activeElement !== document.body) return;
    heading.tabIndex = -1;
    heading.focus();
  }, [place, job]);

  const navigate = useCallback((next: (current: Place) => Place) => {
    const pressed = document.activeElement;
    flushSync(() => setModal(undefined));
    // A dialog that closes can put the focus back into the question field. Nobody writes there yet.
    if (document.activeElement !== pressed) writing()?.blur();
    // Keep the page on screen until the code for the next one is ready.
    startTransition(() => move(next));
  }, []);
  const actions = useMemo<Actions>(() => {
    const open = (current: Place, next: Pick<Place, "client" | "job">): Place =>
      ({ page: current.page, view: current.view, list: current.list, ...next, from: next.job?.id && next.job.id === current.job?.id ? current.from : current });
    async function run(command: Command, success?: string) {
      try {
        const result = await window.kite.act(command);
        if (result.error) { toast(result.error, true); return; }
        if (command.type === "addOpening" && result.openingId) {
          const id = result.openingId;
          navigate(current => open(current, { job: { id, tab: command.project ? "Contact" : "Application" } }));
        }
        if (command.type === "applicationFiles" || command.type === "downloadMaterials") {
          if (!result.documents) throw new Error("Missing application files");
          const { downloadApplication, downloadDocument } = await import("./files.ts");
          if (result.documents.length === 1) downloadDocument(result.documents[0]);
          else await downloadApplication(result.documents, latest().jobs.find(job => job.id === command.id)?.company ?? "Application",
            command.type === "downloadMaterials" && command.letterFirst);
        }
        if (success) toast(success);
        return result;
      } catch { toast("Kite couldn’t complete this action.", true); }
    }
    return {
      run, toast,
      go: (page, view) => navigate(current => ({
        page, view, list: view && current.page === page && !current.job && !current.client ? current.list : kept<string>(),
      })),
      show: (job, tab) => navigate(current => open(current, { job: { id: job.id, tab } })),
      openClient: client => navigate(current => open(current, { client })),
      async chat(question) {
        setModal("chat");
        return !!question?.trim() && !!await run({ type: "chat", question, id: shown.current.job?.id });
      },
      // The window loads again. Pass whether something is typed that no unsaved store knows of.
      async openWorkspace(sample, typed = false) {
        if ((typed || somethingUnsaved()) && !confirm(`Open ${sample ? "the sample" : "your workspace"}? What you have not saved yet will be lost.`)) return;
        const { error } = await window.kite.workspace(sample);
        if (error) toast(error, true);
      },
    };
  }, [toast, navigate]);

  if (failure) return <Failed/>;
  if (!data) return <div className="empty"><Logo/>Opening Kite…</div>;
  const back = () => startTransition(() => move(current => current.from ?? { page: current.page, view: current.view, list: current.list }));
  const { page, view } = place;
  const client = data.prospects.find(row => row.id === place.client);
  function content() {
    if (job && place.job) return <Detail key={JSON.stringify(place.job)} job={job} back={back} initialTab={place.job.tab}/>;
    if (client) return <ClientPage key={client.id} prospect={client} back={back}/>;
    switch (page) {
      case "Today": return <Today/>;
      case "Clients": return <Clients view={view} list={place.list}/>;
      case "Jobs": return <Jobs view={view} list={place.list}/>;
      case "Team": return <Team view={view}/>;
      case "You": return <You view={view}/>;
    }
  }
  return <ActionsContext value={actions}><Problem value={notice?.error ? notice.text : undefined}>
    {configured ? <QueueProvider><div className="desktop">
      {!collapsed && <Side current={page} collapse={() => setCollapsed(true)}/>}
      <div className="workspace">
        <Top page={page} collapsed={collapsed} expand={() => setCollapsed(false)} find={() => setModal("find")}/>
        <main ref={main}><div className="content"><Suspense>{content()}</Suspense></div></main>
        {(page !== "Team" && page !== "You" || job) &&
          <footer><div className="content"><Composer job={job} page={page}/></div></footer>}
      </div>
      {modal === "find" && <Find close={() => setModal(undefined)}/>}
      {modal === "chat" && <Conversation close={() => setModal(undefined)} job={job} page={page} prepare={(target, brief) => {
        acceptBrief(target, brief);
        navigate(current => ({ ...current, job: { id: target.id, tab: "Application", revision: (current.job?.revision ?? 0) + 1 }, from: current.job ? current.from : current }));
      }}/>}
    </div></QueueProvider> : <Suspense><FirstRun/></Suspense>}
    <div role="status">{notice && !notice.error && <Toast className="toast" text={notice.text} dismiss={() => setNotice(undefined)}/>}</div>
    <div role="alert">{notice?.error && <Toast className="toast error" text={notice.text} dismiss={() => setNotice(undefined)}/>}</div>
  </Problem></ActionsContext>;
}
createRoot(document.getElementById("root")!).render(<App/>);
