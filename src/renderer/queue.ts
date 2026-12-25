import type { Prospect } from "../core/clients/model.ts";
import { canPrepare, followUpDue } from "../core/freshness.ts";
import { roles, type Opportunity, type Role, type Snapshot, type Stage } from "../core/model.ts";
import type { JobTab, Page } from "./ui.tsx";
import { counted } from "./words.ts";

type Item = Snapshot["outbox"][number];
export type Target = { job: Opportunity; tab?: JobTab } | { client: string } | { page: Page; view?: string };
// Something only the user can do. The button opens the place where they do it.
export type Task = { key: string; name: string; title: string; copy: string; at?: number; label: string; target: Target };
export type Work = Pick<Snapshot, "busy" | "demo" | "discovery" | "jobs" | "mail" | "outbox" | "outreach" | "prospects" | "settings" | "team">;

// Kite makes this many sends in 24 hours at most, on all channels together.
export const dailySends = 5;
const day = 86_400_000;

// When the limit is reached: the moment the next send is possible.
export function nextSend(deliveries: Snapshot["deliveries"], now: number) {
  const recent = deliveries.filter(row => row.key.startsWith("outreach-") && row.at > now - day).map(row => row.at).sort((a, b) => b - a);
  const blocking = recent[dailySends - 1];
  return blocking === undefined ? undefined : blocking + day;
}

const waitingForYou: Partial<Record<Stage, { label: string; title: (company: string) => string }>> = {
  offer: { label: "Review offer", title: company => `${company} made you an offer` },
  interview: { label: "Prepare", title: company => `Interview with ${company}` },
  reply: { label: "Review reply", title: company => `${company} replied` },
  screening: { label: "Review screening", title: company => `${company} sent you a screening` },
};
const urgency: Stage[] = ["offer", "interview", "reply", "screening"];

// What Kite still needs before it can send. The sample workspace only simulates sending.
export function missing({ demo, mail, outbox, settings }: Pick<Snapshot, "demo" | "mail" | "outbox" | "settings">) {
  const { address, enabled } = settings.clients;
  return { address: enabled && !address, mailbox: !demo && mail.mode !== "live" && outbox.some(item => item.state === "waiting") };
}

// CLIs that need a sign-in, each with the specialists that wait for it. Scans read the job boards without one.
export function signedOut({ providers, settings: { agents } }: Pick<Snapshot, "providers" | "settings">) {
  const users = (Object.keys(roles) as Role[]).filter(role => role !== "scout" && agents[role].autonomy !== "off");
  return providers.filter(provider => !provider.ready)
    .map(({ id, message }) => ({ id, message, waiting: users.filter(role => agents[role].provider === id) }))
    .filter(({ waiting }) => waiting.length);
}

// As far as Kite knows, nobody has answered this company yet.
function unanswered({ stage, reply, answer }: Prospect, outbox: Map<string, Item>) {
  if (stage !== "replied") return false;
  const draft = answer === undefined ? undefined : outbox.get(answer);
  if (!draft) return true;
  if (draft.state === "waiting" || draft.state === "approved") return false;
  return !draft.sent.some(sent => sent.at > (reply?.at ?? 0));
}

function people({ jobs, prospects }: Work, outbox: Map<string, Item>): Task[] {
  const replied = prospects.filter(prospect => unanswered(prospect, outbox))
    .sort((a, b) => (b.reply?.at ?? b.lastSeen) - (a.reply?.at ?? a.lastSeen))
    .map(({ id, company, reply }): Task => ({
      key: "client-" + id, name: company, title: `${company} replied`, copy: reply?.text || "Read their reply in Gmail.",
      at: reply?.at, label: "Read reply", target: { client: id },
    }));
  const active = jobs.filter(job => waitingForYou[job.stage])
    .sort((a, b) => urgency.indexOf(a.stage) - urgency.indexOf(b.stage) || b.stageAt - a.stageAt)
    .map((job): Task => {
      const { label, title } = waitingForYou[job.stage]!;
      return { key: "job-" + job.id, name: job.company, title: title(job.company), copy: job.title, at: job.stageAt, label, target: { job } };
    });
  return [...replied, ...active];
}

function questions({ busy, jobs, team }: Work, now: number): Task[] {
  // While a writer works, its own unfinished request is not a question.
  if (busy && !team.scout.now) return [];
  return jobs.filter(job => job.hold && canPrepare(job, now)).map(job => {
    const { question } = job.hold!;
    return {
      key: "question-" + job.id, name: job.company, copy: question ?? job.title, target: { job, tab: "Application" },
      title: question ? `A question about ${job.company}` : `Your application for ${job.company} isn’t finished`,
      label: question ? "Answer" : "Resume",
    };
  });
}

function reviewed(job: Opportunity) {
  return !job.hold && (job.materials ? job.materials.review : job.review)?.verdict === "pass";
}

function byHand({ discovery, jobs, outbox, outreach }: Work, now: number): Task[] {
  const tasks: Task[] = [];
  for (const job of jobs) {
    if (followUpDue(job, now)) tasks.push({
      key: "follow-up-" + job.id, name: job.company, title: `No answer from ${job.company} yet`,
      copy: job.title, at: job.stageAt, label: "Follow up", target: { job, tab: "Contact" },
    });
  }
  const queued = new Set(outbox.filter(item => item.state !== "stopped").map(item => item.owner.id));
  const ready = jobs.filter(job => reviewed(job) && canPrepare(job, now) && !queued.has(job.id));
  const [first] = ready;
  if (first) tasks.push(ready.length === 1 ? {
    key: "ready", name: first.company, title: `Your application for ${first.company} is ready`,
    copy: "It passed review. Kite can’t submit it for you.", label: "Open", target: { job: first, tab: "Application" },
  } : {
    key: "ready", name: first.company, title: `${ready.length} applications are ready to send`,
    copy: "They passed review. Kite can’t submit them for you.", label: "Open", target: { page: "Jobs", view: "drafts" },
  });
  const chats = outreach.conversations.filter(({ status }) => status === "handoff" || status === "unknown").length;
  if (chats) tasks.push({
    key: "whatsapp", name: "WhatsApp", title: `${counted(chats, "WhatsApp conversation waits", "WhatsApp conversations wait")} for you`,
    copy: "Kite stopped answering there.", label: "Open", target: { page: "You", view: "accounts" },
  });
  const requests = discovery.community?.leads.length ?? 0;
  if (requests) tasks.push({
    key: "reddit", name: "Reddit", title: counted(requests, "Reddit request matches your searches", "Reddit requests match your searches"),
    copy: "Kite doesn’t post there. You write the answer yourself.", label: "Review", target: { page: "You", view: "reddit" },
  });
  if (discovery.community?.channels.some(channel => channel.error)) tasks.push({
    key: "reddit-access", name: "Reddit", title: "Some Reddit communities didn’t load",
    copy: "Check the access or the names of the communities.", label: "Check", target: { page: "You", view: "reddit" },
  });
  return tasks;
}

// Everything that waits for the user, most urgent first.
export function needsYou(work: Work, now: number) {
  const outbox = new Map(work.outbox.map(item => [item.id, item]));
  // Oldest first. A new email never moves the one being read.
  const waiting = work.outbox.filter(item => item.state === "waiting").sort((a, b) => a.createdAt - b.createdAt);
  const answers = waiting.filter(item => item.kind === "reply");
  const emails = waiting.filter(item => item.kind !== "reply");
  const replies = people(work, outbox);
  const tasks = [...questions(work, now), ...byHand(work, now)];
  const setup = missing(work);
  const count = waiting.length + replies.length + tasks.length + Number(setup.address || setup.mailbox);
  return { answers, replies, emails, tasks, setup, count };
}
