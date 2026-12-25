import { useState, type FormEvent, type ReactNode } from "react";
import { Bot, CircleCheck, FileText, LockKeyhole, RefreshCw } from "lucide-react";
import { edits } from "./edits.ts";
import { Field, Input } from "./fields.tsx";
import { account, providerState } from "./providers.ts";
import { Details, Section, date, useKite } from "./ui.tsx";

const useGroup = edits<{ group: string }>();
const usePosts = edits<{ examples: string[] }>();

function Subscriptions() {
  const { data, run } = useKite();
  const { providers, demo, busy } = data;
  return <Section title="Agent subscriptions" action={<button className="link" disabled={!!busy || providers.some(row => row.checking)}
    onClick={() => void run({ type: "providers" }, "Subscriptions checked")}><RefreshCw size={14}/>Check again</button>}>
    <div className="list">{providers.map(provider => {
      const command = account(provider)?.command;
      return <div key={provider.id} className="service">
        <Bot size={23}/><div className="grow"><strong>{provider.name}</strong>
          {!provider.checking && <p className="muted">{provider.message}</p>}
          {!demo && !provider.ready && !provider.checking && command && <p className="muted">Run <code>{command}</code> in a terminal, then check again.</p>}</div>
        <span className={`state ${provider.ready ? "good" : ""}`}>{providerState(provider, demo)}</span>
      </div>;
    })}</div>
    <p className="footnote">Kite uses your own Claude Code or Codex. It never asks for a model API key and never switches to another subscription by itself.</p>
  </Section>;
}

function Limits() {
  const { data, go } = useKite();
  const { settings, sentToday } = data;
  return <Section title="Limits"><div className="list">
    <div className="service"><div className="grow"><strong>5 sends in 24 hours</strong>
      <p className="muted">Every attempt counts: email, WhatsApp and LinkedIn. {sentToday} used in the last 24 hours.</p></div></div>
    <div className="service"><div className="grow"><strong>{settings.clients.perDay} {settings.clients.perDay === 1 ? "company" : "companies"} a day</strong>
      <p className="muted">{settings.clients.enabled ? "Each gets one email with up to two follow-ups after your approval, or a message you send yourself." : "Kite is not looking for companies now."}</p></div>
      <button className="link" onClick={() => go("You", "business")}>Change</button></div>
    <div className="service"><div className="grow"><strong>{settings.dailyDrafts ? `${settings.dailyDrafts} automatic job drafts a day` : "No automatic job drafts"}</strong>
      <p className="muted">Applications by email and LinkedIn posts share this budget.</p></div>
      <button className="link" onClick={() => go("Team", "writer")}>Change</button></div>
  </div></Section>;
}

function Gmail() {
  const { data, toast } = useKite();
  const { mail, demo, busy } = data;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  async function connect(settings: Parameters<typeof window.kite.mail>[0]) {
    setSaving(true);
    setProblem("");
    const result = await window.kite.mail(settings).catch(() => ({ error: "Kite couldn’t save this connection. Try again." }));
    setSaving(false);
    if (result.error) return setProblem(result.error);
    setOpen(false);
    toast(settings ? "Connection saved. Nothing has been sent yet." : "Connection removed");
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (name: string) => String(form.get(name));
    void connect({ apiKey: read("apiKey"), userId: read("userId"), connectedAccountId: read("connectedAccountId"), digestRecipient: read("recipient") });
  }
  return <Section title="Gmail"><div className="panel stack">
    <div className="inline"><LockKeyhole size={19}/><strong>{mail.message}</strong></div>
    <p>{mail.mode === "live" ? `Kite sends from the connected account and mails your shortlist to ${mail.recipient}.`
      : "Kite needs a mailbox to send the emails you approve and to notice replies. It connects through Composio, a service that holds the Gmail access."}</p>
    {mail.managed || demo ? <small>{demo ? "The sample simulates every email." : "This connection was set up outside Kite, so change it there."}</small> :
      <div className="inline wrap"><button className="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Cancel" : mail.mode === "live" ? "Change connection" : "Connect Gmail"}</button>
        {mail.mode !== "emulator" && <button className="link danger-text" disabled={saving} onClick={() => {
          if (confirm("Remove the saved connection from this device? Kite stops sending until you connect again.")) void connect(null);
        }}>Disconnect</button>}</div>}
    {mail.managed && !demo && <Details>Kite read COMPOSIO_API_KEY and the other values from its environment variables when it started. Remove them and restart Kite to connect here.</Details>}
    {problem && <p role="alert" className="danger-text">{problem}</p>}
    {open && <form className="form stack" onSubmit={submit}>
      <small>Connect Gmail in your Composio dashboard first, then copy these values. Your system’s key store encrypts them on this device.
        Saving turns off the shortlist email and applications by email until you turn them on again.</small>
      <Field label="Composio API key"><Input type="password" autoComplete="new-password" name="apiKey" required maxLength={500}/></Field>
      <div className="two-fields"><Field label="User ID"><Input name="userId" required maxLength={500} spellCheck={false} autoComplete="off"/></Field>
        <Field label="Connected account ID"><Input name="connectedAccountId" required maxLength={500} spellCheck={false} autoComplete="off"/></Field></div>
      <Field label="Your own email address" hint="Your shortlist goes here."><Input type="email" autoComplete="email" required name="recipient" spellCheck={false}/></Field>
      <button className="primary self" disabled={saving || !!busy}>Save connection</button>
    </form>}
  </div></Section>;
}

function EmailApplications() {
  const { data, run } = useKite();
  const { applicationResume: file, outreach, mail, demo, busy } = data;
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  async function choose(pdf: File) {
    setReading(true);
    setProblem("");
    try {
      if (!/\.pdf$/i.test(pdf.name)) throw new Error("Choose a PDF résumé.");
      const { readResume } = await import("./files.ts");
      await readResume(pdf);
      await run({ type: "applicationResume", file: { name: pdf.name, bytes: new Uint8Array(await pdf.arrayBuffer()) } }, "Résumé saved");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Kite couldn’t read this résumé.");
    } finally { setReading(false); }
  }
  const missing = [mail.mode !== "live" && "connect Gmail", !file && "add the résumé"].filter(step => step !== false);
  return <Section title="Applications by email"><div className="panel stack">
    <p>Some strong matches on Hacker News and Himalayas ask for applications by email. Kite can prepare one for each: a short message, your résumé and a cover letter.
      Each one waits under Today until you approve it. After sending, Kite looks for replies and failed deliveries for 30 days.</p>
    <label className="service file-row"><FileText size={21}/><span className="grow"><strong>{file ? file.name : "Application résumé PDF"}</strong>
      <span className="secondary">{reading ? "Reading on this device…" : file ? "Employers receive this file as it is." : "The file employers should receive. A searchable PDF, up to 5 MB."}</span></span>
      <span className="mini-action" aria-hidden>{file ? "Replace" : "Choose file"}</span>
      <input type="file" accept=".pdf" aria-label="Application résumé PDF" disabled={reading || !!busy} onChange={event => {
        const pdf = event.target.files?.[0];
        event.target.value = "";
        if (pdf) void choose(pdf);
      }}/></label>
    {problem && <p role="alert" className="danger-text">{problem}</p>}
    <small>{demo ? "Use a fictional file here. It stays in the sample." : "The file stays on this device until you approve an email. Then it goes through Composio and Gmail. Changing it turns this off until you turn it on again."}</small>
    <label className="check choice"><input type="checkbox" checked={outreach.email} disabled={!!busy || demo || !outreach.email && missing.length > 0}
      onChange={event => void run({ type: "outreach", email: event.target.checked, resumeId: file?.id, group: outreach.group ?? "" },
        event.target.checked ? "Kite will prepare applications for your approval" : "Kite stopped preparing applications by email")}/>
      Prepare applications by email for my approval</label>
    {demo ? <small>The sample has no mailbox, so this stays off.</small> : !outreach.email && missing.length > 0 && <small>First {missing.join(" and ")}.</small>}
    {file && <button className="link danger-text self" disabled={reading || !!busy}
      onClick={() => void run({ type: "applicationResume", file: null }, "Résumé removed")}>Remove résumé</button>}
  </div></Section>;
}

function WhatsApp() {
  const { data, run } = useKite();
  const { outreach, busy, applicationResume } = data;
  const { value, changed, edit, save } = useGroup("group", { group: outreach.group ?? "" });
  const store = (group: string, success: string) => run({ type: "outreach", email: outreach.email, resumeId: applicationResume?.id, group }, success);
  return <Section title="WhatsApp group"><form className="panel stack" onSubmit={event => {
    event.preventDefault();
    if (value.group && !confirm("Let Kite read this group and prepare replies? Nothing is sent without your approval.")) return;
    void save(() => store(value.group, value.group ? "Kite now watches this group" : "Kite no longer watches a group"));
  }}>
    <p>Kite watches one group and shows you paid requests matching your skills on Today, each with a prepared reply. It writes to the group only when you choose Send reply.
      Everyone in the group can see that reply.</p>
    <Field label="Group ID" hint={outreach.available ? "Clear the ID and save to stop." : "WhatsApp is not set up on this computer yet."}>
      <Input disabled={!outreach.available} placeholder="1234567890@g.us" pattern="\d{5,24}(-\d{5,18})?@g\.us" title="A number that ends in @g.us" spellCheck={false} autoComplete="off" value={value.group} onChange={event => edit({ group: event.target.value.trim() })}/></Field>
    {!outreach.available && <Details>Kite reads WhatsApp through the tool <code>wacli</code>. Install it, link it to your account and keep its sync running. Then start Kite again.</Details>}
    <div className="inline wrap"><button className="button" disabled={!!busy || !changed}>Save group</button>
      {outreach.group && <button type="button" className="link danger-text" disabled={!!busy} onClick={() => void store("", "Kite no longer watches a group")}>Stop watching</button>}</div>
  </form></Section>;
}

function LinkedIn() {
  const { data, run } = useKite();
  const { outreach, settings, busy } = data;
  const { evidence } = settings.profile;
  const { value: { examples }, changed, edit, save } = usePosts("posts", { examples: evidence.filter((_, i) => outreach.publicExamples.includes(i)) });
  const chosen = evidence.filter(fact => examples.includes(fact)); // An example may have left the profile meanwhile
  return <Section title="LinkedIn posts"><div className="panel stack">
    <p>{outreach.member ? `Kite can publish one public post for each example you tick, at least 72 hours apart, as member ${outreach.member}. The Writer and the Reviewer see only that example. If you change an example under Business, tick it here again.`
      : "Kite can publish posts about your work. LinkedIn is not connected yet."}</p>
    {outreach.member ? <form className="stack" onSubmit={event => {
      event.preventDefault();
      if (chosen.length && !confirm("Let Kite publish reviewed posts on LinkedIn from these examples? They are public and do not wait for your approval.")) return;
      void save(() => run({ type: "publicPosts", examples: chosen }, "Publishing settings saved"));
    }}>
      {evidence.map(fact => <label className="check" key={fact}>
        <input type="checkbox" checked={chosen.includes(fact)} onChange={event =>
          edit({ examples: evidence.filter(other => other === fact ? event.target.checked : chosen.includes(other)) })}/>{fact}</label>)}
      <div className="inline wrap"><button className="button" disabled={!!busy || !changed}>Save publishing settings</button>
        {changed && <small>Not saved yet</small>}</div>
    </form> : <Details>Start Kite with the environment variables <code>KITE_LINKEDIN_MEMBER</code>, your member ID, and <code>KITE_LINKEDIN_TOKEN</code>, an access token that may post for you.</Details>}
  </div></Section>;
}

function Alert({ title, copy, children }: { title: string; copy: string; children: ReactNode }) {
  return <label className="service"><span className="grow"><strong>{title}</strong><span className="secondary">{copy}</span></span>{children}</label>;
}

function Alerts() {
  const { data, run } = useKite();
  const { settings, mail, demo, busy } = data;
  const live = mail.mode === "live";
  return <Section title="Alerts"><div className="list">
    <Alert title="Desktop notifications" copy={demo ? "Sample alerts stay inside Kite." : "One silent alert when a scan finds new strong matches."}>
      <input type="checkbox" checked={settings.notify} disabled={!!busy} onChange={event => void run({ type: "configure", settings: { ...settings, notify: event.target.checked } })}/></Alert>
    <Alert title="Email my shortlist" copy={live ? `Up to five new matches to ${mail.recipient} after a scan.` : "Connect Gmail first."}>
      <input type="checkbox" checked={settings.email && live} disabled={!live || !!busy} onChange={event => void run({ type: "configure", settings: { ...settings, email: event.target.checked } })}/></Alert>
  </div></Section>;
}

export function Accounts() {
  const { data: { deliveries } } = useKite();
  return <div className="you">
    <Subscriptions/><Limits/><Gmail/><EmailApplications/><WhatsApp/><LinkedIn/><Alerts/>
    {!!deliveries.length && <Section title="Delivery history"><div className="list">{deliveries.map(item => <div className="service" key={item.key}>
      <CircleCheck size={18}/><div className="grow"><strong>{item.label}</strong><p className="muted">{date(item.at)}</p></div><span className="state">{item.status}</span></div>)}</div></Section>}
  </div>;
}
