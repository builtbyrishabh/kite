import { DatabaseSync } from "node:sqlite";
import type { Prospect } from "../core/clients/model.ts";
import type { Outgoing } from "../core/outbox.ts";
import type { ClientRun, Conversation, Outreach, Activity, Chat, Notice, Opportunity, Scan, Settings } from "../core/model.ts";
import { readSettings, settingsSchema } from "../core/model.ts";
type Records = {
  prospects: Prospect; outbox: Outgoing; client_runs: ClientRun;
  conversations: Conversation; opportunities: Opportunity; scans: Scan; notices: Notice; activity: Activity; chat: Chat;
};
type Table = keyof Records;
const kept: readonly Table[] = ["opportunities", "prospects"];

function frozen<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}

const outreachAttempts = `SELECT COUNT(*) AS count FROM deliveries WHERE key LIKE 'outreach-%' AND at > ? - 86400000`;

const availableDraft = `NOT EXISTS (SELECT 1 FROM automatic_drafts WHERE id = ?)
  AND (SELECT COUNT(*) FROM automatic_drafts WHERE at > ?) < ?`;

export class Store {
  #db: DatabaseSync;
  #kept: { [T in Table]?: Map<string, Records[T]> } = {};

  constructor(file: string) {
    this.#db = new DatabaseSync(file, { timeout: 3000 });
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS prospects (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS client_runs (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS suppressions (key TEXT PRIMARY KEY, reason TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS outreach (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS application_resume (id TEXT PRIMARY KEY, name TEXT NOT NULL, pdf BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS group_stops (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS opportunities (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scans (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notices (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS activity (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS chat (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS email_consent (id INTEGER PRIMARY KEY CHECK (id = 1), binding TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS automatic_drafts (id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS deliveries (
        key TEXT PRIMARY KEY, label TEXT NOT NULL, at INTEGER NOT NULL, status TEXT NOT NULL, receipt TEXT
      );
      UPDATE deliveries SET status='unknown' WHERE status='pending';
      UPDATE client_runs SET data=json_set(data, '$.state', 'cancelled') WHERE json_extract(data, '$.state')='running';
      UPDATE scans SET data=json_set(data, '$.state', 'cancelled') WHERE json_extract(data, '$.state')='running';
    `);
  }

  close() { this.#db.close(); }

  atomic<T>(change: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = change();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#kept = {};
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK"); // SQLite rolls back by itself when the disk is full.
      throw error;
    }
  }

  settings(): Settings | undefined {
    const row = this.#db.prepare("SELECT data FROM settings WHERE id=1").get();
    return row ? readSettings(JSON.parse(String(row.data))) : undefined;
  }

  configure(value: Settings) {
    const json = JSON.stringify(settingsSchema.parse(value));
    this.#db.prepare("INSERT OR REPLACE INTO settings(id,data) VALUES(1,?)").run(json);
  }

  put<T extends Table>(table: T, value: Records[T]) {
    const id = "id" in value ? value.id : crypto.randomUUID();
    this.#save(table, id, value);
  }

  #save<T extends Table>(table: T, id: string, value: Records[T]) {
    const data = JSON.stringify(value);
    this.#db.prepare(`INSERT INTO ${table}(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`)
      .run(id, data);
    this.#kept[table]?.set(id, frozen(JSON.parse(data)));
  }

  update<T extends Table>(table: T, id: string, change: (current: Records[T]) => Records[T]) {
    const write = () => {
      const current = this.get(table, id);
      if (!current) return;
      const next = change(current);
      if ("id" in next && next.id !== id) throw new Error("Cannot change a record ID.");
      this.#save(table, id, next);
      return next;
    };
    return this.#db.isTransaction ? write() : this.atomic(write);
  }

  suppress(key: string, reason: string, at: number) {
    this.#db.prepare("INSERT OR IGNORE INTO suppressions(key,reason,at) VALUES(?,?,?)").run(key, reason, at);
  }

  release(key: string, reason: string) {
    this.#db.prepare("DELETE FROM suppressions WHERE key=? AND reason=?").run(key, reason);
  }

  suppressions() {
    return this.#db.prepare("SELECT key,reason,at FROM suppressions").all().map(row =>
      ({ key: String(row.key), reason: String(row.reason), at: Number(row.at) }));
  }

  suppressed(keys: readonly string[]) {
    const check = this.#db.prepare("SELECT 1 FROM suppressions WHERE key=?");
    return keys.some(key => check.get(key));
  }

  mailHistory() {
    return this.#db.prepare(`SELECT key, label, at, status FROM deliveries
      WHERE (key LIKE 'outreach-email-%' OR key LIKE 'outreach-reply-%')
      AND status IN ('unknown','confirmed') ORDER BY at DESC, rowid DESC`).all().map(row =>
      ({ key: String(row.key), label: String(row.label), at: Number(row.at), status: String(row.status) }));
  }

  releaseDelivery(key: string, domain?: string) {
    this.#db.prepare("DELETE FROM deliveries WHERE key=? AND status='pending'").run(key);
    if (!domain) return;
    this.#db.prepare("DELETE FROM suppressions WHERE key=?").run("first:" + domain);
  }

  hasDelivery(key: string) {
    return !!this.#db.prepare("SELECT 1 FROM deliveries WHERE key=? AND status!='failed'").get(key);
  }

  sentToday(now: number) {
    return Number(this.#db.prepare(outreachAttempts).get(now)?.count);
  }

  get<T extends Table>(table: T, id: string): Records[T] | undefined {
    const row = this.#db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id);
    return row ? JSON.parse(String(row.data)) : undefined;
  }

  list<T extends Table>(table: T, limit = -1): Records[T][] {
    if (kept.includes(table)) {
      let rows = this.#kept[table];
      if (!rows) {
        rows = new Map();
        for (const row of this.#db.prepare(`SELECT id, data FROM ${table} ORDER BY rowid`).iterate()) {
          rows.set(String(row.id), frozen(JSON.parse(String(row.data))));
        }
        this.#kept[table] = rows;
      }
      const newest = [...rows.values()].reverse();
      return limit < 0 ? newest : newest.slice(0, limit);
    }
    return this.#db.prepare(`SELECT data FROM ${table} ORDER BY rowid DESC LIMIT ?`).all(limit)
      .map(row => JSON.parse(String(row.data)));
  }

  applicationResume() {
    const row = this.#db.prepare("SELECT id, name FROM application_resume").get();
    return row && { id: String(row.id), name: String(row.name) };
  }

  resumeBytes(id: string) {
    const row = this.#db.prepare("SELECT pdf FROM application_resume WHERE id=?").get(id);
    return row?.pdf instanceof Uint8Array ? row.pdf : undefined;
  }

  // A grant to send one résumé must never carry over to a replacement.
  setApplicationResume(file: { name: string; bytes: Uint8Array } | null) {
    this.#db.prepare("DELETE FROM application_resume").run();
    if (file) this.#db.prepare("INSERT INTO application_resume VALUES(?,?,?)").run(crypto.randomUUID(), file.name, file.bytes);
    this.allow({ ...this.outreach(), email: undefined });
  }

  outreach(): Outreach {
    const row = this.#db.prepare("SELECT data FROM outreach WHERE id=1").get();
    return row ? JSON.parse(String(row.data)) : {};
  }

  allow(value: Outreach) {
    if (value.group) value = { ...value, accounts: [...new Set([...value.accounts ?? [], value.group.account])] };
    this.#db.prepare("INSERT OR REPLACE INTO outreach VALUES(1,?)").run(JSON.stringify(value));
  }

  expireRequests(before: number) {
    return this.#db.prepare(`DELETE FROM conversations
      WHERE json_extract(data, '$.status') IN ('open', 'dismissed') AND json_extract(data, '$.at') <= ?`).run(before).changes > 0;
  }

  // Only earlier versions added rows here, one for each account.
  repliesStopped(id: string) {
    return Boolean(this.#db.prepare("SELECT 1 FROM group_stops WHERE id=?").get(id));
  }

  lastAttempt(prefix: string) {
    return Number(this.#db.prepare("SELECT MAX(at) AS at FROM deliveries WHERE key LIKE ?").get(prefix + "%")?.at ?? 0);
  }

  // When the latest sends happened, newest first.
  latestOutreach(count: number) {
    return this.#db.prepare("SELECT at FROM deliveries WHERE key LIKE 'outreach-%' ORDER BY at DESC LIMIT ?").all(count)
      .map(row => Number(row.at));
  }

  releaseFailed(key: string) {
    this.#db.prepare("DELETE FROM deliveries WHERE key=? AND status='failed'").run(key);
  }

  claimOutreach(key: string, label: string, at: number, limit: number) {
    return this.#db.prepare(`INSERT OR IGNORE INTO deliveries(key,label,at,status)
      SELECT ?,?,?,'pending' WHERE (${outreachAttempts}) < ?`)
      .run("outreach-" + key, label, at, at, limit).changes === 1;
  }

  consent(): string | undefined {
    const row = this.#db.prepare("SELECT binding FROM email_consent WHERE id=1").get();
    return row ? String(row.binding) : undefined;
  }

  setConsent(binding?: string) {
    if (binding) this.#db.prepare("INSERT OR REPLACE INTO email_consent(id,binding) VALUES(1,?)").run(binding);
    else this.#db.exec("DELETE FROM email_consent");
  }

  // Avoid fetching a fresh job description when no writing slot is available.
  canReserveDraft(id: string, at: number, limit: number) {
    return Boolean(this.#db.prepare(`SELECT 1 WHERE ${availableDraft}`).get(id, at - 86_400_000, limit));
  }

  // Check again and reserve in one statement before any provider call.
  reserveDraft(id: string, at: number, limit: number) {
    return this.#db.prepare(`INSERT INTO automatic_drafts(id,at) SELECT ?,? WHERE ${availableDraft}`)
      .run(id, at, id, at - 86_400_000, limit).changes === 1;
  }

  // A transport timeout or crash is ambiguous. Keep the claim until manually reconciled.
  claim(key: string, label: string, at: number) {
    return this.#db.prepare("INSERT OR IGNORE INTO deliveries(key,label,at,status) VALUES(?,?,?,'pending')")
      .run(key, label, at).changes === 1;
  }

  recordDelivery(key: string, status: "confirmed" | "simulated" | "unknown" | "failed", receipt?: string) {
    const { changes } = this.#db.prepare("UPDATE deliveries SET status=?,receipt=? WHERE key=? AND status='pending'")
      .run(status, receipt ?? null, key);
    // A lost result can already be on record.
    if (changes !== 1 && status !== "unknown") throw new Error("Kite has no open delivery to record this result for.");
  }

  deliveries() {
    return this.#db.prepare("SELECT key,label,at,status FROM deliveries ORDER BY rowid DESC LIMIT 50").all().map(row =>
      ({ key: String(row.key), label: String(row.label), at: Number(row.at), status: String(row.status) }));
  }
}
