import { DatabaseSync } from "node:sqlite";
import type { Activity, Chat, Notice, Opportunity, Scan, Settings } from "../core/model.ts";
import { settingsSchema } from "../core/model.ts";

type Records = { opportunities: Opportunity; scans: Scan; notices: Notice; activity: Activity; chat: Chat };
type Table = keyof Records;

const availableDraft = `NOT EXISTS (SELECT 1 FROM automatic_drafts WHERE id = ?)
  AND (SELECT COUNT(*) FROM automatic_drafts WHERE at > ?) < ?`;

export class Store {
  #db: DatabaseSync;

  constructor(file: string) {
    this.#db = new DatabaseSync(file, { timeout: 3000 });
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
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
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  settings(): Settings | undefined {
    const row = this.#db.prepare("SELECT data FROM settings WHERE id=1").get();
    return row ? settingsSchema.parse(JSON.parse(String(row.data))) : undefined;
  }

  configure(value: Settings) {
    const json = JSON.stringify(settingsSchema.parse(value));
    this.#db.prepare("INSERT OR REPLACE INTO settings(id,data) VALUES(1,?)").run(json);
  }

  put<T extends Table>(table: T, value: Records[T]) {
    const id = "id" in value ? value.id : crypto.randomUUID();
    this.#db.prepare(`INSERT INTO ${table}(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`)
      .run(id, JSON.stringify(value));
  }

  get<T extends Table>(table: T, id: string): Records[T] | undefined {
    const row = this.#db.prepare(`SELECT data FROM ${table} WHERE id=?`).get(id);
    return row ? JSON.parse(String(row.data)) : undefined;
  }

  list<T extends Table>(table: T, limit = -1): Records[T][] {
    return this.#db.prepare(`SELECT data FROM ${table} ORDER BY rowid DESC LIMIT ?`).all(limit)
      .map(row => JSON.parse(String(row.data)));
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

  recordDelivery(key: string, status: "confirmed" | "simulated" | "unknown", receipt?: string) {
    this.#db.prepare("UPDATE deliveries SET status=?,receipt=? WHERE key=? AND status='pending'")
      .run(status, receipt ?? null, key);
  }

  deliveries() {
    return this.#db.prepare("SELECT key,label,at,status FROM deliveries ORDER BY rowid DESC LIMIT 50").all().map(row =>
      ({ key: String(row.key), label: String(row.label), at: Number(row.at), status: String(row.status) }));
  }
}
