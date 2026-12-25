import { approach } from "../core/approach.ts";
import type { Role, Snapshot } from "../core/model.ts";
import { toSendYourself, type Target } from "./queue.ts";
import { counted } from "./words.ts";

export type Event = {
  key: string; at: number; title: string; copy?: string; target: Target;
  problem?: true; notice?: string; // Notice: the shortlist to mark as read
};
export type Records = Pick<Snapshot, "activity" | "clientRun" | "deliveries" | "inbox" | "jobs" | "outbox" | "prospects" | "scans" | "settings">;

const day = 86_400_000;
const log: Target = { page: "Team", view: "log" };

const deliveries: Record<string, { title: string; copy?: string; problem?: true }> = {
  confirmed: { title: "Sent" },
  simulated: { title: "Simulated send" },
  failed: { title: "Not sent", problem: true },
  unknown: { title: "Not confirmed", copy: "Check whether it arrived before you write again.", problem: true },
};

function sends(rows: Records["deliveries"]) {
  return rows.flatMap((row): Event[] => {
    const outcome = row.key.startsWith("outreach-") && deliveries[row.status];
    return outcome ? [{ ...outcome, title: `${outcome.title}: ${row.label}`, key: row.key, at: row.at, target: log }] : [];
  });
}

function answers({ jobs, prospects }: Records) {
  const events: Event[] = [];
  for (const { id, company, reply } of prospects) {
    if (reply) events.push({ key: "reply-" + id, at: reply.at, title: `${company} replied`, copy: reply.text || undefined, target: { client: id } });
  }
  for (const job of jobs) {
    if (!job.sentThread) continue; // The user recorded this one, so it is no news.
    const event = { key: "job-" + job.id, at: job.stageAt, copy: job.title, target: { job } };
    if (job.stage === "bounced") events.push({ ...event, title: `The email to ${job.company} came back`, problem: true });
    if (job.stage === "declined") events.push({ ...event, title: `${job.company} declined` });
    if (job.stage === "reply" || job.stage === "screening") events.push({ ...event, title: `${job.company} replied` });
  }
  return events;
}

// The outbox keeps why an email stopped, and the log keeps when.
function returned({ activity, outbox }: Records) {
  return outbox.flatMap((item): Event[] => {
    if (item.owner.type !== "prospect" || !item.inbound?.startsWith("bounced:")) return [];
    const row = activity.find(({ detail }) => detail === `${item.label} · ${item.stopped}`);
    return row ? [{ key: "returned-" + item.id, at: row.at, title: `The email to ${item.label} came back`,
      copy: "Look for another way to reach them.", target: { client: item.owner.id }, problem: true }] : [];
  });
}

function runs({ clientRun, scans, settings }: Records) {
  const events: Event[] = [];
  const every = settings.intervalHours * 3_600_000;
  const scheduled = settings.agents.scout.autonomy === "automatic";
  const missed = scheduled ? scans.findIndex((scan, i) => scan.at - (scans[i + 1]?.at ?? scan.at) > 2 * every) : -1;
  const after = scans[missed];
  const before = scans[missed + 1];
  if (after && before) events.push({
    key: "missed-" + after.id, at: after.at, title: `No scans for ${counted(Math.floor((after.at - before.at) / 3_600_000), "hour")}`,
    copy: "Kite was closed or paused. It only works while it is open.", target: log, problem: true,
  });
  for (const scan of scans) {
    const silent = scan.sources.filter(source => source.failed).length;
    if (scan.state === "partial" && silent) events.push({
      key: "scan-" + scan.id, at: scan.finished ?? scan.at, title: `${counted(silent, "job board")} didn’t answer`,
      copy: "Kite used the others and tries again with the next scan.", target: log, problem: true,
    });
  }
  // A search that failed is among the problems, and one that wrote emails has its own notice.
  if (clientRun?.finished && !clientRun.ready && (clientRun.state === "completed" || clientRun.state === "partial")) events.push({
    key: "clients-" + clientRun.id, at: clientRun.finished, target: { page: "Clients" },
    title: `Looked for clients: ${counted(clientRun.added, "new company", "new companies")}`, copy: "None of them was ready for an email.",
  });
  return events;
}

// Log rows about something that has an event of its own, or that the user did.
const told = new Set(["Stopped", "Delivery failed", "Delivery unconfirmed"]);

// The page that lists what a notice is about.
function subject(ids: string[], projects: Set<string>): Target {
  if (!ids.length) return { page: "Clients", view: "ready" };
  return ids.every(id => projects.has(id)) ? { page: "Clients" } : { page: "Jobs", view: "strong" };
}

// The newest first. What the user did themselves is left to the full log.
export function happened(records: Records) {
  const events = [...answers(records), ...returned(records), ...sends(records.deliveries), ...runs(records)];
  const noticed = new Set(records.inbox.flatMap(notice => notice.opportunityIds));
  const projects = new Set(records.jobs.filter(job => noticed.has(job.id) && approach(job).project).map(job => job.id));
  for (const { id, at, title, body, read, opportunityIds } of records.inbox) events.push({
    key: "notice-" + id, at, title, copy: body.split("\n").join(", "), notice: read ? undefined : id,
    target: subject(opportunityIds, projects),
  });
  records.activity.forEach(({ at, title, detail, error, role }) => {
    // A scan with silent boards is told above, with the reason.
    if (error && !told.has(title) && role !== "scout") {
      events.push({ key: `problem-${at}-${detail}`, at, title, copy: detail, target: log, problem: true });
    }
  });
  return events.sort((a, b) => b.at - a.at);
}

// How far the work of the last 24 hours got.
export function progress({ activity, deliveries, jobs, outbox, outreach, prospects }:
  Pick<Snapshot, "activity" | "deliveries" | "jobs" | "outbox" | "outreach" | "prospects">, now: number) {
  const recent = (at?: number) => at !== undefined && at > now - day;
  const done = (role: Role) => activity.filter(row => row.role === role && !row.error && recent(row.at)).length;
  return {
    found: prospects.filter(row => recent(row.firstSeen)).length + jobs.filter(job => job.matches.length && recent(job.firstSeen)).length,
    read: done("researcher"), drafted: done("writer"), checked: done("reviewer"),
    waiting: outbox.filter(item => item.state === "waiting").length + toSendYourself(prospects).length +
      outreach.conversations.filter(chat => chat.status === "open").length,
    // Fewer than the used sends: a failed or unconfirmed one uses a send as well.
    sent: deliveries.filter(row => row.key.startsWith("outreach-") && (row.status === "confirmed" || row.status === "simulated") && recent(row.at)).length,
    replied: prospects.filter(row => recent(row.reply?.at)).length +
      jobs.filter(job => (job.stage === "reply" || job.stage === "screening") && recent(job.stageAt)).length,
  };
}
