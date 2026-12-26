import type { Store } from "../../storage/store.ts";
import { safeLink } from "../match.ts";
import type { Command } from "../commands.ts";
import type { ClientRun, Role, Settings } from "../model.ts";
import { contacted, recordContact, undoContact } from "../mail-threads.ts";
import { due, type OutboxEvent, type Outgoing } from "../outbox.ts";
import type { AgentProvider, Lead, LeadSource, SitePage, SiteReader } from "../ports.ts";
import type { Review } from "../review.ts";
import { automatic, literal } from "../specialists.ts";
import type { Prospect } from "./model.ts";
import { checkCountry, chooseContact, companyDomain, companyName, day, isNamed, isParked, isRunBy, pagesToRead, pause, rankSignal, readPlaces,
  refusesSales, signalDays, unknownCountry, type Places } from "./qualify.ts";
import { checkAccess, checkSpecialists, conversation, pitchContext, research, writeAnswer, writePitch } from "./tasks.ts";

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
  withdraw: (id: string, reason: string) => void; // Stops every open sales email to this company
}

const parallel = 3;
const passLimit = 12; // Companies looked at in one pass, so that a run of unusable websites still ends
const unsentLimit = 5; // As many emails as Kite sends in a day
const draftDays = 14; // Then the news in a message is no longer fresh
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
  const names = new Set(profile.excludedCompanies.map(companyName));
  const domains = new Set<string>();
  for (const job of store.list("opportunities")) {
    const applying = job.stage === "new" ? job.draft || job.materials || job.hold || job.introduction || job.manualOutreach
      : job.stage !== "closed";
    if (!applying) continue;
    names.add(companyName(job.company));
    for (const url of [job.url, job.applyUrl]) if (url && safeLink(url)) domains.add(companyDomain(url));
  }
  return (company: string, id: string) => names.has(companyName(company)) || domains.has(id);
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
  const names = new Set([...known.values()].map(({ company }) => companyName(company)));
  const skip = excluded(store, settings);
  for (const { company, website, signal, source } of leads) {
    const id = companyDomain(website);
    // A post often links to the app or the jobs page. The company introduces itself on its main website.
    const home = new URL(website).hostname === "www." + id ? website : "https://" + id;
    const fit = rankSignal(signal, settings.clients, at);
    const previous = known.get(id);
    if (!previous && (!fit || skip(company, id) || names.has(companyName(company)))) continue;
    // A post that refuses sales messages stays with the company.
    const newer = !previous || refusesSales(signal.text) || previous.stage === "found" && fit && Date.parse(signal.at) > Date.parse(previous.signal.at);
    const next: Prospect = {
      ...(previous ?? { id, company, website: home, firstSeen: at, stage: "found", signal, source, score: 0, reasons: [] }),
      lastSeen: at, ...(newer ? { signal, source, ...fit } : {}),
    };
    if (!previous) run.added++;
    known.set(id, next);
    names.add(companyName(company));
    store.put("prospects", next);
  }
}

const refusal = "This company asks not to receive sales messages.";

// Any post can say so, also after Kite wrote. An application to this company or an answer to a person there may still go out.
function respectRefusals({ store, withdraw }: Search, run: ClientRun) {
  for (const prospect of store.list("prospects")) {
    const { id, stage, signal } = prospect;
    if (!refusesSales(signal.text)) continue;
    if (stage === "found" || stage === "drafting" || stage === "ready") {
      store.put("prospects", { ...rewritten(prospect), stage: "held", held: refusal });
      run.held++;
    }
    withdraw(id, refusal);
  }
}

function startedToday({ attempts = [] }: Prospect, now: number) {
  return attempts.filter(at => at > now - day).length;
}

// Kite writes the message again with the next start.
function rewritten(prospect: Prospect): Prospect {
  return { ...prospect, stage: "found", draft: undefined, manual: undefined };
}

// Only one pass runs at a time, so a company still in the middle of one was interrupted.
function recover({ store, settings, now }: Work) {
  const skip = excluded(store, settings);
  for (const prospect of store.list("prospects")) {
    const { id, company, stage, signal, draft } = prospect;
    const unsent = stage === "ready" && draft;
    const expired = unsent && draft.at < now() - draftDays * day;
    if ((stage === "found" || stage === "drafting" || unsent) && skip(company, id)) {
      store.put("prospects", { ...prospect, stage: "closed", held: "You excluded this company or are already in touch with them." });
    } else if ((stage === "found" || expired) && Date.parse(signal.at) < now() - signalDays * day) {
      store.put("prospects", { ...prospect, stage: "closed", held: `Their post is more than ${signalDays} days old.` });
    } else if (expired) {
      store.put("prospects", rewritten(prospect));
    } else if (stage === "drafting" && !startedToday(prospect, now())) {
      store.put("prospects", { ...prospect, stage: "found" });
    }
  }
}

function byRank(a: Prospect, b: Prospect) {
  return Number(b.stage === "drafting") - Number(a.stage === "drafting") || Number(!!a.attempts) - Number(!!b.attempts) || b.score - a.score;
}

// A checked company that Kite may email. Every sales email has to show the postal address, so without one it isn't read again.
function waitsForAddress({ clients }: Settings, { stage, contact }: Prospect) {
  return !clients.address && stage === "found" && !!contact && "to" in contact;
}

function candidates({ store, settings, now }: Work) {
  return store.list("prospects").flatMap(prospect => {
    if (prospect.stage === "drafting") return [prospect];
    if (waitsForAddress(settings, prospect)) return [];
    const fit = rankSignal(prospect.signal, settings.clients, now());
    return prospect.stage === "found" && fit && !((prospect.retryAt ?? 0) > now()) ? [{ ...prospect, ...fit }] : [];
  }).sort((a, b) => byRank(a, b) || a.id.localeCompare(b.id)).slice(0, passLimit);
}

const alreadyWritten = "This company already got a message, or refused one.";

interface Site {
  pages: SitePage[];
  places: Places;
  contact: Prospect["contact"];
  form: Prospect["contact"];
  manual?: string;
}

// Every rule that needs no model. A held company keeps the page where the user can write to it.
async function check({ store, blocked }: Work, prospect: Prospect, pages: SitePage[]): Promise<Site | Pick<Prospect, "contact" | "held">> {
  const { id, company } = prospect;
  let theirs = isNamed(prospect, pages[0]!.title), refused = false;
  for (const { title, text } of pages) {
    await pause();
    if (isParked(title + "\n" + text)) return { held: "This website’s domain is parked or for sale." };
    theirs ||= isRunBy(company, text);
    refused ||= refusesSales(title + "\n" + text);
  }
  if (!theirs) return { held: `Kite couldn’t confirm that this website belongs to ${company}.` };
  if (refused) return { held: refusal };
  const { address, form, manual } = await chooseContact(id, pages);
  const contact = address ?? form;
  if (contacted(store, id) || (address && blocked(address.to))) return { contact, held: alreadyWritten };
  const places = await readPlaces(prospect, pages);
  const country = checkCountry(id, places);
  if (country.held) return { contact, held: country.held };
  return { pages, places, contact, form, manual: manual ?? country.manual };
}

// With a reason to leave the message to the user, it goes to the page that helps most instead of an address.
function route({ contact, form }: Site, manual?: string) {
  return { manual, contact: manual ? form : contact };
}

// Reads the website and checks it. Only begin() takes one of today's starts.
async function inspect(work: Search, prospect: Prospect, signal: AbortSignal) {
  const { store, site, progress } = work;
  const { id, company, website, stage } = prospect;
  progress("Scout is checking " + company, "scout");
  const home = await site.read(website, signal);
  if (companyDomain(home.url) !== id) throw new Error("This website leads to another company.");
  const wanted = pagesToRead(home);
  const others = await Promise.all(wanted.map(({ url }) => site.read(url, signal).catch(() => undefined)));
  signal.throwIfAborted();
  if (wanted.some(({ required }, i) => required && !others[i])) throw new Error("Kite couldn’t read their contact or legal page.");
  const pages = [home, ...others].filter(page => page !== undefined).filter(page => companyDomain(page.url) === id);
  const result = await check(work, prospect, pages);
  signal.throwIfAborted();
  if ("pages" in result) return result;
  advance(store, id, stage, { stage: "held", manual: undefined, ...result });
}

function begin({ store, now }: Work, { id, stage, attempts = [] }: Prospect, site: Site) {
  const started = stage === "drafting" ? {} : { research: undefined, country: undefined, attempts: [...attempts, now()] };
  return advance(store, id, stage, { ...started, stage: "drafting", ...route(site, site.manual) });
}

async function understand({ store, settings, agents, progress, activity, now }: Work, prospect: Prospect, site: Site, signal: AbortSignal) {
  const { id, company } = prospect;
  const result = await research(prospect, site.pages, { settings, agents, progress, signal });
  if (!result.fit) {
    activity("Researcher", company + " · Not a fit.", false, "researcher");
    advance(store, id, "drafting", { stage: "closed", held: "Not a fit. " + result.reason });
    return;
  }
  const { need, quote, page, claim } = result;
  const country = claim ? checkCountry(id, site.places, claim) : { manual: unknownCountry };
  const { held } = country;
  activity("Researcher", company + " · " + (held ?? need), false, "researcher");
  const next = advance(store, id, "drafting", { research: { need, quote, page, at: now() }, country: claim,
    ...held ? { stage: "held", held, manual: undefined } : route(site, site.manual ?? country.manual) });
  if (!held) return next;
}

// After an interruption, earlier research counts only if the website still says the same.
function stands({ id, research, country }: Prospect, { pages, places, manual }: Site) {
  const written = ({ quote, page }: { quote: string; page: string }) => pages.some(({ url, text }) => url === page && literal(text, quote));
  if (!research || !written(research)) return false;
  if (manual) return true;
  const verdict = country && written(country) && checkCountry(id, places, country);
  return !!verdict && !verdict.held && !verdict.manual;
}

function queue({ store, fingerprint }: Work, item: Outgoing, review: Review, accept: () => void) {
  store.atomic(() => {
    store.put("outbox", { ...item, review: { ...review, fingerprint: fingerprint(item) } });
    accept();
  });
}

async function pitch(work: Work, started: Prospect, site: Site, signal: AbortSignal) {
  const { store, settings, agents, progress, activity, now } = work;
  const prospect = stands(started, site) ? started : await understand(work, started, site, signal);
  if (!prospect?.research) return;
  const { id, company, contact, research } = prospect;
  const { review, proof, messages } = await writePitch({ ...prospect, research }, { settings, agents, progress, signal });
  activity("Message reviewed", company + " · " + review.verdict, false, "reviewer");
  if (review.verdict !== "pass") {
    advance(store, id, "drafting", { stage: "held", manual: undefined, held: "Kite couldn’t write a message that passes its own check. You can contact them yourself." });
    return;
  }
  if (contact && "to" in contact) {
    const item: Outgoing = {
      messages, proof, id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "pitch", owner: { type: "prospect", id }, label: company,
      to: contact.to, source: contact.page, attachments: false, state: "waiting", sent: [], createdAt: now(),
    };
    queue(work, item, review, () => advance(store, id, "drafting", { stage: "ready", outgoing: item.id, retryAt: undefined }));
  } else {
    const { subject, body } = messages[0]!;
    advance(store, id, "drafting", { stage: "ready", draft: { subject, body, at: now() }, retryAt: undefined });
  }
  activity("Draft prepared", company, false, "writer");
}

// Everything that still waits for the user or for a free slot. More than a day of it helps nobody.
function unsent({ store, now }: Work) {
  return store.list("outbox").filter(item => item.state === "waiting" || item.state === "approved" || due(item, now())).length
    + store.list("prospects").filter(({ stage, draft }) => stage === "ready" && draft).length;
}

async function pursue(work: Search, run: ClientRun, signal: AbortSignal) {
  const { store, settings, activity, now } = work;
  const waiting: { prospect: Prospect; site?: Site }[] = candidates(work).map(prospect => ({ prospect }));
  let spent = store.list("prospects").reduce((sum, prospect) => sum + startedToday(prospect, now()), 0);
  let checking = 0; // Companies that may still take one of today's starts
  let running = 0; // Companies that may still add a message
  async function worker() {
    for (let next = waiting[0]; next; next = waiting[0]) {
      signal.throwIfAborted();
      const { prospect } = next, { id, company } = prospect;
      const fresh = prospect.stage === "found" ? 1 : 0;
      if (fresh && (spent + checking >= settings.clients.perDay || unsent(work) + running >= unsentLimit)) return;
      waiting.shift();
      running++;
      try {
        let started;
        checking += fresh;
        try {
          const site = next.site ?? await inspect(work, prospect, signal);
          if (site && !site.manual && !settings.clients.address) {
            advance(store, id, prospect.stage, { stage: "found", ...route(site) });
            continue;
          }
          // At equal rank, a company that Kite can email comes first.
          const others = waiting.findIndex(other => byRank(prospect, other.prospect));
          const position = others < 0 ? waiting.length : others;
          if (site?.manual && fresh && !next.site && position) {
            waiting.splice(position, 0, { prospect, site });
            continue;
          }
          started = site && { site, prospect: begin(work, prospect, site) };
          if (started) spent += fresh;
        } finally {
          checking -= fresh;
        }
        if (started) await pitch(work, started.prospect, started.site, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Superseded) continue;
        const message = error instanceof Error ? error.message : "Task failed.";
        // The first failure gets a second try a day later. After that, the user decides.
        store.update("prospects", id, current => current.stage !== "found" && current.stage !== "drafting" ? current
          : current.retryAt === undefined ? { ...rewritten(current), retryAt: now() + day }
          : { ...rewritten(current), stage: "held", held: message + " Kite tried twice. Open their website and write to them yourself, or try again.", retryAt: undefined });
        activity("Client search", company + " · " + message, true);
      } finally {
        running--;
      }
      const { stage, draft } = store.get("prospects", id)!;
      if (stage === "ready" || stage === "held") run[stage]++;
      if (stage === "ready" && draft) run.byHand = (run.byHand ?? 0) + 1;
    }
  }
  // Wait for every worker. None may outlive the task that owns them.
  const results = await Promise.allSettled(Array.from({ length: parallel }, worker));
  signal.throwIfAborted();
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

function checkSetup(settings: Settings, agents: AgentProvider[]) {
  const { enabled, offer, keywords } = settings.clients;
  if (!enabled) throw new Error("Turn on client finding first.");
  if (!offer || !keywords.length) throw new Error("Describe your offer and add keywords before looking for clients.");
  checkSpecialists(settings, agents);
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
  const countWaiting = () => store.list("prospects").filter(prospect => waitsForAddress(settings, prospect)).length || undefined;
  const run: ClientRun = { id: crypto.randomUUID(), at: now(), state: "running", sources: [], total: 0, added: 0, ready: 0, held: 0, waitingForAddress: countWaiting() };
  store.put("client_runs", run);
  try {
    progress("Scout is looking for companies", "scout");
    const leads = await readLeads(sources, run, signal);
    const failed = run.sources.filter(source => source.failed).length;
    if (failed === run.sources.length) throw new Error("No lead source responded. Your existing companies are unchanged.");
    store.atomic(() => {
      recover(work);
      saveLeads(work, leads, run);
      respectRefusals(work, run);
      store.put("client_runs", run);
    });
    await pursue(work, run, signal);
    run.full = unsent(work) >= unsentLimit;
    if (run.full && !previous?.full) {
      activity("Enough messages are waiting", "Kite looks further once fewer than five are unsent.", false, "scout");
    }
    run.state = failed ? "partial" : "completed";
  } catch (error) {
    run.state = signal.aborted ? "cancelled" : "failed";
    throw error;
  } finally {
    // Messages that passed before a stop still wait for the user.
    run.finished = now();
    run.waitingForAddress = countWaiting();
    const { byHand = 0 } = run;
    const count = (messages: number, noun: string, rest: string) => messages ? [`${messages} ${noun}${messages === 1 ? " is" : "s are"} ready ${rest}.`] : [];
    const emails = run.ready - byHand;
    const title = [...count(emails, "email", "for your approval"), ...count(byHand, "message", "to send yourself")].join(" ");
    const body = "Check the recipients and texts in Kite." + (emails ? " Nothing is sent before you approve it." : "") +
      (byHand ? ` You send the ${emails ? "other " : ""}message${byHand === 1 ? "" : "s"} yourself.` : "");
    store.atomic(() => {
      store.put("client_runs", run);
      if (run.waitingForAddress && !previous?.waitingForAddress) {
        activity("Your postal address is missing", "Kite emails some companies only once you fill it in. Every sales email has to show it.", false, "scout");
      }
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
const unconfirmed = "Gmail didn’t confirm your answer, so it may already have gone out. Look for it in Gmail under Sent. If it isn’t there, answer them in Gmail.";
const unwelcome = "They may not want to hear from you. Read their reply in Gmail.";

async function answer(work: Work, { id, company, reply, outgoing }: Prospect, signal: AbortSignal) {
  const { store, settings, agents, progress, activity, now } = work;
  const first = outgoing && store.get("outbox", outgoing);
  if (!reply?.from || !reply.id || !first || !first.thread) throw new Error("The conversation is incomplete.");
  const written = await writeAnswer(company, reply.text, first, { settings, agents, progress, signal });
  // Only a guess, so it never blocks the address or closes the company.
  if (!written) {
    advance(store, id, "replied", { held: unwelcome });
    return;
  }
  const { review, decide, messages } = written;
  activity("Message reviewed", company + " · " + review.verdict, false, "reviewer");
  if (review.verdict !== "pass") {
    advance(store, id, "replied", { held: noAnswer });
    return;
  }
  const item: Outgoing = {
    id: crypto.randomUUID(), version: crypto.randomUUID(), kind: "reply", owner: first.owner, label: company, to: reply.from, source: first.source,
    thread: first.thread, messages, proof: first.proof, attachments: false, state: "waiting", sent: [],
    createdAt: now(), answering: reply.id, originalTo: first.to, mailbox: first.mailbox, sender: first.sender,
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
        return current.stage === "replied" && item.id === current.answer
          ? { ...current, held: item.unconfirmedAt === undefined ? item.stopped : unconfirmed } : current;
      case "outdated": // The profile, a permission or the mailbox changed. That says nothing about the company, so Kite writes again.
        if (current.stage === "ready") return { ...current, stage: "found", outgoing: undefined };
        return current.stage === "replied" && item.id === current.answer ? { ...current, answer: undefined, decide: undefined } : current;
      case "screening":
      case "reply": return { ...move("replied", latest?.text ? undefined : "Read their reply in Gmail."), answer: undefined, decide: undefined, retryAt: undefined };
      case "declined": return move("closed", "They said no.");
      case "optout": return move("closed", "They asked not to be contacted again.");
      case "bounced": return move("held", "The email could not be delivered. Look for another way to reach them on their website.");
      case "unclear":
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
  return kind === "pitch" ? pitchContext(prospect, settings) : conversation(prospect.reply?.text ?? "", pitch, settings).context;
}

function tryAgain(store: Store, prospect: Prospect, blocked: Blocked) {
  const { id, company, website, signal, source, firstSeen, lastSeen, score, reasons, attempts, stage, contact, reply, held } = prospect;
  const [run] = store.list("client_runs", 1);
  if (prospect.answer && store.get("outbox", prospect.answer)?.unconfirmedAt !== undefined) throw new Error(unconfirmed);
  if (stage === "replied" && reply?.text && held) {
    return store.put("prospects", { ...prospect, held: undefined, answer: undefined, decide: undefined, retryAt: undefined });
  }
  // An interrupted start goes on with the next pass and keeps its place in today's budget.
  if (stage === "found" || (stage === "drafting" && run?.state !== "running")) {
    return store.put("prospects", { ...prospect, retryAt: undefined });
  }
  if (contacted(store, id) || (contact && "to" in contact && blocked(contact.to))) throw new Error(alreadyWritten);
  if (stage !== "held" && stage !== "closed" && stage !== "won") throw new Error("Kite is already working on this company.");
  store.put("prospects", { id, company, website, signal, source, firstSeen, lastSeen, score, reasons, attempts, stage: "found" });
}

export function moveProspect(store: Store, id: string, stage: Extract<Command, { type: "prospect" }>["stage"], blocked: Blocked, now: number) {
  store.atomic(() => {
    const prospect = store.get("prospects", id);
    if (!prospect) throw new Error("This company is no longer available.");
    if (stage === "found") return tryAgain(store, prospect, blocked);
    if (stage === "contacted") {
      if (prospect.stage !== "held" && !(prospect.stage === "ready" && prospect.draft)) {
        throw new Error("There is no message for you to send. Approve or skip an email that waits.");
      }
      recordContact(store, id, now);
      prospect.contactedAt = now;
    }
    if (stage === "ready") {
      if (prospect.stage !== "contacted" || !prospect.draft) throw new Error("This can no longer be undone.");
      undoContact(store, id);
      delete prospect.contactedAt;
    }
    store.put("prospects", { ...prospect, stage, held: undefined });
  });
}

// A message the user hasn't sent yet follows their profile, like an email.
export function outdateDrafts(store: Store, { name, headline, evidence }: Settings["profile"], previous: Settings["profile"]) {
  if (name === previous.name && headline === previous.headline && previous.evidence.every(fact => evidence.includes(fact))) return;
  for (const prospect of store.list("prospects")) {
    if (prospect.stage === "ready" && prospect.draft) store.put("prospects", rewritten(prospect));
  }
}

export function prospectLink(store: Store, id: string, target: "website" | "signal" | "contact") {
  const prospect = store.get("prospects", id);
  if (!prospect) return;
  const { website, signal, contact } = prospect;
  return target === "signal" ? signal.url : target === "website" || !contact ? website : "to" in contact ? contact.page : contact.form;
}
