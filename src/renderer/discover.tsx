import { approach } from "../core/approach.ts";
import { current } from "./home.tsx";
import { Empty, Row, Section, useKite } from "./ui.tsx";

export function PostedProjects() {
  const { data, go, show } = useKite();
  const rows = data.jobs.filter(current).filter(job => approach(job).project);
  return <Section title="Client projects and part-time work" count={rows.length}>
    {rows.length ? <div className="list">{rows.map(job => {
      const contact = approach(job);
      const next = job.matches[0]?.concerns[0] ?? contact.evidence ?? contact.instruction;
      const pitch = contact.directAllowed && contact.limit !== "personal" && !job.verificationFailed;
      return <Row key={job.id} job={job} action={() => show(job, pitch ? "Contact" : undefined)} label={pitch ? "Plan pitch" : "View role"} subtitle={job.title + " · " + next}/>;
    })}</div> : <Empty title="No matching projects yet" copy="Try another source or check which filters ruled out listings.">
      <button className="button" onClick={() => go("You", "clients")}>Search the web</button>
      <button className="button" onClick={() => go("Team", "log")}>See exclusions</button>
    </Empty>}
  </Section>;
}
