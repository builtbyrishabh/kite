import { useState, type FormEvent } from "react";
import { Globe, LockKeyhole, MessageSquare, Plus } from "lucide-react";
import type { DiscoveryConnection } from "../core/commands.ts";
import { boardFromURL, boardId, boardSchema, channelsSchema, discoveryTerm } from "../core/sourcing.ts";
import { edits } from "./edits.ts";
import { Avatar, Details, Section, Sheet, since, useKite } from "./ui.tsx";

const useText = edits<{ value: string }>();
const sampleBoard = "https://job-boards.greenhouse.io/cedarworks/jobs/4821";
const platformName = { greenhouse: "Greenhouse", ashby: "Ashby" };

export function FollowBoard({ url, close }: { url?: string; close: () => void }) {
  const { data, run, go } = useKite();
  const { settings, demo, outreach } = data;
  const [link, setLink] = useState(url ?? (demo ? sampleBoard : ""));
  const [name, setName] = useState<string>();
  const [saving, setSaving] = useState(false);
  const found = boardFromURL(link);
  const company = name ?? (demo ? "Cedar Works" : found?.company ?? "");
  const board = found && boardSchema.safeParse({ ...found, company }).data;
  const duplicate = found && settings.boards.find(b => boardId(b) === boardId(found));
  const invalid = !found || (demo && link.trim() !== sampleBoard);
  const { scout } = settings.agents;
  const canScan = scout.autonomy !== "off" && scout.access.includes("listing") && settings.searches.some(s => s.enabled);
  const automatic = [
    settings.email && "shortlist emails", settings.dailyDrafts > 0 && "drafting",
    outreach.email && "email applications", outreach.publicExamples.length > 0 && "LinkedIn posts",
  ].filter(Boolean);
  const full = settings.boards.length >= 12;
  async function follow(event: FormEvent) {
    event.preventDefault();
    if (saving || data.busy || !board || duplicate || invalid || full) return;
    setSaving(true);
    const saved = await run({ type: "configure", settings: { ...settings, boards: [...settings.boards, board] } },
      "Following " + board.company);
    if (!saved) { setSaving(false); return; }
    close();
    if (canScan) go("Jobs"); else go("You", "sources");
    if (canScan) await run({ type: "scan" });
  }
  return <Sheet title="Follow an employer board" close={close}>
    <form className="sheet-body stack" onSubmit={follow}>
      <p className="muted">{demo ? "Try the Cedar Works board with fictional jobs." :
        "Paste a public Ashby or Greenhouse link. Kite checks the whole board using its public API."}</p>
      <label>Board or job URL<input type="url" autoFocus required maxLength={2000} readOnly={demo}
        value={link} placeholder="https://jobs.ashbyhq.com/company" aria-describedby="board-help"
        aria-invalid={!!link && invalid} onChange={event => { setLink(event.target.value); setName(undefined); }}/></label>
      <small id="board-help" className={link && invalid ? "danger-text" : ""}>
        {invalid ? "Use a public link on jobs.ashbyhq.com, job-boards.greenhouse.io or boards.greenhouse.io."
          : platformName[found.platform] + " · " + found.slug}</small>
      <label>Company name<input value={company} required maxLength={100} onChange={e => setName(e.target.value)}/></label>
      {duplicate && <p className="hint" role="status">You already follow this board as {duplicate.company}.</p>}
      {full && <p className="hint">Unfollow a board to add another. You can follow up to 12.</p>}
      {canScan ? <small>Runs your usual scan across all sources. {automatic.length > 0 &&
        "Your automatic settings still apply, including " + automatic.join(", ") + "."}</small>
        : <p className="hint">Kite will save this board. Enable Scout with listing access and at least one search to scan it.</p>}
      <div className="inline wrap">
        <button className="primary" disabled={saving || !!data.busy || invalid || !board || !!duplicate || full}>
          {canScan ? "Follow and scan" : "Follow board"}</button>
        <button type="button" className="button" onClick={close}>Cancel</button>
      </div>
    </form>
  </Sheet>;
}

function JobicySearch() {
  const { data, run } = useKite();
  const { settings, demo, busy } = data;
  const { value: { value }, edit, save: keep } = useText("jobicy", { value: settings.jobicyQuery ?? "" });
  const term = discoveryTerm.safeParse(value).data;
  const suggestion = demo ? "TypeScript" : discoveryTerm.safeParse(
    settings.searches.find(s => s.enabled && s.publicQuery)?.publicQuery ?? settings.searches.find(s => s.enabled)?.titles[0]
  ).data;
  const valid = !!term && term !== settings.jobicyQuery;
  function save(query?: string) {
    void keep(() => run({ type: "configure", settings: { ...settings, jobicyQuery: query } },
      query ? "Jobicy will check this phrase on your next scan" : "Jobicy keyword search removed"));
  }
  return <Section title="Jobicy keyword search" action={<span className="state">{settings.jobicyQuery ? "In scans" : "Optional"}</span>}>
    <form className="panel stack" onSubmit={event => {
      event.preventDefault();
      if (valid && !busy) save(term);
    }}>
      <p>{demo ? "Try TypeScript to find a fictional contract in the next scan." :
        "Go beyond the latest listings. Each scan can also send one public phrase to Jobicy. You need no account."}</p>
      {!demo && <small>For India, Kite includes the India, APAC and worldwide filter. When you search only for clients, it asks for contract and part-time work.</small>}
      <label>Public keyword or role<input value={value} maxLength={80} placeholder="e.g. TypeScript" aria-invalid={!!value && !term}
        onChange={e => edit({ value: e.target.value })}/></label>
      {value && !term && <small className="danger-text">Use 2–80 characters without links, email addresses or phone numbers.</small>}
      <div className="inline wrap">
        <button className="button" disabled={!valid || !!busy}>{settings.jobicyQuery ? "Update keyword" : "Add to scans"}</button>
        {!value && suggestion && <button className="link" type="button" onClick={() => edit({ value: suggestion })}>Use “{suggestion}”</button>}
        {settings.jobicyQuery && <button className="link" type="button" disabled={!!busy} onClick={() => save()}>Remove keyword</button>}
      </div>
      <small>{settings.jobicyQuery ? "Current phrase · " + settings.jobicyQuery + ". " : ""}Kite saves matches locally. Your usual filters and draft settings apply.</small>
      {!demo && <Details>Kite calls Jobicy’s public MCP service. It can only read, and it takes no API key.</Details>}
    </form>
  </Section>;
}

function Communities() {
  const { data, run, go } = useKite();
  const { settings, discovery, demo } = data;
  const { value: { value: names }, edit, save } = useText("communities", { value: settings.communities.map(name => "r/" + name).join(", ") });
  const channels = channelsSchema.safeParse(names.split(/[\s,]+/).filter(Boolean).map(s => s.replace(/^\/?r\//i, ""))).data;
  const changed = channels && channels.join(",") !== settings.communities.join(",");
  return <Section title="Reddit communities">
    <form className="panel stack" onSubmit={event => {
      event.preventDefault();
      if (channels && changed && !data.busy) void save(() => run({ type: "configure", settings: { ...settings, communities: channels } },
        channels.length ? "Communities saved" : "Community scans stopped"));
    }}>
      <label>Communities<input placeholder="r/forhire, r/remotejobs" value={names} onChange={e => edit({ value: e.target.value })}
        spellCheck={false} aria-describedby="community-help" aria-invalid={!channels} maxLength={160}/></label>
      <small id="community-help" className={channels ? "" : "danger-text"}>{channels
        ? "Separate up to five names with commas. Clear the field to stop checking communities."
        : "Choose up to five different communities. Use 2–21 letters, numbers or underscores per name."}</small>
      <div className="inline wrap">
        <button className="button" disabled={!changed || !!data.busy}>Save communities</button>
        {discovery.reddit === "configured" && settings.communities.length > 0 && !changed &&
          <button className="link" type="button" onClick={() => go("You", "reddit")}>Review Reddit leads</button>}
      </div>
    </form>
    <p className="footnote">{demo ? "The sample has posts for r/forhire and r/remotejobs." :
      "With an approved connection, each scan checks these communities. Posts stay in memory for up to an hour."}</p>
  </Section>;
}

type Platform = DiscoveryConnection["platform"];

function SourceConnections() {
  const { data, toast } = useKite();
  const { discovery, demo } = data;
  const [editing, setEditing] = useState<Platform>();
  const [saving, setSaving] = useState(false);
  const busy = saving || !!data.busy;
  async function save(value: DiscoveryConnection) {
    if (busy || demo) return;
    if (!value.credentials && !confirm(value.platform === "reddit"
      ? "Remove the saved Reddit credentials and stop community scans?"
      : "Remove the saved Firecrawl key? Future web searches will use public access.")) return;
    setSaving(true);
    try {
      const result = await window.kite.discovery(value);
      if (result.error) { toast(result.error, true); return; }
      toast(value.credentials ? "Saved on this device. Access will be checked on the next request." : "Credentials removed");
      setEditing(undefined);
    } catch {
      toast("Couldn’t update this connection. Check your keychain and try again.", true);
    } finally { setSaving(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (editing === "reddit" && form.has("approved")) {
      void save({ platform: "reddit", credentials: {
        clientId: String(form.get("clientId")), clientSecret: String(form.get("clientSecret")),
        username: String(form.get("username")), approved: true,
      } });
    } else if (editing === "web") {
      void save({ platform: "web", credentials: { apiKey: String(form.get("apiKey")) } });
    }
  }
  return <Section title="Optional connections">
    <div className="list">{(["reddit", "web"] as const).map(platform => {
      const reddit = platform === "reddit";
      const status = discovery[platform];
      const saved = status === "configured" || status === "locked";
      return <div className="service wrap" key={platform}>
        {reddit ? <MessageSquare size={21}/> : <Globe size={21}/>}
        <div className="grow"><strong>{reddit ? "Reddit" : "Web search via Firecrawl"}</strong>
          <p className="secondary">{demo ? "Offline sample" : status === "locked" ? "Credentials locked. Check your keychain or replace them."
            : saved ? "Credentials saved" : reddit ? "Use your approved Reddit app to read public posts."
              : "Try public access first. Some networks need a key."}</p></div>
        {!demo && <div className="inline wrap">
          <button className="button" disabled={busy} onClick={() => setEditing(platform)}>
            {reddit ? saved ? "Replace Reddit app" : "Connect Reddit" : saved ? "Replace Firecrawl key" : "Add Firecrawl key"}</button>
          {saved && <button className="link danger-text" disabled={busy} aria-label={reddit ? "Disconnect Reddit" : "Remove Firecrawl key"}
            onClick={() => void save({ platform, credentials: null })}>{reddit ? "Disconnect" : "Remove"}</button>}
        </div>}
      </div>;
    })}</div>
    {!demo && editing && <Sheet title={editing === "reddit" ? "Connect Reddit" : "Firecrawl web search"} close={() => setEditing(undefined)}>
      <form className="sheet-body stack" onSubmit={submit} autoComplete="off">
        {editing === "reddit" ? <>
          <p>Use your own approved confidential app. Kite reads public posts and never posts or replies on Reddit.</p>
          <label>Reddit client ID<input type="password" name="clientId" required maxLength={512} autoComplete="off"/></label>
          <label>Reddit client secret<input type="password" name="clientSecret" required maxLength={512} autoComplete="off"/></label>
          <label>Reddit username<input name="username" required minLength={3} maxLength={20} spellCheck={false} autoComplete="off"/>
            <small>Omit u/. This identifies the app owner in requests to Reddit.</small></label>
          <label className="check choice"><input type="checkbox" required name="approved"/>
            I have Reddit’s approval to use this app for these searches.</label>
        </> : <>
          <p>Searches send the public query you review to Firecrawl and may use credits on your account.</p>
          <label>Firecrawl API key<input type="password" name="apiKey" required maxLength={512} autoComplete="off"/></label>
        </>}
        <small className="inline"><LockKeyhole size={15}/>Kite encrypts these credentials on this device using your operating system’s key store.</small>
        <div className="inline wrap"><button className="primary" disabled={busy}>
          {editing === "reddit" ? "Save Reddit connection" : "Save Firecrawl key"}</button>
          <button type="button" className="button" onClick={() => setEditing(undefined)}>Cancel</button></div>
      </form>
    </Sheet>}
  </Section>;
}

export function SourceSettings() {
  const { data, run } = useKite();
  const { settings, scans, demo } = data;
  const [follow, setFollow] = useState(false);
  return <>
    <Section title="Employer boards" count={settings.boards.length} action={
      <button className="button" disabled={!!data.busy || settings.boards.length >= 12} onClick={() => setFollow(true)}>
        <Plus size={15}/>Follow board</button>}>
      {settings.boards.length > 0 && <div className="list">{settings.boards.map(board => {
        const id = boardId(board);
        const sourceId = demo ? "demo-" + id : id;
        const scan = scans.find(s => s.sources.some(item => item.id === sourceId));
        const source = scan?.sources.find(item => item.id === sourceId);
        return <div className="service" key={id}>
          <Avatar company={board.company}/><div className="grow"><strong>{board.company}</strong>
            <p className="secondary">{platformName[board.platform]} · {source && scan
              ? (source.failed ? "Couldn’t read board" : source.count + (source.count === 1 ? " listing" : " listings") + " checked") + " · " + since(scan.at)
              : "Awaiting scan"}</p></div>
          <button className="button" disabled={!!data.busy} aria-label={"Unfollow " + board.company}
            onClick={() => void run({ type: "configure", settings: { ...settings, boards: settings.boards.filter(b => boardId(b) !== id) } },
              "Unfollowed " + board.company)}>Unfollow</button>
        </div>;
      })}</div>}
      <p className="footnote">{settings.boards.length >= 12 ? "You can follow up to 12 boards. Unfollow one to add another." :
        "Public boards work without setup. Follow an Ashby or Greenhouse board to include it in every scan."}</p>
    </Section>
    <JobicySearch/>
    <Communities/>
    <SourceConnections/>
    {follow && <FollowBoard close={() => setFollow(false)}/>}
  </>;
}
