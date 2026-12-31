import { type Db, getSettings } from './db.ts';
import { followUpDate, isOpen, isWaiting, unansweredQuestions, updateTask } from './engine.ts';
import { clip } from './text.ts';
import { addDays, now, nowIso, today } from './time.ts';
import type { Task } from './types.ts';
import { allNotes, isAside, mustShow, taskBasis } from './notes.ts';
import { openTasks } from './views.ts';

export interface Todo { key: string; kind: 'do' | 'chase' | 'reply' | 'assign'; title: string; why: string; taskId: number | null; messageId: number | null; done: boolean; meaning?: string; step?: string | null; minutes?: number | null }
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Builds today's list from open work. It is worked out fresh each time, so it is always current. */
export function todos(db: Db): Todo[] {
  const s = getSettings(db); const me = s.myNames[0] ?? 'You'; const t0 = today(); const soon = addDays(t0, s.soonDays);
  const out: (Todo & { rank: number })[] = [];
  const notes = allNotes(db);
  for (const t of openTasks(db)) {
    const left = t.daysToDeadline; const note = notes.get(`task:${t.id}`);
    if (isAside(note, taskBasis(t)) && (note!.by === 'You' || !mustShow(t, s.soonDays))) continue;
    const why = left !== null && left < 0 ? `${days(-left)} late` : left === 0 ? 'Due today' : left !== null && left <= s.soonDays ? `Due in ${days(left)}` : '';
    const base = { taskId: t.id, messageId: null, done: false, meaning: note?.meaning, step: note?.steps.find((x) => !x.done)?.text ?? null, minutes: note?.minutes, rank: (note?.by === 'ai' && note.verdict === 'today' ? -40 : 0) + Math.max(-20, left ?? 30) - (t.priority === 'urgent' ? 20 : t.priority === 'high' ? 5 : 0) };
    const chaseNow = !!t.next_follow_up && t.next_follow_up <= t0;
    if ((isWaiting(t.status) || t.status === 'Blocked') && t.owner !== me) {
      if (t.status === 'Blocked' && t.dependsOn.some((d) => !d.done)) continue; // Chasing the work it waits on is the useful step.
      if (chaseNow || (left !== null && left < 0)) out.push({ ...base, key: `chase:${t.id}`, kind: 'chase', title: `Follow up with ${t.owner ?? t.vendor ?? 'whoever can clear this'}: ${t.title}`, why: why || `Waiting ${days(t.waitingDays)}` });
    } else if (t.owner && t.owner !== me) {
      if (chaseNow) out.push({ ...base, key: `chase:${t.id}`, kind: 'chase', title: `Check with ${t.owner}: ${t.title}`, why: why || 'Follow-up due' });
    } else if (!t.owner) out.push({ ...base, key: `assign:${t.id}`, kind: 'assign', title: `Decide who owns: ${t.title}`, why: why || 'Nobody owns this' });
    else if ((t.deadline && t.deadline <= soon) || chaseNow || t.priority === 'urgent' || t.priority === 'high') out.push({ ...base, key: `do:${t.id}`, kind: 'do', title: t.title, why: why || (t.priority === 'urgent' ? 'Urgent' : t.priority === 'high' ? 'High priority' : `Open ${days(t.waitingDays)}`) });
  }
  for (const q of unansweredQuestions(db)) out.push({ key: `reply:${q.id}`, kind: 'reply', title: `Reply to ${q.sender}: ${clip(q.quote, 120)}`, why: q.hours < 48 ? `Asked ${q.hours} hours ago` : `Asked ${days(Math.floor(q.hours / 24))} ago`, taskId: null, messageId: q.message_id, done: false, rank: 1 });
  const ticked = db.all<{ key: string; title: string; task_id: number | null; message_id: number | null }>('SELECT key,title,task_id,message_id FROM todo_done WHERE date=? ORDER BY rowid DESC', t0);
  const gone = new Set(ticked.map((d) => d.key));
  return [...out.filter((t) => !gone.has(t.key)).sort((a, b) => a.rank - b.rank).map(({ rank: _, ...t }) => t),
    ...ticked.map((d): Todo => ({ key: d.key, kind: d.key.split(':')[0] as Todo['kind'], title: d.title, why: '', taskId: d.task_id, messageId: d.message_id, done: true }))];
}

/** Ticking does the matching thing: finishes the user's own task, restarts the clock on a follow-up, or closes a question. */
export function setTodo(db: Db, key: string, done: boolean): void {
  const kind = key.split(':')[0]; const id = Number(key.split(':')[1]); const t0 = today();
  db.tx(() => {
    if (done) {
      const item = todos(db).find((t) => t.key === key && !t.done); if (!item) throw new Error('That is no longer on the list.');
      if (kind === 'assign') throw new Error('Open the task and choose an owner. It then leaves the list.');
      const t = item.taskId ? db.get<Task>('SELECT * FROM tasks WHERE id=?', item.taskId)! : null; let undo = '{}';
      if (kind === 'do') { undo = JSON.stringify({ status: t!.status }); updateTask(db, id, { status: 'Completed' }, 'You', 'Ticked on the to-do list.'); }
      if (kind === 'chase') { undo = JSON.stringify({ next_follow_up: t!.next_follow_up }); updateTask(db, id, { next_follow_up: followUpDate(db, { ...t!, deadline: null }) }, 'You', 'Followed up.'); }
      if (kind === 'reply') { db.update('extractions', id, { dismissed: 1 }); db.audit('You', 'marked a question as answered', 'extraction', id, item.title); }
      db.insert('todo_done', { date: t0, key, title: item.title, task_id: item.taskId, message_id: item.messageId, undo });
    } else {
      const d = db.get<{ undo: string }>('SELECT undo FROM todo_done WHERE date=? AND key=?', t0, key); if (!d) return;
      if (kind === 'reply') { db.update('extractions', id, { dismissed: 0 }); db.audit('You', 'reopened a question', 'extraction', id); }
      else updateTask(db, id, JSON.parse(d.undo), 'You', 'Unticked on the to-do list.');
      db.run('DELETE FROM todo_done WHERE date=? AND key=?', t0, key);
    }
  });
  remind(db);
}

export interface Reminder { id: number; key: string; title: string; due_at: string; task_id: number | null; message_id: number | null }
/** Keeps reminders in step with the work: adds new ones, and clears those whose reason has gone. */
export function remind(db: Db): void {
  const s = getSettings(db); const t0 = today(); const at = nowIso(); const want = new Map<string, Omit<Reminder, 'id' | 'key' | 'due_at'>>();
  const notes = allNotes(db);
  for (const t of openTasks(db)) {
    const n = notes.get(`task:${t.id}`); if (isAside(n, taskBasis(t)) && (n!.by === 'You' || !mustShow(t, s.soonDays))) continue;
    const left = t.daysToDeadline; const who = t.owner ? ` (${t.owner})` : '';
    if (left !== null && left <= s.soonDays) want.set(`due:${t.id}:${t.deadline}:${left < 0 ? 'late' : left === 0 ? 'today' : 'soon'}`, { title: `${left < 0 ? 'Overdue' : left === 0 ? 'Due today' : `Due in ${days(left)}`}: ${t.title}${who}`, task_id: t.id, message_id: null });
    else if (t.next_follow_up && t.next_follow_up <= t0 && !(t.status === 'Blocked' && t.dependsOn.some((d) => !d.done))) want.set(`follow:${t.id}:${t.next_follow_up}`, { title: `Time to follow up: ${t.title}${who}`, task_id: t.id, message_id: null });
  }
  for (const q of unansweredQuestions(db)) want.set(`question:${q.id}`, { title: `${q.sender} is waiting for a reply: ${clip(q.quote, 100)}`, task_id: null, message_id: q.message_id });
  for (const r of db.all<{ id: number; key: string }>("SELECT id,key FROM reminders WHERE state='open' AND key NOT LIKE 'mine:%' AND key NOT LIKE 'plan:%' AND key NOT LIKE 'event:%'")) if (!want.has(r.key)) db.update('reminders', r.id, { state: 'cleared' });
  for (const [key, r] of want) db.run(`INSERT INTO reminders(key,title,task_id,message_id,due_at,state) VALUES(?,?,?,?,?,'open')
    ON CONFLICT(key) DO UPDATE SET title=excluded.title, state=CASE WHEN state='cleared' THEN 'open' ELSE state END`, key, r.title, r.task_id, r.message_id, at);
}
export function reminders(db: Db): { due: Reminder[]; next: Omit<Reminder, 'id' | 'key' | 'message_id'>[] } {
  const at = nowIso(); const t0 = today();
  const later = db.all<Reminder>("SELECT id,key,title,due_at,task_id,message_id FROM reminders WHERE state='open' AND due_at>? ORDER BY due_at", at);
  const coming = openTasks(db).flatMap((t) => [
    ...(t.next_follow_up && t.next_follow_up > t0 && isOpen(t) ? [{ title: `Follow up: ${t.title}`, due_at: t.next_follow_up, task_id: t.id }] : []),
    ...(t.deadline && t.deadline > t0 ? [{ title: `Deadline: ${t.title}`, due_at: t.deadline, task_id: t.id }] : [])]);
  return {
    due: db.all<Reminder>("SELECT id,key,title,due_at,task_id,message_id FROM reminders WHERE state='open' AND due_at<=? ORDER BY due_at DESC, id DESC", at),
    next: [...later.map((r) => ({ title: r.title, due_at: r.due_at, task_id: r.task_id })), ...coming].sort((a, b) => a.due_at.localeCompare(b.due_at)).slice(0, 8),
  };
}
export function snooze(db: Db, id: number, hours: number | null): void {
  const r = db.get<{ title: string }>('SELECT title FROM reminders WHERE id=?', id); if (!r) throw new Error('That reminder no longer exists.');
  db.update('reminders', id, hours === null ? { state: 'dismissed' } : { due_at: new Date(now().getTime() + hours * 3_600_000).toISOString() });
  db.audit('You', hours === null ? 'dismissed a reminder' : 'snoozed a reminder', 'reminder', id, r.title);
}
