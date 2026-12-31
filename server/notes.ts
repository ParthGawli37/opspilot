import { type Db, getSettings } from './db.ts';
import { extractWithRules } from './extract-rules.ts';
import { addDays, daysBetween, localDate, nowIso, today } from './time.ts';
import type { TaskView } from './types.ts';
import { openTasks, proposals } from './views.ts';

/** The agent's opinion of one task or suggestion. It never changes the task itself, and the user can overrule it. */
export type Verdict = 'today' | 'later' | 'ignore' | 'accept' | 'ask';
export interface Step { text: string; done: boolean }
export interface Note { key: string; verdict: Verdict; meaning: string; why: string; steps: Step[]; minutes: number | null; show_on: string | null; basis: string; by: 'ai' | 'rules' | 'You'; at: string }
type Row = Omit<Note, 'steps'> & { steps: string };
const open = (r: Row): Note => ({ ...r, steps: JSON.parse(r.steps) });

export const allNotes = (db: Db): Map<string, Note> => new Map(db.all<Row>('SELECT * FROM notes').map((r) => [r.key, open(r)]));
export const noteFor = (db: Db, key: string): Note | undefined => { const r = db.get<Row>('SELECT * FROM notes WHERE key=?', key); return r && open(r); };
export const stepsOf = (db: Db, taskId: number): Step[] => noteFor(db, `task:${taskId}`)?.steps ?? [];
export function saveNote(db: Db, key: string, n: Partial<Omit<Note, 'key' | 'at'>>): void {
  const x = { verdict: 'today', meaning: '', why: '', steps: [], minutes: null, show_on: null, basis: '', by: 'You', ...noteFor(db, key), ...n } as Note;
  db.run(`INSERT INTO notes(key,verdict,meaning,why,steps,minutes,show_on,basis,by,at) VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET verdict=excluded.verdict,meaning=excluded.meaning,why=excluded.why,steps=excluded.steps,minutes=excluded.minutes,show_on=excluded.show_on,basis=excluded.basis,by=excluded.by,at=excluded.at`,
  key, x.verdict, x.meaning, x.why, JSON.stringify(x.steps), x.minutes, x.show_on, x.basis, x.by, nowIso());
}

/** An opinion only holds while the facts it was based on do. */
export const taskBasis = (t: Pick<TaskView, 'title' | 'status' | 'owner' | 'deadline' | 'priority'>): string => [t.title, t.status, t.owner, t.deadline, t.priority].join('|');
export const isAside = (n: Note | undefined, basis: string): boolean => !!n && n.basis === basis && (n.verdict === 'ignore' || (n.verdict === 'later' && !!n.show_on && n.show_on > today()));
/** Close deadlines stay in view whatever the agent thinks. */
export const mustShow = (t: Pick<TaskView, 'daysToDeadline'>, soonDays: number): boolean => t.daysToDeadline !== null && t.daysToDeadline >= 0 && t.daysToDeadline <= soonDays;

/** Tasks the agent, the first sort or the user has put out of sight for now. Always counted and listed on the page. */
export function setAside(db: Db, list = openTasks(db)): Map<number, Note> {
  const notes = allNotes(db); const out = new Map<number, Note>(); const { soonDays } = getSettings(db);
  for (const t of list) { const n = notes.get(`task:${t.id}`); if (isAside(n, taskBasis(t)) && (n!.by === 'You' || !mustShow(t, soonDays))) out.set(t.id, n!); }
  return out;
}

const OLD_DAYS = 14;
/** A first sort that needs no AI: old history from an imported chat, and announcements that an earlier version mistook for work. */
export function sortByRules(db: Db): number {
  const notes = allNotes(db); let n = 0;
  const judge = (messageId: number, quote: string, made: string): string | null => {
    const m = db.get<{ id: number; body: string; sender: string; is_me: number; partial: number; sent_at: string; connector: string }>('SELECT m.*,c.connector FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?', messageId);
    if (!m || (m.connector !== 'whatsapp' && m.connector !== 'gmail')) return null;
    const age = daysBetween(localDate(new Date(m.sent_at)), localDate(new Date(made)));
    if (age > OLD_DAYS) return `From an older chat. The message was already ${age} days old when OpsPilot read it.`;
    return extractWithRules(m).some((i) => i.quote.includes(quote) || quote.includes(i.quote)) ? null : 'It reads like an announcement or notes, not something to do.';
  };
  const touched = new Set(db.all<{ entity_id: number }>("SELECT DISTINCT entity_id FROM audit WHERE entity='task' AND actor='You'").map((r) => r.entity_id));
  for (const t of openTasks(db)) {
    const key = `task:${t.id}`; const basis = taskBasis(t); const old = notes.get(key);
    if (t.created_by !== 'OpsPilot' || t.external_ref || touched.has(t.id) || (old && (old.by !== 'rules' || old.basis === basis))) continue;
    const s = db.all<{ message_id: number; quote: string; method: string | null }>('SELECT s.message_id,s.quote,(SELECT method FROM extractions e WHERE e.message_id=s.message_id AND e.quote=s.quote LIMIT 1) method FROM task_sources s WHERE s.task_id=?', t.id);
    const why = s.length && !(t.deadline && t.deadline >= today()) && s.every((x) => x.method === 'rules') ? s.map((x) => judge(x.message_id, x.quote, t.created_at)) : [null];
    const aside = why.every(Boolean); saveNote(db, key, { verdict: aside ? 'ignore' : 'today', why: aside ? why[0]! : '', basis, by: 'rules', show_on: null }); n++;
  }
  for (const p of proposals(db)) {
    const key = `proposal:${p.id}`; if (notes.has(key)) continue;
    const by = p.message_id && p.quote ? db.get<{ method: string }>('SELECT method FROM extractions WHERE message_id=? AND quote=?', p.message_id, p.quote)?.method : null;
    const why = by === 'rules' ? judge(p.message_id!, p.quote!, p.created_at) : null;
    saveNote(db, key, { verdict: why ? 'ignore' : 'ask', why: why ?? '', by: 'rules' }); n++;
  }
  return n;
}
export const laterDate = (days: number): string => addDays(today(), Math.min(30, Math.max(1, Math.round(days))));
