import { useRef, useState, type FormEvent } from "react";
import { ArrowUp, Check, FileUp, Plus, Trash2, X } from "lucide-react";
import { profileSchema, searchSchema, type Search } from "../core/model.ts";
import { searchPlan, type Goal } from "../core/search-plan.ts";
import { Heading, Logo, Section, Sheet, date, useKite } from "./ui.tsx";
import { readResume, suggestExamples, suggestHeadline, suggestSkills } from "./resume.ts";

function values(raw: string) {
  return [...new Set(raw.split(/[\n,]/).map(s => s.trim()).filter(Boolean))];
}

function lines(raw: string) {
  return raw.split("\n").map(line => line.trim()).filter(Boolean);
}

const regions = new Intl.DisplayNames("en", { type: "region", fallback: "none" });
function countryName(code: string) {
  if (!/^[A-Z]{2}$/.test(code) || /^(?:ZZ|XA|XB|QO|EU|UN)$/.test(code)) return;
  return regions.of(code);
}

function Country({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  const country = countryName(value);
  return <label>Country code<input required name="country" value={value} onChange={e => setValue(e.target.value.toUpperCase())} minLength={2} maxLength={2} pattern="[A-Za-z]{2}" placeholder="IN"/>
    <small>{country ?? "Two letters, such as IN or GB"}{value === "UK" && " · Saved as GB"}</small></label>;
}

const goals = { jobs: "Jobs", projects: "Clients", both: "Both" };
const initialChoice: { goal: Goal; phrase: string } = { goal: "both", phrase: "" };

function SearchPreview({ choice, change, plan, first = false }: {
  choice: typeof initialChoice; change: (next: typeof initialChoice) => void;
  plan: ReturnType<typeof searchPlan>; first?: boolean;
}) {
  const { data } = useKite();
  const { suggestion, searches } = plan;
  return <fieldset className="stack">
    <legend>What should Kite look for?</legend>
    <div className="inline wrap">
      {(["jobs", "projects", "both"] as const).map(goal =>
        <button type="button" className="button" key={goal} aria-pressed={choice.goal === goal}
          onClick={() => change({ ...choice, goal })}>{goals[goal]}</button>)}
    </div>
    {searches.map(search => <div key={search.id}>
      <strong>{search.kind === "jobs" ? "Job titles" : "Client projects and part-time work"}</strong>
      <p className="secondary">{search.titles.join(" · ")}</p>
    </div>)}
    {searches.length ? <small>Remote only, with at least one of your skills and no minimum pay. You can adjust these filters in Searches.</small>
      : <p className="secondary">{first ? "Enter your role and skills to preview your searches." : "These filters are already in Searches."}</p>}
    <label>Public search phrase (optional)
      <input aria-label="Public search phrase" maxLength={60} pattern="[^@]*" placeholder="Leave blank for standard feeds"
        value={choice.phrase} onChange={e => change({ ...choice, phrase: e.target.value })}/>
      <small>{data.demo ? "Sample searches stay offline." :
        "Himalayas receives your country and this optional phrase. For India, Jobicy also receives a regional filter. Use a public role or skill."}
        {searches.length === 2 && choice.phrase.trim() && " Kite saves this phrase on both searches."}</small>
    </label>
    {suggestion && !choice.phrase && <button type="button" className="link self" aria-label="Use suggestion" aria-description={suggestion}
      onClick={() => change({ ...choice, phrase: suggestion })}>Use “{suggestion}”</button>}
  </fieldset>;
}

export function Profile({ first = false }: { first?: boolean }) {
  const { data, run, go, toast } = useKite();
  const profile = data.settings.profile;
  const [fileName, setFileName] = useState(profile.resumeName);
  const [text, setText] = useState("");
  const [paste, setPaste] = useState<string>();
  const [headline, setHeadline] = useState(first ? "" : profile.headline);
  const [skills, setSkills] = useState(first ? "" : profile.skills.join(", "));
  const [choice, change] = useState(initialChoice);
  const [suggest, setSuggest] = useState(false);
  const plan = searchPlan({ headline, skills: values(skills) }, choice.goal, choice.phrase);
  const [proof, setProof] = useState(profile.evidence.join("\n"));
  const confirmed = lines(proof);
  const examples = suggestExamples(text).filter(line => !confirmed.includes(line));
  const [name, setName] = useState(profile.name);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const preview = useRef<HTMLTextAreaElement>(null);
  const [selection, setSelection] = useState("");
  const cv = useRef<HTMLDetailsElement>(null);
  const [jobs, setJobs] = useState(() => (profile.cv?.experience ?? []).map(job => ({
    id: crypto.randomUUID(), heading: job.heading, bullets: job.bullets.join("\n"),
  })));
  const [destination, setDestination] = useState("");
  const selectedJob = jobs.find(job => job.id === destination);

  function addRole(bullets = "") {
    const id = crypto.randomUUID();
    setJobs([...jobs, { id, heading: "", bullets }]);
    setDestination(id);
    cv.current!.open = true;
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  }

  function editRole(id: string, change: { heading?: string; bullets?: string }) {
    setJobs(jobs.map(job => job.id === id ? { ...job, ...change } : job));
  }

  function addSelection() {
    if (selectedJob) {
      editRole(selectedJob.id, { bullets: [selectedJob.bullets.trimEnd(), selection].filter(Boolean).join("\n") });
      toast("Added to work history. Save your profile to keep it.");
    } else addRole(selection);
    setSelection("");
  }

  async function load(file: File, pasted = false) {
    setReading(true);
    setProblem("");
    try {
      const content = await readResume(file);
      setText(content);
      setFileName(pasted ? "" : file.name);
      setPaste(undefined);
      setSelection("");
      const found = suggestSkills(content);
      if (found.length) setSkills(current => {
        const previous = values(current);
        const seen = new Set(previous.map(s => s.toLowerCase()));
        const extras = found.filter(s => !seen.has(s.toLowerCase())).slice(0, Math.max(0, 60 - previous.length));
        return extras.length ? [...previous, ...extras].join(", ") : current;
      });
      if (first) setHeadline(current => current || suggestHeadline(content) || "");
      const firstLine = content.split("\n")[0]?.trim() ?? "";
      if (first && !name && firstLine.length <= 55 && /^(?:\p{Lu}[\p{L}\p{M}.'’-]* ){1,3}\p{Lu}[\p{L}\p{M}.'’-]*$/u.test(firstLine)
        && !/\b(?:résumé|resume|profile|cv|designer|engineer|developer|marketer|manager|specialist|director|analyst|writer)\b/i.test(firstLine)) {
        setName(current => current || firstLine);
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Choose another résumé.");
    } finally {
      setReading(false);
    }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (paste?.trim()) return setProblem("Preview or cancel the pasted résumé before saving.");
    const form = new FormData(event.currentTarget);
    const settings = data.settings;
    const contact = String(form.get("cvContact")).trim();
    const roles = jobs.filter(job => job.heading.trim() || job.bullets.trim());
    const experience = roles.map(job => ({ heading: job.heading, bullets: lines(job.bullets) }));
    const education = lines(String(form.get("education")));
    const parsed = profileSchema.safeParse({
      name, headline: form.get("headline"), country: form.get("country"), years: Number(form.get("years")),
      skills: values(skills), evidence: lines(proof),
      excludedCompanies: [...new Set(lines(String(form.get("excludedCompanies"))))],
      resumeName: fileName,
      cv: contact || experience.length || education.length ? { contact, experience, education } : undefined,
    });
    if (!parsed.success) {
      const path = parsed.error.issues[0]?.path;
      if (path?.[0] === "cv") {
        cv.current!.open = true;
        if (path[1] === "education") setProblem("Use up to four education lines of 200 characters each.");
        else if (path[1] === "contact") setProblem("Keep CV contact details on one line of up to 320 characters.");
        else {
          const job = typeof path[2] === "number" && roles[path[2]];
          const label = job ? `CV role ${jobs.indexOf(job) + 1}` : "Work history";
          setProblem(label + (path[3] === "heading" ? " needs a heading of up to 200 characters."
            : " needs one to eight achievements of up to 500 characters each."));
        }
        return;
      }
      setProblem("Check " + String(parsed.error.issues[0]?.path[0] || "profile") + ". Use up to 60 skills and 25 examples of up to 1,200 characters each.");
      return;
    }
    if (!countryName(parsed.data.country)) return setProblem("Enter a country code such as IN, GB or US so Kite can check eligibility.");
    if (first && !plan.searches.length) return setProblem("Enter a role and at least one skill to start searching.");
    const searches = first ? plan.searches : settings.searches;
    const ok = await run({ type: "configure", settings: { ...settings, profile: parsed.data, searches } }, first ? "Profile confirmed" : "Profile saved");
    if (ok) {
      setProblem("");
      setText("");
      setSuggest(!first && (parsed.data.headline !== profile.headline || parsed.data.skills.join("\n") !== profile.skills.join("\n")));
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
    <form className="form stack" onChange={() => setSuggest(false)} onSubmit={e => void save(e)}>
      <label className="upload">
        <FileUp size={23}/><strong>{reading ? "Reading on device…" : fileName || "Choose a résumé"}</strong>
        <span>PDF, DOCX, TXT or Markdown up to 5 MB</span>
        <input type="file" aria-label="Choose a résumé" accept=".pdf,.docx,.txt,.md" disabled={reading} onChange={event => {
          const file = event.target.files?.[0];
          if (file) void load(file);
          event.target.value = "";
        }}/>
      </label>
      <small>{paste === undefined && <button className="link" type="button" disabled={reading} onClick={() => setPaste("")}>Paste résumé text</button>}
        {paste === undefined && " · "}Kite reads locally and saves only the filename and fields you confirm.</small>
      {paste !== undefined && <div className="stack">
        <label>Résumé text<textarea rows={6} maxLength={30000} value={paste} onChange={e => setPaste(e.target.value)}/></label>
        <div className="inline wrap">
          <button className="button" type="button" disabled={!paste.trim() || reading}
            onClick={() => void load(new File([paste], "pasted.txt"), true)}>Preview résumé</button>
          <button className="link" type="button" onClick={() => setPaste(undefined)}>Cancel</button>
        </div>
      </div>}
      {text && <div className="panel stack">
        <div className="inline"><strong>Résumé preview</strong><div className="spacer"/><button type="button" className="icon" aria-label="Close résumé preview" onClick={() => setText("")}><X size={16}/></button></div>
        <textarea aria-label="Résumé preview" rows={8} ref={preview} value={text} readOnly onSelect={() => {
          const box = preview.current!;
          setSelection(box.value.slice(box.selectionStart, box.selectionEnd).trim().replace(/\s+/g, " "));
        }}/>
        <div className="inline wrap">
          <button type="button" className="button" disabled={!selection || selection.length > 1200 || confirmed.length >= 25} onClick={() => {
            setProof([proof, selection].filter(Boolean).join("\n"));
            setSelection("");
          }}>Add selection as evidence</button>
          {jobs.length > 0 && <select aria-label="CV destination" className="grow" value={destination} onChange={e => setDestination(e.target.value)}>
            <option value="" disabled={jobs.length >= 8}>New CV role</option>
            {jobs.map((job, i) => <option key={job.id} value={job.id}>{i + 1}. {job.heading || "Untitled role"}</option>)}
          </select>}
          <button type="button" className="button" onClick={addSelection}
            disabled={!selection || selection.length > 500 || (selectedJob ? lines(selectedJob.bullets).length >= 8 : jobs.length >= 8)}>
            Add selection to CV
          </button>
        </div>
        <small>Select one result at a time. CV achievements can be up to 500 characters.</small>
        {examples.length > 0 && confirmed.length < 25 && <details>
          <summary>Suggested examples ({examples.length})</summary>
          <small>Check each line before adding it. Your specialists can use confirmed examples.</small>
          {examples.map(example => <div className="inline" key={example}>
            <p className="secondary grow">{example}</p>
            <button type="button" className="button" onClick={() => setProof([...confirmed, example].join("\n"))}>Add example</button>
          </div>)}
        </details>}
      </div>}
      <div className="form-grid">
        <label>Name<input autoComplete="off" value={name} placeholder="Your name" required maxLength={100} onChange={e => setName(e.target.value)}/></label>
        <label>Years of experience<input type="number" name="years" min={0} max={80} required defaultValue={first ? "" : profile.years}/></label>
        <Country initial={first ? "" : profile.country}/>
      </div>
      <label>How you describe your work<input name="headline" maxLength={140} required value={headline}
        placeholder="e.g. Product designer" onChange={e => setHeadline(e.target.value)}/></label>
      <label>Skills<textarea rows={2} value={skills} required placeholder="e.g. Figma, UX research, Webflow"
        onChange={e => setSkills(e.target.value)}/><small>Use commas. Check the suggestions before you save.</small></label>
      {first && <SearchPreview first choice={choice} change={change} plan={plan}/>}
      <label>Confirmed examples<textarea rows={6} value={proof} onChange={e => setProof(e.target.value)} placeholder="I built a search assistant that links answers to exact source passages."/>
        <small>One project per line. Include a public link if you want the writer to use it. You can search without examples.</small></label>
      <details ref={cv}>
        <summary>Tailored CV <small>· {jobs.length ? `${jobs.length} ${jobs.length === 1 ? "role" : "roles"}` : "Optional"}</small></summary>
        <div className="stack">
          <small>Kite saves these details on your device. When you request a CV, your chosen specialists can use the work and education details you confirm.</small>
          <label>CV contact line<input name="cvContact" maxLength={320} defaultValue={profile.cv?.contact} placeholder="Email · Location · Portfolio"/>
            <small>Kite adds this line to the PDF on your device. It stays out of model requests.</small></label>
          <div className="inline wrap"><strong>Work history</strong><small>Enter your most recent role first.</small></div>
          {jobs.map((job, i) => <fieldset key={job.id} className="stack">
            <legend>Role {i + 1}</legend>
            <label>Role, employer and dates<input id={job.id} value={job.heading} maxLength={200} placeholder="Engineer · Example Studio · 2023–2025"
              onChange={e => editRole(job.id, { heading: e.target.value })}/></label>
            <label>Achievements<textarea rows={3} value={job.bullets} placeholder="Built a dashboard that let operators retry failed workflows."
              onChange={e => editRole(job.id, { bullets: e.target.value })}/>
              <small>One fact per line. Up to eight lines of 500 characters each.</small></label>
            <div className="inline">
              {i > 0 && <button type="button" className="link" aria-label={`Move role ${i + 1} up`} onClick={() => {
                setJobs(jobs.toSpliced(i - 1, 2, job, jobs[i - 1]!));
              }}><ArrowUp size={14}/>Move up</button>}
              <div className="spacer"/>
              <button type="button" className="link danger-text" aria-label={`Remove role ${i + 1}`} onClick={() => {
                setJobs(jobs.filter(row => row !== job));
                if (destination === job.id) setDestination("");
              }}><Trash2 size={14}/>Remove role</button>
            </div>
          </fieldset>)}
          {jobs.length < 8 && <button type="button" className="button self" onClick={() => addRole()}><Plus size={15}/>Add role</button>}
          <label>Education<textarea name="education" rows={2} defaultValue={profile.cv?.education.join("\n")} placeholder="Degree · Institution · Year"/>
            <small>Up to four lines of 200 characters each.</small></label>
        </div>
      </details>
      <details><summary>Companies to skip ({profile.excludedCompanies.length})</summary>
        <label>One name per line<textarea name="excludedCompanies" rows={5} defaultValue={profile.excludedCompanies.join("\n")}/><small>Used locally to screen out repeats. Hidden from the specialists.</small></label>
      </details>
      {first && <small>Kite scans every six hours while running. Automatic drafting starts off.</small>}
      {problem && <p role="alert" className="danger-text">{problem}</p>}
      <div className="inline wrap">
        <button className="primary" disabled={reading || !!data.busy}><Check size={16}/>{first ? "Confirm and search" : "Save profile"}</button>
        {suggest && data.settings.searches.length < 20 && <button type="button" className="link"
          onClick={() => go("Searches", "suggest")}>Review suggested searches</button>}
        {!first && fileName && <button type="button" className="link" onClick={() => { setFileName(""); setText(""); }}>Remove filename</button>}
      </div>
    </form>
  </div>;
}

export function Searches({ initial }: { initial?: string }) {
  const { data, run, go, toast } = useKite();
  const settings = data.settings;
  const [selected, select] = useState(!initial || initial === "suggest" ? settings.searches[0]!.id : initial);
  const [preview, setPreview] = useState(initial === "suggest");
  const [choice, change] = useState(initialChoice);
  const plan = searchPlan(settings.profile, choice.goal, choice.phrase, settings.searches);
  const full = settings.searches.length + plan.searches.length > 20;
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

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const first = plan.searches[0];
    if (!first || full) return;
    const searches = [...settings.searches, ...plan.searches];
    if (await run({ type: "configure", settings: { ...settings, searches } }, "Searches added")) {
      setPreview(false);
      select(first.id);
      if (settings.agents.scout.autonomy !== "off") await run({ type: "scan" });
    }
  }
  return <>
    <Heading title="Searches" copy="Kite screens job boards locally before spending any model tokens.">
      <div className="inline wrap">
        <button className="button" disabled={settings.searches.length >= 20} onClick={() => {
          change(initialChoice); setPreview(true);
        }}>Suggest from profile</button>
        <button className="button" disabled={settings.searches.length >= 20} onClick={() => select("add")}><Plus size={16}/>New search</button>
      </div>
    </Heading>
    {preview && <Sheet title="Searches from your profile" close={() => setPreview(false)}>
      <form className="sheet-body form stack" onSubmit={e => void add(e)}>
        <p>Your existing searches will stay unchanged. {settings.agents.scout.autonomy === "off" ?
          "New searches will run when you enable Scout." : "Adding these searches starts a scan."}</p>
        {data.outreach.email && <p className="warning">Automatic email applications are on. New matches can qualify for sending after review.</p>}
        <SearchPreview choice={choice} change={change} plan={plan}/>
        {full && <p role="alert" className="danger-text">You have room for one search. Choose Jobs or Clients.</p>}
        <div className="inline wrap">
          <button className="primary" disabled={!!data.busy || !plan.searches.length || full}>Add searches</button>
          <button className="link" type="button" onClick={() => setPreview(false)}>Cancel</button>
        </div>
      </form>
    </Sheet>}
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
      <div className="inline wrap">
        <button className="link" onClick={() => go("Discover", "sources")}>Manage sources</button>
        <button className="link" onClick={() => go("Activity")}>View source activity</button>
      </div>
    </Section>
  </>;
}
