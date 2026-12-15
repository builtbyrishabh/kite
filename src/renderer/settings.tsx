import { useState, type FormEvent } from "react";
import { Bell, Bot, Check, CircleCheck, FilePenLine, LockKeyhole, Mail, RefreshCw, ScanSearch, ShieldCheck, Telescope } from "lucide-react";
import { roles, skills, type Agent, type Role, type Skill } from "../core/model.ts";
import { Heading, Section, date, useKite } from "./ui.tsx";

const icons = { scout: Telescope, researcher: ScanSearch, recruiter: Bot, writer: FilePenLine, reviewer: ShieldCheck };

export function Specialists() {
  const { data, run, go } = useKite();
  const settings = data.settings;
  const [role, choose] = useState<Role>("scout");
  const spec = roles[role];
  const agent = settings.agents[role];
  const writing = role === "writer" || role === "reviewer";
  const automatic = role === "scout" || writing;
  const provider = data.providers.find(p => p.id === agent.provider);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const next: Agent = {
      provider: String(fields.get("provider")),
      model: String(fields.get("model") || ""),
      instructions: String(fields.get("instructions")),
      access: (["profile", "listing", "evidence"] as const).filter(key => fields.has(key)),
      autonomy: fields.get("autonomy") as Agent["autonomy"],
      skills: (Object.keys(skills) as Skill[]).filter(id => fields.has(id)),
    };
    await run({ type: "configure", settings: {
      ...settings, dailyDrafts: Number(fields.get("dailyDrafts") ?? settings.dailyDrafts),
      agents: { ...settings.agents, [role]: next },
    } }, `${spec.name} updated`);
  }
  return <>
    <Heading title="Specialists" copy="Give each role its own instructions, skills and access.">
      <button className="button" onClick={() => go("Connections")}>Connections</button>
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
      <form className="stack form" key={role + agent.autonomy} onSubmit={e => void save(e)}>
        <div><h2>{spec.name}</h2><p className="muted">{spec.job}</p></div>
        <label>Autonomy<select name="autonomy" defaultValue={agent.autonomy}>
          {automatic && <option value="automatic">{role === "scout" ? "Run scheduled scans" : role === "writer" ? "Prepare drafts within the daily limit" : "Review drafts automatically"}</option>}
          <option value="manual">Only when I ask</option><option value="off">Off</option>
        </select></label>
        {role === "writer" && <label>Automatic drafts per 24 hours<input type="number" name="dailyDrafts" min="0" max="5" required defaultValue={settings.dailyDrafts}/>
          <small>Zero turns this off. Strong matches can wait for the next available slot. Each attempt uses up to one writing and one review request. Both roles must allow automatic work.</small>
        </label>}
        <div className="two-fields">
          <label>Subscription<select name="provider" defaultValue={agent.provider}>{data.providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label>Model override<input name="model" placeholder="CLI default" disabled={data.demo} defaultValue={agent.model} maxLength={120}/></label>
        </div>
        <small>{provider?.message}. {role === "scout" && "Scheduled scans use local filters. The CLI runs only when you ask for an extra fit check."}</small>
        <label>Custom instructions<textarea name="instructions" rows={4} maxLength={2000} defaultValue={agent.instructions} placeholder="What should this specialist pay attention to?"/></label>
        <fieldset className="stack"><legend>Skills</legend>
          {(Object.keys(skills) as Skill[]).map(id => <label key={id} className="check"><input type="checkbox" defaultChecked={agent.skills.includes(id)} name={id}/>{skills[id].name}</label>)}
        </fieldset>
        <fieldset className="stack"><legend>Permissions</legend>
          <label className="check"><input type="checkbox" name="listing" defaultChecked={agent.access.includes("listing")}/>Read the listing</label>
          <label className="check"><input type="checkbox" name="profile" defaultChecked={agent.access.includes("profile")}/>Use profile summary and skills</label>
          {writing && <label className="check"><input type="checkbox" name="evidence" defaultChecked={agent.access.includes("evidence")}/>Read confirmed examples</label>}
          <small>Listing access is required to run a task. Writing and reviewing also require confirmed evidence. No role can send an application.</small>
        </fieldset>
        <button className="primary self" disabled={!!data.busy}><Check size={16}/>Save {spec.name}</button>
      </form>
    </div>
  </>;
}

export function Connections() {
  const { data, run, toast } = useKite();
  const { settings, mail } = data;
  const [saving, setSaving] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  async function connect(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (!event && !confirm("Remove the saved connection from this device and return to the simulator?")) return;
    const form = event && new FormData(event.currentTarget);
    setSaving(true);
    try {
      const result = await window.kite.mail(form ? {
        apiKey: String(form.get("apiKey")), userId: String(form.get("userId")),
        connectedAccountId: String(form.get("connectedAccountId")), digestRecipient: String(form.get("recipient")),
      } : null);
      if (result.error) toast(result.error, true);
      else {
        toast(form ? "Connection saved. Delivery has not been tested." : "Connection removed");
        setFormOpen(false);
      }
    } finally { setSaving(false); }
  }
  return <div className="narrow">
    <Heading title="Connections" copy="Control which local accounts and notifications Kite can use."/>
    <Section title="Agent subscriptions" action={<button className="link" disabled={!!data.busy} onClick={() => void run({ type: "providers" }, "Connections checked")}><RefreshCw size={14}/>Check again</button>}>
      <div className="list">{data.providers.map(p => <div key={p.id} className="service">
        <Bot size={23}/><div className="grow"><strong>{p.name}</strong><p className="muted">{p.message}</p></div>
        <span className={`state ${p.ready ? "good" : ""}`}>{data.demo ? "Simulated" : p.ready ? "Signed in" : "Unavailable"}</span>
      </div>)}</div>
      <p className="footnote">Use the official CLI to sign in. Kite does not collect model API keys or switch providers automatically. Account usage limits and settings apply.</p>
    </Section>
    <Section title="Alerts">
      <div className="list">
        <label className="service"><Bell size={21}/><span className="grow"><strong>Desktop notifications</strong>
          <span className="secondary">{data.demo ? "Sample alerts stay inside Kite." : "One silent alert when a scan finds new strong matches."}</span></span>
          <input type="checkbox" checked={settings.notify} onChange={e => void run({ type: "configure", settings: { ...settings, notify: e.target.checked } })}/>
        </label>
        <label className="service"><Mail size={21}/><span className="grow"><strong>Email my shortlist</strong>
          <span className="secondary">{mail.mode === "live" ? `Send up to five new matches to ${mail.recipient} per scan.` : "Connect Gmail to enable automatic email digests."}</span></span>
          <input type="checkbox" checked={settings.email && mail.mode === "live"} disabled={mail.mode !== "live"} onChange={e => void run({ type: "configure", settings: { ...settings, email: e.target.checked } })}/>
        </label>
      </div>
    </Section>
    <Section title="Gmail via Composio">
      <div className="panel stack">
        <div className="inline"><LockKeyhole size={19}/><strong>{mail.message}</strong></div>
        {mail.mode === "live" && <p>Configured for {mail.recipient}. A saved connection does not confirm delivery.</p>}
        <p>Digests go to your own address. Employer emails are created only as unsent drafts after review and your confirmation.</p>
        {mail.managed || data.demo ? <small>{data.demo ? "Try a simulated digest in Inbox." : "Managed by environment variables."}</small> :
          <div className="inline"><button className="button" onClick={() => setFormOpen(!formOpen)}>{formOpen ? "Cancel" : mail.mode === "live" ? "Change connection" : "Configure Composio"}</button>
            {mail.mode !== "emulator" && <button className="link danger-text" onClick={() => void connect()}>Disconnect</button>}</div>}
        {formOpen && <form className="form stack" onSubmit={e => void connect(e)}>
          <small>Connect Gmail in your Composio dashboard first. These settings are encrypted with the operating system’s key store. Saving disables scheduled email until you enable it again.</small>
          <label>Composio API key<input type="password" autoComplete="new-password" name="apiKey" required maxLength={500}/></label>
          <label>User ID<input name="userId" required maxLength={500}/></label>
          <label>Connected account ID<input name="connectedAccountId" required maxLength={500}/></label>
          <label>Your digest email<input type="email" autoComplete="email" required name="recipient"/></label>
          <button className="primary self" disabled={saving || !!data.busy}>Save connection</button>
        </form>}
      </div>
    </Section>
    {!!data.deliveries.length && <Section title="Delivery history"><div className="list">{data.deliveries.map(d => <div className="service" key={d.key}>
      <CircleCheck size={18}/><div className="grow"><strong>{d.label}</strong><p className="muted">{date(d.at)}</p></div><span className="state">{d.status}</span></div>)}</div></Section>}
  </div>;
}
