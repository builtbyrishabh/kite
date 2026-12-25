import { due, Outbox, outgoingFingerprint, type Outgoing, type OutboxEvent } from "./outbox.ts";
import { selectExample } from "./outgoing-text.ts";
import { requestLife, sendReply, waiting, watchGroup } from "./group.ts";
import { approach } from "./approach.ts";
import { suppress } from "./mail-threads.ts";
import { MailNotSent, SourceError, type ThreadStatus } from "./ports.ts";
import type { Store } from "../storage/store.ts";
import { awaitingAnswer, clientContext, draftAnswers, findClients, mayWrite, moveProspect, openMessages, outdateDrafts, prospectEvent, prospectLink, unattended } from "./clients/run.ts";
import { commands, pdfBytes, type ActionResult, type Command } from "./commands.ts";
import { withDeadline } from "./deadline.ts";
import { withoutReviews, discover, startScan, verifyOpening } from "./discovery.ts";
import { canPrepare, followUpDue, stale } from "./freshness.ts";
import { checkIntroduction, currentIntroduction, writeIntroduction } from "./introduction.ts";
import { manualOpening } from "./manual.ts";
import { existingOpening, mentionsCompany, namesPrivateOpening, publicOpeningUrl } from "./opening-key.ts";
import { currentMaterials, editMaterials, NeedsEvidence, prepareMaterials, requireReviewedMaterials, reviewMaterials } from "./materials.ts";
import { identity, rank, matcher, roleKey, safeLink } from "./match.ts";
import { dailySends, initialSettings, roles, type Conversation, type Opportunity, type Profile, type Role, type Settings, type Snapshot } from "./model.ts";
import type { AgentProvider, CvDocument, JobSource, LeadSource, Letter, Listing, Mail, MailAdapter, GroupChat, Publisher, SiteReader } from "./ports.ts";
import { applicationFilesRule, automatic, listing, socialPost, ask, checkDraft, hasCurrentPass, investigate, writeDraft } from "./specialists.ts";
import { composeDigest, newMatches } from "./notifications.ts";
import { fingerprint } from "./review.ts";
import { SourceSession, type SourceConnections } from "./source-session.ts";
import { readBrief } from "./setup.ts";
import { sourcePlan } from "./search-plan.ts";
import { webQuery } from "./sourcing.ts";

export type Dependencies = {
  store: Store;
  demo: boolean;
  sources: (plan: ReturnType<typeof sourcePlan>) => JobSource[];
  connections?: SourceConnections;
  leads?: () => LeadSource[];
  site?: SiteReader;
  agents: AgentProvider[];
  mail?: MailAdapter;
  renderLetter?: (letter: Letter, signal: AbortSignal) => Promise<Uint8Array>;
  renderCv?: (cv: CvDocument, signal: AbortSignal) => Promise<Uint8Array>;
  chat?: GroupChat;
  publisher?: Publisher;
  recipient?: string;
  managedMail?: boolean;
  mailboxId?: string;
  notify: (title: string, body: string) => void;
  open: (url: string) => Promise<void>;
  changed: () => void;
  now: () => number;
};

function fileName(name: string, kind: string) {
  return (name.replace(/[^\p{L}\p{N}]+/gu, "-").slice(0, 60).replace(/^-|-$/g, "") || "Applicant") + "-" + kind + ".pdf";
}

function timeOfNextRun({ intervalHours }: Settings, last: number | undefined, now: number) {
  return last === undefined ? now : last + intervalHours * 3_600_000;
}

function timeOfNextScan(settings: Settings | undefined, last: number | undefined, now: number) {
  if (!settings || settings.agents.scout.autonomy !== "automatic" || !settings.searches.some(s => s.enabled)) return null;
  return timeOfNextRun(settings, last, now);
}

class DeliveryUnknown extends Error {}

function checkSearch(settings: Settings) {
  const { scout } = settings.agents;
  if (scout.autonomy === "off" || !scout.access.includes("listing")) throw new Error("Enable Scout and listing access to search.");
  if (!settings.searches.some(s => s.enabled)) throw new Error("Enable a search first.");
}

function needsVerification(job: Opportunity, now: number) {
  return job.source.checkable && (job.verifiedAt === undefined || now - job.verifiedAt >= 900_000);
}

function hasManualWork(job: Opportunity) {
  return job.source.id === "manual-opening" || Boolean(job.draft && !job.automaticDraft || job.materials ||
    job.hold || job.introPending || job.introduction || job.followUp || job.manualOutreach || job.contact);
}

const localCommands = new Set<Command["type"]>(["pause", "undo", "stopOutgoing", "read", "saved", "notes", "approve", "endConversation", "sendReply", "prospect", "openProspect"]);
const blockedWhilePaused = new Set<Command["type"]>([
  "scan", "findClients", "pollGroup", "scanCommunities", "searchWeb", "write", "writeIntro",
  "prepareMaterials", "mailDraft", "digest",
]);

function teamActivity(activity: Snapshot["activity"], busy: string, active: Role | undefined, plans: Record<string, number | null>): Snapshot["team"] {
  function status(role: Role) {
    const last = activity.find(row => row.role === role);
    return {
      now: active === role ? busy : undefined,
      last: last && { text: last.title === roles[role].name ? last.detail : last.title + " · " + last.detail, at: last.at },
    };
  }
  const team: Snapshot["team"] = {
    recruiter: status("recruiter"), scout: status("scout"), researcher: status("researcher"),
    writer: status("writer"), cv: status("cv"), reviewer: status("reviewer"),
  };
  team.scout.next = Object.entries(plans).flatMap(([text, at]) => at === null ? [] : [{ text, at }]).sort((a, b) => a.at - b.at)[0];
  return team;
}

// A previous version of Kite may have reviewed the same text against different criteria.
function withCurrentReviews(stored: Opportunity, settings: Settings) {
  if (!stored.review && !stored.introduction && !stored.followUp && !stored.materials) return stored;
  const job = { ...stored };
  if (job.review?.verdict === "pass" && !hasCurrentPass(job, settings)) delete job.review;
  for (const key of ["introduction", "followUp"] as const) {
    const note = job[key];
    if (note?.review?.verdict === "pass" && !currentIntroduction(job, note, settings)) {
      job[key] = { ...note };
      delete job[key].review;
      Object.freeze(job[key]);
    }
  }
  if (job.materials && !currentMaterials(job, settings.profile)) {
    job.materials = { ...job.materials, outdated: true };
    delete job.materials.review;
    Object.freeze(job.materials);
  }
  return Object.freeze(job);
}

export class Kite {
  #deps: Dependencies;
  #db: Store;
  #controller?: AbortController;
  #busy = "";
  #outbox: Outbox;
  #closing = false;
  #account?: string | null;
  #lookup?: AbortController;
  #nextLookup = 0;
  #sentToday = 0;
  // Counts what the user decided about the WhatsApp group. The latest decision holds, also while WhatsApp is still being asked.
  #groupChoice = 0;
  #active?: Role;
  #providers: Snapshot["providers"];
  #checks = new Map<AbortController, Promise<Snapshot["providers"]>>();
  #session: SourceSession;
  // WhatsApp replies on their way. They run beside other tasks.
  #sending = new Map<string, Conversation>();
  // Everything that can still use the store
  #tasks = new Map<AbortController, Promise<void>>();

  constructor({ connections, ...deps }: Dependencies) {
    this.#deps = deps;
    this.#db = deps.store;
    this.#outbox = new Outbox({
      store: deps.store, now: deps.now, agents: deps.agents, hold: deps.demo ? 0 : 600_000, changed: deps.changed,
      mailbox: () => ({ mail: deps.mail, binding: this.#sender(), account: this.#account }),
      valid: item => item.owner.type === "opening" ? this.#validApplication(item) : mayWrite(deps.store, item),
      attachments: (item, signal) => this.#applicationFiles(item, signal),
      reviewContext: item => item.owner.type === "opening"
        ? { task: applicationFilesRule, evidence: [JSON.stringify(listing(this.#get(item.owner.id)))] }
        : clientContext(deps.store, item),
      event: event => this.#outboxEvent(event),
    });
    this.#session = new SourceSession(connections);
    this.#providers = deps.agents.map(({ id, name }) => ({ id, name, checking: false, ready: false, message: "Connection not checked" }));
    const settings = this.#db.settings();
    const consent = this.#db.outreach();
    if (consent.email && (consent.email.binding !== this.#binding() || !consent.email.resumeId ||
        consent.email.resumeId !== this.#db.applicationResume()?.id)) delete consent.email;
    if (consent.social && consent.social.member !== deps.publisher?.member) delete consent.social;
    this.#db.allow(consent);
    this.#db.expireRequests(deps.now() - requestLife);
    if (deps.demo && !settings) this.#db.configure(initialSettings(this.#providers[0]!.id, true));
    if (settings?.email && (!this.#binding() || this.#db.consent() !== this.#binding())) {
      this.#db.configure({ ...settings, email: false });
      this.#db.setConsent();
      this.#activity("Email alerts paused", "The connected account or recipient changed. Check Accounts and limits.");
    }
  }

  #binding() {
    const { mail, mailboxId, recipient } = this.#deps;
    return mail?.mode === "live" && recipient ? fingerprint([mailboxId ?? "", recipient]) : undefined;
  }

  #sender() {
    return this.#deps.demo && this.#deps.mail?.mode === "emulator" ? "emulator" : this.#deps.mailboxId && this.#binding();
  }

  #activity(title: string, detail: string, error = false, role?: Role) {
    this.#db.put("activity", { title, detail, error, role, at: this.#deps.now() });
  }

  #progress(text: string, role?: Role) {
    this.#active = role;
    this.#busy = text;
    this.#deps.changed();
  }

  #get(id: string) {
    const job = this.#db.get("opportunities", id);
    if (!job) throw new Error("That opportunity is no longer available.");
    return job;
  }

  // These fields have independent writers while a board or specialist is responding.
  #saveJob(job: Opportunity) {
    return this.#db.update("opportunities", job.id, ({ saved, notes, stage, stageAt, sentThread }) =>
      ({ ...job, saved, notes, stage, stageAt, sentThread }));
  }

  #notify(title: string, body: string) {
    if (!this.#db.settings()?.notify) return;
    try { this.#deps.notify(title, body); } catch { this.#activity("Desktop notification unavailable", "See Today.", true); }
  }

  // The desktop may never answer.
  #open(url: string, signal: AbortSignal) { return withDeadline(signal, () => this.#deps.open(url)); }

  async #openPage(url: string | undefined, signal: AbortSignal) {
    if (this.#deps.demo) throw new Error("Sample links stay offline.");
    if (!url || !safeLink(url)) throw new Error("This link is unavailable.");
    try { await this.#open(url, signal); }
    catch { throw new Error("Could not open the page in your browser."); }
  }

  #outboxEvent(event: OutboxEvent) {
    const { item, type, at } = event;
    if (item.owner.type === "prospect") {
      if (event.latest && (type === "reply" || type === "screening") &&
          this.#db.get("prospects", item.owner.id)?.reply?.id === event.latest.id) return;
      prospectEvent(this.#db, event);
      if (type === "unclear") this.#unclear(item.label);
      if (type !== "reply" && type !== "screening") return;
      this.#activity("Reply received", item.label);
      return this.#notify(item.label + " replied", "Open Kite to see it and answer.");
    }
    if (type === "stopped" || type === "outdated" || type === "finished") return;
    if (type !== "sent") {
      const job = this.#get(item.owner.id);
      if (job.stage === "applied" && job.sentThread?.id === item.thread) this.#applicationResponse(job, type);
      return;
    }
    this.#db.update("opportunities", item.owner.id, job => ({ ...job, stage: "applied", stageAt: at,
      sentThread: item.thread ? { id: item.thread, binding: item.mailbox!, to: item.to } : undefined }));
    this.#activity("Application sent", item.label + " · Gmail accepted the résumé and cover letter.");
  }

  #sources(settings: Settings) {
    return this.#deps.sources(sourcePlan(settings));
  }

  #reviewSettings?: string;
  #reviewed = new WeakMap<Opportunity, Opportunity>();

  #openings(settings?: Settings) {
    const jobs = this.#db.list("opportunities").sort(rank);
    if (!settings) return jobs;
    const key = JSON.stringify(settings);
    if (key !== this.#reviewSettings) {
      this.#reviewSettings = key;
      this.#reviewed = new WeakMap();
    }
    return jobs.map(job => {
      let current = this.#reviewed.get(job);
      if (!current) {
        current = withCurrentReviews(job, settings);
        this.#reviewed.set(job, current);
      }
      return current;
    });
  }

  snapshot(): Snapshot {
    const { now, demo, mail, recipient } = this.#deps;
    const settings = this.#db.settings();
    const permission = this.#db.outreach();
    const scans = this.#db.list("scans", 20);
    const history = this.#db.mailHistory();
    const nextScan = permission.paused ? null : timeOfNextScan(settings, scans[0]?.at, now());
    const nextClientRun = permission.paused ? null : this.#timeOfNextClientRun(settings);
    const jobs = this.#openings(settings);
    const holds = jobs.filter(job => job.stage !== "new" || hasManualWork(job));
    const messages = this.#db.list("outbox");
    const slots = this.#outbox.slots(messages);
    this.#sentToday = this.#db.sentToday(now());
    const outbox = messages.map(item => this.#outbox.snapshot(item, settings, history,
      message => message.owner.type === "opening" ? this.#validApplication(message, holds) : mayWrite(this.#db, message), slots.get(item.id)));
    const activity = this.#db.list("activity", 100);
    return {
      demo, configured: Boolean(settings), settings: settings ?? initialSettings(this.#providers[0]!.id, false),
      jobs, scans, inbox: this.#db.list("notices", 80), activity,
      team: teamActivity(activity, this.#busy, this.#active, { "Scan job boards": nextScan, "Look for clients": nextClientRun }), paused: !!permission.paused, sentToday: this.#sentToday,
      prospects: this.#db.list("prospects"), outbox, clientRun: this.#db.list("client_runs", 1)[0],
      discovery: this.#session.snapshot(now()),
      chat: this.#db.list("chat", 40), providers: this.#providers,
      busy: this.#busy, nextScan,
      deliveries: this.#db.deliveries(),
      applicationResume: this.#db.applicationResume(),
      outreach: { member: this.#deps.publisher?.member,
        publicExamples: settings?.profile.evidence.flatMap((fact, i) => permission.social?.proofs.includes(fingerprint(fact)) ? [i] : []) ?? [],
        email: !!permission.email, group: permission.group?.id, available: !!this.#deps.chat,
        conversations: waiting(this.#db).map(c => this.#sending.get(c.id) ?? c) },
      mail: {
        mode: mail?.mode ?? "unavailable", account: this.#account, recipient, managed: Boolean(this.#deps.managedMail),
        message: !mail ? "Incomplete Composio configuration. Mail actions are paused."
          : mail.mode === "live" ? "Gmail through Composio" : "Offline simulator. No email leaves this device.",
      },
    };
  }

  get busy() { return Boolean(this.#controller) || this.#outbox.busy || this.#sending.size > 0; }

  changeSources(connections: SourceConnections) {
    this.#session = new SourceSession(connections);
    this.#deps.changed();
  }

  changeMail(mail: MailAdapter, recipient?: string, mailboxId?: string) {
    const settings = this.#db.settings();
    if (settings?.email) this.#db.configure({ ...settings, email: false });
    this.#db.setConsent();
    this.#db.allow({ ...this.#db.outreach(), email: undefined });
    this.#outbox.cancel();
    this.#db.atomic(() => this.#outbox.invalidate(() => true, "Your mailbox changed."));
    this.#deps.mailboxId = mailboxId;
    this.#deps.mail = mail;
    this.#deps.recipient = recipient;
    this.#lookup?.abort();
    this.#account = undefined;
    this.#nextLookup = 0;
    this.#deps.changed();
    void this.#findAccount();
  }

  // Only the mailbox knows whose it is. The user sees the address before approving an email, and Kite asks again before it sends.
  async #findAccount() {
    const { mail, now, changed } = this.#deps;
    if (!mail || !this.#sender() || now() < this.#nextLookup) return;
    if (this.#account && !this.#db.list("outbox").some(item => due(item, now()))) return;
    this.#nextLookup = now() + 900_000;
    this.#account = undefined;
    await this.#task(async stop => {
      this.#lookup = stop;
      const account = await mail.account(stop.signal).catch(() => undefined);
      if (stop.signal.aborted) return;
      this.#account = account ?? null;
      changed();
    });
  }

  checkProviders() { return this.#task(check => this.#checkProviders(check)); }

  async #checkProviders(check: AbortController) {
    const account = this.#findAccount();
    for (const running of this.#checks.keys()) running.abort();
    const results = Promise.all(this.#deps.agents.map(async provider =>
      ({ id: provider.id, name: provider.name, checking: false, ...await provider.status(check.signal) })));
    this.#checks.set(check, results);
    this.#providers = this.#providers.map(row => ({ ...row, checking: true, ready: false, message: "Connection not checked" }));
    this.#deps.changed();
    try {
      const providers = await results;
      if (!check.signal.aborted) {
        this.#providers = providers;
        this.#deps.changed();
      }
    } finally {
      this.#checks.delete(check);
    }
    // Startup must wait for a replacement check before scheduling work.
    if (check.signal.aborted) await Promise.all(this.#checks.values());
    await account;
  }

  async close() {
    this.#closing = true;
    this.cancel();
    // Everything stops here, except a message that is already leaving. It keeps its receipt.
    // The user can still undo, stop or open something meanwhile, so look again.
    while (this.#tasks.size) {
      for (const stop of this.#tasks.keys()) stop.abort();
      await Promise.all(this.#tasks.values());
    }
  }

  async #task<T>(work: (stop: AbortController) => Promise<T>) {
    const stop = new AbortController();
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#tasks.set(stop, promise);
    try { return await work(stop); }
    finally {
      this.#tasks.delete(stop);
      resolve();
    }
  }

  tick() { return this.#task(stop => this.#tick(stop)); }

  async #tick(stop: AbortController) {
    if (this.#closing || this.#outbox.busy) return;
    await this.#findAccount();
    await this.#outbox.sendDue();
    if (this.#closing) return;
    const now = this.#deps.now();
    const expired = [this.#session.expire(now), this.#db.expireRequests(now - requestLife)];
    if (expired.includes(true) || (this.#sentToday > 0 && this.#db.sentToday(now) !== this.#sentToday)) this.#deps.changed();
    if (this.#controller) return;
    const settings = this.#db.settings();
    const work = settings && !this.#db.outreach().paused && this.#clientWork(settings);
    if (work && awaitingAnswer(work).length) await this.#run(stop, signal => draftAnswers(work, signal));
    if (settings && this.#db.outreach().group) await this.act({ type: "pollGroup" });
    const due = timeOfNextScan(settings, this.#db.list("scans", 1)[0]?.at, this.#deps.now());
    // After a stopped or failed scan, the next tick goes on.
    if (due !== null && due <= this.#deps.now() && (await this.act({ type: "scan" })).error) return;
    const clientsDue = this.#timeOfNextClientRun(settings);
    if (clientsDue !== null && clientsDue <= this.#deps.now()) await this.act({ type: "findClients" });
  }

  cancel() { this.#controller?.abort(); this.#outbox.cancel(); }

  async act(input: unknown): Promise<ActionResult> {
    const parsed = commands.safeParse(input);
    if (!parsed.success) return { error: "Check your entries. A required field is missing or invalid." };
    const cmd = parsed.data;
    if (cmd.type === "cancel") { this.cancel(); return {}; }
    const local = localCommands.has(cmd.type) || (cmd.type === "emailApplications" && !cmd.resumeId) || (cmd.type === "watchGroup" && !cmd.group);
    if (this.#db.outreach().paused && blockedWhilePaused.has(cmd.type)) {
      return { error: "Kite is paused. Resume to start this task." };
    }
    if (!local && this.#controller) return { error: "Finish or stop the current task first." };
    return this.#task(stop => this.#run(stop, signal => this.#dispatch(cmd, signal), { local, record: cmd.type !== "readBrief" }));
  }

  async #run(controller: AbortController, work: (signal: AbortSignal) => Promise<ActionResult | void>,
    { local = false, record = true } = {}): Promise<ActionResult> {
    if (this.#closing && !local) return { error: "Kite is closing." };
    if (!local) this.#controller = controller;
    try {
      return await work(controller.signal) ?? {};
    } catch (error) {
      const message = error instanceof DeliveryUnknown ? error.message
        : controller.signal.aborted ? "Task stopped." : error instanceof Error ? error.message : "Task failed.";
      if (record) this.#activity(controller.signal.aborted ? "Stopped" : "Needs attention", message, true);
      return { error: message };
    } finally {
      if (local) this.#deps.changed();
      else {
        this.#controller = undefined;
        this.#progress("");
      }
    }
  }

  #configure(settings: Settings) {
    const { agents, mail } = this.#deps;
    if (Object.values(settings.agents).some(role => !agents.some(a => a.id === role.provider))) {
      throw new Error("Select an available provider for each specialist.");
    }
    if (settings.email && (!this.#binding() || mail?.mode !== "live")) throw new Error("Connect Composio to enable email alerts.");
    if (settings.agents.scout.autonomy !== "off" && !settings.agents.scout.access.includes("listing")) {
      throw new Error("The Scout needs listing access. Enable it or turn the Scout off.");
    }
    const previous = this.#db.settings();
    const match = matcher(settings, this.#deps.now());
    const changed = fingerprint(previous?.profile ?? null) !== fingerprint(settings.profile);
    const reviewChanged = changed || fingerprint(previous?.agents.reviewer ?? null) !== fingerprint(settings.agents.reviewer);
    this.#db.atomic(() => {
      if (previous) {
        const signature = previous.profile.name !== settings.profile.name || previous.profile.headline !== settings.profile.headline;
        const client = previous.clients.address !== settings.clients.address || previous.clients.enabled !== settings.clients.enabled;
        this.#outbox.invalidate(item => signature || !settings.profile.evidence.includes(item.proof) ||
          (client && item.kind !== "application"), "Your signature, example or permission changed. Prepare a new message.");
        outdateDrafts(this.#db, settings.profile, previous.profile);
      }
      this.#db.configure(settings);
      const { social, ...permission } = this.#db.outreach();
      if (social) {
        // Publishing was allowed for these exact sentences. One that leaves the profile needs a new permission to return.
        const facts = new Set(settings.profile.evidence.map(fact => fingerprint(fact)));
        const proofs = social.proofs.filter(proof => facts.has(proof));
        this.#db.allow({ ...permission, social: proofs.length ? { ...social, proofs } : undefined });
      }
      if (previous && previous.profile.name !== settings.profile.name) this.#db.setApplicationResume(null);
      this.#db.setConsent(settings.email ? this.#binding() : undefined);
      for (const stored of this.#db.list("opportunities")) {
        let job = { ...stored };
        if (job.source.id === "application-record") continue;
        if (job.source.id !== "manual-opening") {
          const result = match(job);
          job.matches = typeof result === "string" ? [] : result;
        }
        if (reviewChanged || (!job.matches.length && job.source.id !== "manual-opening")) job = withoutReviews(job);
        if (changed) delete job.insights;
        if (changed && job.hold) job.hold = { ...job.hold, retry: true };
        this.#db.put("opportunities", job);
      }
      this.#activity(previous ? "Preferences updated" : "Profile ready", "Your search criteria are saved on this device.");
    });
    if (changed || fingerprint([previous?.searches, previous?.communities, previous?.agents.scout]) !==
        fingerprint([settings.searches, settings.communities, settings.agents.scout])) this.#session.clear();
  }

  async #dispatch(cmd: Command, signal: AbortSignal): Promise<ActionResult | void> {
    const { agents, demo, now } = this.#deps;
    if (cmd.type === "pause") {
      this.#db.allow({ ...this.#db.outreach(), paused: cmd.paused || undefined });
      if (cmd.paused) this.cancel();
      return;
    }
    switch (cmd.type) {
      case "approve": return this.#outbox.approve(cmd.items);
      case "undo": return this.#outbox.undo(cmd.id);
      case "editOutgoing": return this.#outbox.edit(cmd.id, cmd.version, cmd.messages);
      case "reviewOutgoing": return this.#outbox.review(cmd.id, cmd.version, signal);
      case "stopOutgoing": return this.#outbox.stop(cmd.id);
      case "prospect":
        moveProspect(this.#db, cmd.id, cmd.stage, this.#blocked, now());
        for (const item of openMessages(this.#db, cmd.id)) this.#outbox.stop(item.id);
        return;
      case "openProspect": return this.#openPage(prospectLink(this.#db, cmd.id, cmd.target), signal);
    }
    if (cmd.type === "readBrief") {
      this.#progress("Recruiter is reading your brief", "recruiter");
      const settings = this.#db.settings() ?? initialSettings(cmd.provider, false);
      if (settings.agents.recruiter.provider !== cmd.provider) throw new Error("Recruiter provider changed. Check Team before sending.");
      return { proposal: await readBrief(cmd.text, settings, agents, signal) };
    }
    if (cmd.type === "configure") return this.#configure(cmd.settings);
    if (cmd.type === "providers") {
      this.#progress("Checking subscriptions");
      return this.checkProviders();
    }
    if (cmd.type === "cancel") return;
    const settings = this.#db.settings();
    if (!settings) throw new Error("Confirm your profile before starting a search.");
    if (cmd.type === "screenLeads") {
      if (cmd.json !== null) checkSearch(settings);
      return this.#session.screen(cmd.json, settings, now());
    }
    if (cmd.type === "scanCommunities") {
      checkSearch(settings);
      this.#progress("Checking communities", "scout");
      return this.#session.read(settings, now(), signal);
    }
    if (cmd.type === "searchWeb") {
      checkSearch(settings);
      if ((cmd.intent === "team") !== Boolean(cmd.id)) throw new Error("Choose an opening for a team search.");
      const target = cmd.id && this.#get(cmd.id);
      if (cmd.role && (!target || target.title !== cmd.role)) throw new Error("Check the role before sharing it with search.");
      if (cmd.browser) {
        if (demo) throw new Error("Sample searches stay offline.");
        const query = webQuery(cmd.term, cmd.intent, cmd.role);
        try { return await this.#open("https://www.google.com/search?" + new URLSearchParams({ q: query }), signal); }
        catch { throw new Error("Could not open the search in your browser."); }
      }
      this.#progress(cmd.id ? "Looking for team pages" : "Searching the web", "scout");
      return this.#session.search({ intent: cmd.intent, term: cmd.term, jobId: cmd.id, role: cmd.role }, now(), signal);
    }
    if (cmd.type === "openResult") {
      if (demo) throw new Error("Sample links stay offline.");
      const url = this.#session.link(cmd.session, cmd.index, now());
      try { await this.#open(url, signal); }
      catch { throw new Error("Could not open the source in your browser."); }
      return;
    }
    if (cmd.type === "addOpening") {
      const job = manualOpening(cmd, this.#db.list("opportunities"), now());
      this.#db.put("opportunities", job);
      this.#activity(job.company, "Saved a pasted opening for manual preparation.");
      return { openingId: job.id };
    }
    if (cmd.type === "track") {
      const { company, title, url, channel, at, stage, notes } = cmd;
      if (!publicOpeningUrl(url)) throw new Error("Use a public HTTPS link to the job or employer. Leave out private invitations and sign-in links.");
      if (at > now()) throw new Error("Use today or an earlier date.");
      const existing = this.#db.list("opportunities").filter(j => roleKey(j) === roleKey(cmd));
      if (existing.length) throw new Error("This company and role are already listed. Open the existing role to update its stage.");
      const listing: Listing = { company, title, url, externalId: "manual-" + fingerprint([company, title, url]),
        description: channel === "Client pitch" ? "Direct proposal sent to a prospective client." : "Application recorded outside Kite via " + channel + ".", location: "See listing",
        workMode: "unknown", kind: "unknown", skills: [] };
      this.#db.put("opportunities", { ...listing, id: identity(listing),
        source: { id: "application-record", name: channel, website: new URL(url).origin, checkable: false },
        firstSeen: at, lastSeen: at, stageAt: at, stage, matches: [], saved: false, notes });
      this.#activity(company, "Added to the pipeline from " + channel + ".");
      return;
    }
    if (cmd.type === "applicationResume") {
      this.#db.atomic(() => {
        this.#outbox.invalidate(item => item.kind === "application", "Your résumé changed.");
        this.#db.setApplicationResume(cmd.file);
      });
      this.#activity(cmd.file ? "Application résumé saved" : "Application résumé removed",
        "Review your PDF under Accounts and limits before preparing applications for approval.");
      return;
    }
    if (cmd.type === "endConversation") {
      const thread = waiting(this.#db).find(c => c.id === cmd.id);
      if (!thread) return; // A second click. The card is gone already.
      if (thread.request?.fingerprint !== cmd.fingerprint) throw new Error("They wrote something new. Read it and decide again.");
      // The user read the later messages too, so none of them comes back as a new request.
      this.#db.put("conversations", { ...thread, at: thread.request?.later?.at(-1)?.at ?? thread.at, request: undefined,
        status: thread.status === "open" ? "dismissed" : "answered" });
      return;
    }
    if (cmd.type === "sendReply") {
      const { chat } = this.#deps;
      if (this.#closing) return { error: "Kite is closing." };
      if (!chat || demo) throw new Error("WhatsApp unavailable.");
      const item = waiting(this.#db).find(c => c.id === cmd.id);
      if (!item) throw new Error("This request is no longer open.");
      if (this.#sending.has(cmd.id)) return { error: "Kite is already sending this reply." };
      this.#sending.set(cmd.id, { ...item, status: "sending" });
      this.#deps.changed();
      try {
        const sent = await sendReply(chat, cmd.id, cmd.fingerprint, this.#db, now, signal);
        if (!sent) throw new DeliveryUnknown("WhatsApp didn’t confirm this reply. Check the group. Kite won’t send it again.");
      } finally { this.#sending.delete(cmd.id); }
      this.#activity("WhatsApp reply sent", "You approved it. Kite tells you if someone answers it.");
      return;
    }
    if (cmd.type === "publicPosts") {
      const member = this.#deps.publisher?.member;
      if (!member || demo || cmd.examples.some(v => !settings.profile.evidence.includes(v))) {
        throw new Error("Connect your LinkedIn member account and select confirmed examples.");
      }
      this.#db.allow({ ...this.#db.outreach(), social: cmd.examples.length ? { member, proofs: cmd.examples.map(fingerprint) } : undefined });
      this.#activity("LinkedIn publishing", cmd.examples.length + " public examples selected.");
      return;
    }
    if (cmd.type === "emailApplications") {
      const binding = this.#binding();
      const resume = this.#db.applicationResume();
      if (cmd.resumeId) {
        if (demo || !binding || !this.#deps.mail || !this.#deps.mailboxId) throw new Error("Connect a Gmail account before authorizing outreach.");
        if (resume?.id !== cmd.resumeId || !this.#deps.renderLetter) {
          throw new Error("Select a PDF résumé under Accounts and limits before preparing applications for approval.");
        }
      }
      this.#db.atomic(() => {
        const prior = this.#db.outreach();
        if (!cmd.resumeId) this.#outbox.invalidate(item => item.kind === "application", "Application email is off.");
        this.#db.allow({ ...prior, email: cmd.resumeId && binding ? prior.email ?? { binding, since: now(), resumeId: cmd.resumeId } : undefined });
      });
      this.#activity("Applications by email " + (cmd.resumeId ? "on" : "off"),
        cmd.resumeId ? "Kite prepares them. Each one waits for your approval." : "Kite prepares no more and stopped the ones that were waiting.");
      return;
    }
    if (cmd.type === "watchGroup") {
      const choice = ++this.#groupChoice;
      if (!cmd.group) {
        this.#db.allow({ ...this.#db.outreach(), group: undefined });
        this.#activity("WhatsApp group off", "Kite no longer reads it.");
        return;
      }
      const { chat } = this.#deps;
      if (demo || !chat) throw new Error("WhatsApp unavailable.");
      const account = fingerprint(await chat.account(signal));
      signal.throwIfAborted();
      if (choice !== this.#groupChoice) throw new Error("You changed this while Kite was asking WhatsApp, so your latest choice counts.");
      const prior = this.#db.outreach();
      this.#db.allow({ ...prior, group: prior.group?.id === cmd.group && prior.group.account === account
        ? prior.group : { id: cmd.group, account, since: now() } });
      this.#activity("WhatsApp group on", "Kite shows its requests on Today. It writes there only when you choose Send reply.");
      return;
    }
    if (cmd.type === "pollGroup") {
      const { chat } = this.#deps;
      if (!chat || demo) return;
      try {
        await watchGroup(chat, this.#db, settings.profile, now, signal, (title, detail) => {
          this.#activity(title, detail);
          this.#notify(title, detail);
        });
      } catch (error) {
        if (signal.aborted || error instanceof SourceError) throw error;
        // The group stays on and the next check tries again.
        const consent = this.#db.outreach();
        if (!consent.group || consent.group.warned) return;
        this.#db.allow({ ...consent, group: { ...consent.group, warned: true } });
        this.#activity("WhatsApp group not read", "Kite keeps trying and your open requests stay. Check wacli and its sync.", true);
      }
      return;
    }
    if (cmd.type === "scan") return this.#scan(settings, signal);
    if (cmd.type === "findClients") return this.#findClients(settings, signal);
    if (cmd.type === "read" || cmd.type === "digest") {
      const notice = this.#db.get("notices", cmd.id);
      if (!notice) throw new Error("Notification unavailable.");
      if (cmd.type === "read") return this.#db.put("notices", { ...notice, read: true });
      return this.#digest(notice.opportunityIds.map(id => this.#get(id)), signal);
    }
    if (cmd.type === "chat") {
      this.#progress("Recruiter is reading your shortlist", "recruiter");
      const mentioned = (job: Opportunity) => mentionsCompany(cmd.question, job.company);
      const context = cmd.id ? [this.#get(cmd.id)] :
        this.#db.list("opportunities").filter(j => canPrepare(j, now()) && (j.matches.length || namesPrivateOpening(cmd.question, j.company)))
          .sort((a, b) => Number(mentioned(b)) - Number(mentioned(a)) || rank(a, b));
      const recruiter = settings.agents.recruiter;
      const scope = fingerprint([recruiter, cmd.id, recruiter.access.includes("profile") ? settings.profile : null]);
      const history = this.#db.list("chat", 10).filter(c => c.context === scope);
      const response = await ask(cmd.question, context, history, settings, agents, signal);
      this.#db.atomic(() => {
        const suggestion = response.suggestion;
        const target = suggestion && context.find(job => job.id === suggestion.id);
        // A pending handoff can only hold automatic outreach. It never starts
        // a writer, overwrites earlier work, or authorizes a delivery.
        const explicit = target && (cmd.id === target.id || mentioned(target));
        if (explicit && suggestion && canPrepare(target, now()) && !target.hold && !target.materials) {
          this.#saveJob({ ...target, hold: { request: suggestion.request } });
        }
        this.#activity("Recruiter", "Answered your question.", false, "recruiter");
        this.#db.put("chat", { context: scope, jobId: cmd.id, question: cmd.question, ...response, at: now() });
      });
      return;
    }
    let job = this.#get(cmd.id);
    if (cmd.type === "contact") {
      const person = cmd.person;
      // Forgetting a person or a board changing its company name never opts back into mail.
      job.manualOutreach = true;
      if (person) job.contact = { name: person.name, role: person.role, url: person.url, confirmedAt: now() };
      else delete job.contact;
      this.#db.put("opportunities", job);
      return;
    }
    if (cmd.type === "followedUp") {
      if (!followUpDue(job, now())) throw new Error("No follow-up is due for this opening.");
      job.followedUpAt = now();
      this.#db.put("opportunities", job);
      this.#activity(job.company, "You recorded a follow-up.");
      return;
    }
    if (cmd.type === "writeIntro" || cmd.type === "editIntro" || cmd.type === "reviewIntro") {
      return this.#introduction(job, settings, cmd, signal);
    }
    if (cmd.type === "saveBrief" || cmd.type === "prepareMaterials") {
      // Mark matches before a fresh lookup can replace the employer's questions.
      const prior = job.hold?.request ?? job.materials?.request;
      for (const q of cmd.request.questions) {
        if (job.form?.questions.some(item => item.text === q.text) ||
            prior?.questions.some(item => item.fromForm && item.text === q.text)) q.fromForm = true;
      }
    }
    if (cmd.type === "saveBrief") {
      if (!canPrepare(job, now()) || cmd.version !== job.materials?.version) throw new Error("Reopen this application before saving a brief.");
      job.hold = { request: cmd.request, keep: cmd.keep, includeIntro: cmd.includeIntro };
      this.#db.put("opportunities", job);
      return;
    }
    const documents = cmd.type === "prepareMaterials" || cmd.type === "editMaterials" ||
      cmd.type === "reviewMaterials" || cmd.type === "downloadMaterials";
    const note = cmd.type === "write" || cmd.type === "review" || cmd.type === "mailDraft" || cmd.type === "applicationFiles";
    const useSource = documents || note;
    if (useSource && (job.stage === "closed" || job.withdrawn)) throw new Error("This opening is closed.");
    if ((useSource || cmd.type === "edit") && job.stage !== "new") {
      throw new Error("This application is already tracked. Move it back to New to prepare another application.");
    }
    // Protect a manual takeover and its reposts even if verification or writing is cancelled.
    // Saving a Gmail draft or the PDFs means the applicant is about to apply themselves.
    if (note) {
      delete job.automaticDraft;
      job.manualOutreach = true;
      this.#db.put("opportunities", job);
    }
    if (documents && cmd.version !== job.materials?.version) throw new Error("These documents changed. Reopen the application.");
    if (cmd.type === "prepareMaterials") {
      // Reserve the opening for manual work before any cancellable check or provider call.
      // An interrupted request must never fall back to a scheduled email.
      job.hold = { request: cmd.request, keep: cmd.keep, includeIntro: cmd.includeIntro, retry: true, question: "The previous request didn’t finish. Check the brief and try again." };
      this.#db.put("opportunities", job);
    }
    if (cmd.type === "recheck" || (useSource && needsVerification(job, now()))) {
      if (!job.source.checkable) throw new Error("This opening has no live verification service.");
      this.#progress("Confirming the opening", "scout");
      job = await verifyOpening(job, this.#sources(settings), settings, now(), signal);
      this.#saveJob(job);
      if (job.verificationFailed) throw new Error("The job board could not confirm this opening. Try again later.");
      if (!job.matches.length) throw new Error("This opening closed or no longer matches your filters.");
      if (cmd.type === "recheck") return;
    }
    if (documents) {
      if (!canPrepare(job, now())) throw new Error("Check the opening before working on documents.");
      if (cmd.type === "downloadMaterials") return this.#downloadMaterials(job, settings, cmd, signal);
      const prepareIntro = cmd.type === "prepareMaterials" && cmd.includeIntro && !job.introduction && approach(job).directAllowed;
      if (cmd.type === "prepareMaterials") {
        const writing = cmd.request.letter || cmd.request.questions.length > 0;
        try {
          job.materials = await prepareMaterials(job, cmd.request, settings, agents, signal, (text, role) => this.#progress(text, role), cmd.keep);
          delete job.hold;
          if (prepareIntro) job.introPending = true;
        } catch (error) {
          if (!(error instanceof NeedsEvidence)) throw error;
          job.hold = { question: error.message, request: cmd.request, keep: cmd.keep, includeIntro: cmd.includeIntro };
          this.#saveJob(job);
          this.#activity(job.company, "A writer needs clarification. Check the application.");
          return;
        }
        this.#saveJob(job);
        if (writing) {
          this.#activity(job.company, "Prepared application materials for review.", false, "writer");
        }
        if (cmd.request.cv) this.#activity(job.company, "Prepared a tailored CV for review.", false, "cv");
      }
      if (!job.materials) throw new Error("Prepare the documents first.");
      if (cmd.type === "editMaterials") {
        job.materials = editMaterials(job.materials, cmd.copy);
        this.#saveJob(job);
        return;
      }
      if (cmd.type === "reviewMaterials" || settings.agents.reviewer.autonomy === "automatic") {
        this.#progress("Reviewer is checking the application against your evidence", "reviewer");
        delete job.materials.review;
        this.#saveJob(job);
        job.materials.review = await reviewMaterials(job, job.materials, settings, agents, signal);
        this.#saveJob(job);
        this.#activity("Documents reviewed", job.company + " · " + job.materials.review.verdict, false, "reviewer");
      }
      // A new note has its own version and review. Never replace a message on a document rewrite.
      if (prepareIntro) {
        await this.#introduction(job, settings, { type: "writeIntro", id: job.id }, signal);
      }
      return;
    }
    switch (cmd.type) {
      case "open": {
        const url = cmd.target === "contact" ? job.contact?.url :
          cmd.target === "source" ? job.source.website : cmd.target === "apply" ? job.applyUrl ?? job.url : job.url;
        return this.#openPage(url, signal);
      }
      case "saved":
        this.#db.update("opportunities", job.id, current => ({ ...current, saved: cmd.saved }));
        return;
      case "notes":
        this.#db.update("opportunities", job.id, current => ({ ...current, notes: cmd.notes.trim() }));
        return;
      case "stage":
        if (cmd.at !== undefined && (cmd.at < job.firstSeen || cmd.at > now())) throw new Error("Choose a date between the first listing and now.");
        if (cmd.stage === "new" && job.source.id === "application-record") throw new Error("This entry has no job listing to review.");
        this.#db.update("opportunities", job.id, current => ({ ...current, stage: cmd.stage, stageAt: cmd.at ?? now() }));
        if (cmd.stage !== "new") {
          for (const item of this.#db.list("outbox")) {
            if (item.kind === "application" && item.owner.id === job.id && !item.pending && ["waiting", "approved"].includes(item.state)) {
              this.#outbox.stop(item.id, "This opening moved on, so check the application in your pipeline.");
            }
          }
        }
        this.#activity(job.company, `Stage updated to ${cmd.stage}.`);
        return;
      case "edit":
        if (!job.draft || cmd.draft.quote !== job.draft.quote || cmd.draft.proof !== job.draft.proof) {
          throw new Error("Source evidence changed. Reopen this draft.");
        }
        delete job.automaticDraft;
        job.draft = cmd.draft;
        delete job.review;
        break;
      case "analyze": {
        this.#progress(`${roles[cmd.role].name} is checking ${job.company}`, cmd.role);
        const insight = await investigate(cmd.role, job, settings, agents, signal);
        job.insights = { ...job.insights, [cmd.role]: insight };
        this.#activity(roles[cmd.role].name, `Checked the source for ${job.company}.`, false, cmd.role);
        break;
      }
      case "write": return this.#write(job, settings, signal, cmd.revise);
      case "review": return this.#review(job, settings, signal);
      case "applicationFiles":
      case "mailDraft": {
        if (!job.draft || !hasCurrentPass(job, settings) || job.review?.fingerprint !== cmd.fingerprint ||
          stale(job, now()) || job.stage === "closed" || !job.matches.length) {
          throw new Error("This opening or draft needs a current review.");
        }
        if (cmd.type === "applicationFiles") {
          const message = await this.#application(job, settings, "", cmd.resumeId, signal);
          return { documents: message.attachments };
        }
        const plan = approach(job);
        if (plan.limit === "personal") throw new Error(plan.instruction);
        if (!plan.directAllowed) throw new Error("This listing restricts direct contact. Use the employer’s application route.");
        const message = await this.#application(job, settings, cmd.to, cmd.resumeId, signal);
        return this.#deliver("draft", fingerprint([job.id, cmd.to.toLowerCase(), message.subject, message.body, cmd.resumeId]),
          `Gmail draft for ${job.company}`, message, signal);
      }
    }
    this.#saveJob(job);
  }

  async #introduction(job: Opportunity, settings: Settings,
    cmd: Extract<Command, { type: "writeIntro" | "editIntro" | "reviewIntro" }>, signal: AbortSignal) {
    const { now, agents } = this.#deps;
    const key = job.stage === "new" ? "introduction" : "followUp";
    if (job.source.id === "application-record" || stale(job, now()) ||
        (key === "introduction" ? !canPrepare(job, now()) : !followUpDue(job, now()))) {
      throw new Error("Check this opening and its current stage before drafting.");
    }
    if (cmd.version !== job[key]?.version) throw new Error("This message changed. Reopen the latest version.");
    if (cmd.type === "writeIntro") {
      // Take this opening out of automated mail before any cancellable step.
      job.introPending = true;
      this.#saveJob(job);
    }
    if (cmd.type !== "editIntro" && needsVerification(job, now())) {
      this.#progress("Confirming the opening", "scout");
      job = await verifyOpening(job, this.#sources(settings), settings, now(), signal);
      this.#saveJob(job);
      if (job.verificationFailed || job.withdrawn || !job.matches.length) throw new Error("Check availability before writing.");
    }
    if (cmd.type === "editIntro") {
      const note = job[key]!;
      job[key] = { version: crypto.randomUUID(), kind: note.kind, draft: { ...note.draft, subject: cmd.subject, body: cmd.body } };
      this.#saveJob(job);
      return;
    }
    if (cmd.type === "writeIntro") {
      this.#progress("Writing a short message", "writer");
      job[key] = await writeIntroduction(job, settings, agents, signal);
      delete job.introPending;
      this.#saveJob(job);
      this.#activity("Message prepared", job.company, false, "writer");
      if (settings.agents.reviewer.autonomy !== "automatic") return;
    }
    this.#progress("Checking the message against your work", "reviewer");
    const note = job[key]!;
    delete note.review;
    this.#saveJob(job);
    note.review = await checkIntroduction(job, note, settings, agents, signal);
    this.#saveJob(job);
    this.#activity("Message reviewed", job.company + " · " + note.review.verdict, false, "reviewer");
  }

  async #write(job: Opportunity, settings: Settings, signal: AbortSignal, revise = false) {
    if (stale(job, this.#deps.now()) || job.stage === "closed" || !job.matches.length) throw new Error("This opening is no longer an active match.");
    this.#progress(`Writer is preparing a note for ${job.company}`, "writer");
    const evidence = settings.profile.evidence;
    const proof = revise ? job.draft?.proof : evidence.length && selectExample(evidence, [job.title, job.description, ...job.skills].join(" "));
    if (proof && !evidence.includes(proof)) throw new Error("Confirm the draft’s example before revising.");
    const limited = { ...settings, profile: { ...settings.profile, evidence: proof ? [proof] : [] } };
    job.draft = await writeDraft(job, limited, this.#deps.agents, signal, revise);
    if (job.hold && !job.hold.question && !job.hold.request.brief && !job.hold.request.fact &&
      !job.hold.request.questions.length && !job.materials) delete job.hold;
    delete job.review;
    this.#saveJob(job);
    this.#activity(revise ? "Draft revised" : "Draft prepared", job.company, false, "writer");
    if (settings.agents.reviewer.autonomy === "automatic") await this.#review(job, settings, signal);
  }

  async #review(job: Opportunity, settings: Settings, signal: AbortSignal) {
    if (!job.matches.length || job.stage === "closed" || stale(job, this.#deps.now())) {
      throw new Error("This opening is no longer an active match.");
    }
    this.#progress(`Reviewer is checking the draft for ${job.company}`, "reviewer");
    delete job.review;
    this.#saveJob(job);
    job.review = await checkDraft(job, settings, this.#deps.agents, signal);
    this.#saveJob(job);
    this.#activity("Draft reviewed", `${job.company} · ${job.review.reviewer} · ${job.review.verdict}`, false, "reviewer");
  }

  async #scan(settings: Settings, signal: AbortSignal) {
    checkSearch(settings);
    const { now } = this.#deps;
    await this.#replies(signal);
    signal.throwIfAborted();
    const sources = this.#sources(settings);
    const scan = startScan(now());
    this.#db.put("scans", scan);
    this.#progress("Checking job boards", "scout");
    let results: Awaited<ReturnType<typeof discover>>;
    try {
      results = await discover(sources, scan, settings, this.#db.list("opportunities"), signal);
      if (this.#session.connected && settings.communities.length) {
        this.#progress("Checking communities", "scout");
        await this.#session.read(settings, now(), signal);
      }
      signal.throwIfAborted();
      scan.finished = now();
      this.#db.atomic(() => {
        for (const job of [...results.jobs, ...results.retired]) {
          if (!this.#saveJob(job)) this.#db.put("opportunities", job);
        }
        this.#db.put("scans", scan);
        if (results.strong.length) this.#db.put("notices", newMatches(results.strong, now()));
        this.#activity(`Checked ${scan.total} listings`, `${scan.added} new · ${scan.strong} strong matches`, scan.state !== "completed", "scout");
      });
    } catch (error) {
      scan.state = signal.aborted ? "cancelled" : "failed";
      scan.finished = now();
      this.#db.put("scans", scan);
      throw error;
    }
    if (scan.state === "failed") throw new Error("No job board responded. Your existing openings are unchanged.");
    const { strong, jobs } = results;
    if (strong.length) {
      const { title, body } = newMatches(strong, now());
      this.#notify(title, body);
    }
    if (strong.length && settings.email && this.#binding() && this.#binding() === this.#db.consent()) {
      try { await this.#digest(strong.slice(0, 5), signal); }
      catch (error) {
        if (signal.aborted) throw error;
        this.#activity("Digest unconfirmed", "Check Gmail before retrying.", true);
      }
    }
    if (settings.dailyDrafts && settings.profile.evidence.length) {
      await this.#publish(settings, signal);
      await this.#prepareDrafts(jobs, sources, settings, signal);
    }
  }

  #timeOfNextClientRun(settings: Settings | undefined) {
    const { leads, site, agents, now } = this.#deps;
    if (!settings || !leads || !site || !unattended(settings, agents)) return null;
    const [last] = this.#db.list("client_runs", 1);
    // Companies that waited for the postal address don't also wait for the interval.
    return timeOfNextRun(settings, last?.waitingForAddress && settings.clients.address ? undefined : last?.at, now());
  }

  #blocked = (to: string) => this.#outbox.blocked({ to, kind: "pitch", sent: [] });

  #clientWork(settings: Settings) {
    const { agents, now } = this.#deps;
    return {
      store: this.#db, settings, agents, now,
      fingerprint: (item: Outgoing) => outgoingFingerprint(item, this.#sender()), blocked: this.#blocked,
      progress: (text: string, role: Role) => this.#progress(text, role),
      activity: (title: string, detail: string, error: boolean, role?: Role) => this.#activity(title, detail, error, role),
    };
  }

  #findClients(settings: Settings, signal: AbortSignal) {
    const { leads, site } = this.#deps;
    if (!leads || !site) throw new Error("Client finding is unavailable.");
    return findClients({
      ...this.#clientWork(settings), sources: leads(), site, notify: (title, body) => this.#notify(title, body),
      withdraw: (id, reason) => this.#outbox.invalidate(({ kind, owner }) => kind === "pitch" && owner.id === id, reason),
    }, signal);
  }

  async #replies(signal: AbortSignal) {
    const { mail, now } = this.#deps;
    const binding = this.#db.outreach().email?.binding;
    if (!mail || !binding || binding !== this.#binding()) return;
    const jobs = this.#db.list("opportunities").filter(job => job.stage === "applied" &&
      job.sentThread?.binding === binding && job.stageAt >= now() - 30 * 86_400_000);
    const targets = jobs.flatMap(j => j.sentThread?.to ? [{ to: j.sentThread.to, since: j.stageAt }] : []);
    let failures = new Set<string>();
    if (targets.length) {
      try { failures = await mail.deliveryFailures(targets, signal); }
      catch {
        signal.throwIfAborted();
        this.#activity("Delivery check unavailable", "Check Gmail for separate delivery failure notices.", true);
      }
    }
    const monitored = new Set(this.#db.list("outbox").filter(item => item.sent.length).map(item => item.thread));
    for (const job of jobs) {
      const thread = job.sentThread;
      if (!thread) continue;
      try {
        const bounced = thread.to && failures.has(thread.to);
        if (!bounced && monitored.has(thread.id)) continue;
        const { status: found, optouts = [] } = await mail.readThread(thread.id, signal);
        // An opt-out in the conversation wins over a failure notice outside it.
        const status = bounced && found !== "optout" ? "bounced" : found;
        if (status === "optout" || status === "bounced") {
          for (const address of [thread.to, ...optouts]) if (address) suppress(this.#db, address, status, now());
        }
        this.#applicationResponse(job, status);
      } catch {
        signal.throwIfAborted();
        if (thread.checkWarned) continue;
        this.#db.update("opportunities", job.id, current => current.sentThread?.id === thread.id
          ? { ...current, sentThread: { ...current.sentThread, checkWarned: true } } : current);
        this.#activity("Reply check unavailable", job.company + " · Check Gmail read permissions and the connected account.", true);
      }
    }
  }

  #unclear(company: string) {
    this.#activity("Check a conversation", `Something arrived in the conversation with ${company} that doesn't look like a person's answer. ` +
      "Kite stopped the follow-ups. Check it in Gmail, including Spam.");
  }

  #applicationResponse(job: Opportunity, status: ThreadStatus) {
    const thread = job.sentThread;
    if (!thread || status === "none") return;
    if (status === "acknowledged" || status === "unclear") {
      if (!thread[status]) {
        this.#db.update("opportunities", job.id, current => current.sentThread?.id === thread.id
          ? { ...current, sentThread: { ...current.sentThread, [status]: true } } : current);
        if (status === "unclear") this.#unclear(job.company);
        else this.#activity("Automatic acknowledgment", job.company + " · Watching for a reply.");
      }
      return;
    }
    const result = status === "optout" ? "reply" : status;
    this.#db.update("opportunities", job.id, current => current.stage === "applied" && current.sentThread?.id === thread.id
      ? { ...current, stage: result, stageAt: this.#deps.now() } : current);
    const label = { bounced: "Delivery failed", declined: "Likely decline", reply: "Inbound message", screening: "Screening request" };
    this.#activity(label[result], job.company + " · Check the message in Gmail.", result === "bounced");
  }

  async #publish(settings: Settings, signal: AbortSignal) {
    const { publisher, demo, now, agents } = this.#deps;
    const consent = this.#db.outreach().social;
    if (!publisher || demo || !consent || consent.member !== publisher.member ||
        this.#db.lastAttempt("outreach-social-") > now() - 72 * 3_600_000) return;
    const proof = settings.profile.evidence.find(fact => consent.proofs.includes(fingerprint(fact)) &&
      this.#db.canReserveDraft("social-" + fingerprint(fact), now(), settings.dailyDrafts));
    if (!proof) return;
    // An example gets one attempt. Never spend it while a specialist is paused.
    if (!automatic(settings, "evidence")) {
      this.#activity("LinkedIn posts paused", "Writer and Reviewer both need automatic mode and confirmed examples.");
      return;
    }
    const key = "social-" + fingerprint(proof);
    if (!this.#db.reserveDraft(key, now(), settings.dailyDrafts)) return;
    let text;
    try { text = await socialPost(proof, settings, agents, signal); }
    catch { signal.throwIfAborted(); }
    signal.throwIfAborted();
    if (!text) {
      this.#activity("LinkedIn post held", "Writing or review did not pass. No post published.", true);
      return;
    }
    if (!this.#db.claimOutreach(key, "Public LinkedIn post", now(), dailySends)) return;
    try {
      const id = await publisher.publish(text, signal);
      this.#db.recordDelivery("outreach-" + key, "confirmed", id);
      this.#activity("Published on LinkedIn", text);
    } catch {
      this.#db.recordDelivery("outreach-" + key, "unknown");
      this.#activity("Publication unconfirmed", "Check your LinkedIn feed. Kite will not retry.", true);
    }
  }

  async #prepareDrafts(jobs: Opportunity[], sources: JobSource[], settings: Settings, signal: AbortSignal) {
    const { now } = this.#deps;
    const { dailyDrafts } = settings;
    // A withdrawn approval after a dependency change permits one fresh, budgeted draft.
    const replacements = new Map<string, string>();
    if (this.#db.outreach().email) {
      for (const item of this.#db.list("outbox").reverse()) {
        if (item.kind !== "application") continue;
        if (item.invalidated && !item.sent.length && !item.pending) replacements.set(item.owner.id, item.id);
        else replacements.delete(item.owner.id);
      }
    }
    // An alert happens once. An undrafted match can qualify again if it appears in a later scan.
    const pending = jobs.filter(job => job.stage === "new" && job.announcedAt !== undefined &&
      job.matches[0]?.bucket === "strong" && (!job.draft || replacements.has(job.id)) && !hasManualWork(job));
    if (!pending.length) return;
    if (!automatic(settings, "listing", "evidence")) {
      this.#activity("Automatic drafts paused", "Writer and Reviewer both need automatic mode, listings and confirmed examples.");
      return;
    }
    const permission = this.#db.outreach().email;
    if (permission) pending.sort((a, b) => Number(!!b.invitation) - Number(!!a.invitation));
    for (let job of pending) {
      signal.throwIfAborted();
      const draftKey = replacements.get(job.id) ?? job.id;
      if (needsVerification(job, now())) {
        if (!this.#db.canReserveDraft(draftKey, now(), dailyDrafts)) continue;
        this.#progress(`Confirming the opening at ${job.company}`, "scout");
        job = await verifyOpening(job, sources, settings, now(), signal);
        this.#saveJob(job);
        if (job.matches[0]?.bucket !== "strong") continue;
      }
      const reason = this.#holdReason(job);
      if (reason) {
        this.#activity("Held for review", job.company + " · " + reason);
        continue;
      }
      const plan = approach(job);
      if (stale(job, now()) || plan.limit || !plan.directAllowed || !this.#db.reserveDraft(draftKey, now(), dailyDrafts)) continue;
      try {
        job.automaticDraft = true;
        await this.#write(job, settings, signal);
        if (permission && (job.firstSeen >= permission.since || replacements.has(job.id)) && permission.binding === this.#binding() &&
            this.#db.outreach().email?.since === permission.since) {
          this.#queueApplication(job, settings, permission.resumeId);
        }
      } catch {
        signal.throwIfAborted();
        this.#activity("Draft unavailable for " + job.company, "Check writing and review in the application.", true);
      }
    }
  }

  async #letter(job: Opportunity, { name, headline }: Profile, body: string, signal: AbortSignal) {
    const { renderLetter, now } = this.#deps;
    const letter = pdfBytes.safeParse(await renderLetter?.({
      name, headline, company: job.company, role: job.title, body,
      date: new Date(now()).toLocaleDateString("en-GB", { dateStyle: "long" }),
    }, signal));
    signal.throwIfAborted();
    if (!letter.success) throw new Error("Cover letter PDF could not be prepared.");
    return { name: fileName(name, "Cover-Letter"), bytes: letter.data };
  }

  async #downloadMaterials(job: Opportunity, settings: Settings, cmd: Extract<Command, { type: "downloadMaterials" }>,
    signal: AbortSignal): Promise<ActionResult> {
    const { name, cv } = settings.profile;
    const m = requireReviewedMaterials(job, settings, cmd.fingerprint);
    this.#progress("Preparing PDFs on this device");
    let resume;
    if (cmd.part !== "letter") {
      const pdf = pdfBytes.safeParse(m.cv && await this.#deps.renderCv?.({
        ...m.cv, name, contact: cv?.contact ?? "", summary: m.copy.summary,
      }, signal));
      signal.throwIfAborted();
      if (!pdf.success) throw new Error("Could not prepare the requested CV.");
      resume = { name: fileName(name, "CV"), bytes: pdf.data };
      if (cmd.part === "cv") return { documents: [resume] };
    }
    if (!m.copy.letter) throw new Error("Choose an available document.");
    const letter = await this.#letter(job, settings.profile, m.copy.letter, signal);
    return { documents: resume ? [resume, letter] : [letter] };
  }

  async #application(job: Opportunity, settings: Settings, to: string, resumeId: string | undefined, signal: AbortSignal): Promise<Mail> {
    if (!job.draft || !hasCurrentPass(job, settings)) throw new Error("Review the application again.");
    const { draft } = job;
    const { name } = settings.profile;
    const { mail } = this.#deps;
    const message = { to, subject: draft.subject, body: draft.body + "\n\n" + name };
    if (!resumeId && mail?.mode === "emulator" && !this.#db.applicationResume()) return message;
    return { ...message, attachments: await this.#attachments(job, settings, message.body, resumeId, signal) };
  }

  async #applicationFiles(item: Outgoing, signal: AbortSignal) {
    const settings = this.#db.settings();
    let job = this.#get(item.owner.id);
    if (!settings || (!job.verificationFailed && !this.#validApplication(item))) return;
    const now = this.#deps.now();
    if (needsVerification(job, now)) {
      // A late approval must not send to a withdrawn or changed listing. This read
      // never writes over a manual takeover or a scan that completes while we wait.
      job = await verifyOpening(job, this.#sources(settings), settings, now, signal);
      if (job.verificationFailed) throw new MailNotSent("The job board is unavailable, so Kite will check again in an hour.", 3_600_000);
      if (job.withdrawn || item.listing !== fingerprint(listing(job)) || job.url !== item.source ||
          job.invitation?.toLowerCase() !== item.to || job.matches[0]?.bucket !== "strong") return;
      this.#db.update("opportunities", job.id, current => current.verificationFailed && fingerprint(listing(current)) === item.listing
        ? { ...current, verificationFailed: false, verifiedAt: job.verifiedAt, matches: job.matches } : current);
    }
    return this.#attachments(job, settings, item.messages[0]!.body, item.resumeId, signal);
  }

  async #attachments(job: Opportunity, settings: Settings, body: string, resumeId: string | undefined,
    signal: AbortSignal): Promise<NonNullable<Mail["attachments"]>> {
    const { name } = settings.profile;
    const resume = pdfBytes.safeParse(resumeId && this.#db.resumeBytes(resumeId));
    if (!resume.success) throw new Error("Check the application résumé under Accounts and limits.");
    const signature = "\n\n" + name;
    const text = body.endsWith(signature) ? body.slice(0, -signature.length) : body;
    const letter = await this.#letter(job, settings.profile, text, signal);
    return [{ name: fileName(name, "Resume"), bytes: resume.data }, letter];
  }

  #holdReason(job: Opportunity, holds = this.#db.list("opportunities").filter(j => j.stage !== "new" || hasManualWork(j))) {
    const match = existingOpening(job, holds.filter(previous => previous.id !== job.id));
    if (!match) return;
    if (match.stage === "closed") return "You dismissed a matching role.";
    if (match.stage !== "new") return "A matching application is already in your pipeline.";
    return "A matching opening is being prepared manually.";
  }

  #validApplication(item: Outgoing, holds?: Opportunity[]) {
    const job = this.#db.get("opportunities", item.owner.id);
    const grant = this.#db.outreach().email;
    const { mail, demo, now } = this.#deps;
    if (!job || !grant || grant.binding !== this.#binding() || grant.since > item.createdAt ||
        item.resumeId !== grant.resumeId || item.resumeId !== this.#db.applicationResume()?.id ||
        job.invitation?.toLowerCase() !== item.to || job.url !== item.source || job.company !== item.label ||
        demo || mail?.mode !== "live" || !job.source.checkable ||
        !(["hn-freelance", "hn-hiring"].includes(job.source.id) || job.source.website === "https://himalayas.app") ||
        job.stage !== "new" || hasManualWork(job) || !job.automaticDraft || item.listing !== fingerprint(listing(job)) ||
        job.verificationFailed || stale(job, now()) || job.matches[0]?.bucket !== "strong") return false;
    const plan = approach(job);
    return !plan.limit && plan.directAllowed && !!job.verifiedAt &&
      Date.parse(job.publishedAt ?? job.updatedAt ?? "") >= now() - 7 * 86_400_000 && !this.#holdReason(job, holds);
  }

  #queueApplication(job: Opportunity, settings: Settings, resumeId: string) {
    const { now } = this.#deps;
    const to = job.invitation?.toLowerCase();
    if (!to || !job.draft || !job.review || !hasCurrentPass(job, settings) || needsVerification(job, now())) return;
    const item: Outgoing = {
      id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "application", owner: { type: "opening", id: job.id },
      label: job.company, source: job.url, to, createdAt: now(), state: "waiting", sent: [], attachments: true,
      messages: [{ subject: job.draft.subject, body: job.draft.body + "\n\n" + settings.profile.name, after: 0 }],
      proof: job.draft.proof, resumeId, title: job.title, listing: fingerprint(listing(job)),
    };
    if (this.#validApplication(item)) {
      this.#db.put("outbox", { ...item, review: { ...job.review, fingerprint: outgoingFingerprint(item, this.#binding()) } });
    }
  }

  async #digest(jobs: Opportunity[], signal: AbortSignal) {
    const current = jobs.filter(j => j.stage === "new" && j.matches[0]?.bucket === "strong" && !stale(j, this.#deps.now()));
    if (!current.length) throw new Error("This digest has no active matches.");
    const { mail, recipient } = this.#deps;
    const to = mail?.mode === "live" ? recipient : "reader@example.test";
    if (!to) throw new Error("Set your digest address before enabling email.");
    return this.#deliver("digest", fingerprint(jobs.map(j => j.id).sort()), "Job digest", composeDigest(to, current), signal);
  }

  async #deliver(kind: "draft" | "digest", key: string, label: string, message: Parameters<MailAdapter["sendDigest"]>[0], signal: AbortSignal) {
    const { mail, now } = this.#deps;
    if (!mail) throw new Error("Check your Composio configuration.");
    signal.throwIfAborted();
    const claim = `${mail.mode}-${kind}-${key}`;
    if (!this.#db.claim(claim, label, now())) throw new Error("Already attempted. Check the delivery history under Accounts and limits.");
    this.#progress(mail.mode === "live" ? "Contacting Gmail" : "Simulating Composio");
    try {
      const result = kind === "draft" ? await mail.createDraft(message, signal) : await mail.sendDigest(message, signal);
      const status = mail.mode === "emulator" ? "simulated" : "confirmed";
      this.#db.recordDelivery(claim, status, result.id);
      this.#activity(label, status);
    } catch (error) {
      if (error instanceof MailNotSent) {
        this.#db.recordDelivery(claim, "failed");
        throw error;
      }
      this.#db.recordDelivery(claim, "unknown");
      throw new DeliveryUnknown("Delivery unconfirmed. Check Gmail before taking further action.");
    }
  }
}
