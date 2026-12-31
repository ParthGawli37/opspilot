import { type ProviderId, PROVIDERS } from './providers.ts';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { nowIso } from './time.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS secrets(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, description TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS vendors(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, aliases TEXT NOT NULL DEFAULT '',
  contact_name TEXT, email TEXT, phone TEXT, website TEXT, notes TEXT NOT NULL DEFAULT '', follow_up_days INTEGER);
CREATE TABLE IF NOT EXISTS vendor_projects(
  vendor_id INTEGER NOT NULL REFERENCES vendors(id), project_id INTEGER NOT NULL REFERENCES projects(id),
  PRIMARY KEY(vendor_id, project_id));
CREATE TABLE IF NOT EXISTS people(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, email TEXT,
  role TEXT NOT NULL DEFAULT 'unknown', vendor_id INTEGER REFERENCES vendors(id));
CREATE TABLE IF NOT EXISTS conversations(
  id INTEGER PRIMARY KEY, connector TEXT NOT NULL, external_id TEXT NOT NULL, name TEXT NOT NULL,
  is_group INTEGER NOT NULL DEFAULT 0, vendor_id INTEGER REFERENCES vendors(id),
  project_id INTEGER REFERENCES projects(id), url TEXT, UNIQUE(connector, external_id));
CREATE TABLE IF NOT EXISTS messages(
  id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL REFERENCES conversations(id),
  external_id TEXT NOT NULL, sender TEXT NOT NULL, sender_email TEXT, is_me INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL, sent_at TEXT NOT NULL, partial INTEGER NOT NULL DEFAULT 0,
  processed_by TEXT, attempts INTEGER NOT NULL DEFAULT 0, received_at TEXT NOT NULL,
  UNIQUE(conversation_id, external_id));
CREATE INDEX IF NOT EXISTS messages_time ON messages(conversation_id, sent_at);
CREATE TABLE IF NOT EXISTS documents(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL,
  size INTEGER NOT NULL, state TEXT NOT NULL, message_id INTEGER REFERENCES messages(id),
  vendor_id INTEGER REFERENCES vendors(id), project_id INTEGER REFERENCES projects(id), added_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT 'task',
  status TEXT NOT NULL DEFAULT 'New', priority TEXT NOT NULL DEFAULT 'normal',
  project_id INTEGER REFERENCES projects(id), vendor_id INTEGER REFERENCES vendors(id),
  owner TEXT, blocked_person TEXT, deadline TEXT, next_follow_up TEXT, confidence REAL,
  created_by TEXT NOT NULL, external_ref TEXT UNIQUE, external_url TEXT, external_state TEXT,
  waiting_since TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, completed_at TEXT);
CREATE TABLE IF NOT EXISTS task_dependencies(
  task_id INTEGER NOT NULL REFERENCES tasks(id), depends_on_id INTEGER NOT NULL REFERENCES tasks(id),
  PRIMARY KEY(task_id, depends_on_id), CHECK(task_id <> depends_on_id));
CREATE TABLE IF NOT EXISTS milestones(
  id INTEGER PRIMARY KEY, vendor_id INTEGER NOT NULL REFERENCES vendors(id), title TEXT NOT NULL,
  keywords TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'Not started', position INTEGER NOT NULL,
  evidence_message_id INTEGER REFERENCES messages(id), updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS extractions(
  id INTEGER PRIMARY KEY, message_id INTEGER NOT NULL REFERENCES messages(id), type TEXT NOT NULL,
  title TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', quote TEXT NOT NULL, confidence REAL NOT NULL,
  method TEXT NOT NULL, task_id INTEGER REFERENCES tasks(id), original_type TEXT, dismissed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS task_sources(
  task_id INTEGER NOT NULL REFERENCES tasks(id), message_id INTEGER NOT NULL REFERENCES messages(id),
  quote TEXT NOT NULL, confidence REAL, PRIMARY KEY(task_id, message_id, quote));
CREATE TABLE IF NOT EXISTS proposals(
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, payload TEXT NOT NULL,
  task_id INTEGER REFERENCES tasks(id), milestone_id INTEGER REFERENCES milestones(id),
  message_id INTEGER REFERENCES messages(id), quote TEXT, confidence REAL,
  state TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL, decided_at TEXT);
CREATE TABLE IF NOT EXISTS drafts(
  id INTEGER PRIMARY KEY, task_id INTEGER REFERENCES tasks(id), vendor_id INTEGER REFERENCES vendors(id),
  recipient TEXT, tone TEXT NOT NULL, body TEXT NOT NULL, method TEXT NOT NULL, created_at TEXT NOT NULL, copied_at TEXT);
CREATE TABLE IF NOT EXISTS escalations(
  id INTEGER PRIMARY KEY, vendor_id INTEGER REFERENCES vendors(id), task_id INTEGER REFERENCES tasks(id),
  note TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS research(
  id INTEGER PRIMARY KEY, task_id INTEGER REFERENCES tasks(id), question TEXT NOT NULL,
  answer TEXT NOT NULL, sources TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reminders(
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, title TEXT NOT NULL, task_id INTEGER REFERENCES tasks(id),
  message_id INTEGER REFERENCES messages(id), due_at TEXT NOT NULL, state TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS todo_done(
  date TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, task_id INTEGER, message_id INTEGER, undo TEXT NOT NULL, PRIMARY KEY(date, key));
CREATE TABLE IF NOT EXISTS notes(
  key TEXT PRIMARY KEY, verdict TEXT NOT NULL, meaning TEXT NOT NULL, why TEXT NOT NULL, steps TEXT NOT NULL, minutes INTEGER,
  show_on TEXT, basis TEXT NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports(date TEXT PRIMARY KEY, data TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  entity TEXT, entity_id INTEGER, detail TEXT NOT NULL DEFAULT '');

-- The audit log and source messages can only be added to. The database itself refuses anything else.
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS messages_no_delete BEFORE DELETE ON messages BEGIN SELECT RAISE(ABORT, 'source messages cannot be deleted'); END;
CREATE TRIGGER IF NOT EXISTS messages_no_edit BEFORE UPDATE OF body, sender, sent_at ON messages BEGIN SELECT RAISE(ABORT, 'source messages cannot be edited'); END;
`;

export type Param = SQLInputValue | undefined;

export class Db {
  raw: DatabaseSync;
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.raw = new DatabaseSync(path);
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    this.raw.exec(SCHEMA);
  }
  all<T>(sql: string, ...p: Param[]): T[] {
    return this.raw.prepare(sql).all(...p.map((x) => x ?? null)) as T[];
  }
  get<T>(sql: string, ...p: Param[]): T | undefined {
    return this.raw.prepare(sql).get(...p.map((x) => x ?? null)) as T | undefined;
  }
  run(sql: string, ...p: Param[]): { id: number; changes: number } {
    const r = this.raw.prepare(sql).run(...p.map((x) => x ?? null));
    return { id: Number(r.lastInsertRowid), changes: Number(r.changes) };
  }
  /** Column names come from code or a zod-checked object, never straight from a request. */
  insert(table: string, row: Record<string, Param>): number {
    const k = Object.keys(row);
    return this.run(`INSERT INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...Object.values(row)).id;
  }
  update(table: string, id: number, row: Record<string, Param>): void {
    const k = Object.keys(row);
    if (k.length) this.run(`UPDATE ${table} SET ${k.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...Object.values(row), id);
  }
  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN');
    try { const r = fn(); this.raw.exec('COMMIT'); return r; }
    catch (e) { this.raw.exec('ROLLBACK'); throw e; }
  }
  audit(actor: string, action: string, entity: string | null, entityId: number | null, detail = ''): void {
    this.insert('audit', { at: nowIso(), actor, action, entity, entity_id: entityId, detail });
  }
}

/** Which panels sit on the dashboard, in order, with a width in twelfths and a height in pixels (null fits the content). The rest sit in the navigation bar. */
export interface Layout { screen: { id: string; w: number; h: number | null }[]; nav: string[]; small?: { id: string; w: number; h: number | null; at: number; lent?: { id: string; w: number } }[] }
export interface Settings {
  myNames: string[]; autoCreateConfidence: number; reportHour: number; replyHours: number;
  dayFirst: boolean; useAi: boolean;
  /** Which company's AI to use. `model` is Claude's; the others are in `models`. */
  provider: ProviderId; model: string; models: Partial<Record<ProviderId, string>>;
  /** Lets AI apps on this computer read OpsPilot. */
  mcpOn: boolean;
  /** The agent sorts and explains in the background. */
  agentOn: boolean;
  /** `day` holds the working hours the planner fills. `speak` reads answers aloud, and `voiceLang` is the language spoken to it. */
  day: { start: string; end: string; lunch: string };
  speak: boolean; voiceLang: 'english' | 'hindi' | 'marathi'; gmailQuery: string;
  whatsappChats: string[]; whatsappAcceptedRisk: boolean;
  layout: Layout | null;
  /** Business days before chasing something that is waiting, by priority. */
  followUpDays: { urgent: number; high: number; normal: number; low: number };
  /** How many days ahead counts as due soon. */
  soonDays: number;
}
export const DEFAULT_SETTINGS: Settings = {
  myNames: [], autoCreateConfidence: 0.6, reportHour: 8, replyHours: 4, dayFirst: true,
  useAi: true, provider: 'claude', model: PROVIDERS.claude.model, models: {}, mcpOn: false, agentOn: true, day: { start: '10:00', end: '19:00', lunch: '13:00' }, speak: true, voiceLang: 'english',
  gmailQuery: 'newer_than:14d -category:promotions -category:social',
  whatsappChats: [], whatsappAcceptedRisk: false, layout: null,
  followUpDays: { urgent: 1, high: 1, normal: 2, low: 5 }, soonDays: 2,
};
export function getSettings(db: Db): Settings {
  const rows = db.all<{ key: string; value: string }>('SELECT key,value FROM settings');
  const saved = Object.fromEntries(rows.filter((r) => r.key in DEFAULT_SETTINGS).map((r) => [r.key, JSON.parse(r.value)]));
  return { ...DEFAULT_SETTINGS, ...saved };
}
export function getState<T>(db: Db, key: string): T | null {
  const r = db.get<{ value: string }>('SELECT value FROM settings WHERE key=?', key);
  return r ? (JSON.parse(r.value) as T) : null;
}
export function setState(db: Db, key: string, value: unknown): void {
  db.run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}
