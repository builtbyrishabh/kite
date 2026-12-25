import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CloudMoon, CloudSun, Sun } from "lucide-react";
import { approach } from "../core/approach.ts";
import type { Role } from "../core/model.ts";
import { AnswerCard, Approvals, Batches, BeforeSending, ChatCard, EmailCard } from "./approvals.tsx";
import { happened, progress, type Event } from "./history.ts";
import { current } from "./home.tsx";
import { needsYou, type Target, type Task } from "./queue.ts";
import { StatusLine, useNotReady } from "./status.tsx";
import { Avatar, moment, More, Section, since, Time, useActions } from "./ui.tsx";
import { counted } from "./words.ts";
import { useData } from "./workspace.ts";
import "./today.css";

export function useNeedsYou() {
  const busy = useData(data => data.busy);
  const demo = useData(data => data.demo);
  const discovery = useData(data => data.discovery);
  const jobs = useData(data => data.jobs);
  const mail = useData(data => data.mail);
  const outbox = useData(data => data.outbox);
  const outreach = useData(data => data.outreach);
  const prospects = useData(data => data.prospects);
  const settings = useData(data => data.settings);
  const team = useData(data => data.team);
  return useMemo(() => needsYou({ busy, demo, discovery, jobs, mail, outbox, outreach, prospects, settings, team }, Date.now()),
    [busy, demo, discovery, jobs, mail, outbox, outreach, prospects, settings, team]);
}

function useOpen() {
  const { go, openClient, show } = useActions();
  return (target: Target) => {
    if ("job" in target) show(target.job, target.tab);
    else if ("client" in target) openClient(target.client);
    else go(target.page, target.view);
  };
}

// Counted by the page that lists them: a project that a client posted is under Clients.
function useStrongMatches() {
  const jobs = useData(data => data.jobs);
  return useMemo(() => {
    const strong = jobs.filter(job => current(job) && job.matches[0]?.bucket === "strong");
    const projects = strong.filter(job => approach(job).project).length;
    return { jobs: strong.length - projects, projects };
  }, [jobs]);
}

function Greeting({ count }: { count: number }) {
  const name = useData(data => data.settings.profile.name);
  const strong = useStrongMatches();
  const matches = [strong.jobs && counted(strong.jobs, "strong job match", "strong job matches"),
    strong.projects && counted(strong.projects, "client project")].filter(Boolean).join(" and ");
  const blocked = useNotReady().length > 0;
  const hour = new Date().getHours();
  const Weather = hour < 6 || hour >= 18 ? CloudMoon : hour < 12 ? Sun : CloudSun;
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return <div className="hero today-hero">
    <div className="dateline"><Weather size={16} aria-hidden/>{new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</div>
    <h1>{greeting}, {name.split(" ")[0]}.</h1>
    <p>{count ? `${counted(count, "thing needs", "things need")} you.` : blocked ? "Your team can’t work yet. See what to do below." : "Nothing needs you right now."}{matches && ` ${matches} to look at.`}</p>
  </div>;
}

const shownAtFirst = 5;

function Tasks({ tasks }: { tasks: Task[] }) {
  const open = useOpen();
  const [all, setAll] = useState(false);
  if (!tasks.length) return null;
  return <><ul className="list tasks">{(all ? tasks : tasks.slice(0, shownAtFirst)).map(task =>
    <li key={task.key}><button className="job-row" onClick={() => open(task.target)}><Avatar company={task.name}/>
      <span className="grow"><strong>{task.title}</strong>
        <span className="secondary">{task.copy}{task.at !== undefined && ` · ${since(task.at)}`}</span></span>
      <span className="mini-action">{task.label}<ChevronRight size={14} aria-hidden/></span></button></li>)}</ul>
    {tasks.length > shownAtFirst && <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${tasks.length}`}</button>}
  </>;
}

function NothingWaits({ children }: { children?: ReactNode }) {
  const { go } = useActions();
  const paused = useData(data => data.paused);
  const nextScan = useData(data => data.nextScan);
  const clients = useData(data => data.settings.clients.enabled);
  const blocked = useNotReady().length > 0;
  return <div className="empty calm">
    <h3>Nothing {blocked && "else "}needs you right now.</h3>
    <p>{paused ? "Kite is paused. Resume to look for new work."
      : nextScan === null ? "Scheduled scans are off, so Kite looks for work only when you ask."
      : `Kite looks for new work ${nextScan <= Date.now() ? "in a moment" : "again " + moment(nextScan)}. Replies and emails to approve appear here.`}</p>
    <div>
      {children}
      {nextScan === null && !paused && <button className="button" onClick={() => go("Team", "scout")}>Turn on scans</button>}
      {!clients && <button className="button" onClick={() => go("You")}>Let Kite find clients too</button>}
    </div>
  </div>;
}

// A finished item takes its button along. Keep the keyboard in the queue instead of at the top of the window.
function useKeepFocus() {
  const section = useRef<HTMLElement>(null);
  const last = useRef<Element>(null);
  useEffect(() => {
    const gone = last.current && (!last.current.isConnected || last.current.matches(":disabled"));
    if (!gone || document.activeElement !== document.body) return;
    last.current = null;
    const heading = section.current?.querySelector("h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
  return { ref: section, onFocus: (event: { target: Element }) => { last.current = event.target; } };
}

function NeedsYou({ queue: { answers, replies, chats, emails, tasks, setup, count } }: { queue: ReturnType<typeof needsYou> }) {
  const { go } = useActions();
  const outbox = useData(data => data.outbox);
  const held = useData(data => data.prospects).filter(prospect => prospect.stage === "held").length;
  const strong = useStrongMatches();
  const approved = outbox.filter(item => item.state === "approved");
  return <section className="needs-you" {...useKeepFocus()}>
    <div className="section-title"><h2>Needs you</h2>{count > 0 && <span className="badge">{count}</span>}</div>
    <Batches items={approved}/>
    {(setup.address || setup.mailbox) && <BeforeSending {...setup}/>}
    {!!answers.length && <><h3>{answers.length === 1 ? "An answer to approve" : "Answers to approve"}</h3>
      <Approvals items={answers} noun="answer">{answers.map(item => <AnswerCard key={item.id} item={item}/>)}</Approvals></>}
    <Tasks tasks={replies}/>
    {!!chats.length && <div className="approvals"><ul className="list">{chats.map(item => <ChatCard key={item.id} item={item}/>)}</ul></div>}
    {!!emails.length && <><h3>{emails.length === 1 ? "An email to approve" : "Emails to approve"}</h3>
      <Approvals items={emails} noun="email">{emails.map(item => <EmailCard key={item.id} item={item}/>)}</Approvals></>}
    <Tasks tasks={tasks}/>
    {!count && <NothingWaits>
      {strong.jobs > 0 && <button className="button" onClick={() => go("Jobs", "strong")}>See {counted(strong.jobs, "strong job match", "strong job matches")}</button>}
      {strong.projects > 0 && <button className="button" onClick={() => go("Clients")}>See {counted(strong.projects, "client project")}</button>}
    </NothingWaits>}
    {held > 0 && <More label={`${counted(held, "company", "companies")} Kite won’t email. You can write to them yourself.`} onClick={() => go("Clients", "held")}/>}
  </section>;
}

function Step({ label, value, working, open }: { label: string; value: number; working?: string; open: () => void }) {
  return <li><button onClick={open}>
    <strong>{value}</strong><span>{label}</span>{working && <span className="working"><span className="dot" aria-hidden/>{working}</span>}
  </button></li>;
}

function TeamStrip() {
  const { go } = useActions();
  const team = useData(data => data.team);
  const activity = useData(data => data.activity);
  const jobs = useData(data => data.jobs);
  const outbox = useData(data => data.outbox);
  const outreach = useData(data => data.outreach);
  const prospects = useData(data => data.prospects);
  const sentToday = useData(data => data.sentToday);
  const { found, read, drafted, checked, waiting, sent, replied } = useMemo(() =>
    progress({ activity, jobs, outbox, outreach, prospects, sentToday }, Date.now()), [activity, jobs, outbox, outreach, prospects, sentToday]);
  const role = (name: Role) => ({ working: team[name].now && "Working", open: () => go("Team", name) });
  const log = () => go("Team", "log");
  return <Section title="Your team in the last 24 hours" action={<More label="Open Team" onClick={() => go("Team")}/>}>
    <ol className="strip">
      <Step label="Scout found" value={found} {...role("scout")}/>
      <Step label="Researcher read" value={read} {...role("researcher")}/>
      <Step label="Writer drafted" value={drafted} {...role("writer")}/>
      <Step label="Reviewer checked" value={checked} {...role("reviewer")}/>
      <Step label="You approve" value={waiting} open={log}/>
      <Step label="Sent" value={sent} open={log}/>
      <Step label="Replied" value={replied} open={log}/>
    </ol>
  </Section>;
}

function EventRow({ event }: { event: Event }) {
  const { run } = useActions();
  const open = useOpen();
  return <li><button className="job-row event" onClick={() => {
    if (event.notice) void run({ type: "read", id: event.notice });
    open(event.target);
  }}><span className={event.problem ? "dot amber" : "dot"} aria-hidden/>
    <span className="grow"><strong>{event.title}</strong>{event.copy && <span className="secondary">{event.copy}</span>}</span>
    {event.notice && <span className="state good">New</span>}<Time at={event.at}/></button></li>;
}

function SinceAway() {
  const { go } = useActions();
  const activity = useData(data => data.activity);
  const clientRun = useData(data => data.clientRun);
  const deliveries = useData(data => data.deliveries);
  const inbox = useData(data => data.inbox);
  const jobs = useData(data => data.jobs);
  const outbox = useData(data => data.outbox);
  const prospects = useData(data => data.prospects);
  const scans = useData(data => data.scans);
  const settings = useData(data => data.settings);
  const events = useMemo(() => happened({ activity, clientRun, deliveries, inbox, jobs, outbox, prospects, scans, settings }).slice(0, 5),
    [activity, clientRun, deliveries, inbox, jobs, outbox, prospects, scans, settings]);
  return <Section title="Since you were away" action={<More label="Full log" onClick={() => go("Team", "log")}/>}>
    {events.length ? <ul className="list tasks">{events.map(event => <EventRow key={event.key} event={event}/>)}</ul>
      : <p className="muted">Nothing yet. Replies, sends, new matches and problems will show up here.</p>}
  </Section>;
}

export function Today() {
  const queue = useNeedsYou();
  return <div className="today">
    <Greeting count={queue.count}/>
    <StatusLine/>
    <NeedsYou queue={queue}/>
    <TeamStrip/>
    <SinceAway/>
  </div>;
}
