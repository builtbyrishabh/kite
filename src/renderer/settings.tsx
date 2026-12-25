import { useState, type FormEvent } from "react";
import { Bot, Check, FilePenLine, FileUser, ScanSearch, ShieldCheck, Telescope } from "lucide-react";
import { roles, skills, type Agent, type Role, type Skill } from "../core/model.ts";
import { edits } from "./edits.ts";
import { checking } from "./providers.ts";
import { Heading, useKite } from "./ui.tsx";
import { latest } from "./workspace.ts";

const icons = { scout: Telescope, researcher: ScanSearch, recruiter: Bot, writer: FilePenLine, cv: FileUser, reviewer: ShieldCheck };

function isRole(value: string | undefined): value is Role {
  return value !== undefined && Object.hasOwn(roles, value);
}

const useAgent = edits<Agent & { dailyDrafts: string }>();

export function Specialists({ initial }: { initial?: string }) {
  const { data, run, go } = useKite();
  const settings = data.settings;
  const [role, choose] = useState<Role>(isRole(initial) ? initial : "scout");
  const spec = roles[role];
  const { value: agent, changed, edit, discard, save } = useAgent(role, { ...settings.agents[role], dailyDrafts: String(settings.dailyDrafts) });
  const writing = role === "writer" || role === "reviewer";
  const automatic = role === "scout" || writing;
  const provider = data.providers.find(p => p.id === agent.provider);
  const toggle = <T,>(list: T[], item: T, on: boolean) => on ? [...list, item] : list.filter(other => other !== item);
  const access = (key: Agent["access"][number]) => ({
    type: "checkbox", checked: agent.access.includes(key),
    onChange: (event: { target: { checked: boolean } }) => edit({ access: toggle(agent.access, key, event.target.checked) }),
  });
  async function submit(event: FormEvent) {
    event.preventDefault();
    const { dailyDrafts, ...next } = agent;
    const current = latest().settings;
    await save(() => run({ type: "configure", settings: {
      ...current, dailyDrafts: Number(dailyDrafts), agents: { ...current.agents, [role]: next },
    } }, `${spec.name} updated`));
  }
  return <>
    <Heading title="Specialists" copy="Give each role its own instructions, skills and access.">
      <button className="button" onClick={() => go("You", "accounts")}>Accounts and limits</button>
    </Heading>
    <div className="specialist-layout">
      <div className="roles">
        {(Object.keys(roles) as Role[]).map(id => {
          const Icon = icons[id];
          return <button key={id} className="role" aria-pressed={role === id} onClick={() => choose(id)}>
            <Icon size={19}/><div><strong>{roles[id].name}</strong><div className="secondary">{roles[id].skill}</div></div>
          </button>;
        })}
      </div>
      <form className="stack form" onSubmit={event => void submit(event)}>
        <div><h2>{spec.name}</h2><p className="muted">{spec.job}</p></div>
        <label>Autonomy<select value={agent.autonomy} onChange={event => {
          const autonomy = (["automatic", "manual", "off"] as const).find(option => option === event.target.value);
          if (autonomy) edit({ autonomy });
        }}>
          {automatic && <option value="automatic">{role === "scout" ? "Run scheduled scans" : role === "writer" ? "Prepare drafts within the daily limit" : "Review drafts automatically"}</option>}
          <option value="manual">Only when I ask</option><option value="off">Off</option>
        </select></label>
        {role === "writer" && <label>Automatic drafts per 24 hours<input type="number" min="0" max="5" required value={agent.dailyDrafts} onChange={event => edit({ dailyDrafts: event.target.value })}/>
          <small>Zero turns this off. Strong matches can wait for the next available slot. Each attempt uses up to one writing and one review request. Both roles must allow automatic work.</small>
        </label>}
        <div className="two-fields">
          <label>Subscription<select value={agent.provider} onChange={event => edit({ provider: event.target.value })}>{data.providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label>Model override<input placeholder="CLI default" disabled={data.demo} value={agent.model} maxLength={120} onChange={event => edit({ model: event.target.value })}/></label>
        </div>
        <small>{provider && checking(provider) ? "Checking this subscription…" : `${provider?.message}.`} {role === "scout" && "Scheduled scans use local filters. The CLI runs only when you ask for an extra fit check."}</small>
        <label>Custom instructions<textarea rows={4} maxLength={2000} value={agent.instructions} onChange={event => edit({ instructions: event.target.value })} placeholder="What should this specialist pay attention to?"/></label>
        <fieldset className="stack"><legend>Skills</legend>
          {(Object.keys(skills) as Skill[]).map(id => <label key={id} className="check"><input type="checkbox" checked={agent.skills.includes(id)}
            onChange={event => edit({ skills: toggle(agent.skills, id, event.target.checked) })}/>{skills[id].name}</label>)}
        </fieldset>
        <fieldset className="stack"><legend>Permissions</legend>
          <label className="check"><input {...access("listing")}/>Read the listing</label>
          <label className="check"><input {...access("profile")}/>Use profile summary and skills</label>
          {(writing || role === "cv") && <label className="check"><input {...access("evidence")}/>Read confirmed examples{role === "cv" || role === "reviewer" ? " and CV experience for requested CVs" : ""}</label>}
          <small>Listing access is required to run a task. Writing and reviewing also require confirmed evidence. Nothing here lets a specialist send anything.</small>
        </fieldset>
        <div className="inline wrap"><button className="primary" disabled={!!data.busy}><Check size={16}/>Save {spec.name}</button>
          {changed && <button type="button" className="button" onClick={discard}>Discard changes</button>}</div>
      </form>
    </div>
  </>;
}
