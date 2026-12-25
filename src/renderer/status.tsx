import { CirclePause, CirclePlay, RefreshCw, TriangleAlert } from "lucide-react";
import { roles, type Role } from "../core/model.ts";
import { dailySends, nextSend } from "./queue.ts";
import { moment, useActions } from "./ui.tsx";
import { useData } from "./workspace.ts";
import "./status.css";

const signIn: Record<string, string> = { claude: "claude auth login", codex: "codex login" };

// Stays until the CLI works again. A toast is gone before anyone can act on it.
function MissingAgents() {
  const { run } = useActions();
  const agents = useData(data => data.settings.agents);
  const providers = useData(data => data.providers);
  const busy = useData(data => data.busy);
  const names = Object.keys(roles) as Role[];
  return providers.map(provider => {
    const waiting = names.filter(role => agents[role].provider === provider.id && agents[role].autonomy !== "off");
    if (provider.ready || !waiting.length) return null;
    const command = signIn[provider.id];
    return <div className="missing-agent" key={provider.id}>
      <TriangleAlert size={17} aria-hidden/>
      <div className="grow"><p><strong>{provider.message}</strong></p>
        <p>{command && <>To sign in, run <code>{command}</code> in a terminal. </>}Until then these can’t work: {waiting.map(role => roles[role].name).join(", ")}.</p></div>
      <button className="button" disabled={!!busy} onClick={() => void run({ type: "providers" })}><RefreshCw size={14} aria-hidden/>Check again</button>
    </div>;
  });
}

export function useNextSend() {
  return nextSend(useData(data => data.deliveries), Date.now());
}

// What Kite does right now, and the one button that stops all of it.
export function StatusLine() {
  const { run } = useActions();
  const paused = useData(data => data.paused);
  const busy = useData(data => data.busy);
  const nextScan = useData(data => data.nextScan);
  const sent = useData(data => data.sentToday);
  const next = useNextSend();
  return <div className="status">
    <div className="status-line">
      <span className={paused ? "dot off" : "dot"} aria-hidden/>
      <div className="grow">
        <p><strong>{paused ? "Paused" : "Working while Kite is open"}</strong>
          {paused ? <span> Kite isn’t searching, writing or sending. Approved emails wait until you resume.</span> : busy && <span> {busy}…</span>}</p>
        <p className="muted">
          {!paused && <span>{nextScan === null ? "Scheduled scans are off" : nextScan <= Date.now() ? "Next scan in a moment" : `Next scan ${moment(nextScan)}`}</span>}
          <span>{sent} of {dailySends} sends used in the last 24 hours</span>
          {next !== undefined && <span>Approved emails wait. The next one can go {moment(next)}.</span>}
        </p>
      </div>
      <button className="button" onClick={() => void run({ type: "pause", paused: !paused }, paused ? "Kite is working again" : "Everything is paused")}>
        {paused ? <CirclePlay size={16} aria-hidden/> : <CirclePause size={16} aria-hidden/>}{paused ? "Resume" : "Pause everything"}</button>
    </div>
    <MissingAgents/>
  </div>;
}
