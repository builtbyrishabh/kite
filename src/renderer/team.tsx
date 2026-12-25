import { useEffect, useRef, type FormEvent } from "react";
import { Bot, Check, FilePenLine, FileUser, ScanSearch, ShieldCheck, Telescope } from "lucide-react";
import { roles, skills, type Agent, type Role, type Settings, type Skill, type Snapshot } from "../core/model.ts";
import { Log } from "./log.tsx";
import { StatusLine } from "./status.tsx";
import { Heading, since, soon, useActions } from "./ui.tsx";
import { unsaved } from "./unsaved.ts";
import { latest, useData } from "./workspace.ts";
import "./team.css";

const icons = { scout: Telescope, researcher: ScanSearch, recruiter: Bot, writer: FilePenLine, cv: FileUser, reviewer: ShieldCheck };
// In the order the work passes through them.
const order: Role[] = ["scout", "researcher", "writer", "reviewer", "cv", "recruiter"];

// What these four may do without being asked.
const automatic: Partial<Record<Role, string>> = {
  scout: "Run scheduled scans", researcher: "Read companies’ websites when Kite looks for clients",
  writer: "Prepare drafts within the daily limit", reviewer: "Review drafts automatically",
};

type Draft = { agent: Agent; dailyDrafts: number };
// Settings that are typed but not saved, by role.
const drafts = unsaved<Draft>();

function usually(role: Role, { agents, dailyDrafts }: Settings) {
  const { autonomy } = agents[role];
  if (autonomy === "off") return "Nothing. This specialist is off.";
  if (autonomy === "manual") return "Waits until you ask.";
  if (role === "scout") return "Scans on schedule.";
  if (role === "researcher") return "Reads companies’ websites when Kite looks for clients.";
  if (role === "reviewer") return "Checks each new text.";
  return dailyDrafts ? `Prepares up to ${dailyDrafts} application drafts in 24 hours.` : "Writes when there is a client email or an answer to draft.";
}

const accessLabels = [["listing", "Read the listing"], ["profile", "Use profile summary and skills"], ["evidence", "Read confirmed examples"]] as const;

function toggled<T>(list: T[], value: T, on: boolean) {
  return on ? [...list, value] : list.filter(item => item !== value);
}

function RoleSettings({ role, settings }: { role: Role; settings: Settings }) {
  const { run } = useActions();
  const providers = useData(data => data.providers);
  const demo = useData(data => data.demo);
  const busy = useData(data => data.busy);
  const held = drafts.useHeld(role);
  const saved: Draft = { agent: settings.agents[role], dailyDrafts: settings.dailyDrafts };
  const { agent, dailyDrafts } = held ?? saved;
  const { name } = roles[role];
  const writes = role === "writer" || role === "reviewer" || role === "cv";
  const hold = (next: Partial<Draft>) => drafts.hold(role, { agent, dailyDrafts, ...next });
  const change = (next: Partial<Agent>) => hold({ agent: { ...agent, ...next } });
  async function save(event: FormEvent) {
    event.preventDefault();
    const now = latest().settings;
    if (await run({ type: "configure", settings: { ...now, dailyDrafts: role === "writer" ? dailyDrafts : now.dailyDrafts,
      agents: { ...now.agents, [role]: agent } } }, `${name} updated`)) drafts.clear(role, held);
  }
  return <form className="stack form" onSubmit={event => void save(event)}>
    <label>Autonomy<select value={agent.autonomy} onChange={event => change({ autonomy: event.target.value as Agent["autonomy"] })}>
      {automatic[role] && <option value="automatic">{automatic[role]}</option>}
      <option value="manual">Only when I ask</option><option value="off">Off</option>
    </select></label>
    {role === "writer" && <label>Automatic drafts per 24 hours<input type="number" min={0} max={5} required value={Number.isNaN(dailyDrafts) ? "" : dailyDrafts}
      onChange={event => hold({ dailyDrafts: event.target.valueAsNumber })}/>
      <small>For job applications. Zero turns this off. Each attempt uses up to one writing and one review request. Both roles must allow automatic work.</small></label>}
    <div className="two-fields">
      <label>Subscription<select value={agent.provider} onChange={event => change({ provider: event.target.value })}>
        {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label>
      <label>Model override<input placeholder="CLI default" autoComplete="off" spellCheck={false} disabled={demo} value={agent.model} maxLength={120}
        onChange={event => change({ model: event.target.value })}/></label>
    </div>
    {role === "scout" && <small>Scheduled scans use local filters. The CLI runs only when you ask for an extra fit check.</small>}
    <label>Custom instructions<textarea rows={4} maxLength={2000} value={agent.instructions} placeholder="What should this specialist pay attention to?"
      onChange={event => change({ instructions: event.target.value })}/></label>
    <fieldset className="stack"><legend>Skills</legend>
      {(Object.keys(skills) as Skill[]).map(id => <label key={id} className="check"><input type="checkbox" checked={agent.skills.includes(id)}
        onChange={event => change({ skills: toggled(agent.skills, id, event.target.checked) })}/>{skills[id].name}</label>)}
    </fieldset>
    <fieldset className="stack"><legend>Permissions</legend>
      {accessLabels.map(([id, label]) => (id !== "evidence" || writes) && <label key={id} className="check"><input type="checkbox" checked={agent.access.includes(id)}
        onChange={event => change({ access: toggled(agent.access, id, event.target.checked) })}/>{label}{id === "evidence" && role !== "writer" && " and CV experience for requested CVs"}</label>)}
      <small>Listing access is required to run a task. Writing and reviewing also require confirmed examples. No permission here allows sending. You approve every email yourself.</small>
    </fieldset>
    <div className="inline wrap">
      <button className="primary" disabled={!!busy}><Check size={16} aria-hidden/>Save {name}</button>
      {held && <button type="button" className="button" onClick={() => drafts.hold(role, undefined)}>Discard changes</button>}
      {busy && <small>You can save when Kite finishes the current task. Your changes stay here.</small>}
    </div>
  </form>;
}

function Specialist({ role, status, settings, open }: { role: Role; status: Snapshot["team"][Role]; settings: Settings; open: boolean }) {
  const Icon = icons[role];
  const { name, job } = roles[role];
  const changed = !!drafts.useHeld(role);
  const provider = useData(data => data.providers.find(row => row.id === data.settings.agents[role].provider));
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!open || !details.current) return;
    details.current.open = true;
    details.current.scrollIntoView({ block: "center" });
  }, [open]);
  return <article className="specialist">
    <Icon size={21} aria-hidden/>
    <div className="grow">
      <h2>{name}{status.now && <span className="state good">Working</span>}</h2>
      <p className="muted">{job}</p>
      <dl>
        <dt>Now</dt><dd>{status.now ?? "Nothing"}</dd>
        <dt>Last</dt><dd>{status.last ? <>{status.last.text} <span className="muted">· {since(status.last.at)}</span></> : "Nothing yet"}</dd>
        <dt>Next</dt><dd>{status.next ? `${status.next.text} ${soon(status.next.at)}` : usually(role, settings)}</dd>
      </dl>
      {provider && !provider.ready && settings.agents[role].autonomy !== "off" &&
        (provider.checking ? <p className="muted">Checking {provider.name}…</p> : <p className="warning">{provider.message}</p>)}
      <details ref={details}><summary>{name} settings{changed && <span className="state">Not saved</span>}</summary>
        <RoleSettings role={role} settings={settings}/></details>
    </div>
  </article>;
}

function Specialists({ view }: { view?: string }) {
  const team = useData(data => data.team);
  const settings = useData(data => data.settings);
  return <div className="list specialists">{order.map(role =>
    <Specialist key={role} role={role} status={team[role]} settings={settings} open={view === role}/>)}</div>;
}

// A view is a specialist whose settings should be open, or "log".
export function Team({ view }: { view?: string }) {
  const { go } = useActions();
  return <>
    <Heading title="Team" copy="What each specialist is doing, what it did last and what it does next."/>
    <div className="tabs">
      <button aria-pressed={view !== "log"} onClick={() => go("Team")}>Specialists</button>
      <button aria-pressed={view === "log"} onClick={() => go("Team", "log")}>Activity</button>
    </div>
    {view === "log" ? <Log/> : <><StatusLine/><Specialists view={view}/></>}
  </>;
}
