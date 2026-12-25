import { useState, type FormEvent } from "react";
import { Bell, Bot, Check, CircleCheck, FilePenLine, FileUser, LockKeyhole, Mail, RefreshCw, ScanSearch, ShieldCheck, Telescope } from "lucide-react";
import { roles, skills, type Agent, type Role, type Skill } from "../core/model.ts";
import { Heading, Section, date, useKite } from "./ui.tsx";
import { readResume } from "./resume.ts";

const icons = { scout: Telescope, researcher: ScanSearch, recruiter: Bot, writer: FilePenLine, cv: FileUser, reviewer: ShieldCheck };

function isRole(value: string | undefined): value is Role {
  return value !== undefined && Object.hasOwn(roles, value);
}

export function Specialists({ initial }: { initial?: string }) {
  const { data, run, go } = useKite();
  const settings = data.settings;
  const [role, choose] = useState<Role>(isRole(initial) ? initial : "scout");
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
      <button className="button" onClick={() => go("You", "accounts")}>Connections</button>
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
          {(writing || role === "cv") && <label className="check"><input type="checkbox" name="evidence" defaultChecked={agent.access.includes("evidence")}/>Read confirmed examples{role === "cv" || role === "reviewer" ? " and CV experience for requested CVs" : ""}</label>}
          <small>Listing access is required to run a task. Writing and reviewing also require confirmed evidence. Only a separate outreach permission in Connections enables sending.</small>
        </fieldset>
        <button className="primary self" disabled={!!data.busy}><Check size={16}/>Save {spec.name}</button>
      </form>
    </div>
  </>;
}

export function Connections() {
  const { data, run, toast, go } = useKite();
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
    <div className="list"><button className="job-row" onClick={() => go("You", "sources")}>
      <Telescope size={22}/><span className="grow"><strong>Job and client sources</strong>
        <span className="secondary">Employer boards, Reddit and public web search</span></span>
      <span className="mini-action">Manage sources</span></button></div>
    <Section title="Agent subscriptions" action={<button className="link" disabled={!!data.busy} onClick={() => void run({ type: "providers" }, "Connections checked")}><RefreshCw size={14}/>Check again</button>}>
      <div className="list">{data.providers.map(p => <div key={p.id} className="service">
        <Bot size={23}/><div className="grow"><strong>{p.name}</strong><p className="muted">{p.message}</p></div>
        <span className={`state ${p.ready ? "good" : ""}`}>{data.demo ? "Simulated" : p.ready ? "Signed in" : "Unavailable"}</span>
      </div>)}</div>
      <p className="footnote">Use the official CLI to sign in. Kite does not collect model API keys or switch providers automatically. Account usage limits and settings apply.</p>
    </Section>
    <ApplicationResume/>
    <OutreachSettings key={JSON.stringify([data.outreach.email, data.outreach.group, data.outreach.publicExamples, data.applicationResume?.id, mail.mode])}/>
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
        <p>Digests go to your own address. Manual draft creation never sends mail. Automatic outreach has separate permissions.</p>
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

function ApplicationResume() {
  const { data, run, toast } = useKite();
  const [reading, setReading] = useState(false);
  const file = data.applicationResume;
  async function choose(pdf?: File) {
    if (!pdf) return;
    setReading(true);
    try {
      if (!/\.pdf$/i.test(pdf.name)) throw new Error("Select a PDF résumé.");
      await readResume(pdf);
      const bytes = new Uint8Array(await pdf.arrayBuffer());
      await run({ type: "applicationResume", file: { name: pdf.name, bytes } }, "Résumé saved. Automatic applications are off.");
    } catch (error) {
      toast(error instanceof Error ? error.message : "Could not read your résumé.", true);
    } finally { setReading(false); }
  }
  return <Section title="Application documents">
    <div className="panel stack">
      <strong>{file ? file.name : "Choose the résumé employers should receive"}</strong>
      <small>Gmail applications and drafts include this PDF and a cover letter made from the reviewed note. Profile imports are separate. Changing this file pauses automatic applications.</small>
      <label>{file ? "Replace résumé PDF" : "Application résumé PDF"}
        <input type="file" accept=".pdf" disabled={reading || !!data.busy} onChange={event => {
          void choose(event.target.files?.[0]);
          event.target.value = "";
        }}/>
      </label>
      <small>Searchable PDF, up to 5 MiB. The original is stored locally in this workspace. {data.demo ? "Use fictional files here. No upload leaves the simulator." : "Live mail actions upload both files to Composio and Gmail."}</small>
      {file && <button className="link danger-text" disabled={reading || !!data.busy}
        onClick={() => void run({ type: "applicationResume", file: null }, "PDF removed. Automatic applications are off.")}>Remove application résumé</button>}
    </div>
  </Section>;
}

function OutreachSettings() {
  const { data, run, go } = useKite();
  const { outreach, settings, mail } = data;
  const [email, setEmail] = useState(outreach.email);
  const [group, setGroup] = useState(outreach.group ?? "");
  const busy = !!data.busy;
  return <Section title="Automatic outreach">
    <div className="panel stack">
      <p>Up to five attempts across all channels in 24 hours. Each permission below allows live messages without another prompt.</p>
      <label className="check"><input type="checkbox" checked={email} disabled={mail.mode !== "live" || data.demo || !data.applicationResume}
        onChange={e => setEmail(e.target.checked)}/>Send reviewed applications through Gmail</label>
      <small>Only new strong Hacker News or Himalayas matches with an explicit email invitation. For 30 days, Kite checks their Gmail threads and searches Google delivery failures for those addresses. Check classifications in Gmail.</small>
      <label>WhatsApp group ID<input value={group} disabled={!outreach.available} placeholder="1234567890@g.us"
        onChange={e => setGroup(e.target.value.trim())}/></label>
      <small>Requires a linked wacli account running sync. Kite checks this group each minute and replies publicly as your assistant to paid requests matching your skills. It flags private contact requests for you without replying. Clear the ID to stop.</small>
      <div className="inline"><button className="primary" disabled={busy || data.demo} onClick={() => {
        const files = email ? ` Email includes ${data.applicationResume?.name} and a cover letter via Composio.` : "";
        if ((email || group) && !confirm("Authorize automatic outreach with these settings?" + files + (group ? " Replies are public to the group." : ""))) return;
        void run({ type: "outreach", email, resumeId: data.applicationResume?.id, group }, "Outreach saved");
      }}>Save outreach</button>
      {(outreach.email || outreach.group) && <button className="link danger-text" disabled={busy}
        onClick={() => void run({ type: "outreach", email: false, group: "" }, "Email and WhatsApp paused")}>Pause email and WhatsApp</button>}</div>
      <h3>LinkedIn publishing</h3>
      <small>{outreach.member ? "Member " + outreach.member : "Set KITE_LINKEDIN_MEMBER and KITE_LINKEDIN_TOKEN when launching Kite."} One public post per selected example, at least 72 hours apart. The Writer and Reviewer use only the example you select.</small>
      {outreach.member && <form className="stack" onSubmit={e => {
        e.preventDefault();
        const examples = new FormData(e.currentTarget).getAll("proof").map(String);
        if (examples.length && !confirm("Allow Kite to publish reviewed posts publicly on LinkedIn using these examples?")) return;
        void run({ type: "publicPosts", examples }, "Publishing settings saved");
      }}>
        {settings.profile.evidence.map((fact,i) => <label className="check" key={i}>
          <input type="checkbox" name="proof" value={fact} defaultChecked={outreach.publicExamples.includes(i)}/>{fact}</label>)}
        <button className="button self" disabled={busy}>Save publishing permissions</button>
      </form>}
      <small>Email and LinkedIn share a writing budget of {settings.dailyDrafts} attempts per day. Both require automatic writing and review with confirmed examples.</small>
      <button className="link self" onClick={() => go("Team", "writer")}>Manage writing budget</button>
      {outreach.conversations.map(c => <div className="audit-line" key={c.id}>{c.skill} · {date(c.at)}<span>{c.status}</span>
        {c.status !== "stopped" && c.status !== "finished" && <button className="link" disabled={busy} onClick={() => void run({ type: "endConversation", id: c.id })}>Stop replies</button>}</div>)}
    </div>
  </Section>;
}
