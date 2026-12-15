import type { Store } from "../storage/store.ts";
import { commands, type Command } from "./commands.ts";
import { discover, startScan, verifyOpening } from "./discovery.ts";
import { stale } from "./freshness.ts";
import { rank, matcher, safeLink } from "./match.ts";
import { initialSettings, roles, type Opportunity, type Settings, type Snapshot } from "./model.ts";
import type { AgentProvider, JobSource, MailAdapter } from "./ports.ts";
import { ask, checkDraft, hasCurrentPass, investigate, writeDraft } from "./specialists.ts";
import { composeDigest, newMatches } from "./notifications.ts";
import { fingerprint } from "./review.ts";

export type Dependencies = {
  store: Store;
  demo: boolean;
  sources: (country: string, publicQueries: string[]) => JobSource[];
  agents: AgentProvider[];
  mail?: MailAdapter;
  recipient?: string;
  managedMail?: boolean;
  mailboxId?: string;
  notify: (title: string, body: string) => void;
  open: (url: string) => Promise<void>;
  changed: () => void;
  now: () => number;
};

function timeOfNextScan(settings: Settings | undefined, last: number | undefined, now: number) {
  if (!settings || settings.agents.scout.autonomy !== "automatic" || !settings.searches.some(s => s.enabled)) return null;
  return last === undefined ? now : last + settings.intervalHours * 3_600_000;
}

class DeliveryUnknown extends Error {}

function needsVerification(job: Opportunity, now: number) {
  return job.source.checkable && (job.verifiedAt === undefined || now - job.verifiedAt >= 900_000);
}

export class Kite {
  #deps: Dependencies;
  #db: Store;
  #controller?: AbortController;
  #busy = "";
  #providers: Snapshot["providers"];

  constructor(deps: Dependencies) {
    this.#deps = deps;
    this.#db = deps.store;
    this.#providers = deps.agents.map(({ id, name }) => ({ id, name, ready: false, message: "Connection not checked" }));
    const settings = this.#db.settings();
    if (deps.demo && !settings) this.#db.configure(initialSettings(this.#providers[0]!.id, true));
    if (settings?.email && (!this.#binding() || this.#db.consent() !== this.#binding())) {
      this.#db.configure({ ...settings, email: false });
      this.#db.setConsent();
      this.#activity("Email alerts paused", "The connected account or recipient changed. Check Connections.");
    }
  }

  #binding() {
    const { mail, mailboxId, recipient } = this.#deps;
    return mail?.mode === "live" && recipient ? fingerprint([mailboxId ?? "", recipient]) : undefined;
  }

  #activity(title: string, detail: string, error = false) {
    this.#db.put("activity", { title, detail, error, at: this.#deps.now() });
  }

  #progress(text: string) {
    this.#busy = text;
    this.#deps.changed();
  }

  #get(id: string) {
    const job = this.#db.get("opportunities", id);
    if (!job) throw new Error("That opportunity is no longer available.");
    return job;
  }

  #sources(settings: Settings) {
    const queries = settings.searches.filter(s => s.enabled && s.publicQuery).map(s => s.publicQuery);
    return this.#deps.sources(settings.profile.country, [...new Set(queries)]);
  }

  snapshot(): Snapshot {
    const { now, demo, mail, recipient } = this.#deps;
    const settings = this.#db.settings();
    const scans = this.#db.list("scans", 20);
    const jobs = this.#db.list("opportunities").sort(rank);
    return {
      demo, configured: Boolean(settings), settings: settings ?? initialSettings(this.#providers[0]!.id, false),
      jobs, scans, inbox: this.#db.list("notices", 80), activity: this.#db.list("activity", 100),
      chat: this.#db.list("chat", 40), providers: this.#providers,
      busy: this.#busy, nextScan: timeOfNextScan(settings, scans[0]?.at, now()),
      deliveries: this.#db.deliveries(),
      mail: {
        mode: mail?.mode ?? "unavailable", recipient, managed: Boolean(this.#deps.managedMail),
        message: !mail ? "Incomplete Composio configuration. Mail actions are paused."
          : mail.mode === "live" ? "Gmail through Composio" : "Offline simulator. No email leaves this device.",
      },
    };
  }

  get busy() { return Boolean(this.#controller); }

  changeMail(mail: MailAdapter, recipient?: string, mailboxId?: string) {
    const settings = this.#db.settings();
    if (settings?.email) this.#db.configure({ ...settings, email: false });
    this.#db.setConsent();
    this.#deps.mailboxId = mailboxId;
    this.#deps.mail = mail;
    this.#deps.recipient = recipient;
    this.#deps.changed();
  }

  async checkProviders() {
    this.#providers = await Promise.all(this.#deps.agents.map(async provider =>
      ({ id: provider.id, name: provider.name, ...await provider.status() })));
    this.#deps.changed();
  }

  async tick() {
    if (this.#controller) return;
    const settings = this.#db.settings();
    const due = timeOfNextScan(settings, this.#db.list("scans", 1)[0]?.at, this.#deps.now());
    if (due !== null && due <= this.#deps.now()) await this.act({ type: "scan" });
  }

  cancel() { this.#controller?.abort(); }

  async act(input: unknown): Promise<{ error?: string }> {
    const parsed = commands.safeParse(input);
    if (!parsed.success) return { error: "Check your entries. A required field is missing or invalid." };
    const cmd = parsed.data;
    if (cmd.type === "cancel") { this.cancel(); return {}; }
    if (this.#controller) return { error: "Finish or stop the current task first." };
    const controller = new AbortController();
    this.#controller = controller;
    try {
      await this.#dispatch(cmd, controller.signal);
      return {};
    } catch (error) {
      const message = error instanceof DeliveryUnknown ? error.message
        : controller.signal.aborted ? "Task stopped." : error instanceof Error ? error.message : "Task failed.";
      this.#activity(controller.signal.aborted ? "Stopped" : "Needs attention", message, true);
      return { error: message };
    } finally {
      this.#controller = undefined;
      this.#progress("");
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
      this.#db.configure(settings);
      this.#db.setConsent(settings.email ? this.#binding() : undefined);
      for (const job of this.#db.list("opportunities")) {
        const result = match(job);
        job.matches = typeof result === "string" ? [] : result;
        if (reviewChanged || !job.matches.length) delete job.review;
        if (changed) delete job.insights;
        this.#db.put("opportunities", job);
      }
      this.#activity(previous ? "Preferences updated" : "Profile ready", "Your search criteria are saved on this device.");
    });
  }

  async #dispatch(cmd: Command, signal: AbortSignal) {
    const { agents, demo, open, now } = this.#deps;
    if (cmd.type === "configure") return this.#configure(cmd.settings);
    if (cmd.type === "providers") {
      this.#progress("Checking subscriptions");
      return this.checkProviders();
    }
    if (cmd.type === "cancel") return;
    const settings = this.#db.settings();
    if (!settings) throw new Error("Confirm your profile before starting a search.");
    if (cmd.type === "scan") return this.#scan(settings, signal);
    if (cmd.type === "read" || cmd.type === "digest") {
      const notice = this.#db.get("notices", cmd.id);
      if (!notice) throw new Error("Notification unavailable.");
      if (cmd.type === "read") return this.#db.put("notices", { ...notice, read: true });
      return this.#digest(notice.opportunityIds.map(id => this.#get(id)), signal);
    }
    if (cmd.type === "chat") {
      this.#progress("Recruiter is reading your shortlist");
      const context = cmd.id ? [this.#get(cmd.id)] :
        this.#db.list("opportunities").filter(j => j.stage !== "closed" && j.matches.length && !stale(j, now())).sort(rank);
      const recruiter = settings.agents.recruiter;
      const scope = fingerprint([recruiter, cmd.id, recruiter.access.includes("profile") ? settings.profile : null]);
      const history = this.#db.list("chat", 10).filter(c => c.context === scope);
      const answer = await ask(cmd.question, context, history, settings, agents, signal);
      this.#db.put("chat", { context: scope, question: cmd.question, answer, at: now() });
      return;
    }
    let job = this.#get(cmd.id);
    const useSource = cmd.type === "write" || cmd.type === "mailDraft" || cmd.type === "review";
    if (useSource && (job.stage === "closed" || job.withdrawn)) throw new Error("This opening is closed.");
    if (cmd.type === "recheck" || (useSource && needsVerification(job, now()))) {
      this.#progress("Confirming the opening");
      job = await verifyOpening(job, this.#sources(settings), settings, now(), signal);
      this.#db.put("opportunities", job);
      if (job.verificationFailed) throw new Error("The job board could not confirm this opening. Try again later.");
      if (!job.matches.length) throw new Error("This opening closed or no longer matches your filters.");
      if (cmd.type === "recheck") return;
    }
    switch (cmd.type) {
      case "open": {
        const url = cmd.target === "source" ? job.source.website : cmd.target === "apply" ? job.applyUrl ?? job.url : job.url;
        if (demo || !safeLink(url)) throw new Error("This link is unavailable.");
        return open(url);
      }
      case "saved": job.saved = cmd.saved; break;
      case "notes": job.notes = cmd.notes.trim(); break;
      case "stage":
        job.stage = cmd.stage;
        job.stageAt = now();
        this.#activity(job.company, `Stage updated to ${cmd.stage}.`);
        break;
      case "edit":
        if (!job.draft || cmd.draft.quote !== job.draft.quote || cmd.draft.proof !== job.draft.proof) {
          throw new Error("Source evidence changed. Reopen this draft.");
        }
        job.draft = cmd.draft;
        delete job.review;
        break;
      case "analyze": {
        this.#progress(`${roles[cmd.role].name} is checking ${job.company}`);
        const insight = await investigate(cmd.role, job, settings, agents, signal);
        job.insights = { ...job.insights, [cmd.role]: insight };
        this.#activity(roles[cmd.role].name, `Checked the source for ${job.company}.`);
        break;
      }
      case "write": return this.#write(job, settings, signal, cmd.revise);
      case "review": return this.#review(job, settings, signal);
      case "mailDraft": {
        if (!job.draft || !hasCurrentPass(job, settings) || job.review?.fingerprint !== cmd.fingerprint ||
          stale(job, now()) || job.stage === "closed" || !job.matches.length) {
          throw new Error("This opening or draft needs a current review.");
        }
        const { body, subject } = job.draft;
        return this.#deliver("draft", fingerprint([job.id, cmd.to.toLowerCase(), subject, body]),
          `Gmail draft for ${job.company}`, { body, subject, to: cmd.to }, signal);
      }
    }
    this.#db.put("opportunities", job);
  }

  async #write(job: Opportunity, settings: Settings, signal: AbortSignal, revise = false) {
    if (stale(job, this.#deps.now()) || job.stage === "closed" || !job.matches.length) throw new Error("This opening is no longer an active match.");
    this.#progress(`Writer is preparing a note for ${job.company}`);
    job.draft = await writeDraft(job, settings, this.#deps.agents, signal, revise);
    delete job.review;
    this.#db.put("opportunities", job);
    this.#activity(revise ? "Draft revised" : "Draft prepared", job.company);
    if (settings.agents.reviewer.autonomy === "automatic") await this.#review(job, settings, signal);
  }

  async #review(job: Opportunity, settings: Settings, signal: AbortSignal) {
    if (!job.matches.length || job.stage === "closed" || stale(job, this.#deps.now())) {
      throw new Error("This opening is no longer an active match.");
    }
    this.#progress(`Reviewer is checking the draft for ${job.company}`);
    delete job.review;
    this.#db.put("opportunities", job);
    job.review = await checkDraft(job, settings, this.#deps.agents, signal);
    this.#db.put("opportunities", job);
    this.#activity("Draft reviewed", `${job.company} · ${job.review.reviewer} · ${job.review.verdict}`);
  }

  async #scan(settings: Settings, signal: AbortSignal) {
    const { agents: { scout } } = settings;
    if (scout.autonomy === "off" || !scout.access.includes("listing")) throw new Error("Enable Scout and listing access to search.");
    if (!settings.searches.some(s => s.enabled)) throw new Error("Enable a search first.");
    const { now, notify } = this.#deps;
    const sources = this.#sources(settings);
    const scan = startScan(now());
    this.#db.put("scans", scan);
    this.#progress("Checking job boards");
    let results: Awaited<ReturnType<typeof discover>>;
    try {
      results = await discover(sources, scan, settings, this.#db.list("opportunities"), signal);
      scan.finished = now();
      this.#db.atomic(() => {
        for (const job of [...results.jobs, ...results.retired]) this.#db.put("opportunities", job);
        this.#db.put("scans", scan);
        if (results.strong.length) this.#db.put("notices", newMatches(results.strong, now()));
        this.#activity(`Checked ${scan.total} listings`, `${scan.added} new · ${scan.strong} strong matches`, scan.state !== "completed");
      });
    } catch (error) {
      scan.state = signal.aborted ? "cancelled" : "failed";
      scan.finished = now();
      this.#db.put("scans", scan);
      throw error;
    }
    if (scan.state === "failed") throw new Error("No job board responded. Your existing openings are unchanged.");
    const { strong, jobs } = results;
    if (strong.length && settings.notify) {
      const { title, body } = newMatches(strong, now());
      try { notify(title, body); } catch { this.#activity("Desktop notification unavailable", "See your Inbox.", true); }
    }
    if (strong.length && settings.email && this.#binding() && this.#binding() === this.#db.consent()) {
      try { await this.#digest(strong.slice(0, 5), signal); }
      catch (error) {
        if (signal.aborted) throw error;
        this.#activity("Digest unconfirmed", "Check Gmail before retrying.", true);
      }
    }
    if (settings.dailyDrafts && settings.profile.evidence.length) await this.#prepareDrafts(jobs, sources, settings, signal);
  }

  async #prepareDrafts(jobs: Opportunity[], sources: JobSource[], settings: Settings, signal: AbortSignal) {
    const { now } = this.#deps;
    const { agents: { writer, reviewer }, dailyDrafts } = settings;
    // An alert happens once. An undrafted match can qualify again if it appears in a later scan.
    const pending = jobs.filter(job => job.stage === "new" && job.announcedAt !== undefined &&
      job.matches[0]?.bucket === "strong" && !job.draft);
    if (!pending.length) return;
    if (![writer, reviewer].every(a => a.autonomy === "automatic" &&
      a.access.includes("listing") && a.access.includes("evidence"))) {
      this.#activity("Automatic drafts paused", "Writer and Reviewer both need automatic mode, listings and confirmed examples.");
      return;
    }
    for (let job of pending) {
      signal.throwIfAborted();
      if (needsVerification(job, now())) {
        if (!this.#db.canReserveDraft(job.id, now(), dailyDrafts)) continue;
        this.#progress(`Confirming the opening at ${job.company}`);
        job = await verifyOpening(job, sources, settings, now(), signal);
        this.#db.put("opportunities", job);
        if (job.matches[0]?.bucket !== "strong") continue;
      }
      if (stale(job, now()) || !this.#db.reserveDraft(job.id, now(), dailyDrafts)) continue;
      await this.#write(job, settings, signal);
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
    if (!this.#db.claim(claim, label, now())) throw new Error("Already attempted. Check the delivery history in Connections.");
    this.#progress(mail.mode === "live" ? "Contacting Gmail" : "Simulating Composio");
    try {
      const result = kind === "draft" ? await mail.createDraft(message, signal) : await mail.sendDigest(message, signal);
      const status = mail.mode === "emulator" ? "simulated" : "confirmed";
      this.#db.recordDelivery(claim, status, result.id);
      this.#activity(label, status);
    } catch {
      this.#db.recordDelivery(claim, "unknown");
      throw new DeliveryUnknown("Delivery unconfirmed. Check Gmail before taking further action.");
    }
  }
}
