import type { Snapshot } from "../core/model.ts";
import type { Target } from "./queue.ts";
import { counted } from "./words.ts";

export type Event = {
  key: string; at: number; title: string; copy?: string; target: Target;
  problem?: true; notice?: string; // Notice: the shortlist to mark as read
};
export type Records = Pick<Snapshot, "activity" | "clientRun" | "deliveries" | "inbox" | "jobs" | "prospects" | "scans" | "settings">;

const day = 86_400_000;
const log: Target = { page: "Team", view: "log" };

const deliveries: Record<string, { title: string; copy?: string; problem?: true }> = {
  confirmed: { title: "Sent" },
  simulated: { title: "Simulated send" },
  failed: { title: "Not sent", problem: true },
  unknown: { title: "Not confirmed", copy: "Check your Sent folder before you write again.", problem: true },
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
    if (reply) events.push({ key: "reply-" + id, at: reply.at, title: `${company} replied`, copy: reply.text, target: { client: id } });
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
  if (clientRun?.finished) {
    const { added, held, ready } = clientRun;
    events.push({ key: "clients-" + clientRun.id, at: clientRun.finished, target: { page: "Clients" },
      ...(clientRun.state === "failed" ? { title: "The last search for clients failed", problem: true } :
        { title: `Looked for clients: ${counted(added, "new company", "new companies")}`, copy: `${counted(ready, "email")} drafted, ${held} held.` }) });
  }
  return events;
}

// The newest first. What the user did themselves is left to the full log.
export function happened(records: Records) {
  const events = [...answers(records), ...sends(records.deliveries), ...runs(records)];
  for (const { id, at, title, body, read } of records.inbox) events.push({
    key: "notice-" + id, at, title, copy: body.split("\n").join(", "), target: { page: "Jobs", view: "strong" }, notice: read ? undefined : id,
  });
  records.activity.forEach(({ at, title, detail, error }) => {
    // A scan with silent boards is told above, with the reason.
    if (error && title !== "Stopped" && !title.startsWith("Checked ")) {
      events.push({ key: `problem-${at}-${detail}`, at, title, copy: detail, target: log, problem: true });
    }
  });
  return events.sort((a, b) => b.at - a.at);
}

// How far the work of the last 24 hours got.
export function progress({ jobs, outbox, prospects, sentToday }: Pick<Snapshot, "jobs" | "outbox" | "prospects" | "sentToday">, now: number) {
  const recent = (at?: number) => at !== undefined && at > now - day;
  const written = outbox.filter(item => recent(item.createdAt));
  return {
    found: prospects.filter(row => recent(row.firstSeen)).length + jobs.filter(job => job.matches.length && recent(job.firstSeen)).length,
    read: prospects.filter(row => recent(row.research?.at)).length,
    drafted: written.length,
    checked: written.filter(item => item.review).length,
    waiting: outbox.filter(item => item.state === "waiting").length,
    sent: sentToday,
    replied: prospects.filter(row => recent(row.reply?.at)).length +
      jobs.filter(job => (job.stage === "reply" || job.stage === "screening") && recent(job.stageAt)).length,
  };
}
