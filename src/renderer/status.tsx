import { useMemo } from "react";
import { CirclePause, CirclePlay, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { dailySends, roles } from "../core/model.ts";
import { condition, nextSend, notReady } from "./queue.ts";
import { moment, soon, useActions } from "./ui.tsx";
import { useData } from "./workspace.ts";
import "./status.css";

const signIn: Record<string, string> = { claude: "claude auth login", codex: "codex login" };

export function useNotReady() {
  const providers = useData(data => data.providers);
  const settings = useData(data => data.settings);
  return useMemo(() => notReady({ providers, settings }), [providers, settings]);
}

// Stays until the CLI works again. A toast is gone before anyone can act on it.
function Agents() {
  const { run } = useActions();
  const busy = useData(data => data.busy);
  return useNotReady().map(({ id, name, checking, message, waiting }) => {
    const command = signIn[id];
    const wait = checking || !!busy;
    return <div className={checking ? "cli" : "cli blocked"} key={id}>
      {checking ? <LoaderCircle className="spinner" size={17} aria-hidden/> : <TriangleAlert size={17} aria-hidden/>}
      {checking ? <p className="grow">Checking {name}…</p> : <div className="grow"><p><strong>{message}</strong></p>
        <p>{command && <>If you are signed out, run <code>{command}</code> in a terminal. </>}These can’t work yet: {waiting.map(role => roles[role].name).join(", ")}.</p></div>}
      {/* Not disabled while it checks, because that would throw the keyboard back to the top of the window. */}
      <button className="button" aria-disabled={wait} onClick={() => { if (!wait) void run({ type: "providers" }); }}><RefreshCw size={14} aria-hidden/>Check again</button>
    </div>;
  });
}

const states = {
  paused: { title: "Paused", dot: "off" },
  busy: { title: "Working", dot: "" },
  working: { title: "Working while Kite is open", dot: "" },
  partly: { title: "Partly working", dot: "amber" },
  checking: { title: "Getting ready", dot: "off" },
  off: { title: "Scheduled scans are off", dot: "off" },
};

// What Kite does right now, and the one button that stops all of it.
export function StatusLine() {
  const { run } = useActions();
  const state = useData(condition);
  const busy = useData(data => data.busy);
  const next = useData(data => data.team.scout.next);
  const used = useData(data => data.sentToday);
  const deliveries = useData(data => data.deliveries);
  const sending = useData(data => data.outbox.some(item => item.state === "approved" || item.state === "active"));
  const free = nextSend(deliveries, Date.now());
  const { title, dot } = states[state];
  const paused = state === "paused";
  const copy = paused ? "Kite isn’t searching, writing or sending. Approved emails wait until you resume."
    : busy ? busy + "…" : state === "off" && sending ? "Approved emails and follow-ups still go out." : "";
  return <div className="status">
    <div className="status-line">
      <span className={`dot ${dot}`} aria-hidden/>
      <div className="grow">
        <p><strong>{title}</strong>{copy && <span> {copy}</span>}</p>
        <p className="muted">
          {next && <span>Next: {next.text} {soon(next.at)}</span>}
          <span>{used} of {dailySends} sends used in the last 24 hours</span>
          {!paused && free !== undefined && <span>The next one can go {moment(free)}</span>}
        </p>
      </div>
      <button className="button" onClick={() => void run({ type: "pause", paused: !paused }, paused ? "Kite is working again" : "Everything is paused")}>
        {paused ? <CirclePlay size={16} aria-hidden/> : <CirclePause size={16} aria-hidden/>}{paused ? "Resume" : "Pause everything"}</button>
    </div>
    <Agents/>
  </div>;
}
