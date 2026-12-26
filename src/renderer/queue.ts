import type { Prospect } from "../core/clients/model.ts";
import { canPrepare, followUpDue } from "../core/freshness.ts";
import { dailySends, roles, type Opportunity, type Role, type Snapshot, type Stage } from "../core/model.ts";
import type { JobTab, Page } from "./ui.tsx";
import { counted } from "./words.ts";

type Item = Snapshot["outbox"][number];
export type Message = Prospect & Required<Pick<Prospect, "draft">>;
export type Target = { job: Opportunity; tab?: JobTab } | { client: string } | { page: Page; view?: string };
// Something only the user can do. The button opens the place where they do it.
export type Task = { key: string; name: string; title: string; copy: string; at?: number; label: string; target: Target };
export type Work = Pick<Snapshot, "busy" | "demo" | "discovery" | "jobs" | "mail" | "outbox" | "outreach" | "prospects" | "settings" | "team">;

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

// CLIs that can’t work yet, each with the specialists that wait for it. Scans read the job boards without one.
export function notReady({ providers, settings: { agents } }: Pick<Snapshot, "providers" | "settings">) {
  const users = (Object.keys(roles) as Role[]).filter(role => role !== "scout" && agents[role].autonomy !== "off");
  return providers.filter(provider => !provider.ready)
    .map(({ id, name, checking, message }) => ({ id, name, checking, message, waiting: users.filter(role => agents[role].provider === id) }))
    .filter(({ waiting }) => waiting.length);
}

// What the status line may claim. Green needs scheduled scans and specialists who can work on what they find.
export function condition(data: Pick<Snapshot, "busy" | "nextScan" | "paused" | "providers" | "settings">) {
  if (data.paused) return "paused";
  if (data.busy) return "busy";
  if (data.nextScan === null) return "off";
  const waiting = notReady(data);
  if (!waiting.length) return "working";
  return waiting.some(({ checking }) => !checking) ? "partly" : "checking";
}

export type Choice = { fingerprint: string; ticked: boolean };
// Kite takes this many approvals at a time.
export const batchSize = 20;

// The selection belongs to the list as it first appeared. Whatever arrives later waits for a tick of its own,
// and so do answers and everything with a warning or a withdrawn approval.
export function newChoices(items: Item[], held: ReadonlyMap<string, Choice>, appeared: boolean) {
  const added = items.filter(item => !held.has(item.id));
  let room = appeared && added.length === items.length ? batchSize : 0;
  return added.map(({ id, kind, fingerprint, canApprove, problem, warning }): [string, Choice] => {
    const ticked = room > 0 && kind !== "reply" && canApprove && !problem && !warning;
    if (ticked) room--;
    return [id, { fingerprint, ticked }];
  });
}

// Ticked, unchanged since then and not being edited.
export function chosen(items: Item[], held: ReadonlyMap<string, Choice>, editing: ReadonlyMap<string, unknown>) {
  return items.filter(({ id, fingerprint, canApprove }) => {
    const choice = held.get(id);
    return canApprove && !editing.has(id) && choice?.ticked && choice.fingerprint === fingerprint;
  });
}

// When the next message is planned: after the time to undo, and some days after the last one.
export function planned({ approval, createdAt, messages, sent }: Item) {
  const last = sent.at(-1);
  const next = messages[sent.length];
  return Math.max(approval?.sendAt ?? createdAt, last && next ? last.at + next.after * day : 0);
}

// Approved together and planned for the same minute. An email that Kite has claimed for sending can’t be stopped any more.
export function batches(outbox: Item[]) {
  const approved = outbox.filter(item => item.state === "approved");
  return [...Map.groupBy(approved, item => `${item.approval?.at} ${Math.floor(planned(item) / 60_000)}`)].map(([id, items]) => ({
    id, sendAt: Math.min(...items.map(planned)), open: items.filter(item => !item.pending), leaving: items.filter(item => item.pending),
  })).sort((a, b) => a.sendAt - b.sendAt);
}

// How many of these want one of today’s sends. A follow-up can be planned for a later day.
export function wanted(items: Item[], now: number) {
  return items.filter(item => !item.pending && planned(item) < now + day).length;
}

// How Undo ended. Only what Kite has claimed or sent is on its way. Any other failure keeps its own words.
export function undone(results: { id: string; error?: string }[], outbox: Item[], noun: string) {
  const away = new Set(outbox.filter(({ pending, sent, state }) => pending || sent.length && state !== "approved" && state !== "waiting").map(item => item.id));
  const failed = results.filter(({ error }) => error);
  const stopped = results.length - failed.length;
  if (!failed.length) return `Not sent. ${stopped === 1 ? `The ${noun} waits` : `The ${stopped} ${noun}s wait`} for you again.`;
  const gone = failed.filter(({ id }) => away.has(id)).length;
  const known = [stopped && `${stopped} not sent`, gone && `${stopped ? gone : counted(gone, noun)} already on ${gone === 1 ? "its" : "their"} way`].filter(Boolean);
  return [known.length && known.join(", ") + ".", failed.find(({ id }) => !away.has(id))?.error].filter(Boolean).join(" ");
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

export function reviewed(job: Opportunity) {
  return !job.hold && (job.materials ? job.materials.review : job.review)?.verdict === "pass";
}

function byHand({ discovery, jobs, outbox }: Work, now: number): Task[] {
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

export const hasMessage = (prospect: Prospect): prospect is Message => !!prospect.draft;

// Messages to companies that Kite may not email. The user sends these, oldest first.
export function toSendYourself(prospects: Prospect[]) {
  return prospects.filter(row => row.stage === "ready").filter(hasMessage).sort((a, b) => a.draft.at - b.draft.at);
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
  const messages = toSendYourself(work.prospects);
  const chats = work.outreach.conversations.toReversed();
  const setup = missing(work);
  const count = waiting.length + messages.length + replies.length + chats.length + tasks.length + Number(setup.address || setup.mailbox);
  return { answers, replies, chats, emails, messages, tasks, setup, count };
}
