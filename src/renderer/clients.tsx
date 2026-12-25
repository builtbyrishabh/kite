import { ArrowLeft } from "lucide-react";
import type { Prospect } from "../core/clients/model.ts";
import { PostedProjects } from "./discover.tsx";
import { Sequence } from "./message.tsx";
import { Heading, useActions } from "./ui.tsx";
import { useData } from "./workspace.ts";

export function Clients() {
  const { openClient } = useActions();
  const prospects = useData(data => data.prospects);
  return <>
    <Heading title="Clients" copy="Companies with a current reason to buy, and projects clients have posted."/>
    {!!prospects.length && <div className="list">{prospects.map(prospect =>
      <button className="job-row" key={prospect.id} onClick={() => openClient(prospect.id)}>
        <span className="grow"><strong>{prospect.company}</strong><span className="secondary">{prospect.signal.text}</span></span>
      </button>)}</div>}
    <PostedProjects/>
  </>;
}

export function ClientPage({ prospect, back }: { prospect: Prospect; back: () => void }) {
  const outbox = useData(data => data.outbox);
  const messages = outbox.filter(item => item.owner.type === "prospect" && item.owner.id === prospect.id);
  return <>
    <button className="link" onClick={back}><ArrowLeft size={15}/>Back</button>
    <Heading title={prospect.company} copy={prospect.signal.text}/>
    {messages.map(item => <Sequence key={item.id} item={item}/>)}
  </>;
}
