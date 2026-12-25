import { useEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { ArrowRight } from "lucide-react";
import type { Goal } from "../core/search-plan.ts";
import { About, BusinessForm, Examples, Keywords, Offer, PostalAddress, Skills, SourceText, WorkHistory } from "./business.tsx";
import { blank, check, merge, startSettings, type Business } from "./business-draft.ts";
import { focusProblem, GoalChoice } from "./fields.tsx";
import { Describe, Read, useIntake, type Reading } from "./intake.tsx";
import { Logo, useKite } from "./ui.tsx";
import { latest } from "./workspace.ts";
import "./first-run.css";

const needs: [keyof Business, string][] = [
  ["name", "your name"], ["country", "your country"], ["years", "your years of experience"], ["headline", "what you do"],
  ["skills", "your skills"], ["offer", "what you offer"], ["keywords", "words that show a company may need you"],
];
const list = new Intl.ListFormat("en-GB", { type: "conjunction" });

function Step({ title, copy, children }: { title: string; copy: ReactNode; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); window.scrollTo(0, 0); }, []);
  return <main className="first-run"><header><Logo size={38}/><h1 ref={heading} tabIndex={-1}>{title}</h1><p>{copy}</p></header>{children}</main>;
}

// Everything typed lives here, so going back a step or reading again never loses it.
export function FirstRun() {
  const { data, run, go, toast } = useKite();
  const intake = useIntake();
  const [step, setStep] = useState<"describe" | "read" | "check">("describe");
  const [reading, setReading] = useState<Reading>({ business: blank, notes: "" });
  const [business, setBusiness] = useState(blank);
  const [goal, setGoal] = useState<Goal>("both");
  const [tried, setTried] = useState(false);
  const [starting, setStarting] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const { problems, confirmed } = check({ ...business, clients: goal !== "jobs" });
  const missing = needs.filter(([field]) => problems[field] && !business[field]).map(([, label]) => label);
  const specialist = reading.by ?? data.providers.find(provider => provider.ready);

  function read(next: Reading) {
    setBusiness(current => merge(current, reading.business, next.business));
    setReading(next);
    setStep("check");
  }
  async function start() {
    if (!confirmed) {
      flushSync(() => setTried(true));
      return focusProblem(form.current);
    }
    setStarting(true);
    if (await run({ type: "configure", settings: startSettings(latest().settings, confirmed, goal, specialist?.id) }, "Your details are saved")) {
      go("Today");
      await run({ type: "scan" });
    }
    setStarting(false);
  }

  if (step === "describe") return <Step title="What do you do?"
    copy="Drop a résumé, describe your business, or both. This step stays on your device.">
    <Describe intake={intake}/>
    <div className="step-actions"><div className="inline wrap">
      <button className="primary" disabled={intake.opening} onClick={() => intake.sources.length ? setStep("read")
        : intake.setProblem("Add a résumé or write a few sentences first.")}>Continue<ArrowRight size={15}/></button>
      <button className="link" onClick={() => setStep("check")}>Type in the details myself</button>
      <div className="spacer"/>
      <button className="link" onClick={async () => {
        if ((intake.sources.length || business !== blank) && !confirm("Open the sample? What you entered here is not saved yet and will be lost.")) return;
        const result = await window.kite.workspace(true);
        if (result.error) toast(result.error, true);
      }}>Explore with sample data</button>
    </div></div>
  </Step>;

  if (step === "read") return <Step key="read" title="Who should read it?"
    copy="Nothing is sent until you press the button that names a subscription.">
    <Read intake={intake} done={read}><button className="button" onClick={() => setStep("describe")}>Back</button></Read>
  </Step>;

  return <Step key="check" title="Is this right?" copy="Correct anything in place. Kite uses only what you confirm here.">
    {(missing.length > 0 || reading.notes) && <p className="hint"><span>
      {missing.length > 0 && <strong>Kite still needs {list.format(missing)}. </strong>}
      {reading.notes}</span></p>}
    <form ref={form} className="stack form" noValidate onSubmit={event => { event.preventDefault(); void start(); }}>
      <BusinessForm business={business} problems={tried ? problems : {}} edit={change => setBusiness(current => ({ ...current, ...change }))}
        suggested={{ by: reading.by?.name, headline: reading.business.headline, offer: reading.business.offer }}>
        <About/>
        <GoalChoice goal={goal} choose={setGoal}/>
        <Skills/>
        {goal !== "jobs" && <><Offer/><Keywords/><PostalAddress/></>}
        <SourceText/>
        <Examples/>
        <WorkHistory/>
      </BusinessForm>
      <div className="step-actions">
        <small>{specialist && `Your specialists use ${specialist.name}. When it works for you, it gets what you do, your country, years and skills, your offer and the examples you ticked. `}
          {specialist && goal !== "jobs" && "It also checks finished client emails, with your name and postal address in them. "}
          Job boards see your country. No email leaves without your approval.</small>
        <div className="inline">
          <button type="button" className="button" onClick={() => setStep(intake.sources.length ? "read" : "describe")}>Back</button>
          <button className="primary" disabled={starting || !!data.busy}>Start<ArrowRight size={15}/></button>
          <small>Kite saves this on your device and scans at once.</small>
        </div>
      </div>
    </form>
  </Step>;
}
