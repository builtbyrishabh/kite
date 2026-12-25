import { memo, useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Search as Magnifier } from "lucide-react";
import { approach } from "../core/approach.ts";
import { canPrepare } from "../core/freshness.ts";
import { channels, type Opportunity } from "../core/model.ts";
import { existingOpening, publicOpeningUrl } from "../core/opening-key.ts";
import { Row, Save, Sheet, current, useActions, useKite, stageLabel, type JobTab } from "./ui.tsx";
import { type kept, unsaved, useSaving } from "./unsaved.ts";
import { counted } from "./words.ts";
import { useFocusAfter } from "./focus.ts";
import "./jobs.css";

const plans = new WeakMap<Opportunity, ReturnType<typeof approach>>();
export function planFor(job: Opportunity) {
  const previous = plans.get(job);
  if (previous) return previous;
  const plan = approach(job);
  plans.set(job, plan);
  return plan;
}

export function hasWork(job: Opportunity) {
  return Boolean(job.draft || job.materials || job.hold || job.introduction || job.followUp || job.introPending);
}

export function listed(job: Opportunity) {
  return job.stage !== "closed" && (current(job) || job.stage !== "new" || job.saved || hasWork(job) || job.source.id === "manual-opening");
}

export function directContact(job: Opportunity) {
  const plan = planFor(job);
  return plan.directAllowed && plan.limit !== "personal";
}

export function canPitch(job: Opportunity) {
  return planFor(job).project && canPrepare(job, Date.now()) && directContact(job);
}

const search = new WeakMap<Opportunity, string>();
export function searchText(job: Opportunity) {
  let text = search.get(job);
  if (text === undefined) {
    text = [job.company, job.title, job.location, ...job.matches.flatMap(m => m.skills)].join(" ").toLowerCase();
    search.set(job, text);
  }
  return text;
}

export type ListProps = { view?: string; list: ReturnType<typeof kept<string>> };
export function useFilter(page: "Jobs" | "Clients", queries: ListProps["list"]) {
  const field = useRef<HTMLInputElement>(null);
  const query = queries.useHeld(page) ?? "";
  // Back consumes the position even when there are no results to mount.
  useLayoutEffect(() => {
    if (!queries.peek("row")) return;
    for (const key of ["row", "index", "limit"]) queries.hold(key, undefined);
  }, [queries]);
  return {
    afterRemoval: useFocusAfter<HTMLDivElement>(() => field.current),
    needle: useDeferredValue(query.trim().toLowerCase()),
    clear: () => { queries.hold(page, undefined); field.current?.focus(); },
    input: <label className="filter-input"><Magnifier size={16} aria-hidden/><input ref={field} aria-label={"Filter " + page.toLowerCase()}
      name="filter" autoComplete="off" placeholder="Company, skill or title…" value={query}
      onChange={e => queries.hold(page, e.target.value)}/></label>,
  };
}

const pageSize = 100;

export function Results<T extends { id: string }>({ rows, list, render }: {
  rows: T[]; list: ListProps["list"]; render: (row: T) => ReactNode;
}) {
  const follow = useFocusAfter<HTMLDivElement>((root, index) =>
    (root.children[index] ?? root.lastElementChild)?.querySelector<HTMLElement>(".job-row"));
  const more = useFocusAfter<HTMLDivElement>(() => follow.ref.current?.lastElementChild?.querySelector<HTMLElement>(".job-row"));
  const [back] = useState(() => {
    const id = list.peek("row");
    if (!id) return -1;
    const index = rows.findIndex(row => row.id === id);
    return index >= 0 ? index : Math.min(Number(list.peek("index")), rows.length - 1);
  });
  const [limit, setLimit] = useState(() => Math.max(Number(list.peek("limit") ?? pageSize), back + 1));
  const focus = useRef(back);
  // Scans can replace rows without changing the count. Only extend the page for the focused row.
  const [anchor, setAnchor] = useState<string>();
  const last = anchor ? rows.findIndex(row => row.id === anchor) + 1 : 0;
  const shown = Math.min(rows.length, Math.max(limit, last));
  const left = rows.length - shown;
  useLayoutEffect(() => {
    const index = focus.current;
    focus.current = -1;
    if (index >= 0) follow.ref.current?.children[index]?.querySelector<HTMLElement>(".job-row")?.focus();
  }, [shown, follow.ref]);
  return <div onBlur={event => {
    if (document.activeElement !== event.target && !event.currentTarget.contains(event.relatedTarget)) setAnchor(undefined);
  }}>
    <div className="list" {...follow}
      onFocusCapture={event => setAnchor(event.target.closest<HTMLElement>(".row-wrap")?.dataset.id)}
      onClickCapture={event => {
        const row = event.target instanceof Element && event.target.closest(".job-row")?.parentElement;
        if (row && row.dataset.id) {
          list.hold("row", row.dataset.id);
          list.hold("index", String([...event.currentTarget.children].indexOf(row)));
          list.hold("limit", String(limit));
        }
      }}>{rows.slice(0, shown).map(render)}</div>
    <div {...more}>{rows.length > pageSize && <div className="list-more">
      <span role="status">Showing {shown} of {rows.length}</span>
      {left > 0 && <button className="button" onClick={() => {
        focus.current = shown;
        setLimit(shown + pageSize);
      }}>Show {Math.min(pageSize, left)} more <span className="muted">({left} left)</span></button>}
    </div>}</div>
  </div>;
}

export function Filters({ page, view, tabs, counts, total }: {
  page: "Jobs" | "Clients"; view: string; tabs: Record<string, string>; counts: Record<string, number>; total: number;
}) {
  const { go } = useActions();
  return <div className="tabs list-filters" role="group" aria-label={page + " filters"}>
    {Object.entries(tabs).map(([value, label]) => <button key={value} aria-label={label}
      aria-description={counted(counts[value] ?? 0, "result")} aria-pressed={view === value} onClick={() => go(page, value)}>
      {label} <span>{counts[value] ?? 0}</span></button>)}
    <span className="filter-status" role="status">{tabs[view] ?? page} · {counted(total, "result")}</span>
  </div>;
}

type Listing = { url: string; title: string; project: boolean; company?: string; description?: string };
const additions = unsaved<Listing>();

export function OpeningForm({ close, initial }: { close: () => void; initial?: Listing }) {
  const { data, run, show } = useKite();
  const key = initial?.url || (initial?.project ? "project" : "job");
  const fields = additions.useHeld(key) ?? (initial && { ...initial, title: initial.title.slice(0, 200) }) ?? { title: "", url: "", project: false };
  const { company = "", title, url, project, description = "" } = fields;
  const update = (patch: Partial<Listing>) => additions.hold(key, { ...fields, ...patch });
  function discard() { additions.hold(key, undefined); close(); }
  const [checkLink, setCheckLink] = useState(false);
  const validLink = publicOpeningUrl(url.trim());
  const tooLong = description.trim().length > 16_000;
  const existing = useMemo(() => existingOpening({ company, title, url }, data.jobs), [company, title, url, data.jobs]);
  return <Sheet title={initial?.project ? "Add a client" : "Add opening"} close={close}>
    <form id="add-opening" className="sheet-body stack" onSubmit={async event => {
      event.preventDefault();
      setCheckLink(true);
      if (existing || !validLink || tooLong) return;
      if (await run({ type: "addOpening", company, title, url, description, project }, "Opening saved")) { additions.clear(key, fields); close(); }
    }}>
      <p className="muted">Save a job or posted project. If you’ve already applied, use <strong>Track an application</strong> in Pipeline.</p>
      <div className="two-fields">
        <label>Company<input autoFocus required maxLength={200} value={company} onChange={e => update({ company: e.target.value })}/></label>
        <label>{project ? "Project title" : "Job title"}<input required maxLength={200} value={title} onChange={e => update({ title: e.target.value })}/></label>
      </div>
      <label className="check"><input type="checkbox" checked={project} onChange={e => update({ project: e.target.checked })}/>Client project or contract</label>
      <label>Public listing URL<input required type="url" maxLength={2000} placeholder="https://…" value={url}
        aria-describedby="listing-link-help" aria-invalid={checkLink && !!url && !validLink}
        onBlur={() => setCheckLink(true)} onChange={e => { update({ url: e.target.value }); setCheckLink(false); }}/></label>
      <small id="listing-link-help" className={checkLink && url && !validLink ? "danger-text" : ""}>Use a public HTTPS link. Leave out private invitations and sign-in links.</small>
      {existing && <div className="hint" role="status">
        <div className="grow"><strong>{existing.company} is already in Kite</strong>
          <p>{existing.title} · {stageLabel[existing.stage]}</p>
          <button type="button" className="link" onClick={() => { close(); show(existing); }}>Open existing<ArrowRight size={14}/></button>
        </div>
      </div>}
      <label>{project ? "Project description" : "Job description"}<textarea required rows={8} minLength={12} value={description} aria-invalid={tooLong}
        placeholder="Paste the responsibilities, requirements and application instructions…" onChange={e => update({ description: e.target.value })}/></label>
      {tooLong && <small className="danger-text" role="alert">Shorten the description by {description.trim().length - 16_000} characters. Keep the application instructions.</small>}
      <small>Kite saves the text on this device without visiting the link or applying. Your selected providers receive the listing only when you ask for help.</small>
    </form>
    <div className="sheet-foot inline"><span className="spacer"/>
      <button className="button" onClick={discard}>Cancel</button>
      <button className="primary" form="add-opening" disabled={!!data.busy || !!existing || tooLong}>Save opening</button>
    </div>
  </Sheet>;
}

export function TrackApplication({ close, saved, channel, initial }: {
  close: () => void; saved: () => void; channel?: typeof channels[number]; initial?: { title: string; notes: string };
}) {
  const { data, run } = useKite();
  const { saving, save } = useSaving("tracking");
  const today = new Date();
  const dateString = new Date(today.getTime() - today.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return <Sheet title="Track an application" close={close}>
    <form id="track-application" inert={saving} className="sheet-body stack form" onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const field = (name: string) => String(form.get(name) ?? "");
      const channel = channels.find(c => c === field("channel"));
      if (!channel) return;
      const stage = channel === "Freelance network" ? "network" : channel === "Client pitch" ? "pitch" : "applied";
      const at = field("date") === dateString ? Date.now() : new Date(field("date") + "T00:00:00").getTime();
      if (await save(() => run({ type: "track", company: field("company"), title: field("title"), url: field("url"),
        stage, channel, at, notes: field("notes") }, "Added to pipeline"))) saved();
    }}>
      <p className="muted">{channel
        ? "Record a response you already sent. Use a public company link and leave out post text, usernames and private messages."
        : "Record a job application, talent network signup or client pitch. Kite won’t send anything."}</p>
      <div className="two-fields">
        <label>Company<input name="company" required maxLength={200}/></label>
        <label>Role or project<input name="title" required maxLength={200} defaultValue={initial?.title}/></label>
      </div>
      <label>Public listing or employer link<input type="url" name="url" placeholder="https://" required maxLength={2000}/></label>
      <div className="two-fields">
        <label>Applied through<select name="channel" defaultValue={channel}>{channels.map(c => <option key={c}>{c}</option>)}</select></label>
        <label>Application date<input type="date" name="date" defaultValue={dateString} max={dateString} required/></label>
      </div>
      <label>Notes<textarea name="notes" rows={2} maxLength={6000} defaultValue={initial?.notes}/></label>
    </form>
    <div className="sheet-foot inline"><span className="spacer"/>
      <button className="button" onClick={close}>Cancel</button>
      <button className="primary" form="track-application" disabled={saving || !!data.busy}>Add to pipeline</button>
    </div>
  </Sheet>;
}

export const OpeningRow = memo(function OpeningRow({ job, label, detail, tab }: {
  job: Opportunity; label?: string; detail?: string; tab?: JobTab;
}) {
  const { show } = useActions();
  const plan = planFor(job);
  const next = job.matches[0]?.concerns[0] ?? plan.evidence ?? plan.instruction;
  return <div className="row-wrap" data-id={job.id}>
    <Row job={job} label={label} action={() => show(job, tab)} detail={detail}
      subtitle={job.title + (current(job) ? " · " + next : "")}/>
    <Save job={job}/>
  </div>;
});
