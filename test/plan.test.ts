import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { ask } from '../server/assistant.ts';
import { setState } from '../server/db.ts';
import { addMessage, createTask, upsertConversation } from '../server/engine.ts';
import { saveNote } from '../server/notes.ts';
import { dayPlan, remindPlan } from '../server/plan.ts';
import { setClock } from '../server/time.ts';
import { reminders, setTodo } from '../server/todo.ts';

let clock = new Date('2027-01-06T10:02:00'); setClock(() => clock);
const make = () => { const a = createApp({ dataDir: mkdtempSync(join(tmpdir(), 'opspilot-')), port: 1, dbPath: ':memory:' }); setState(a.db, 'myNames', ['Sam']); return a; };
const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
const view = (a: ReturnType<typeof make>) => dayPlan(a.db).slots.map((s) => `${hm(s.from)}-${hm(s.to)} ${s.title}`);

test('the day is planned around messages first, meetings, lunch and breaks, and changes with new replies', async () => {
  const a = make(); const c = upsertConversation(a.db, { connector: 'whatsapp', externalId: 'Ops', name: 'Ops', isGroup: true });
  let n = 0; const say = (body: string, sentAt = clock) => addMessage(a.db, c, { externalId: `${n++}`, sender: 'Leo', isMe: false, body, sentAt: sentAt.toISOString() })!;
  assert.deepEqual(view(a), ['13:00-13:45 Lunch'].slice(1)); assert.match((await ask(a.db, a.ai, 'Plan my day')).text, /You are free/);
  const add = (title: string, minutes: number, deadline: string) => { const id = createTask(a.db, { title, owner: 'Sam', deadline }, 'You'); const t = a.db.get<{ title: string; status: string; owner: string; deadline: string; priority: string }>('SELECT * FROM tasks WHERE id=?', id)!; saveNote(a.db, `task:${id}`, { minutes, basis: [t.title, t.status, t.owner, t.deadline, t.priority].join('|'), by: 'ai' }); return id; };
  const one = add('Write report', 60, '2027-01-06'); add('Check bills', 60, '2027-01-07'); createTask(a.db, { title: 'Get key', owner: 'Leo', status: 'Waiting for Vendor', next_follow_up: '2027-01-06' }, 'You');
  assert.deepEqual(view(a), ['10:05-10:15 Follow up with Leo: Get key', '10:15-11:15 Write report', '11:15-12:15 Check bills']);
  assert.equal(hm(dayPlan(a.db).freeFrom!), '12:15');
  const yesterday = new Date('2027-01-05T18:00:00'); say('Demo call tomorrow at 11 am with the client', yesterday); say('The 3 pm meeting today is cancelled'); say('I missed your call at 9'); // Only the first is a real appointment.
  assert.deepEqual(view(a), ['10:05-10:15 Follow up with Leo: Get key', '11:00-11:30 Demo call tomorrow at 11 am with the client', '11:30-12:30 Write report', '13:00-13:45 Lunch', '13:45-14:45 Check bills']);
  clock = new Date('2027-01-06T10:52:00'); remindPlan(a.db); remindPlan(a.db); assert.equal(reminders(a.db).due.length, 2); assert.ok(reminders(a.db).due.some((r) => /^At 11:00: Demo call/.test(r.title)));
  setTodo(a.db, `do:${one}`, true); assert.ok(!view(a).some((s) => /report/.test(s))); assert.equal(dayPlan(a.db).done, 1);
  saveNote(a.db, 'event:1', { verdict: 'ignore' }); assert.ok(!view(a).some((s) => /Demo/.test(s)));
  clock = new Date('2027-01-06T19:30:00'); assert.equal(dayPlan(a.db).date, '2027-01-07'); assert.match(view(a)[0], /^10:00-/);
});
test('work that does not fit is left for another day', () => {
  clock = new Date('2027-01-06T17:00:00'); const a = make(); for (let i = 0; i < 9; i++) createTask(a.db, { title: `Job ${i}`, owner: 'Sam', deadline: '2027-01-06' }, 'You');
  const p = dayPlan(a.db); assert.ok(p.slots.some((s) => s.title === 'Break')); assert.equal(p.slots.filter((s) => s.kind === 'task').length + p.moved, 9); assert.ok(p.moved > 0); assert.ok(p.slots.at(-1)!.to <= new Date('2027-01-06T19:00:00').toISOString());
});
test('the questions offered on the Agent page are answered without an AI key', async () => {
  clock = new Date('2027-01-06T10:02:00'); const a = make();
  createTask(a.db, { title: 'Send the invoice', owner: 'Sam', deadline: '2027-01-06' }, 'You'); createTask(a.db, { title: 'Tidy the wiki', owner: 'Sam', deadline: '2027-02-20' }, 'You'); createTask(a.db, { title: 'Get key', owner: 'Leo', status: 'Waiting for Vendor', next_follow_up: '2027-01-20' }, 'You');
  const says = async (q: string) => (await ask(a.db, a.ai, q)).text;
  assert.match(await says('What should I do first?'), /^Only think about this:\n- Send the invoice$/); assert.match(await says('Make my list simpler'), /Send the invoice/);
  const wait = await says('What can safely wait until tomorrow?'); assert.match(wait, /Tidy the wiki/); assert.doesNotMatch(wait, /invoice/); assert.match(await says("Who hasn't replied to me?"), /waiting on:\n- Get key/);
});
