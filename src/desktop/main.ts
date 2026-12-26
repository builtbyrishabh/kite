import { app, BrowserWindow, ipcMain, Notification, powerMonitor, session, shell, type IpcMainInvokeEvent } from "electron";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Kite } from "../core/kite.ts";
import { Updates } from "../core/update.ts";
import { renderCv, renderLetter } from "./letter.ts";
import { Store } from "../storage/store.ts";
import { createAgents } from "../integrations/agents/index.ts";
import { demoAgent } from "../integrations/agents/demo.ts";
import { whatsapp } from "../integrations/whatsapp.ts";
import { linkedIn } from "../integrations/linkedin.ts";
import { createSources, exploration } from "../integrations/sources/index.ts";
import { createLeadSources } from "../integrations/leads/index.ts";
import { demoSite } from "../integrations/web/demo.ts";
import { siteReader } from "../integrations/web/site-reader.ts";
import { isManagedMail, loadMail, saveMail } from "./mail.ts";
import { loadSources, saveSource } from "./sources.ts";
import type { JobSource, LeadSource } from "../core/ports.ts";

process.umask(0o077);
app.setName("Kite");
const demoOnly = process.argv.includes("--demo");
const hiddenTest = process.env.KITE_HIDDEN_TEST === "1" && !!process.env.KITE_DATA_DIR && (!app.isPackaged || demoOnly);
if (hiddenTest && process.platform === "darwin") app.setActivationPolicy("prohibited");
const home = (!app.isPackaged || demoOnly) && process.env.KITE_DATA_DIR
  ? resolve(process.env.KITE_DATA_DIR) : join(app.getPath("appData"), "Kite");
mkdirSync(home, { recursive: true, mode: 0o700 });
app.setPath("userData", home);
const vault = join(home, "mail.enc");
const page = join(import.meta.dirname, "renderer/index.html");
const pageUrl = pathToFileURL(page).href;

// Finder launches GUI apps with a shorter PATH than the interactive shell.
if (process.platform === "darwin") {
  process.env.PATH = [...new Set([...(process.env.PATH ?? "").split(delimiter), "/opt/homebrew/bin",
    "/usr/local/bin", join(homedir(), ".local/bin"), join(homedir(), "Library/pnpm")].filter(Boolean))].join(delimiter);
}

let window: BrowserWindow | undefined;
let engine: Kite;
const updates = new Updates();
let database: Store;
let demo = demoOnly;
let switching = false;
let quitting = false;
let timer: NodeJS.Timeout | undefined;

function show() {
  if (hiddenTest) return;
  if (!window || window.isDestroyed()) {
    if (engine && app.isReady()) createWindow();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function update() {
  if (window && !window.isDestroyed()) window.webContents.send("kite:changed");
}

async function workspace(sample: boolean) {
  const [connection, connections] = await Promise.all([loadMail(vault, sample), loadSources(home, sample)]);
  const db = new Store(join(home, sample ? "sample.sqlite" : "kite.sqlite"));
  const boards = new Map<string, JobSource>();
  const leads = new Map<string, LeadSource>();
  const next = new Kite({
    renderLetter, renderCv, connections,
    publisher: sample ? undefined : linkedIn(process.env.KITE_LINKEDIN_MEMBER, process.env.KITE_LINKEDIN_TOKEN),
    chat: sample ? undefined : whatsapp(),
    store: db, demo: sample, agents: sample ? [demoAgent()] : createAgents(), ...connection,
    now: Date.now, changed: update, open: url => shell.openExternal(url),
    sources(plan) {
      return createSources({ ...plan, demo: sample, cache: boards,
        explore: sample ? [] : exploration(db.list("scans", 20), db.list("opportunities")) });
    },
    leads: () => createLeadSources({ demo: sample, cache: leads }),
    site: sample ? demoSite() : siteReader(),
    notify(title, body) {
      if (hiddenTest || sample || !Notification.isSupported()) return;
      const notification = new Notification({ title, body, silent: true });
      notification.on("click", show);
      notification.show();
    },
  });
  await engine?.close();
  clearInterval(timer);
  timer = undefined;
  database?.close();
  database = db;
  engine = next;
  demo = sample;
}

async function startSchedule() {
  if (quitting) return;
  const current = engine;
  await current.checkProviders();
  if (quitting || engine !== current) return;
  timer = setInterval(tick, demo ? 1_000 : 60_000).unref();
}

function trusted(event: IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pageUrl) {
    throw new Error("Unknown window.");
  }
}

function bindIPC() {
  ipcMain.handle("kite:snapshot", (event, have: unknown) => { trusted(event); return updates.next(engine.snapshot(), have); });
  ipcMain.handle("kite:act", (event, command) => {
    trusted(event);
    if (switching) return { error: "Finishing setup." };
    return engine.act(command);
  });
  ipcMain.handle("kite:workspace", async (event, sample) => {
    trusted(event);
    if (switching || engine.busy) return { error: "Finish or stop the current task first." };
    if (typeof sample !== "boolean" || demoOnly && !sample) return { error: "Launch Kite normally to use live data." };
    if (demo === sample) return {};
    switching = true;
    try {
      await workspace(sample);
      await startSchedule();
      if (quitting) return {};
      if (sample) await engine.tick();
      window?.reload();
      return {};
    } catch {
      return { error: "Could not open this workspace." };
    } finally {
      switching = false;
    }
  });
  ipcMain.handle("kite:mail", async (event, value) => {
    trusted(event);
    if (demo || isManagedMail()) return { error: "Connection settings are read-only in this workspace." };
    if (switching || engine.busy) return { error: "Finish the current task first." };
    switching = true;
    try {
      const connection = await saveMail(vault, value);
      engine.changeMail(connection.mail, connection.recipient, connection.mailboxId);
      return {};
    } catch {
      return { error: "Could not save the connection. Check the values and OS keychain." };
    } finally {
      switching = false;
    }
  });
  ipcMain.handle("kite:discovery", async (event, value) => {
    trusted(event);
    if (demo) return { error: "Sample sources stay offline." };
    if (switching || engine.busy) return { error: "Finish the current task first." };
    switching = true;
    try {
      engine.changeSources(await saveSource(home, value));
      return {};
    } catch {
      return { error: "Could not update this source. Check the credentials and OS keychain." };
    } finally {
      switching = false;
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    title: "Kite", width: 1320, height: 890, minWidth: 820, minHeight: 620,
    backgroundColor: "#ffffff", show: false, autoHideMenuBar: true,
    icon: join(import.meta.dirname, "kite.png"),
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"), contextIsolation: true,
      sandbox: true, nodeIntegration: false, webviewTag: false,
    },
  });
  window = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.webContents.on("will-attach-webview", event => event.preventDefault());
  if (!hiddenTest) win.once("ready-to-show", () => win.show());
  win.on("closed", () => { window = undefined; });
  void win.loadFile(page);
}

function tick() {
  if (timer && !switching && !quitting) void engine.tick();
}

async function start() {
  // Outside macOS, Electron would download a spelling dictionary from Google without asking, even with the spell checker off.
  session.defaultSession.setSpellCheckerLanguages([]);
  // The Copy buttons may write plain text. Reading the clipboard and everything else stays refused.
  session.defaultSession.setPermissionRequestHandler((contents, permission, respond, { isMainFrame }) =>
    respond(permission === "clipboard-sanitized-write" && isMainFrame && contents === window?.webContents));
  session.defaultSession.setPermissionCheckHandler(() => false);
  await workspace(demo);
  bindIPC();
  createWindow();
  app.on("activate", () => window ? show() : createWindow());
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  let readyToQuit = false;
  app.on("before-quit", event => {
    if (readyToQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    clearInterval(timer);
    void engine.close().then(() => {
      readyToQuit = true;
      app.quit();
    });
  });
  app.on("will-quit", () => database.close());
  powerMonitor.on("resume", tick);
  await startSchedule();
  tick();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", show);
  void app.whenReady().then(start).catch(error => {
    console.error("Kite failed to start", error instanceof Error ? error.message : "Unknown error");
    app.exit(1);
  });
}
