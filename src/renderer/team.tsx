import { Activity } from "./home.tsx";
import { Specialists } from "./settings.tsx";
import { useActions } from "./ui.tsx";

export function Team({ view }: { view?: string }) {
  const { go } = useActions();
  return <>
    <div className="tabs">
      <button aria-pressed={view !== "log"} onClick={() => go("Team")}>Specialists</button>
      <button aria-pressed={view === "log"} onClick={() => go("Team", "log")}>Activity</button>
    </div>
    {view === "log" ? <Activity/> : <Specialists key={view} initial={view}/>}
  </>;
}
