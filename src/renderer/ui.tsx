import { createContext, use, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowRight, Bookmark, ChartNoAxesColumnIncreasing, ChevronRight, Clock3, X } from "lucide-react";
import type { ActionResult, API, Command } from "../core/commands.ts";
import type { Opportunity, Snapshot, Stage } from "../core/model.ts";
import { stale } from "../core/freshness.ts";
import { useData } from "./workspace.ts";
import kite from "./assets/kite.svg";

declare global { interface Window { kite: API } }

export type Page = "Today" | "Clients" | "Jobs" | "Team" | "You";
export type JobTab = "Application" | "Contact";
// These never change, so a component that only acts is not drawn again with every snapshot.
export type Actions = {
  run: (command: Command, success?: string) => Promise<ActionResult | undefined>; // Undefined when it failed
  go: (page: Page, view?: string) => void; // The view is a filter or a tab of that page
  show: (job: Opportunity, tab?: JobTab) => void;
  openClient: (id: string) => void;
  toast: (text: string, error?: boolean) => void;
  chat: (question?: string) => Promise<boolean>; // Whether the question was answered
  openWorkspace: (sample: boolean, typed?: boolean) => Promise<void>;
};
export const ActionsContext = createContext<Actions | null>(null);
export function useActions() {
  const actions = use(ActionsContext);
  if (!actions) throw new Error("Missing workspace.");
  return actions;
}
const whole = (data: Snapshot) => data;
// Follows every change. In a list, take the row as a prop and use useActions instead.
export function useKite() {
  return { ...useActions(), data: useData(whole) };
}
export const Problem = createContext<string | undefined>(undefined);

export const stageLabel: Record<Stage, string> = {
  new: "New", applied: "Applied", pitch: "Pitch sent", network: "Talent network", screening: "Screening",
  reply: "Replied", interview: "Interview", offer: "Offer", paid: "Payment received",
  bounced: "Delivery failed", declined: "Declined", closed: "Dismissed",
};
export function date(when: number) {
  return new Date(when).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
export function time(when: number) {
  return new Date(when).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}
export function day(when: number) {
  return new Date(when).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
// Reads as "at 8:36 PM" today and names the day otherwise.
export function moment(when: number) {
  const today = new Date(when).toDateString() === new Date().toDateString();
  return today ? "at " + time(when) : "on " + date(when);
}
export function soon(when: number) {
  return when <= Date.now() ? "in a moment" : moment(when);
}
export function since(when: number) {
  const minutes = Math.floor((Date.now() - when) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
export function pay(job: Opportunity) {
  const offer = job.salary;
  if (!offer) return "Pay undisclosed";
  const { min, max, currency, period } = offer;
  const show = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0, notation: n >= 10_000 ? "compact" : "standard" }).format(n);
  return (min && max ? min === max ? show(max) : `${show(min)}–${show(max)}`
    : min ? `From ${show(min)}` : `Up to ${show(max!)}`) + "/" + ({ year: "yr", month: "mo", hour: "hr", project: "project" })[period];
}

export function Logo({ size = 27 }: { size?: number }) {
  return <img className="mark" src={kite} width={size} height={size} alt="" />;
}

export function Avatar({ company }: { company: string }) {
  const hue = [...company].reduce((i, c) => (i * 31 + c.charCodeAt(0)) % 7, 1);
  const initials = company.split(/[\s-]+/).slice(0, 2).map(x => x[0]).join("").toUpperCase();
  return <span className={`avatar tone-${hue}`} aria-hidden>{initials}</span>;
}
export function current(j: Opportunity) {
  return j.stage === "new" && j.matches.length > 0 && !stale(j, Date.now());
}

export function FitLabel({ job }: { job: Opportunity }) {
  const fit = job.matches[0];
  if (job.source.id === "manual-opening") return <span className="muted">Added by you</span>;
  if (stale(job, Date.now())) return <span className="muted">{job.withdrawn ? "Closed" : "Expired"}</span>;
  if (!fit) return <span className="muted">Outside filters</span>;
  return <span className={`fit ${fit.bucket}`} title={fit.reasons.join(". ")}><ChartNoAxesColumnIncreasing size={16} />{fit.bucket === "check" ? "Worth checking" : "Strong match"}</span>;
}
export function Save({ job }: { job: Opportunity }) {
  const { run } = useActions();
  const label = job.saved ? "Remove from saved" : "Save opportunity";
  return <button type="button" className={`icon save ${job.saved ? "filled" : ""}`} aria-label={label} title={label} aria-pressed={job.saved}
    onClick={() => void run({ type: "saved", id: job.id, saved: !job.saved }, job.saved ? "Removed from Saved" : "Saved for later")}>
    <Bookmark size={17} /></button>;
}
export function Heading({ title, copy, children }: { title: string; copy?: string; children?: ReactNode }) {
  return <header className="heading"><div><h1>{title}</h1>{copy && <p className="muted">{copy}</p>}</div>{children}</header>;
}

export function Section({ title, count, action, children }: {
  title: string; count?: number; action?: ReactNode; children: ReactNode;
}) {
  return <section><div className="section-title"><h2>{title}</h2>{count !== undefined && <span className="badge">{count}</span>}
    <div className="spacer" />{action}</div>{children}</section>;
}
export function More({ label = "View all", onClick }: { label?: string; onClick: () => void }) {
  return <button className="link" onClick={onClick}>{label}<ArrowRight size={14} /></button>;
}
// For the technical part that only a few people need.
export function Details({ children }: { children: ReactNode }) {
  return <details><summary>Details</summary><small>{children}</small></details>;
}
export function Empty({ title, copy, children }: { title: string; copy: string; children?: ReactNode }) {
  return <div className="empty"><Logo size={37}/><h3>{title}</h3><p>{copy}</p>{children}</div>;
}
export function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const error = use(Problem);
  const ref = useRef<HTMLDialogElement>(null);
  // Close before React detaches the dialog so the browser can focus its opener.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("input:enabled:not([type=hidden]), textarea:enabled, select:enabled")?.focus();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-label={title} onCancel={close} onClick={event => { if (event.target === ref.current) close(); }}>
    <div className="sheet"><div className="sheet-head"><h2>{title}</h2><button className="icon" onClick={close} aria-label="Close"><X size={18}/></button></div>
    {children}{error && <p className="warning" role="alert">{error}</p>}</div>
  </dialog>;
}
function sourceLabel(job: Opportunity) {
  const parts = job.source.name.split(" · ");
  return ["Ashby", "Greenhouse"].includes(parts.at(-1)!) ? parts.at(-1) : parts[0];
}

export function Row({ job, subtitle, label, action, detail }: { job: Opportunity; detail?: string; subtitle?: string; label?: string; action?: () => void }) {
  const { show } = useActions();
  return <button className="job-row" onClick={action ?? (() => show(job))}><Avatar company={job.company}/>
    <span className="grow"><strong>{job.company}</strong> <span className="origin">{sourceLabel(job)}</span>
      <span className="secondary">{subtitle ?? job.title}</span>{detail && <small>{detail}</small>}</span>
    {label ? <span className="mini-action">{label}<ChevronRight size={14}/></span> :
      <><span className="row-pay">{pay(job)}</span>
        {job.stage === "new" ? <FitLabel job={job}/> : <span className="state">{stageLabel[job.stage]}</span>}<ChevronRight size={15}/></>}
    </button>;
}
export function Time({ at }: { at: number }) {
  return <span className="time" title={date(at)}><Clock3 size={13}/>{since(at)}</span>;
}

export function useKeepFocus<T extends HTMLElement = HTMLElement>(preventScroll = true) {
  const section = useRef<T>(null);
  const last = useRef<Element>(null);
  useEffect(() => {
    const gone = last.current && (!last.current.isConnected || last.current.matches(":disabled"));
    if (!gone || document.activeElement !== document.body) return;
    last.current = null;
    const heading = section.current?.querySelector<HTMLElement>("h1, h2");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll });
  });
  return { ref: section, onFocus: (event: { target: Element }) => { last.current = event.target; } };
}
