import * as chrono from 'chrono-node';
import { type Db, getSettings } from './db.ts';
import { noteFor } from './notes.ts';
import { clip } from './text.ts';
import { addDays, localDate, now, nowIso } from './time.ts';
import { type Todo, todos } from './todo.ts';

export interface Slot { from: string; to: string; kind: 'task' | 'messages' | 'fixed' | 'break'; title: string; note: string; items: Todo[]; messageId: number | null; key: string | null }
export interface DayPlan { date: string; slots: Slot[]; done: number; focusMinutes: number; freeFrom: string | null; moved: number }

const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}`);
const plus = (d: Date, min: number) => new Date(d.getTime() + min * 60_000);
const round5 = (d: Date) => new Date(Math.ceil(d.getTime() / 300_000) * 300_000);
const MEET = /\b(meeting|call|meet|demo|stand-?up|sync|interview|presentation|visit|appointment)\b/i;
const OFF = /\b(cancel|cancelled|canceled|postponed?|not (happening|possible)|no (meeting|call)|missed|rescheduled?)\b/i;

/** Meetings and calls that messages mention with a clear time, plus the user's own timed reminders. */
export function fixedEvents(db: Db, date: string): { start: Date; title: string; note: string; messageId: number | null; key: string }[] {
  const out: ReturnType<typeof fixedEvents> = []; const parser = getSettings(db).dayFirst ? chrono.en.GB : chrono.en;
  for (const m of db.all<{ id: number; body: string; sender: string; sent_at: string; name: string }>(`SELECT m.id,m.body,m.sender,m.sent_at,c.name FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.connector IN ('whatsapp','gmail') AND m.sent_at>=? ORDER BY m.sent_at DESC LIMIT 1500`, at(addDays(date, -7), '00:00').toISOString())) {
    for (const s of m.body.split(/\n+|(?<=[.!?])\s+/)) {
      if (s.length > 240 || !MEET.test(s) || OFF.test(s)) continue;
      const hit = parser.parse(s, new Date(m.sent_at), { forwardDate: true }).find((x) => x.start.isCertain('hour')); if (!hit) continue;
      const start = hit.start.date(); if (localDate(start) !== date || start <= new Date(m.sent_at)) continue;
      const key = `event:${m.id}`; if (noteFor(db, key)?.verdict === 'ignore' || out.some((e) => Math.abs(e.start.getTime() - start.getTime()) < 15 * 60_000)) continue;
      out.push({ start, title: clip(s.trim(), 90), note: `${m.sender} in ${m.name}`, messageId: m.id, key }); break;
    }
  }
  for (const r of db.all<{ id: number; title: string; due_at: string }>("SELECT id,title,due_at FROM reminders WHERE state='open' AND key LIKE 'mine:%'")) if (localDate(new Date(r.due_at)) === date) out.push({ start: new Date(r.due_at), title: r.title, note: 'Your reminder', messageId: null, key: `reminder:${r.id}` });
  return out.sort((a, b) => a.start.getTime() - b.start.getTime());
}

/** Lays the to-do list out over the rest of the day. It is worked out fresh each time, so a new reply, a finished task or a changed deadline reshapes it at once. */
export function dayPlan(db: Db): DayPlan {
  const { day } = getSettings(db); const t = now(); let date = localDate(t); const all = todos(db); const done = all.filter((x) => x.done).length;
  if (t >= at(date, day.end)) date = addDays(date, 1);
  const end = at(date, day.end); const opens = at(date, day.start); let clock = round5(t > opens ? t : opens);
  const events = fixedEvents(db, date).filter((e) => plus(e.start, 30) > t).map((e) => ({ ...e, end: plus(e.start, e.messageId ? 30 : 10) }));
  const lunch = at(date, day.lunch); if (plus(lunch, 45) > clock && lunch < end) events.push({ start: lunch, end: plus(lunch, 45), title: 'Lunch', note: '', messageId: null, key: 'lunch' });
  events.sort((a, b) => a.start.getTime() - b.start.getTime());
  const list = all.filter((x) => !x.done); const quick = list.filter((x) => x.kind !== 'do'); const deep = list.filter((x) => x.kind === 'do');
  // Messages go first: other people can get on with it while the user works.
  const work: { items: Todo[]; min: number; kind: 'task' | 'messages' }[] = [];
  if (quick.length) work.push({ items: quick.slice(0, 6), min: Math.min(30, Math.max(10, Math.min(6, quick.length) * 5)), kind: 'messages' });
  for (const x of deep.slice(0, 5)) work.push({ items: [x], min: Math.ceil(Math.min(90, Math.max(10, x.minutes ?? 30)) / 5) * 5, kind: 'task' });
  if (quick.length > 6) work.push({ items: quick.slice(6, 12), min: Math.min(30, (Math.min(12, quick.length) - 6) * 5), kind: 'messages' });
  const slots: Slot[] = []; const show = (d: Date) => d.toISOString(); let run = 0, focus = 0, placed = 0, lastWork: Date | null = null;
  const fixed = () => { while (events.length && events[0].start <= clock) { const e = events.shift()!; slots.push({ from: show(e.start), to: show(e.end), kind: e.key === 'lunch' ? 'break' : 'fixed', title: e.title, note: e.note, items: [], messageId: e.messageId, key: e.key }); if (e.end > clock) clock = e.end; run = 0; } };
  for (const w of work) {
    fixed();
    if (run >= 80) { slots.push({ from: show(clock), to: show(plus(clock, 10)), kind: 'break', title: 'Break', note: '', items: [], messageId: null, key: null }); clock = plus(clock, 10); run = 0; fixed(); }
    while (events.length && plus(clock, w.min) > events[0].start) { clock = events[0].start; fixed(); } // Too long to fit before the next fixed thing, so it goes after it.
    if (plus(clock, w.min) > end) break;
    slots.push({ from: show(clock), to: show(plus(clock, w.min)), kind: w.kind, title: w.kind === 'messages' ? (w.items.length === 1 ? w.items[0].title : `Messages and quick decisions (${w.items.length})`) : w.items[0].title, note: w.kind === 'task' ? w.items[0].step ?? w.items[0].why : '', items: w.items, messageId: null, key: null });
    clock = plus(clock, w.min); run += w.min; focus += w.min; placed += w.items.length; lastWork = clock;
  }
  for (const e of events) if (e.key !== 'lunch') { slots.push({ from: show(e.start), to: show(e.end), kind: 'fixed', title: e.title, note: e.note, items: [], messageId: e.messageId, key: e.key }); if (!lastWork || e.end > lastWork) lastWork = e.end; }
  slots.sort((a, b) => a.from.localeCompare(b.from));
  return { date, slots, done, focusMinutes: focus, freeFrom: lastWork && lastWork < end ? show(lastWork) : null, moved: list.length - placed };
}

const clockTime = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
export function planText(db: Db): string {
  const p = dayPlan(db); const work = p.slots.filter((s) => s.kind !== 'break'); const which = p.date === localDate(now()) ? 'today' : 'tomorrow';
  if (!work.length) return `Nothing is planned for ${which}. You are free.`;
  return `Your plan for ${which}:\n${p.slots.map((s) => `- ${clockTime(s.from)} ${s.title}`).join('\n')}${p.freeFrom ? `\nYou are free from ${clockTime(p.freeFrom)}.` : ''}${p.moved > 0 ? ` ${p.moved} more can wait for another day.` : ''}`;
}

/** One note when the day starts, and one ten minutes before anything with a fixed time. */
export function remindPlan(db: Db): void {
  const t = now(); const today = localDate(t); const p = dayPlan(db); const want = new Map<string, { title: string; message: number | null }>();
  if (p.date === today && t >= at(today, getSettings(db).day.start) && p.slots.some((s) => s.kind === 'task' || s.kind === 'messages')) want.set(`plan:${today}`, { title: `Your day is planned${p.freeFrom ? `. You could be free from ${clockTime(p.freeFrom)}` : ''}.`, message: null });
  for (const e of fixedEvents(db, today)) if (e.messageId && e.start > t && plus(e.start, -10) <= t) want.set(`${e.key}:${e.start.toISOString()}`, { title: `At ${clockTime(e.start.toISOString())}: ${e.title}`, message: e.messageId });
  for (const r of db.all<{ id: number; key: string }>("SELECT id,key FROM reminders WHERE state='open' AND (key LIKE 'plan:%' OR key LIKE 'event:%')")) if (!want.has(r.key)) db.update('reminders', r.id, { state: 'cleared' });
  for (const [key, r] of want) if (!db.get('SELECT 1 FROM reminders WHERE key=?', key)) db.insert('reminders', { key, title: r.title, message_id: r.message, due_at: nowIso(), state: 'open' });
}
