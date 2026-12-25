import type { Store } from "../../storage/store.ts";
import { safeLink } from "../match.ts";
import type { ClientRun, Role, Settings } from "../model.ts";
import { companyKey } from "../opening-key.ts";
import type { OutboxEvent, Outgoing } from "../outbox.ts";
import type { AgentProvider, Lead, LeadSource, SitePage, SiteReader } from "../ports.ts";
import type { Review } from "../review.ts";
import { automatic, literal } from "../specialists.ts";
import type { Prospect } from "./model.ts";
import { chooseContact, companyDomain, countryHold, day, isParked, ownsWebsite, pagesToRead, rankSignal, refusesSales, signalDays, unknownCountry } from "./qualify.ts";
import { answerContext, checkAccess, checkSpecialists, pitchContext, research, writeAnswer, writePitch } from "./tasks.ts";

// The outbox knows who already got a first email, refused or could not be reached.
type Blocked = (to: string) => boolean;

interface Work {
  store: Store;
  settings: Settings;
  agents: AgentProvider[];
  now: () => number;
  fingerprint: (item: Outgoing) => string;
  blocked: Blocked;
  progress: (text: string, role: Role) => void;
  activity: (title: string, detail: string, error: boolean, role?: Role) => void;
}

interface Search extends Work {
  sources: LeadSource[];
  site: SiteReader;
  notify: (title: string, body: string) => void;
}

const parallel = 3;
const passLimit = 12; // Companies looked at in one pass, so that a run of unusable websites still ends
const unsentLimit = 5; // As many emails as Kite sends in a day
const hour = 3_600_000;

// The user or the outbox moved this company on while a step was running.
class Superseded extends Error {}

// Writes only the fields this step owns, and only if the company is still where the step left it.
function advance(store: Store, id: string, from: Prospect["stage"], change: Partial<Prospect>) {
  let current = false;
  const next = store.update("prospects", id, prospect => {
    current = prospect.stage === from;
    return current ? { ...prospect, ...change } : prospect;
  });
  if (!next || !current) throw new Superseded();
  return next;
}

function excluded(store: Store, { profile }: Settings) {
  const names = new Set(profile.excludedCompanies.map(companyKey));
  const domains = new Set<string>();
  for (const job of store.list("opportunities")) {
    const applying = job.stage === "new" ? job.draft || job.materials || job.hold || job.introduction || job.manualOutreach
      : job.stage !== "closed";
    if (!applying) continue;
    names.add(companyKey(job.company));
    for (const url of [job.url, job.applyUrl]) if (url && safeLink(url)) domains.add(companyDomain(url));
  }
  return (company: string, id: string) => names.has(companyKey(company)) || domains.has(id);
}

type Found = Lead & { source: Prospect["source"] };

async function readLeads(sources: LeadSource[], run: ClientRun, signal: AbortSignal) {
  const results = await Promise.all(sources.map(async feed => {
    const source = { id: feed.id, name: feed.name };
    try {
      return { source, leads: await feed.fetch(signal), failed: false };
    } catch {
      return { source, leads: [], failed: true };
    }
  }));
  signal.throwIfAborted();
  run.sources = results.map(({ source, leads, failed }) => ({ ...source, count: leads.length, failed }));
  run.total = results.reduce((sum, { leads }) => sum + leads.length, 0);
  return results.flatMap(({ source, leads }): Found[] => leads.map(lead => ({ ...lead, source })))
    .sort((a, b) => Date.parse(b.signal.at) - Date.parse(a.signal.at));
}

function saveLeads({ store, settings, now }: Work, leads: Found[], run: ClientRun) {
  const at = now();
  const known = new Map(store.list("prospects").map(prospect => [prospect.id, prospect]));
  const names = new Set([...known.values()].map(({ company }) => companyKey(company)));
  const skip = excluded(store, settings);
  for (const { company, website, signal, source } of leads) {
    const id = companyDomain(website);
    // A post often links to the app or the jobs page. The company introduces itself on its main website.
    const home = new URL(website).hostname === "www." + id ? website : "https://" + id;
    const fit = rankSignal(signal, settings.clients, at);
    const previous = known.get(id);
    if (!previous && (!fit || skip(company, id) || names.has(companyKey(company)))) continue;
    const newer = !previous || previous.stage === "found" && fit && Date.parse(signal.at) > Date.parse(previous.signal.at);
    const next: Prospect = {
      ...(previous ?? { id, company, website: home, firstSeen: at, stage: "found", signal, source, score: 0, reasons: [] }),
      lastSeen: at, ...(newer ? { signal, source, ...fit } : {}),
    };
    if (!previous) run.added++;
    known.set(id, next);
    names.add(companyKey(company));
    store.put("prospects", next);
  }
}

function startedToday({ attempts = [] }: Prospect, now: number) {
  return attempts.filter(at => at > now - day).length;
}

// Only one pass runs at a time, so a company still in the middle of one was interrupted.
function recover({ store, settings, now }: Work) {
  const skip = excluded(store, settings);
  for (const prospect of store.list("prospects")) {
    const { id, company, stage, signal } = prospect;
    if ((stage === "found" || stage === "drafting") && skip(company, id)) {
      store.put("prospects", { ...prospect, stage: "closed", held: "You excluded this company or are already in touch with them." });
    } else if (stage === "found" && Date.parse(signal.at) < now() - signalDays * day) {
      store.put("prospects", { ...prospect, stage: "closed", held: `Their post is more than ${signalDays} days old.` });
    } else if (stage === "drafting" && !startedToday(prospect, now())) {
      store.put("prospects", { ...prospect, stage: "found" });
    }
  }
}

function candidates({ store, settings, now }: Work) {
  return store.list("prospects").flatMap(prospect => {
    if (prospect.stage === "drafting") return [prospect];
    const fit = rankSignal(prospect.signal, settings.clients, now());
    return prospect.stage === "found" && fit && !((prospect.retryAt ?? 0) > now()) ? [{ ...prospect, ...fit }] : [];
  }).sort((a, b) => Number(b.stage === "drafting") - Number(a.stage === "drafting")
    || Number(!!a.attempts) - Number(!!b.attempts) || b.score - a.score || a.id.localeCompare(b.id)).slice(0, passLimit);
}

// Every rule that needs no model. A held company keeps the page where the user can write to it.
function check({ blocked }: Work, prospect: Prospect, pages: SitePage[]): Pick<Prospect, "contact" | "held"> {
  if (isParked(pages)) return { held: "This website’s domain is parked or for sale." };
  if (!ownsWebsite(prospect, pages)) return { held: `Kite couldn’t confirm that this website belongs to ${prospect.company}.` };
  const texts = [prospect.signal.text, ...pages.flatMap(page => [page.title, page.text])];
  if (refusesSales(texts.join("\n"))) return { held: "This company asks not to receive sales messages." };
  const { contact, held } = chooseContact(prospect.id, pages);
  if (contact && "to" in contact && blocked(contact.to)) {
    return { contact, held: "This company already got an email, or refused one." };
  }
  return { contact, held: held ?? countryHold(prospect, pages) };
}

// Reads the website and checks it. A company that passes takes one of today's starts.
async function inspect(work: Search, prospect: Prospect, signal: AbortSignal) {
  const { store, site, progress, now } = work;
  const { id, company, website, stage, attempts = [] } = prospect;
  progress("Scout is checking " + company, "scout");
  const home = await site.read(website, signal);
  if (companyDomain(home.url) !== id) throw new Error("This website leads to another company.");
  const others = await Promise.all(pagesToRead(home).map(url => site.read(url, signal).catch(() => undefined)));
  signal.throwIfAborted();
  const pages = [home, ...others].filter(page => page !== undefined).filter(page => companyDomain(page.url) === id);
  const { contact, held } = check(work, prospect, pages);
  if (held) {
    advance(store, id, stage, { stage: "held", held, contact });
    return;
  }
  const started = stage === "drafting" ? {} : { research: undefined, country: undefined, attempts: [...attempts, now()] };
  return { pages, prospect: advance(store, id, stage, { ...started, stage: "drafting", contact }) };
}

async function understand({ store, settings, agents, progress, activity, now }: Work, prospect: Prospect, pages: SitePage[], signal: AbortSignal) {
  const { id, company } = prospect;
  const result = await research(prospect, pages, { settings, agents, progress, signal });
  if (!result.fit) {
    activity("Researcher", company + " · Not a fit.", false, "researcher");
    advance(store, id, "drafting", { stage: "closed", held: "Not a fit. " + result.reason });
    return;
  }
  const { need, quote, page, claim } = result;
  const held = claim ? countryHold(prospect, pages, claim) : unknownCountry;
  const brief = { need, quote, page, at: now() };
  activity("Researcher", company + " · " + (held ?? need), false, "researcher");
  advance(store, id, "drafting", { research: brief, country: claim, ...(held ? { stage: "held", held } : {}) });
  if (!held) return brief;
}

// After an interruption, earlier research counts only if the website still says the same.
function current(prospect: Prospect, pages: SitePage[]) {
  const { research, country } = prospect;
  const stands = (quote: string, url: string) => pages.some(page => page.url === url && literal(page.text, quote));
  return research && country && stands(research.quote, research.page) && stands(country.quote, country.page) &&
    !countryHold(prospect, pages, country) ? research : undefined;
}

function queue({ store, fingerprint }: Work, item: Outgoing, review: Review, accept: () => void) {
  store.atomic(() => {
    store.put("outbox", { ...item, review: { ...review, fingerprint: fingerprint(item) } });
    accept();
  });
}

async function pitch(work: Work, prospect: Prospect, pages: SitePage[], signal: AbortSignal) {
  const { store, settings, agents, progress, activity, now } = work;
  const { id, company, contact } = prospect;
  const brief = current(prospect, pages) ?? await understand(work, prospect, pages, signal);
  if (!brief || !contact || !("to" in contact)) return;
  const { review, ...message } = await writePitch({ ...prospect, research: brief }, { settings, agents, progress, signal });
  activity("Message reviewed", company + " · " + review.verdict, false, "reviewer");
  if (review.verdict !== "pass") {
    advance(store, id, "drafting", { stage: "held", held: "Kite couldn’t write an email that passes its own check. You can contact them yourself." });
    return;
  }
  const item: Outgoing = {
    ...message, id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "pitch", owner: { type: "prospect", id }, label: company,
    to: contact.to, source: contact.page, attachments: false, state: "waiting", sent: [], createdAt: now(),
  };
  queue(work, item, review, () => advance(store, id, "drafting", { stage: "ready", outgoing: item.id, retryAt: undefined }));
  activity("Draft prepared", company, false, "writer");
}

function unsentPitches(store: Store) {
  return store.list("outbox").filter(({ kind, state }) => kind === "pitch" && (state === "waiting" || state === "approved")).length;
}

async function pursue(work: Search, run: ClientRun, signal: AbortSignal) {
  const { store, settings, activity, now } = work;
  const waiting = candidates(work);
  const unsent = unsentPitches(store);
  let spent = store.list("prospects").reduce((sum, prospect) => sum + startedToday(prospect, now()), 0);
  let checking = 0; // Companies that may still take one of today's starts
  let running = 0; // Companies that may still add an email
  async function worker() {
    for (let prospect = waiting[0]; prospect; prospect = waiting[0]) {
      signal.throwIfAborted();
      const fresh = prospect.stage === "found" ? 1 : 0;
      if (fresh && (spent + checking >= settings.clients.perDay || unsent + run.ready + running >= unsentLimit)) return;
      waiting.shift();
      const { id, company } = prospect;
      running++;
      try {
        let open;
        checking += fresh;
        try {
          open = await inspect(work, prospect, signal);
          if (open) spent += fresh;
        } finally {
          checking -= fresh;
        }
        if (open) await pitch(work, open.prospect, open.pages, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Superseded) continue;
        const message = error instanceof Error ? error.message : "Task failed.";
        // The first failure gets a second try a day later. After that, the user decides.
        store.update("prospects", id, current => current.stage !== "found" && current.stage !== "drafting" ? current
          : current.retryAt === undefined ? { ...current, stage: "found", retryAt: now() + day }
          : { ...current, stage: "held", held: message + " Kite tried twice. Open their website and write to them yourself, or try again.", retryAt: undefined });
        activity("Client search", company + " · " + message, true);
      } finally {
        running--;
      }
      const stage = store.get("prospects", id)?.stage;
      if (stage === "ready" || stage === "held") run[stage]++;
    }
  }
  // Wait for every worker. None may outlive the task that owns them.
  const results = await Promise.allSettled(Array.from({ length: parallel }, worker));
  signal.throwIfAborted();
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

function checkSetup(settings: Settings, agents: AgentProvider[]) {
  const { enabled, offer, keywords, address } = settings.clients;
  if (!enabled) throw new Error("Turn on client finding first.");
  if (!offer || !keywords.length) throw new Error("Describe your offer and add keywords before looking for clients.");
  if (address) checkSpecialists(settings, agents);
}

// Whether a pass may start without the user asking for it. An unfinished setup waits quietly.
export function unattended(settings: Settings, agents: AgentProvider[]) {
  if (!automatic(settings) || settings.agents.researcher.autonomy !== "automatic") return false;
  try {
    checkSetup(settings, agents);
    return true;
  } catch {
    return false;
  }
}

export async function findClients(work: Search, signal: AbortSignal) {
  const { store, settings, agents, sources, now, progress, activity, notify } = work;
  checkSetup(settings, agents);
  const [previous] = store.list("client_runs", 1);
  const run: ClientRun = { id: crypto.randomUUID(), at: now(), state: "running", sources: [], total: 0, added: 0, ready: 0, held: 0 };
  store.put("client_runs", run);
  try {
    progress("Scout is looking for companies", "scout");
    const leads = await readLeads(sources, run, signal);
    const failed = run.sources.filter(source => source.failed).length;
    if (failed === run.sources.length) throw new Error("No lead source responded. Your existing companies are unchanged.");
    store.atomic(() => {
      recover(work);
      saveLeads(work, leads, run);
      store.put("client_runs", run);
    });
    if (settings.clients.address) {
      await pursue(work, run, signal);
      run.full = unsentPitches(store) >= unsentLimit;
      if (run.full && !previous?.full) {
        activity("Enough emails are waiting", "Kite looks further once you have decided and fewer than five are unsent.", false, "scout");
      }
    } else {
      run.collected = true;
      if (!store.list("client_runs").some(({ id, collected }) => collected && id !== run.id)) {
        activity("Your postal address is missing", "Kite writes the first emails once you fill it in. Every sales email has to show it.", false, "scout");
      }
    }
    run.state = failed ? "partial" : "completed";
  } catch (error) {
    run.state = signal.aborted ? "cancelled" : "failed";
    throw error;
  } finally {
    // Emails that passed before a stop still wait for the user.
    run.finished = now();
    const title = run.ready === 1 ? "1 email is ready for your approval." : run.ready + " emails are ready for your approval.";
    const body = "Check the recipients and texts in Kite. Nothing is sent before you approve it.";
    store.atomic(() => {
      store.put("client_runs", run);
      if (run.ready) store.put("notices", { id: crypto.randomUUID(), at: now(), title, body, opportunityIds: [], read: false });
      activity(`Checked ${run.total} companies`, `${run.added} new · ${run.ready} ready · ${run.held} held`, run.state !== "completed", "scout");
    });
    if (run.ready) notify(title, body);
  }
}

export function awaitingAnswer({ store, settings, now }: Pick<Work, "store" | "settings" | "now">) {
  if (!settings.clients.enabled || !automatic(settings)) return [];
  return store.list("prospects").filter(({ stage, reply, answer, held, retryAt = 0 }) =>
    stage === "replied" && reply && !answer && !held && retryAt <= now());
}

const noAnswer = "Kite couldn’t draft an answer. Reply to them in Gmail, or try again.";

async function answer(work: Work, { id, company, reply, outgoing }: Prospect, signal: AbortSignal) {
  const { store, settings, agents, progress, activity, now } = work;
  const first = outgoing && store.get("outbox", outgoing);
  if (!reply?.from || !reply.id || !first || !first.thread) throw new Error("The conversation is incomplete.");
  const { review, decide, messages } = await writeAnswer(company, reply.text, first, { settings, agents, progress, signal });
  activity("Message reviewed", company + " · " + review.verdict, false, "reviewer");
  if (review.verdict !== "pass") {
    advance(store, id, "replied", { held: noAnswer });
    return;
  }
  const item: Outgoing = {
    id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "reply", owner: first.owner, label: company, to: reply.from, source: first.source,
    thread: first.thread, messages, proof: first.proof, attachments: false, state: "waiting", sent: [],
    createdAt: now(), answering: reply.id, originalTo: first.to, mailbox: first.mailbox,
  };
  queue(work, item, review, () => advance(store, id, "replied", { answer: item.id, decide, retryAt: undefined }));
  activity("Draft prepared", company, false, "writer");
}

export async function draftAnswers(work: Work, signal: AbortSignal) {
  const { store, activity, now } = work;
  for (const prospect of awaitingAnswer(work)) {
    const { id, company } = prospect;
    try {
      await answer(work, prospect, signal);
    } catch (error) {
      if (error instanceof Superseded) continue;
      // Someone is waiting for this answer, so the second try comes sooner.
      store.update("prospects", id, current => current.stage !== "replied" ? current
        : signal.aborted || current.retryAt === undefined ? { ...current, retryAt: now() + hour } : { ...current, held: noAnswer });
      signal.throwIfAborted();
      activity("Client search", company + " · " + (error instanceof Error ? error.message : "Task failed."), true);
    }
  }
}

// Runs inside the transaction in which the outbox records the change.
export function prospectEvent(store: Store, { item, type, latest }: OutboxEvent) {
  store.update("prospects", item.owner.id, current => {
    const reply = latest ?? current.reply;
    // Won and closed are the user's own decisions.
    const decided = current.stage === "won" || current.stage === "closed";
    const move = (stage: Prospect["stage"], held?: string): Prospect =>
      decided ? { ...current, reply } : { ...current, reply, stage, held };
    switch (type) {
      case "sent": return current.stage === "ready" ? move("contacted") : current;
      case "stopped":
        if (current.stage === "ready") return move("held", item.stopped);
        return current.stage === "replied" && item.id === current.answer ? { ...current, held: item.stopped } : current;
      case "outdated": // The profile, a permission or the mailbox changed. That says nothing about the company, so Kite writes again.
        if (current.stage === "ready") return { ...current, stage: "found", outgoing: undefined };
        return current.stage === "replied" && item.id === current.answer ? { ...current, answer: undefined, decide: undefined } : current;
      case "screening":
      case "reply": return { ...move("replied", latest?.text ? undefined : "Read their reply in Gmail."), answer: undefined, decide: undefined, retryAt: undefined };
      case "declined": return move("closed", "They said no.");
      case "optout": return move("closed", "They asked not to be contacted again.");
      case "bounced": return move("held", "The email could not be delivered. Look for another way to reach them on their website.");
      case "acknowledged":
      case "finished": return current;
    }
  });
}

// The outbox asks this again in the transaction that claims an email.
export function mayWrite(store: Store, { owner }: Outgoing) {
  const stage = store.get("prospects", owner.id)?.stage;
  return !!store.settings()?.clients.enabled && stage !== "won" && stage !== "closed";
}

export function openMessages(store: Store, id: string) {
  return store.list("outbox").filter(({ owner, state, pending }) => owner.type === "prospect" && owner.id === id && !pending &&
    (state === "waiting" || state === "approved" || state === "active"));
}

// What the Reviewer sees again after the user changed a text.
export function clientContext(store: Store, { kind, owner }: Outgoing) {
  const settings = store.settings();
  const prospect = store.get("prospects", owner.id);
  const pitch = prospect?.outgoing && store.get("outbox", prospect.outgoing);
  if (!settings || !prospect || !pitch) throw new Error("This company is no longer available.");
  checkAccess(settings, "reviewer");
  return kind === "pitch" ? pitchContext(prospect, settings) : answerContext(prospect.reply?.text ?? "", pitch, settings);
}

function tryAgain(store: Store, prospect: Prospect, blocked: Blocked) {
  const { id, company, website, signal, source, firstSeen, lastSeen, score, reasons, attempts, stage, contact, reply, held } = prospect;
  const [run] = store.list("client_runs", 1);
  if (stage === "replied" && reply?.text && held) {
    return store.put("prospects", { ...prospect, held: undefined, answer: undefined, decide: undefined, retryAt: undefined });
  }
  // An interrupted start goes on with the next pass and keeps its place in today's budget.
  if (stage === "found" || (stage === "drafting" && run?.state !== "running")) {
    return store.put("prospects", { ...prospect, retryAt: undefined });
  }
  if (contact && "to" in contact && blocked(contact.to)) throw new Error("This company already got an email, or refused one.");
  if (stage !== "held" && stage !== "closed" && stage !== "won") throw new Error("Kite is already working on this company.");
  store.put("prospects", { id, company, website, signal, source, firstSeen, lastSeen, score, reasons, attempts, stage: "found" });
}

export function moveProspect(store: Store, id: string, stage: "won" | "closed" | "found", blocked: Blocked) {
  store.atomic(() => {
    const prospect = store.get("prospects", id);
    if (!prospect) throw new Error("This company is no longer available.");
    if (stage === "found") tryAgain(store, prospect, blocked);
    else store.put("prospects", { ...prospect, stage, held: undefined });
  });
}

export function prospectLink(store: Store, id: string, target: "website" | "signal" | "contact") {
  const prospect = store.get("prospects", id);
  if (!prospect) return;
  const { website, signal, contact } = prospect;
  return target === "signal" ? signal.url : target === "website" || !contact ? website : "to" in contact ? contact.page : contact.form;
}
