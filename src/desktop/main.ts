import { app, BrowserWindow, ipcMain, Notification, powerMonitor, session, shell, type IpcMainInvokeEvent } from "electron";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Kite } from "../core/kite.ts";
import { Store } from "../storage/store.ts";
import { createAgents } from "../integrations/agents/index.ts";
import { demoAgent } from "../integrations/agents/demo.ts";
import { createSources } from "../integrations/sources/index.ts";
import { isManagedMail, loadMail, saveMail } from "./mail.ts";
import type { JobSource } from "../core/ports.ts";

process.umask(0o077);
app.setName("Kite");
const demoOnly = process.argv.includes("--demo");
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
let database: Store;
let demo = demoOnly;
let switching = false;

function show() {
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
  const connection = await loadMail(vault, sample);
  const db = new Store(join(home, sample ? "sample.sqlite" : "kite.sqlite"));
  const boards = new Map<string, JobSource>();
  const next = new Kite({
    store: db, demo: sample, agents: sample ? [demoAgent()] : createAgents(), ...connection,
    now: Date.now, changed: update, open: url => shell.openExternal(url),
    sources(country, publicQueries) {
      return createSources({ country, demo: sample, publicQueries, cache: boards });
    },
    notify(title, body) {
      if (sample || !Notification.isSupported()) return;
      const notification = new Notification({ title, body, silent: true });
      notification.on("click", show);
      notification.show();
    },
  });
  database?.close();
  database = db;
  engine = next;
  demo = sample;
  await engine.checkProviders();
  if (sample) await engine.tick();
}

function trusted(event: IpcMainInvokeEvent) {
  if (!window || event.sender !== window.webContents || !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pageUrl) {
    throw new Error("Unknown window.");
  }
}

function bindIPC() {
  ipcMain.handle("kite:snapshot", event => { trusted(event); return engine.snapshot(); });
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
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => { window = undefined; });
  void win.loadFile(page);
}

function tick() {
  if (!switching) void engine.tick();
}

async function start() {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  await workspace(demo);
  bindIPC();
  createWindow();
  app.on("activate", () => window ? show() : createWindow());
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
  app.on("before-quit", () => engine.cancel());
  app.on("will-quit", () => database.close());
  powerMonitor.on("resume", tick);
  setInterval(tick, 60_000).unref();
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
