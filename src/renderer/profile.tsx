import { useRef, useState, type FormEvent } from "react";
import { Check, FileUp, Plus, Trash2, X } from "lucide-react";
import { profileSchema, searchSchema, type Search } from "../core/model.ts";
import { Heading, Logo, Section, date, useKite } from "./ui.tsx";
import { readResume, suggestSkills } from "./resume.ts";

function values(raw: string) {
  return [...new Set(raw.split(/[\n,]/).map(s => s.trim()).filter(Boolean))];
}

function Country({ initial }: { initial: string }) {
  const regions = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
  const [value, setValue] = useState(initial);
  const country = value.length === 2 && /^[a-zA-Z]+$/.test(value) ? regions.of(value.toUpperCase()) : undefined;
  return <label>Country code<input required name="country" value={value} onChange={e => setValue(e.target.value.toUpperCase())} minLength={2} maxLength={2} pattern="[A-Za-z]{2}" placeholder="IN"/>
    <small>{country ?? "Two letters, such as IN or GB"}</small></label>;
}

export function Profile({ first = false }: { first?: boolean }) {
  const { data, run, go, toast } = useKite();
  const profile = data.settings.profile;
  const [fileName, setFileName] = useState(profile.resumeName);
  const [text, setText] = useState("");
  const [skills, setSkills] = useState(profile.skills.join(", "));
  const [proof, setProof] = useState(profile.evidence.join("\n"));
  const [name, setName] = useState(profile.name);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const preview = useRef<HTMLTextAreaElement>(null);
  const [selection, setSelection] = useState("");
  async function load(file: File) {
    setReading(true);
    setProblem("");
    try {
      const content = await readResume(file);
      setText(content);
      setFileName(file.name);
      setSelection("");
      const found = suggestSkills(content);
      if (found.length) setSkills(found.join(", "));
      const firstLine = content.split("\n")[0]?.trim() ?? "";
      if (first && !name && firstLine.length <= 55 && /^[\p{L}.'’ -]+$/u.test(firstLine)) setName(firstLine);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Choose another résumé.");
    } finally {
      setReading(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const settings = data.settings;
    const parsed = profileSchema.safeParse({
      name, headline: form.get("headline"), country: form.get("country"), years: Number(form.get("years")),
      skills: values(skills), evidence: proof.split("\n").map(line => line.trim()).filter(Boolean),
      excludedCompanies: [...new Set(String(form.get("excludedCompanies")).split("\n").map(x => x.trim()).filter(Boolean))],
      resumeName: fileName,
    });
    if (!parsed.success) {
      setProblem("Check " + String(parsed.error.issues[0]?.path[0] || "profile") + ". Use up to 60 skills and 25 examples of up to 1,200 characters each.");
      return;
    }
    const ok = await run({ type: "configure", settings: { ...settings, profile: parsed.data } }, first ? "Profile confirmed" : "Profile saved");
    if (ok) {
      setProblem("");
      setText("");
      if (first) { go("Today"); await run({ type: "scan" }); }
    }
  }
  return <div className={first ? "onboarding" : "narrow"}>
    {first ? <div className="welcome"><Logo size={44}/><h1>What work would you like to find?</h1>
      <p>Start with your résumé or fill in the details below. You’ll confirm what Kite can use.</p>
      <button className="link" onClick={async () => {
        const result = await window.kite.workspace(true);
        if (result.error) toast(result.error, true);
      }}>Explore with sample data</button></div> :
      <Heading title="Your profile" copy="Kite uses the facts you confirm here when it prepares applications."/>}
    <form className="form stack" onSubmit={e => void save(e)}>
      <label className="upload">
        <FileUp size={23}/><strong>{reading ? "Reading on device…" : fileName || "Choose a résumé"}</strong>
        <span>PDF, DOCX, TXT or Markdown up to 5 MB</span>
        <input type="file" aria-label="Choose a résumé" accept=".pdf,.docx,.txt,.md" disabled={reading} onChange={event => {
          const file = event.target.files?.[0];
          if (file) void load(file);
          event.target.value = "";
        }}/>
      </label>
      <small>Read locally. Kite saves the filename and the fields you confirm. The original document and text preview stay out of model requests.</small>
      {text && <div className="panel stack">
        <div className="inline"><strong>Résumé preview</strong><div className="spacer"/><button type="button" className="icon" aria-label="Close résumé preview" onClick={() => setText("")}><X size={16}/></button></div>
        <textarea aria-label="Résumé preview" rows={8} ref={preview} value={text} readOnly onSelect={() => {
          const box = preview.current!;
          setSelection(box.value.slice(box.selectionStart, box.selectionEnd).trim().replace(/\s+/g, " "));
        }}/>
        <div className="inline wrap">
          <button type="button" className="button" disabled={!selection || selection.length > 1200} onClick={() => {
            setProof([proof, selection].filter(Boolean).join("\n"));
            setSelection("");
          }}>Add selection as evidence</button>
          <small>Select one result or project at a time.</small>
        </div>
      </div>}
      <div className="form-grid">
        <label>Name<input autoComplete="off" value={name} placeholder="Your name" required maxLength={100} onChange={e => setName(e.target.value)}/></label>
        <label>Years of experience<input type="number" name="years" min={0} max={80} required defaultValue={profile.years}/></label>
        <Country initial={profile.country}/>
      </div>
      <label>How you describe your work<input name="headline" maxLength={140} required defaultValue={profile.headline}/></label>
      <label>Skills<textarea rows={2} value={skills} required onChange={e => setSkills(e.target.value)}/><small>Use commas. Check the suggestions before you save.</small></label>
      <label>Confirmed examples<textarea rows={6} value={proof} onChange={e => setProof(e.target.value)} placeholder="I built a search assistant that links answers to exact source passages."/>
        <small>One project per line. Include a public link if you want the writer to use it. You can search without examples.</small></label>
      <details><summary>Companies to skip ({profile.excludedCompanies.length})</summary>
        <label>One name per line<textarea name="excludedCompanies" rows={5} defaultValue={profile.excludedCompanies.join("\n")}/><small>Used locally to screen out repeats. Hidden from the specialists.</small></label>
      </details>
      {first && <div className="hint">Your first scans look for remote AI engineering roles and contract projects. You can change titles, keywords, and pay in Searches. Kite scans every six hours while running. Automatic drafting starts off.</div>}
      {problem && <p role="alert" className="danger-text">{problem}</p>}
      <div className="inline">
        <button className="primary" disabled={reading || !!data.busy}><Check size={16}/>{first ? "Confirm and search" : "Save profile"}</button>
        {!first && fileName && <button type="button" className="link" onClick={() => { setFileName(""); setText(""); }}>Remove filename</button>}
      </div>
    </form>
  </div>;
}

export function Searches({ initial }: { initial?: string }) {
  const { data, run, go, toast } = useKite();
  const settings = data.settings;
  const [selected, select] = useState(initial ?? settings.searches[0]!.id);
  const create = selected === "add";
  const search: Search = settings.searches.find(s => s.id === selected) ?? {
    ...settings.searches[0]!, id: "add", name: "", publicQuery: "", titles: [], keywords: [], coreSkills: [], exclude: [], kind: "any", enabled: true,
  };
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (key: string) => String(form.get(key));
    const parsed = searchSchema.safeParse({
      id: create ? crypto.randomUUID() : search.id, name: read("name"), kind: read("kind"), publicQuery: read("publicQuery"),
      titles: values(read("titles")), keywords: values(read("keywords")), coreSkills: values(read("coreSkills")),
      exclude: values(read("exclude")), enabled: form.has("enabled"), remoteOnly: form.has("remoteOnly"),
      minScore: Number(form.get("minScore")), minMonthly: Number(form.get("minMonthly")), minHourly: Number(form.get("minHourly")),
    });
    if (!parsed.success) return toast("Use at least one title and check your thresholds.", true);
    const searches = create ? [...settings.searches, parsed.data] : settings.searches.map(s => s.id === search.id ? parsed.data : s);
    if (await run({ type: "configure", settings: { ...settings, searches } }, "Filters updated")) {
      select(parsed.data.id);
      if (parsed.data.enabled && settings.agents.scout.autonomy !== "off") await run({ type: "scan" });
    }
  }
  return <>
    <Heading title="Searches" copy="Kite screens job boards locally before spending any model tokens.">
      <button className="button" disabled={settings.searches.length >= 20} onClick={() => select("add")}><Plus size={16}/>New search</button>
    </Heading>
    <div className="tabs">{settings.searches.map(s => <button key={s.id} aria-pressed={s.id === selected} onClick={() => select(s.id)}>{s.name}</button>)}
      {create && <button aria-pressed>New search</button>}</div>
    <div className="two-pane">
      <form className="stack form" key={search.id} onSubmit={e => void save(e)}>
        <label>Search name<input required name="name" maxLength={100} defaultValue={search.name} placeholder="e.g. Developer tools"/></label>
        <label>Extra board search (optional)<input name="publicQuery" maxLength={60} pattern="[^@]*" defaultValue={search.publicQuery} placeholder="e.g. AI automation"/>
          <small>{data.demo ? "Sample searches stay offline." : "Kite sends this phrase and your country to Himalayas on each refresh. Use a role or skill. Leave it blank to use only the standard feeds."}</small>
        </label>
        <div className="inline wrap">
          <label className="check"><input type="checkbox" name="enabled" defaultChecked={search.enabled}/>Active</label>
          <label className="check"><input type="checkbox" name="remoteOnly" defaultChecked={search.remoteOnly}/>Remote only</label>
          <select className="compact" aria-label="Work type" name="kind" defaultValue={search.kind}><option value="jobs">Jobs</option><option value="projects">Contracts and part-time</option><option value="any">Any work type</option></select>
        </div>
        <label>Titles to look for<textarea name="titles" required rows={3} defaultValue={search.titles.join(", ")}/><small>Include at least one phrase in the title. Separate phrases with commas.</small></label>
        <label>Focus areas<input name="keywords" defaultValue={search.keywords.join(", ")}/><small>Match any of these terms across the listing. Leave empty for all areas.</small></label>
        <label>Required skills<input name="coreSkills" defaultValue={search.coreSkills.join(", ")}/><small>The opening must mention at least one. Leave empty to use your profile skills alone.</small></label>
        <label>Skip titles containing<textarea name="exclude" rows={2} defaultValue={search.exclude.join(", ")}/></label>
        <div className="form-grid">
          <label>USD per month<input type="number" name="minMonthly" min={0} max={1000000} required defaultValue={search.minMonthly}/></label>
          <label>USD per hour<input type="number" name="minHourly" min={0} max={5000} required defaultValue={search.minHourly}/></label>
          <label>Minimum fit<input type="number" name="minScore" min={0} max={100} required defaultValue={search.minScore}/></label>
        </div>
        <small>Annual pay is compared with 12 months. Undisclosed pay is allowed. Other currencies need a manual check.</small>
        <div className="inline">
          <button className="primary" disabled={!!data.busy}>Save search</button>
          {!create && settings.searches.length > 1 && <button type="button" className="link danger-text" onClick={async () => {
            if (!confirm(`Remove “${search.name}” from Searches? Saved roles and notes stay on this device.`)) return;
            const searches = settings.searches.filter(s => s.id !== search.id);
            if (await run({ type: "configure", settings: { ...settings, searches } }, "Search removed")) select(searches[0]!.id);
          }}><Trash2 size={15}/>Remove</button>}
        </div>
      </form>
      <aside className="aside">
        <div className="panel stack">
          <h3>Scan schedule</h3>
          <p>{data.nextScan ? `Next scan ${date(data.nextScan)}` : "Scheduled scans are paused."}</p>
          <label>While Kite is running<select value={settings.intervalHours} onChange={e => void run({ type: "configure", settings: { ...settings, intervalHours: Number(e.target.value) } }, "Schedule updated")}>
            {[1, 3, 6, 12, 24, 48].map(h => <option key={h} value={h}>Every {h} {h === 1 ? "hour" : "hours"}</option>)}
          </select></label>
          <button className="button" onClick={() => go("Specialists")}>Manage autonomy</button>
        </div>
        <div className="panel stack"><h3>How fit works</h3>
          <p>40 points for the role and focus. Up to 30 for overlapping skills, 15 for location and 5 each for remote work, recency and project work.</p>
          <p>Unclear eligibility, a seniority gap or a pay concern puts a role in Worth checking.</p>
          {!create && <button className="button" onClick={() => go("Opportunities", search.id)}>See matches</button>}
        </div>
      </aside>
    </div>
    <Section title="Sources"><p className="muted">Searches filter a shared pool of listings. Recent scans reuse cached board data to respect rate limits.</p>
      <button className="link" onClick={() => go("Activity")}>View source activity</button>
    </Section>
  </>;
}
