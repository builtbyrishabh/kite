import { useMemo, useState } from "react";
import { ArrowUpRight, Plus, Search } from "lucide-react";
import { contactSuggestion, type Approach } from "../core/approach.ts";
import type { Opportunity } from "../core/model.ts";
import { boardFromURL, boardId, boardVacancyKey, discoveryTerm, webQuery, type Intent } from "../core/sourcing.ts";
import { OpeningForm } from "./home.tsx";
import { FollowBoard } from "./source-settings.tsx";
import { Empty, Section, Time, useKite } from "./ui.tsx";
import { unsaved } from "./unsaved.ts";

const phrases = unsaved<string>();

export type ContactSource = { url: string; suggestion?: Approach["person"] };

export function WebResearch({ job, clients, confirmPage }: { job?: Opportunity; clients?: boolean; confirmPage?: (source: ContactSource) => void }) {
  const { data, go, run, show } = useKite();
  const { settings, discovery } = data;
  const enabled = settings.searches.filter(s => s.enabled);
  const previous = job ? discovery.team?.jobId === job.id ? discovery.team : undefined : discovery.results;
  const [intent, setIntent] = useState<Intent>(job ? "team" : clients !== undefined ? clients ? "projects" : "jobs" :
    previous?.intent ?? (enabled.some(s => s.kind !== "projects") ? "jobs" : "projects"));
  const [includeRole, setIncludeRole] = useState(Boolean(job && previous?.role === job.title));
  const title = job && discoveryTerm.safeParse(job.title).data;
  const role = includeRole ? title : undefined;
  const key = job?.id ?? intent;
  const phrase = phrases.useHeld(key);
  const matching = [...enabled.filter(s => s.kind === intent), ...enabled.filter(s => s.kind === "any")];
  const initial = job?.company ?? matching.find(s => s.publicQuery)?.publicQuery ?? matching[0]?.titles[0];
  const last = previous?.intent === intent ? previous : undefined;
  const term = phrase ?? last?.term ?? discoveryTerm.safeParse(initial).data ?? "";
  const [follow, setFollow] = useState<string>();
  const [opening, setOpening] = useState<{ url: string; title: string; project: boolean }>();
  const valid = discoveryTerm.safeParse(term).data;
  const results = last && last.term === valid && last.role === role ? last : undefined;
  const saved = useMemo(() => {
    const byLink = new Map<string, Opportunity>();
    if (job || !results?.hits.length) return byLink;
    for (const row of data.jobs) {
      for (const link of [row.url, row.applyUrl]) {
        if (!link) continue;
        const vacancy = boardVacancyKey(link) ?? link;
        if (!byLink.has(vacancy)) byLink.set(vacancy, row);
      }
    }
    return byLink;
  }, [data.jobs, job, results]);
  const canSearch = settings.agents.scout.autonomy !== "off" && settings.agents.scout.access.includes("listing") && enabled.length > 0;
  return <>
    <form className="panel stack web-lookup" onSubmit={event => {
      event.preventDefault();
      if (valid) void run({ type: "searchWeb", intent, term: valid, role, id: job?.id });
    }}>
      {!job && <div className="inline wrap">
        <button type="button" className="button" aria-pressed={intent === "jobs"} onClick={() => setIntent("jobs")}>Employer boards</button>
        <button type="button" className="button" aria-pressed={intent === "projects"} onClick={() => setIntent("projects")}>Client briefs</button>
      </div>}
      <div className="inline wrap web-query">
        <label className="grow">{job ? "Public company name" : "Public search phrase"}
          <input value={term} maxLength={80} placeholder={job ? "Employer or studio" : "e.g. TypeScript development"} required
            onChange={e => phrases.hold(key, e.target.value)}/>
        </label>
        <button className="primary" disabled={!canSearch || !!data.busy || !valid || discovery.web === "locked"}>
          <Search size={15}/>{job ? "Find team pages" : "Search the web"}
        </button>
      </div>
      {title && <label className="check">
        <input type="checkbox" checked={includeRole} onChange={e => setIncludeRole(e.target.checked)}/>
        Include “{title}” in the public search
      </label>}
      {term && !valid && <small className="danger-text">Use a short public name or skill. Leave out links, contact information and special characters.</small>}
      {data.demo ? <small>This sample shows fictional pages and stays offline.</small> :
        <details><summary>Preview the public search query</summary>
          <p>{valid ? webQuery(valid, intent, role) : "Enter a phrase to preview the query."}</p>
          <small>Only the query above goes to the service you choose. Your résumé and examples stay out.</small>
        </details>}
      {!canSearch && <small>Enable Scout with listing access and at least one search to look up public pages.</small>}
      {!data.demo && <>
        <small>In-app results use Firecrawl{discovery.web === "configured" ? " credits" : " and may require a key"}. You can also search on Google in your browser without a key.</small>
        <div className="inline wrap">
          <button className="link" type="button" disabled={!canSearch || !!data.busy || !valid}
            onClick={() => valid && void run({ type: "searchWeb", intent, term: valid, role, id: job?.id, browser: true })}>
            Search on Google<ArrowUpRight size={14}/>
          </button>
          <button className="link" type="button" onClick={() => go("You", "sources")}>
            {discovery.web === "locked" ? "Unlock or replace the Firecrawl connection" : "Manage web access"}
          </button>
          {!job && <button className="link" type="button" onClick={() => intent === "jobs"
            ? setFollow("") : setOpening({ url: "", title: "", project: true })}>
            {intent === "jobs" ? "Add a board link" : "Add a project"}
          </button>}
        </div>
      </>}
    </form>
    {results && <Section title={results.term} count={results.hits.length} action={<Time at={results.at}/>}>
      {!results.hits.length ? <Empty title="No public pages found" copy="Try a shorter phrase or check the employer’s own site."/> :
        <div className="stack">
          <p className="secondary">{job ? "Check the employer’s own page and the role before using a name. A team page alone doesn’t confirm who is hiring." :
            results.intent === "jobs" ? "Follow a board to fetch the employer’s current openings and check them against your searches." :
              "Check the request, budget and date on the source page before adding an opening."}</p>
          <div className="list">{results.hits.map((hit, index) => {
            const board = !job && boardFromURL(hit.url);
            const followed = board && settings.boards.some(b => boardId(b) === boardId(board));
            const vacancy = boardVacancyKey(hit.url);
            const existing = saved.get(vacancy ?? hit.url);
            const suggestion = job && contactSuggestion(job, hit);
            return <article key={hit.url} className="result">
              <small>{new URL(hit.url).hostname}</small>
              <h3>{hit.title}</h3>
              <p>{hit.description}</p>
              {suggestion && <p><strong>Verify {suggestion.name}</strong> · {suggestion.role} in the search excerpt</p>}
              <div className="inline wrap">
                <button className="button" disabled={data.demo || !!data.busy} onClick={() => void run({ type: "openResult", session: results.id, index })}>
                  Open source<ArrowUpRight size={14}/>
                </button>
                {board && <button className="button" disabled={!!followed} onClick={() => setFollow(hit.url)}>
                  {followed ? "Following board" : "Follow board"}
                </button>}
                {confirmPage && <button className="link" onClick={() => confirmPage({ url: hit.url, suggestion })}>Confirm a contact</button>}
                {!job && (existing ? <button className="link" onClick={() => show(existing)}>Open existing</button> :
                  (!board || (followed && vacancy)) && <button className="link" onClick={() => setOpening({ url: hit.url, title: hit.title, project: results.intent === "projects" })}>
                    <Plus size={14}/>Add opening
                  </button>)}
              </div>
            </article>;
          })}</div>
        </div>}
      <small>Results clear after an hour. Only boards or openings you choose are saved.</small>
    </Section>}
    {follow !== undefined && <FollowBoard url={follow} close={() => setFollow(undefined)}/>}
    {opening && <OpeningForm initial={opening} close={() => setOpening(undefined)}/>}
  </>;
}
