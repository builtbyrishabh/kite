import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Clipboard, FileText, FileUp, LoaderCircle, RefreshCw, Square } from "lucide-react";
import { briefLimit, textLimit, withoutContacts } from "../core/contacts.ts";
import type { Provider } from "../core/model.ts";
import type { Proposal } from "../core/setup.ts";
import { fromReading, type Business, type Source } from "./business-draft.ts";
import { copy } from "./clipboard.ts";
import { Field, focusProblem, TextArea } from "./fields.tsx";
import { account } from "./providers.ts";
import { summarize } from "./resume.ts";
import { useKite } from "./ui.tsx";
import { unsaved } from "./unsaved.ts";
import "./intake.css";

export type Intake = ReturnType<typeof useIntake>;
export type Reading = { business: Business; by?: Provider; notes: string };

// What the reading could not use, said once in plain words.
function leftOut({ dropped, cv }: Proposal) {
  const bare = cv.experience.filter(role => !role.bullets.length).length;
  return [
    dropped && `Kite left out ${dropped} ${dropped === 1 ? "line" : "lines"} it could not find in your text.`,
    bare && `${bare} ${bare === 1 ? "role came" : "roles came"} without any detail, so your work history leaves ${bare === 1 ? "it" : "them"} out.`,
  ].filter(Boolean).join(" ");
}

// The original stays as it came. What the person changed in the text to send is kept beside it, and goes when the original does.
type Text = Source & { corrected?: string };
interface Texts { about: Text; file?: Text }
const empty: Texts = { about: { name: "Your description", text: "" } };
const texts = unsaved<Texts>();

// The person's own words and the text of a résumé. They outlive the page, until what was read from them is saved.
export function useIntake(place: "first run" | "update") {
  const { about, file } = texts.useHeld(place) ?? empty;
  function keep(change: Partial<Texts>) {
    const next = { ...empty, ...texts.peek(place), ...change };
    texts.hold(place, next.about.text || next.file ? next : undefined);
  }
  const [opening, setOpening] = useState(false);
  const [problem, setProblem] = useState("");
  async function open(chosen: File) {
    setOpening(true);
    setProblem("");
    try {
      const { readResume } = await import("./files.ts");
      keep({ file: { name: chosen.name, text: await readResume(chosen), file: true } });
    } catch (error) {
      setProblem(`${error instanceof Error ? error.message : "Choose another file."} You can also paste the text below.`);
    } finally { setOpening(false); }
  }
  return {
    about: about.text, file, opening, open, problem, setProblem,
    describe: (text: string) => { keep({ about: { name: about.name, text } }); setProblem(""); },
    remove: () => keep({ file: undefined }),
    correct: (source: Text, corrected: string) => keep({ [source.file ? "file" : "about"]: { ...source, corrected } }),
    clear: () => texts.hold(place, undefined),
    sources: [about, ...file ? [file] : []].filter(({ text }) => text.trim()),
  };
}

const figure = (count: number) => count.toLocaleString("en-GB");

export function Continue({ intake, next, children }: { intake: Intake; next: () => void; children?: ReactNode }) {
  return <button className="primary self" disabled={intake.opening} onClick={event => {
    if (!intake.sources.length) intake.setProblem("Add a résumé or write a few sentences first.");
    else if (intake.about.length > textLimit) focusProblem(event.currentTarget.closest("main, dialog"));
    else next();
  }}>Continue{children}</button>;
}

export function Describe({ intake }: { intake: Intake }) {
  const { about, describe, file, remove, opening, open, problem } = intake;
  const note = useId();
  return <div className="stack">
    <label className="upload">
      {opening ? <LoaderCircle className="spinner" size={23}/> : file ? <FileText size={23}/> : <FileUp size={23}/>}
      <strong>{opening ? "Reading on this device…" : file ? file.name : "Drop your résumé here, or choose a file"}</strong>
      <span id={note}>{file && !opening ? `${file.text.split(/\s+/).length} words read. Drop another file to replace it.` : "PDF, DOCX, TXT or Markdown, up to 5 MB"}</span>
      <input type="file" aria-label="Résumé" aria-describedby={note} accept=".pdf,.docx,.txt,.md" disabled={opening} onChange={event => {
        const chosen = event.target.files?.[0];
        if (chosen) void open(chosen);
        event.target.value = "";
      }}/>
    </label>
    {problem && <p role="alert" className="danger-text">{problem}</p>}
    {file && <button type="button" className="link self" onClick={remove}>Remove {file.name}</button>}
    <Field label="Describe your business" problem={about.length > textLimit ? `This text has ${figure(about.length)} characters. Shorten it to ${figure(textLimit)}.` : undefined} hint="What you do, for whom, and what came of it. A résumé, a description or both are fine.">
      <TextArea rows={4} value={about} onChange={event => describe(event.target.value)}
        placeholder="e.g. I redesign checkouts for small online shops. Last year I cut failed payments by 30% for a bike shop."/>
    </Field>
  </div>;
}

function SignIn({ providers }: { providers: Provider[] }) {
  const { data, run, toast } = useKite();
  if (providers.some(row => row.checking)) return <p className="hint" role="status"><LoaderCircle className="spinner" size={15}/>
    Checking {providers.map(provider => provider.name).join(" and ")}…</p>;
  return <div className="panel stack">
    <strong>{providers.map(provider => provider.name).join(" and ")} {providers.length > 1 ? "are" : "is"} not ready</strong>
    <p>Run {providers.length > 1 ? "one of these commands" : "this command"} in a terminal to sign in, then check again.</p>
    {providers.map(provider => {
      const command = account(provider)?.command;
      return command && <div className="command" key={provider.id}>
        <code>{command}</code>
        <button type="button" className="link" aria-label={`Copy the ${provider.name} command`} onClick={async () => {
          try { await copy(command); toast("Command copied"); }
          catch { toast("Couldn’t copy. Select the text manually.", true); }
        }}><Clipboard size={14}/>Copy</button>
        <small>{provider.message}</small>
      </div>;
    })}
    <button type="button" className="button self" disabled={!!data.busy} onClick={() => void run({ type: "providers" })}><RefreshCw size={14}/>Check again</button>
  </div>;
}

// Shows the exact text before anything is sent. Only the button that names a subscription sends it, and Kite
// never filters it again: what the person sees is what goes out. Reading on this device uses the original.
export function Read({ intake, done, children }: { intake: Intake; done: (reading: Reading) => void; children?: ReactNode }) {
  const { data } = useKite();
  const { sources, correct } = intake;
  const [filtered] = useState(() => sources.map(source => withoutContacts(source.text)));
  const outgoing = sources.map((source, i) => source.corrected ?? filtered[i]!);
  const text = outgoing.join("\n\n");
  // After setup the Recruiter reads, on the subscription chosen for it. Before that the person chooses.
  const readers = data.providers.filter(row => !data.configured || row.id === data.settings.agents.recruiter.provider);
  const ready = readers.filter(row => row.ready);
  const [choice, choose] = useState<string>();
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const task = useRef<"idle" | "reading" | "left">("idle");
  const provider = ready.find(row => row.id === choice) ?? ready[0];
  const company = provider && account(provider)?.company;
  useEffect(() => () => {
    if (task.current === "reading") void window.kite.act({ type: "cancel" });
    task.current = "left";
  }, []);

  async function send(by: Provider) {
    task.current = "reading";
    setReading(true);
    setProblem("");
    const result = await window.kite.act({ type: "readBrief", text, provider: by.id })
      .catch(() => ({ proposal: undefined, error: "Kite couldn’t reach " + by.name + ". Try again." }));
    if (task.current !== "reading") return;
    task.current = "idle";
    setReading(false);
    if (result.proposal) done({ business: fromReading(result.proposal, sources), by, notes: leftOut(result.proposal) });
    else setProblem(result.error ?? "Kite got no answer. Try again.");
  }
  function readHere() {
    done({ business: fromReading(summarize(sources.map(source => source.text).join("\n\n")), sources), notes: "" });
  }

  return <div className="stack reader">
    {provider && sources.map((source, i) => <Field key={i} label={source.file ? "Text from " + source.name : source.name}
      hint={i === sources.length - 1 && "Kite took out the email addresses, phone numbers and links it recognised. Check the text for others, such as your street address or profile names."}>
      <TextArea className="source" readOnly={reading} value={outgoing[i]} onChange={event => correct(source, event.target.value)}/></Field>)}
    {ready.length > 1 && <fieldset className="choices"><legend>Which subscription should read it?</legend>
      {ready.map(row => <label className="check choice" key={row.id}>
        <input type="radio" name="reader" checked={row === provider} disabled={reading} onChange={() => choose(row.id)}/>{row.name}</label>)}
    </fieldset>}
    {!provider && <SignIn providers={readers}/>}
    <div className="step-actions">
      {problem && <p role="alert" className="warning">{problem}</p>}
      {provider && text.length > briefLimit && <p role="alert" className="warning">This is {figure(text.length - briefLimit)} characters
        more than Kite can send at once. Shorten it above, or read on this device.</p>}
      {provider && <small>{data.demo ? "This sample simulates the reading. Nothing leaves this device." :
        `Exactly the text above goes to ${provider.name}${company ? `, on your ${company} subscription,` : ""} when you press the button. Delete anything you don’t want ${provider.name} to read.`}</small>}
      <div className="inline wrap">
        {children}
        {reading ? <button type="button" className="primary" onClick={() => void window.kite.act({ type: "cancel" })}>
          <LoaderCircle className="spinner" size={15}/>{provider?.name} is reading · Stop<Square size={12}/></button> : <>
          {provider && <button type="button" className="primary" disabled={!text.trim() || text.length > briefLimit || !!data.busy} onClick={() => void send(provider)}>
            Read with {provider.name}</button>}
          <button type="button" className={provider ? "button" : "primary"} onClick={readHere}>Read on this device</button>
        </>}
      </div>
      <small>{data.busy && !reading ? `Kite is busy: ${data.busy}. You can read on this device now, or wait.`
        : "Reading on this device uses your original text and sends nothing. It goes by the layout and finds less, so check the result closely."}</small>
    </div>
  </div>;
}
