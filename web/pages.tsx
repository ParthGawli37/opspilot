import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { ITEM_TYPES, MILESTONE_STATUSES, TASK_STATUSES, type TaskView } from '../server/types.ts';
import type { blockerBoard, buildReport, dashboard, proposals, VendorView } from '../server/views.ts';
import type { accountView } from '../server/accounts.ts';
import type { DayPlan } from '../server/plan.ts';
import type { reminders, Todo } from '../server/todo.ts';
import { Focus } from './agent.tsx';
import { call, copy, day, DraftBox, due, Empty, Load, plural, Status, Sure, tone, TYPE_LABEL, useAct, useData, useUi, when } from './lib.tsx';

type Dash = ReturnType<typeof dashboard> & { todos: Todo[]; plan: DayPlan; reminders: ReturnType<typeof reminders> };
function Needs({ d }: { d: Dash }) {
  const { openTask, go, meta } = useUi(); const [more, setMore] = useState(false); const n = d.attention.length;
  const recs = new Map(d.recommendations.byAi ? d.recommendations.items.map((r) => [r.taskId, r]) : []);
  return n > 0 ? <div className="sheet list">{d.attention.slice(0, more ? 50 : 5).map((a) => <button key={a.task.id} className={`need ${tone(a.task.displayStatus)}`} onClick={() => openTask(a.task.id)}>
    <div><h3>{a.task.title}</h3><p className="small sub">{a.reasons.join('. ')}{a.task.project ? `. ${a.task.project}` : ''}</p></div>
    <p className="do small">{recs.get(a.task.id)?.action ?? a.next}</p></button>)}
    {n > 5 && <div className="pad"><button className="link" onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show ${n - 5} more`}</button></div>}</div>
    : <div className="sheet"><Empty>{meta.unread ? `Reading ${plural(meta.unread, 'new message')}.` : 'When a deadline, blocker or follow-up comes due, it appears here. Connect a source to get started.'} <button className="link" onClick={() => go('connections')}>Open connections</button></Empty></div>;
}
function Questions({ d }: { d: Dash }) {
  const { openMessage } = useUi();
  return <div className="sheet list">{d.questions.map((x) => <button className="item" key={x.id} onClick={() => openMessage(x.message_id)}><h3>{x.quote}</h3><div className="meta"><span>{x.sender} in {x.conversation}</span><span>{x.hours < 48 ? plural(x.hours, 'hour') : plural(Math.floor(x.hours / 24), 'day')}</span></div></button>)}{!d.questions.length && <Empty>Every question has had a reply.</Empty>}</div>;
}
function Updates({ d }: { d: Dash }) {
  const { openMessage } = useUi();
  return <div className="sheet list">{d.updates.map((u) => <button className="item" key={u.id} onClick={() => openMessage(u.message_id)}><h3>{u.title}</h3><div className="meta"><span>{TYPE_LABEL[u.type]}, {u.sender}</span><span>{when(u.sent_at)}</span></div></button>)}{!d.updates.length && <Empty>Nothing new in the last three days.</Empty>}</div>;
}
function Code({ d }: { d: Dash }) {
  const { openMessage } = useUi();
  return <div className="sheet list">{d.code.map((u) => <button className="item" key={u.id} onClick={() => openMessage(u.id)}><h3>{u.body}</h3><div className="meta"><span>{u.sender} in {u.repo}</span><span>{when(u.sent_at)}</span></div></button>)}{!d.code.length && <Empty>No commits, pull requests or failed builds in the last three days.</Empty>}</div>;
}
function Todos({ d }: { d: Dash }) {
  const { openTask, openMessage, meta } = useUi(); const { act, busy } = useAct(); const [text, setText] = useState(''); const [all, setAll] = useState(false); const done = d.todos.filter((t) => t.done).length; const show = all ? d.todos : [...d.todos.filter((t) => !t.done).slice(0, 10), ...d.todos.filter((t) => t.done).slice(0, 5)];
  const said = { do: 'Marked as done', chase: 'Noted. The next follow-up date is set.', reply: 'Marked as answered', assign: '' };
  return <div className="sheet"><div className="list">{show.map((t) => <div className={`todo${t.done ? ' done' : ''}`} key={t.key}>
    {t.kind === 'assign' ? <span className="dot" aria-hidden="true" /> : <input type="checkbox" checked={t.done} disabled={busy} aria-label={t.title} onChange={(e) => act(() => call('/todos', 'POST', { key: t.key, done: e.target.checked }), e.target.checked ? said[t.kind] : 'Back on the list')} />}
    <div><button className="link plain" onClick={() => (t.taskId ? openTask(t.taskId) : t.messageId && openMessage(t.messageId))}>{t.title}</button>{t.meaning && !t.done && <p className="small sub">{t.meaning}</p>}</div><span className={`small ${t.why.includes('late') ? 'late-text' : 'sub'}`}>{t.why}</span></div>)}
    {(all || show.length < d.todos.length) && <div className="pad"><button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${d.todos.length}`}</button></div>}
    {!d.todos.length && <Empty>Your list is clear. It fills itself from deadlines, follow-ups and unanswered questions.</Empty>}</div>
    <form className="row pad" onSubmit={(e) => { e.preventDefault(); void act(() => call('/tasks', 'POST', { title: text, owner: meta.me ?? 'You', deadline: d.today, status: 'Pending' }), 'Added for today').then((r) => r && setText('')); }}><input style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} placeholder="Add something for today" aria-label="Add something for today" /><button className="btn" disabled={!text.trim()}>Add</button>{done > 0 && <span className="small sub">{done} done today</span>}</form></div>;
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
/** The day in time slots. It is rebuilt from the latest replies every time the page updates. */
function Plan({ p }: { p: DayPlan }) {
  const { openTask, openMessage, meta } = useUi(); const { act, busy } = useAct(); const [edit, setEdit] = useState(false); const t = Date.now(); const conn = useData<{ settings: { day: { start: string; end: string; lunch: string } } }>(edit ? '/connections' : null);
  const tick = (x: Todo) => act(() => call('/todos', 'POST', { key: x.key, done: true }), 'Done. The rest of the day moved up.');
  const line = (x: Todo) => <div className="row slotline" key={x.key}>{x.kind === 'assign' ? <span className="dot" aria-hidden="true" /> : <input type="checkbox" checked={false} disabled={busy} aria-label={x.title} onChange={() => tick(x)} />}<button className="link plain" onClick={() => (x.taskId ? openTask(x.taskId) : x.messageId && openMessage(x.messageId))}>{x.title}</button></div>;
  return <div className="sheet"><p className="pad" style={{ paddingBottom: 6 }}><b>{p.freeFrom ? `Free from ${clock(p.freeFrom)}` : p.slots.some((s) => s.kind !== 'break') ? 'A full day' : 'Your day is free'}</b> <span className="sub">{day(p.date)}{p.focusMinutes ? `, ${p.focusMinutes < 60 ? plural(p.focusMinutes, 'minute') : `${Math.round(p.focusMinutes / 30) / 2} hours`} of work` : ''}{p.moved > 0 ? `. ${p.moved} left for another day` : ''}</span></p>
    <ol className="dayplan">{p.slots.map((s, i) => <li key={i} className={`${s.kind}${t >= Date.parse(s.from) && t < Date.parse(s.to) ? ' now' : ''}`}><time>{clock(s.from)}</time><div>
      {s.kind === 'messages' && s.items.length > 1 ? <><p className="small sub">Messages and quick decisions</p>{s.items.map(line)}</> : s.items.length ? line(s.items[0]) : s.messageId ? <button className="link plain" onClick={() => openMessage(s.messageId!)}>{s.title}</button> : <span className={s.kind === 'break' ? 'sub' : ''}>{s.title}</span>}
      {s.note && <p className="small sub">{s.note}{s.key?.startsWith('event:') && <> <button className="link" onClick={() => act(() => call('/plan/remove', 'POST', { key: s.key }), 'Taken off the plan')}>Not for me</button></>}</p>}</div></li>)}</ol>
    <div className="pad small" style={{ paddingTop: 4 }}>{!edit ? <span className="sub">Changes by itself as replies come in. <button className="link" onClick={() => setEdit(true)}>Change my hours</button></span> : conn.data && <form className="row" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void act(() => call('/settings', 'PATCH', { day: { start: f.get('start'), end: f.get('end'), lunch: f.get('lunch') } }), 'Your day is planned again').then((r) => r && setEdit(false)); }}>{(['start', 'lunch', 'end'] as const).map((k) => <label className="field" key={k}>{k === 'start' ? 'Start' : k === 'end' ? 'Finish' : 'Lunch'}<input type="time" name={k} defaultValue={conn.data!.settings.day[k]} required /></label>)}<button className="btn">Save</button></form>}</div>{meta.unread > 0 && <p className="pad small sub">Reading {plural(meta.unread, 'new message')}.</p>}</div>;
}
function Reminders({ d }: { d: Dash }) {
  const { openTask, openMessage, refresh, meta } = useUi(); const { act } = useAct(); const [f, setF] = useState({ title: '', at: '' }); const r = d.reminders;
  const later = (id: number, hours: number | null, said: string) => act(() => call(`/reminders/${id}`, 'POST', { hours }), said);
  const tomorrow = () => { const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(9, 0, 0, 0); return (t.getTime() - Date.now()) / 3_600_000; };
  const date = (s: string) => (s.length === 10 ? day(s) : when(s));
  return <div className="sheet"><div className="list">{r.due.map((x) => <div className="pad tight remind" key={x.id}><button className="link plain" onClick={() => (x.task_id ? openTask(x.task_id) : x.message_id && openMessage(x.message_id))}>{x.title}</button>
    <div className="row small"><button className="link" onClick={() => later(x.id, 1, 'Reminding you in an hour')}>In an hour</button><button className="link" onClick={() => later(x.id, tomorrow(), 'Reminding you tomorrow at 9')}>Tomorrow at 9</button><button className="link" onClick={() => later(x.id, null, 'Dismissed')}>Dismiss</button></div></div>)}
    {!r.due.length && <Empty>No reminders right now.</Empty>}
    {r.next.length > 0 && <div className="pad tight"><h3>Coming next</h3>{r.next.map((x, i) => <div className="meta" key={i}><button className="link plain" onClick={() => x.task_id && openTask(x.task_id)}>{x.title}</button><span style={{ whiteSpace: 'nowrap' }}>{date(x.due_at)}</span></div>)}</div>}</div>
    <form className="row pad" onSubmit={(e) => { e.preventDefault(); void act(() => call('/reminders', 'POST', { title: f.title, at: new Date(f.at).toISOString() }), 'Reminder set').then((ok) => ok && setF({ title: '', at: '' })); }}><input style={{ flex: '1 1 160px' }} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="Remind me to" aria-label="Remind me to" /><input style={{ flex: '0 1 200px' }} type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} aria-label="When" /><button className="btn" disabled={!f.title.trim() || !f.at}>Set</button></form>
    {!meta.tray && 'Notification' in window && Notification.permission === 'default' && <p className="pad small" style={{ paddingTop: 0 }}><button className="link" onClick={() => void Notification.requestPermission().then(refresh)}>Turn on desktop alerts</button> <span className="sub">to be told while this page is open in the background.</span></p>}</div>;
}
/** One connected account, with what it needs from you, what it is asking and what is new. */
export function AccountPanel({ id }: { id: string }) {
  const q = useData<ReturnType<typeof accountView>>(`/accounts/${encodeURIComponent(id)}`); const { act, busy } = useAct(); const { openMessage } = useUi();
  return <Load q={q}>{(a) => <div className="sheet"><div className="pad row" style={{ justifyContent: 'space-between' }}><p className="small"><b>{plural(a.tasks.length, 'open task')}</b>, {plural(a.questions.length, 'unanswered question')}. <span className={a.status.state === 'error' ? 'late-text' : 'sub'}>{a.status.state === 'error' ? a.status.detail : a.status.lastSync ? `Checked ${when(a.status.lastSync)}` : ''}</span></p>
    <button className="link small" disabled={busy} onClick={() => act(() => call<{ added: number }>(`/connections/${a.connector}/sync`, 'POST', {}), (r) => (r.added ? `${plural(r.added, 'new item')} brought in` : 'Nothing new'))}>Check now</button></div>
    <div className="list">{a.tasks.map((t) => <Item key={`t${t.id}`} t={t} plain />)}
      {a.questions.map((x) => <button className="item" key={`q${x.id}`} onClick={() => openMessage(x.message_id)}><h3>{x.quote}</h3><div className="meta"><span>Unanswered question from {x.sender}</span></div></button>)}
      {a.messages.length > 0 && <h3 className="pad" style={{ paddingBottom: 6 }}>Latest</h3>}
      {a.messages.map((m) => <button className="item" key={`m${m.id}`} onClick={() => openMessage(m.id)}><p className="clamp">{m.body}</p><div className="meta"><span>{m.sender}{a.kind === 'chat' ? '' : ` in ${m.conversation}`}</span><span style={{ whiteSpace: 'nowrap' }}>{when(m.sent_at)}</span></div></button>)}
      {!a.messages.length && <Empty>Nothing has come in from here yet.</Empty>}</div></div>}</Load>;
}
/** Panels made from the dashboard data. They start on the dashboard, and any of them can live in the navigation bar instead. */
export const PANELS: Record<string, { label: string; w?: number; bar?: boolean; show(d: Dash): ReactNode }> = {
  focus: { label: 'What to do first', w: 12, show: (d) => <Focus todos={d.todos} /> },
  plan: { label: 'Your day', show: (d) => <Plan p={d.plan} /> },
  todo: { label: 'To-do list', show: (d) => <Todos d={d} /> },
  reminders: { label: 'Reminders', show: (d) => <Reminders d={d} /> },
  needs: { label: 'Priorities', w: 12, bar: true, show: (d) => <Needs d={d} /> },
  holding: { label: 'Who is holding what', w: 12, show: (d) => <div className="tight"><p className="small sub">A longer line has been waiting longer.</p><div className="courts"><Court name="On you" list={d.you} /><Court name="On vendors" list={d.vendor} /><Court name="On your team" list={d.team} /></div></div> },
  upcoming: { label: 'Coming up this week', show: (d) => <div className="sheet list">{d.upcoming.map((t) => <Item key={t.id} t={t} plain />)}{!d.upcoming.length && <Empty>No deadlines in the next seven days.</Empty>}</div> },
  approvals: { label: 'Outstanding approvals', show: (d) => <div className="sheet list">{d.approvals.map((t) => <Item key={t.id} t={t} plain />)}{!d.approvals.length && <Empty>No approvals are outstanding.</Empty>}</div> },
  questions: { label: 'Unanswered questions', show: (d) => <Questions d={d} /> },
  projects: { label: 'Project health', show: (d) => <div className="sheet list">{d.projects.map((p) => <div className="pad row" style={{ justifyContent: 'space-between' }} key={p.id}><div><h3>{p.name}</h3><p className="small sub">{p.why}</p></div><Status s={p.health} /></div>)}{!d.projects.length && <Empty>Add projects from the Vendors page to see how each one is doing.</Empty>}</div> },
  updates: { label: 'Picked up recently', show: (d) => <Updates d={d} /> },
  code: { label: 'Code changes', show: (d) => <Code d={d} /> },
};
/** What a collapsed panel still shows: how many things are waiting inside it. */
export const waiting = (id: string, d: Dash, review: number): number => ({ todo: d.todos.filter((t) => !t.done).length, reminders: d.reminders.due.length, needs: d.attention.length, upcoming: d.upcoming.length, approvals: d.approvals.length, questions: d.questions.length, review } as Record<string, number>)[id] ?? 0;
export function PanelPage({ id }: { id: string }) {
  const q = useData<Dash>('/dashboard'); return <div className="stack"><h1>{PANELS[id].label}</h1><Load q={q}>{(d) => PANELS[id].show(d)}</Load></div>;
}
export function Today({ children }: { children(d: Dash): ReactNode }) {
  const q = useData<Dash>('/dashboard'); const { go, meta } = useUi();
  return <Load q={q}>{(d) => <div className="stack"><div className="tight"><h1>{(() => { const n = d.todos.filter((t) => !t.done).length; return !n ? 'Nothing to do right now' : n <= 3 ? `${plural(n, 'thing')} to do today` : `Start with 3 things. ${n - 3} more can follow.`; })()}</h1>
    <p className="sub">{day(d.today)}. {meta.reviewCount ? <><button className="link" onClick={() => go('review')}>{plural(meta.reviewCount, 'suggestion')} to review</button> before anything is marked done.</> : 'No suggestions waiting for review.'}</p></div>{children(d)}</div>}</Load>;
}
export type { Dash };
function Item({ t, plain }: { t: TaskView; plain?: boolean }) {
  const { openTask } = useUi(); const c = tone(t.displayStatus);
  return <button className="item" onClick={() => openTask(t.id)}><h3>{t.title}</h3>
    {!plain && <div className={`line ${c}`} aria-hidden="true"><i style={{ width: `${Math.min(100, (t.waitingDays / 14) * 100)}%` }} /></div>}
    <div className="meta"><span>{t.owner ?? 'No owner'}{plain ? '' : `, ${t.waitingDays ? plural(t.waitingDays, 'day') : 'since today'}`}</span><span className={(t.daysToDeadline ?? 0) < 0 ? 'late' : ''}>{due(t)}</span></div></button>;
}
function Court({ name, list }: { name: string; list: TaskView[] }) {
  const [all, setAll] = useState(false);
  return <div className="sheet court"><header><h3>{name}</h3><b>{list.length}</b></header>{(all ? list : list.slice(0, 5)).map((t) => <Item key={t.id} t={t} />)}{!list.length && <Empty>Nothing here.</Empty>}{list.length > 5 && <p className="pad"><button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button></p>}</div>;
}

export function Review() {
  const q = useData<ReturnType<typeof proposals>>('/review'); const { act, busy } = useAct(); const { openTask, openMessage } = useUi();
  const yes: Record<string, string> = { create: 'Add task', complete: 'Mark as done', approve: 'Mark as approved', deadline: 'Move deadline', unblock: 'Resume work' };
  const decide = (id: number, accept: boolean) => act(() => call(`/review/${id}`, 'POST', { accept }), accept ? 'Done' : 'Dismissed');
  const many = (ids: number[], accept: boolean) => act(() => call<{ done: number }>('/review', 'POST', { ids, accept }), (r) => `${plural(r.done, 'suggestion')} ${accept ? 'accepted' : 'cleared'}`);
  type P = ReturnType<typeof proposals>[number] & { advice: { verdict: string; meaning: string; why: string } | null };
  const card = (p: P) => <div className="sheet pad tight" key={p.id}><h3>{p.title}</h3>{p.advice?.meaning && <p className="sub">{p.advice.meaning}</p>}
      {p.quote && <p className="quote">{p.quote}</p>}{p.advice?.why && <p className="small">{p.advice.why}</p>}
      <div className="row small"><span className="sub">{p.sender ? `${p.sender} in ${p.conversation}, ${when(p.sent_at!)}` : 'Everything it was waiting for is done.'}</span><Sure n={p.confidence} />{p.message_id && <button className="link" onClick={() => openMessage(p.message_id!)}>Show in conversation</button>}{p.task_id && <button className="link" onClick={() => openTask(p.task_id!)}>Open task</button>}</div>
      <div className="row end"><button className="btn main-btn" disabled={busy} onClick={() => decide(p.id, true)}>{yes[p.kind]}</button><button className="btn" disabled={busy} onClick={() => decide(p.id, false)}>Dismiss</button></div></div>;
  return <div className="stack"><div className="tight"><h1>Review</h1><p className="sub">OpsPilot never finishes, approves or reschedules work by itself. Check the words it is relying on, then decide.</p></div>
    <Load q={q}>{(all) => { const list = all as P[]; const of = (v: string) => list.filter((p) => p.advice?.verdict === v); const good = of('accept'), junk = of('ignore'), ask = list.filter((p) => !good.includes(p) && !junk.includes(p));
      return <>{junk.length > 0 && <section className="sheet pad tight"><div className="head"><div><h2>{plural(junk.length, 'suggestion')} you can probably clear</h2><p className="small sub">Old messages, announcements and small talk. Clearing them changes no tasks.</p></div><button className="btn main-btn" disabled={busy} onClick={() => many(junk.map((p) => p.id), false)}>{junk.length === 1 ? 'Clear it' : `Clear all ${junk.length}`}</button></div><details><summary className="small">Look through them first</summary><div className="tiles" style={{ marginTop: 12 }}>{junk.map(card)}</div></details></section>}
        {good.length > 0 && <section className="tight"><div className="head"><div><h2>{plural(good.length, 'suggestion')} that {good.length === 1 ? 'looks' : 'look'} right</h2><p className="small sub">The message says so plainly. Read the quotes, then accept them together.</p></div><button className="btn main-btn" disabled={busy} onClick={() => many(good.map((p) => p.id), true)}>{good.length === 1 ? 'Accept it' : `Accept all ${good.length}`}</button></div><div className="tiles">{good.map(card)}</div></section>}
        {ask.length > 0 && <section className="tight">{(junk.length > 0 || good.length > 0) && <h2>{plural(ask.length, 'suggestion')} for you to decide</h2>}<div className="tiles">{ask.map(card)}</div></section>}
        {!list.length && <div className="sheet"><Empty>Nothing to review. Suggestions appear here when a message says something is finished, approved or moved.</Empty></div>}</>; }}</Load></div>;
}

export function Tasks() {
  const q = useData<TaskView[]>('/tasks'); const { openTask, meta } = useUi(); const { act } = useAct();
  const [f, setF] = useState({ text: '', status: 'open', owner: '', vendor: '' }); const [title, setTitle] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const add = async (e: FormEvent) => { e.preventDefault(); const r = await act(() => call<{ id: number }>('/tasks', 'POST', { title, owner: meta.me }), 'Task added'); if (r) { setTitle(''); openTask(r.id); } };
  return <div className="stack"><h1>Tasks</h1>
    <form className="row" onSubmit={add}><input style={{ flex: 1 }} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Add a task yourself" aria-label="New task" /><button className="btn main-btn" disabled={!title.trim()}>Add task</button></form>
    <Load q={q}>{(all) => {
      const owners = [...new Set(all.map((t) => t.owner).filter(Boolean))].sort() as string[];
      const list = all.filter((t) => (f.status === 'open' ? !['Completed', 'Cancelled'].includes(t.status) : f.status === 'all' || t.displayStatus === f.status) && (!f.owner || (f.owner === '-' ? !t.owner : t.owner === f.owner)) && (!f.vendor || t.vendor === f.vendor) && `${t.title} ${t.project ?? ''}`.toLowerCase().includes(f.text.toLowerCase()))
        .sort((a, b) => (a.deadline ?? '9').localeCompare(b.deadline ?? '9') || b.waitingDays - a.waitingDays);
      return <><div className="filters"><input value={f.text} onChange={set('text')} placeholder="Search tasks" aria-label="Search tasks" />
        <select aria-label="Status" value={f.status} onChange={set('status')}><option value="open">Open</option><option value="all">Everything</option>{TASK_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>
        <select aria-label="Owner" value={f.owner} onChange={set('owner')}><option value="">Any owner</option><option value="-">No owner</option>{owners.map((o) => <option key={o}>{o}</option>)}</select>
        <select aria-label="Vendor" value={f.vendor} onChange={set('vendor')}><option value="">Any vendor</option>{meta.vendors.map((v) => <option key={v.id}>{v.name}</option>)}</select></div>
        <div className="sheet scroll"><table><thead><tr><th>Task</th><th>Status</th><th>Owner</th><th>Deadline</th><th>Next follow-up</th></tr></thead><tbody>{list.map((t) => <tr key={t.id}><td style={{ minWidth: 240 }}><button className="link" onClick={() => openTask(t.id)}>{t.title}</button><p className="small sub">{[t.vendor, t.project].filter(Boolean).join(', ')}</p></td><td><Status s={t.displayStatus} /></td><td>{t.owner ?? <span className="sub">None</span>}</td><td style={{ whiteSpace: 'nowrap' }} className={(t.daysToDeadline ?? 0) < 0 && t.displayStatus === 'Overdue' ? 'late-text' : ''}>{t.deadline ? day(t.deadline) : ''}</td><td style={{ whiteSpace: 'nowrap' }}>{t.next_follow_up ? day(t.next_follow_up) : ''}</td></tr>)}</tbody></table>{!list.length && <Empty>No tasks match.</Empty>}</div></>;
    }}</Load></div>;
}

export function Blockers() {
  const q = useData<ReturnType<typeof blockerBoard>>('/blockers'); const { openTask } = useUi();
  return <div className="stack"><div className="tight"><h1>Blockers</h1><p className="sub">What is stopping each developer, who can clear it, and what to do next.</p></div>
    <Load q={q}>{(g) => g.length ? <>{g.map((x) => <section className="tight" key={x.person}><h2>{x.person}</h2><div className="sheet list">{x.tasks.map((t) => <button className="need late" key={t.id} onClick={() => openTask(t.id)}><div><h3>{t.title}</h3><p className="small sub">{t.owner ? `${t.owner} can clear this` : 'Nobody owns this yet'}. Open {plural(t.waitingDays, 'day')}.{t.dependsOn.some((d) => !d.done) ? ` Waits on "${t.dependsOn.find((d) => !d.done)!.title}".` : ''}</p></div><p className="do small">{t.next}</p></button>)}</div></section>)}</> : <div className="sheet"><Empty>Nobody is blocked. When someone says they are stuck, it appears here.</Empty></div>}</Load></div>;
}

type VDetail = VendorView & { tasks: TaskView[]; messages: { id: number; sender: string; sent_at: string; body: string; conversation: string }[]; documents: { id: number; name: string; state: string }[]; escalations: { note: string; created_at: string; task: string | null }[] };
export function Vendors() {
  const [open, setOpen] = useState<number | null>(null); return open ? <VendorPage id={open} back={() => setOpen(null)} /> : <VendorList open={setOpen} />;
}
function VendorList({ open }: { open(id: number): void }) {
  const q = useData<VendorView[]>('/vendors'); const { act } = useAct(); const { meta } = useUi();
  const [v, setV] = useState({ name: '', contact_name: '', email: '', template: 'none' }); const [p, setP] = useState('');
  return <div className="stack"><div className="tight"><h1>Vendors</h1><p className="sub">Add a vendor by name and OpsPilot links conversations that mention them.</p></div>
    <Load q={q}>{(list) => <div className="sheet list">{list.map((x) => <div className="pad tight" key={x.id}><div className="head"><div><button className="link" onClick={() => open(x.id)}><h2>{x.name}</h2></button><p className="small sub">{[x.contact_name, x.lastResponse ? `last reply ${x.silentDays ? `${plural(x.silentDays, 'day')} ago` : 'today'}` : 'no reply on record', `${x.openCount} open`, x.nextFollowUp && `follow up ${day(x.nextFollowUp)}`].filter(Boolean).join(', ')}</p></div>{x.notResponding && <span className="tag late">Not responding</span>}</div><Steps list={x.milestones} /></div>)}{!list.length && <Empty>No vendors yet. Add the first one below.</Empty>}</div>}</Load>
    <div className="cols"><form className="sheet pad tight" onSubmit={(e) => { e.preventDefault(); void act(() => call('/vendors', 'POST', { name: v.name, contact_name: v.contact_name || null, email: v.email || null, template: v.template }), 'Vendor added').then((r) => r && setV({ name: '', contact_name: '', email: '', template: 'none' })); }}><h2>Add a vendor</h2>
      <label className="field">Name<input value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></label><label className="field">Contact person<input value={v.contact_name} onChange={(e) => setV({ ...v, contact_name: e.target.value })} /></label><label className="field">Email<input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></label>
      <label className="field">Onboarding steps<select value={v.template} onChange={(e) => setV({ ...v, template: e.target.value })}><option value="none">Start empty</option><option value="sms">SMS provider (DLT, KYC, sender ID and so on)</option></select></label><button className="btn main-btn" disabled={!v.name.trim()}>Add vendor</button></form>
      <div className="stack"><form className="sheet pad tight" onSubmit={(e) => { e.preventDefault(); void act(() => call('/projects', 'POST', { name: p }), 'Project added').then((r) => r && setP('')); }}><h2>Projects</h2>{meta.projects.map((x) => <input key={x.id + x.name} defaultValue={x.name} aria-label="Project name" onBlur={(e) => { const n = e.target.value.trim(); if (n && n !== x.name) void act(() => call(`/projects/${x.id}`, 'PATCH', { name: n }), 'Renamed'); }} />)}{!meta.projects.length && <p className="sub">None yet.</p>}<label className="field">New project<input value={p} onChange={(e) => setP(e.target.value)} /></label><button className="btn" disabled={!p.trim()}>Add project</button></form><People /></div></div></div>;
}
/** Who works where. This decides whether something waits on a vendor or on the team. */
function People() {
  const q = useData<{ id: number; name: string; role: string; vendor_id: number | null }[]>('/people'); const { act } = useAct(); const { meta } = useUi(); const [name, setName] = useState('');
  const pick = (id: number, v: string) => act(() => call(`/people/${id}`, 'PATCH', v.startsWith('v') ? { role: 'vendor', vendor_id: Number(v.slice(1)) } : { role: v, vendor_id: null }), 'Saved');
  return <section className="sheet pad tight"><h2>People</h2><p className="small sub">People from your chats and email appear here. Say where each one works, so OpsPilot knows who is waiting on whom.</p>
    <Load q={q}>{(l) => <>{l.map((x) => <label className="field" key={x.id}>{x.name}<select value={x.vendor_id ? `v${x.vendor_id}` : x.role === 'vendor' ? 'unknown' : x.role} onChange={(e) => pick(x.id, e.target.value)}><option value="unknown">Not set</option><option value="developer">Developer on your team</option><option value="internal">Someone else on your team</option>{meta.vendors.map((v) => <option key={v.id} value={`v${v.id}`}>{v.name}</option>)}</select></label>)}</>}</Load>
    <form className="row" onSubmit={(e) => { e.preventDefault(); void act(() => call('/people', 'POST', { name }), 'Person added').then((r) => r && setName('')); }}><input style={{ flex: 1 }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a person" aria-label="Add a person" /><button className="btn" disabled={!name.trim()}>Add</button></form></section>;
}
function StepEditor({ list }: { list: VendorView['milestones'] }) {
  const { act } = useAct();
  return <details><summary className="small">Rename or remove milestones</summary><div className="tight" style={{ marginTop: 10 }}>{list.map((m) => <div className="row" key={m.id}>
    {(['title', 'keywords'] as const).map((k) => <input key={k + m[k]} style={{ flex: 1 }} defaultValue={m[k]} aria-label={k === 'title' ? 'Milestone name' : `Words that point to ${m.title}`} title={k === 'title' ? 'Name' : 'Words in messages that point to this milestone, separated by commas'} onBlur={(e) => { const v = e.target.value.trim(); if (v !== m[k] && (v || k !== 'title')) void act(() => call(`/milestones/${m.id}`, 'PATCH', { [k]: v }), 'Saved'); }} />)}
    <button className="btn" onClick={() => act(() => call(`/milestones/${m.id}`, 'DELETE'), 'Removed')}>Remove</button></div>)}<p className="small sub">The second box holds the words that link a message to the milestone.</p></div></details>;
}
function Steps({ list }: { list: VendorView['milestones'] }) {
  const { act } = useAct(); const { openMessage } = useUi(); if (!list.length) return null;
  return <div className="steps">{list.map((m) => <div className={`step ${m.status}`} key={m.id}><span className="small"><b>{m.title}</b></span><select aria-label={`${m.title} status`} value={m.status} onChange={(e) => act(() => call(`/milestones/${m.id}`, 'PATCH', { status: e.target.value }), 'Saved')}>{MILESTONE_STATUSES.map((s) => <option key={s}>{s}</option>)}</select>{m.evidence_message_id && <button className="link small" onClick={() => openMessage(m.evidence_message_id!)}>See evidence</button>}</div>)}</div>;
}
function VendorPage({ id, back }: { id: number; back(): void }) {
  const q = useData<VDetail>(`/vendors/${id}`); const { act } = useAct(); const { openTask, openMessage, meta } = useUi(); const [step, setStep] = useState('');
  return <Load q={q}>{(v) => {
    const f = (k: 'contact_name' | 'email' | 'phone' | 'website' | 'aliases' | 'notes', label: string) => <label className="field">{label}<input key={String(v[k])} defaultValue={v[k] ?? ''} onBlur={(e) => { const x = e.target.value.trim(); if (x !== (v[k] ?? '')) void act(() => call(`/vendors/${id}`, 'PATCH', { [k]: x || (k === 'notes' || k === 'aliases' ? '' : null) }), 'Saved'); }} /></label>;
    const live = v.tasks.filter((t) => !['Completed', 'Cancelled'].includes(t.status));
    return <div className="stack"><div className="tight"><button className="link" onClick={back}>Back to vendors</button><div className="head"><h1>{v.name}</h1>{v.notResponding && <span className="tag late">Not responding</span>}</div></div>
      <section className="tight"><h2>Milestones</h2><Steps list={v.milestones} /><form className="row" onSubmit={(e) => { e.preventDefault(); void act(() => call(`/vendors/${id}/milestones`, 'POST', { title: step }), 'Added').then(() => setStep('')); }}><input style={{ maxWidth: 280 }} value={step} onChange={(e) => setStep(e.target.value)} placeholder="Add a milestone" aria-label="Add a milestone" /><button className="btn" disabled={!step.trim()}>Add</button></form>{v.milestones.length > 0 && <StepEditor list={v.milestones} />}</section>
      <div className="cols"><section className="tight"><h2>Open work</h2><div className="sheet list">{live.map((t) => <button className="item" key={t.id} onClick={() => openTask(t.id)}><h3>{t.title}</h3><div className="meta"><span>{t.displayStatus}, {t.owner ?? 'no owner'}</span><span>{due(t)}</span></div></button>)}{!live.length && <Empty>Nothing is open with {v.name}.</Empty>}</div></section>
        <section className="tight"><h2>Details</h2><div className="sheet pad form2">{f('contact_name', 'Contact person')}{f('email', 'Email')}{f('phone', 'Phone')}{f('website', 'Website')}{f('aliases', 'Other names')}<label className="field">Follow up every (days)<input type="number" min={1} max={60} key={v.follow_up_days} defaultValue={v.follow_up_days ?? ''} onBlur={(e) => { const x = e.target.value ? Number(e.target.value) : null; if (x !== v.follow_up_days) void act(() => call(`/vendors/${id}`, 'PATCH', { follow_up_days: x }), 'Saved'); }} /></label><div style={{ gridColumn: '1/-1' }}>{f('notes', 'Notes')}</div>
          <div style={{ gridColumn: '1/-1' }} className="row">{meta.projects.map((p) => <label key={p.id} className="row" style={{ gap: 5 }}><input type="checkbox" checked={v.projects.some((x) => x.id === p.id)} onChange={(e) => act(() => call(`/vendors/${id}/projects`, 'PUT', { projectIds: e.target.checked ? [...v.projects.map((x) => x.id), p.id] : v.projects.filter((x) => x.id !== p.id).map((x) => x.id) }), 'Saved')} />{p.name}</label>)}</div></div></section>
        <section className="tight"><h2>Conversation history</h2><div className="sheet list">{v.messages.map((m) => <button className="item" key={m.id} onClick={() => openMessage(m.id)}><p>{m.body.slice(0, 220)}</p><div className="meta"><span>{m.sender} in {m.conversation}</span><span>{when(m.sent_at)}</span></div></button>)}{!v.messages.length && <Empty>No messages linked yet.</Empty>}</div></section>
        <section className="tight"><h2>Documents and escalations</h2><div className="sheet pad tight">{v.documents.map((d) => <p key={d.id}>{d.name} <span className="small sub">{d.state === 'read' ? '' : d.state}</span></p>)}{v.escalations.map((e, i) => <p key={i} className="small">{when(e.created_at)}: {e.note} {e.task && <span className="sub">({e.task})</span>}</p>)}{!v.documents.length && !v.escalations.length && <p className="sub">None yet.</p>}</div></section></div></div>;
  }}</Load>;
}

interface Conv { id: number; name: string; connector: string; count: number; last: string; vendor: string | null; vendor_id: number | null; project_id: number | null; url: string | null }
type Found = { id: number; type: string; title: string; confidence: number; task_id: number | null; dismissed: number; method: string };
const SOURCE: Record<string, string> = { whatsapp: 'WhatsApp', gmail: 'Gmail', clickup: 'ClickUp', github: 'GitHub', document: 'Document' };
export function Messages({ focus }: { focus: number | null }) {
  const q = useData<Conv[]>('/conversations'); const [sel, setSel] = useState<number | null>(null); const { openTask, meta, go } = useUi(); const { act } = useAct();
  useEffect(() => { if (focus) void call<{ conversation_id: number }>(`/messages/${focus}`).then((m) => setSel(m.conversation_id)); }, [focus]);
  const id = sel ?? (focus ? null : q.data?.[0]?.id ?? null);
  const c = useData<Conv & { messages: { id: number; sender: string; is_me: number; body: string; sent_at: string; partial: number; processed_by: string | null; found: Found[] }[]; documents: { id: number; name: string; state: string }[] }>(id ? `/conversations/${id}` : null);
  useEffect(() => { if (focus && c.data) document.getElementById(`m${focus}`)?.scrollIntoView({ block: 'center' }); }, [focus, c.data?.id]);
  return <div className="stack"><div className="tight"><h1>Messages</h1><p className="sub">Every source message, and what OpsPilot found in it. Correct anything it read wrongly.</p></div>
    <Load q={q}>{(list) => list.length ? <div className="inbox"><nav className="sheet list" aria-label="Conversations">{list.map((x) => <button key={x.id} className="conv" aria-current={x.id === id} onClick={() => setSel(x.id)}><b>{x.name}</b><span className="small sub">{SOURCE[x.connector]}, {plural(x.count, 'message')}, {when(x.last)}</span></button>)}</nav>
      <div>{id && <Load q={c}>{(d) => <div className="tight"><div className="sheet pad row"><label className="field" style={{ flex: 1 }}>Vendor<select value={d.vendor_id ?? ''} onChange={(e) => act(() => call(`/conversations/${d.id}`, 'PATCH', { vendor_id: e.target.value ? Number(e.target.value) : null }), 'Saved')}><option value="">None</option>{meta.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
        <label className="field" style={{ flex: 1 }}>Project<select value={d.project_id ?? ''} onChange={(e) => act(() => call(`/conversations/${d.id}`, 'PATCH', { project_id: e.target.value ? Number(e.target.value) : null }), 'Saved')}><option value="">None</option>{meta.projects.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>{d.url && <a href={d.url} target="_blank" rel="noreferrer">Open the original</a>}</div>
        <div className="sheet list">{d.messages.map((m) => <div key={m.id} id={`m${m.id}`} className={`msg ${m.id === focus ? 'flash' : ''}`}><div className="meta"><b>{m.sender}</b><span>{m.partial ? 'Seen in the chat list, ' : ''}{when(m.sent_at)}</span></div><p className="said">{m.body}</p>
          {m.found.filter((f) => !f.dismissed).map((f) => <div className="found" key={f.id}><select aria-label="What this is" value={f.type} onChange={(e) => act(() => call(`/extractions/${f.id}`, 'PATCH', { type: e.target.value }), 'Corrected')}>{ITEM_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select>{f.task_id ? <button className="link" onClick={() => openTask(f.task_id!)}>{f.title}</button> : <span>{f.title}</span>}<Sure n={f.confidence} /><button className="link" onClick={() => act(() => call(`/extractions/${f.id}`, 'PATCH', { dismissed: true }), 'Marked as not relevant')}>Not relevant</button></div>)}
          {!m.processed_by && <span className="small sub">Not read yet</span>}</div>)}</div></div>}</Load>}</div></div>
      : <div className="sheet"><Empty>No messages yet. <button className="link" onClick={() => go('connections')}>Connect a source or import a chat</button></Empty></div>}</Load></div>;
}

type Rep = ReturnType<typeof buildReport>;
export function Report() {
  const dates = useData<string[]>('/reports'); const [d, setD] = useState('now'); const q = useData<Rep>(`/reports/${d}`); const { act, busy } = useAct(); const { openTask, toast } = useUi();
  const parts = (r: Rep): [string, { text: string; id?: number }[], string][] => {
    const t = (x: Rep['overdue'][number]) => ({ id: x.id, text: `${x.title} (${[x.owner ?? 'no owner', x.deadline && `due ${day(x.deadline)}`].filter(Boolean).join(', ')})` });
    return [['Priorities', r.priorities.map((p) => ({ id: p.id, text: `${p.title}. ${p.reasons.join('. ')}. ${p.next}` })), 'Nothing urgent.'],
      ['New in the last day', [...r.updates.map((u) => ({ text: `${TYPE_LABEL[u.type]}: ${u.title} (${u.sender}, ${u.conversation})` })), ...r.code.map((c) => ({ text: `${c.body} (${c.sender}, ${c.repo})` }))], 'No new messages.'],
      ['Waiting on vendors', r.vendorPending.map(t), 'No vendor owes you anything.'], ['Approvals', r.approvals.map(t), 'None outstanding.'], ['Developer blockers', r.blockers.map(t), 'Nobody is blocked.'], ['Overdue', r.overdue.map(t), 'Nothing is overdue.'],
      ['Unanswered questions', r.questions.map((x) => ({ text: `${x.title} (${x.sender}, ${plural(x.hours, 'hour')})` })), 'None.'], ['Completed in the last day', r.completed.map(t), 'Nothing was completed.'],
      ['Recommended next actions', r.recommendations.items.map((x) => ({ id: x.taskId, text: `${x.action} ${x.why}` })), 'No recommendations.']];
  };
  return <div className="stack"><div className="head"><div className="tight"><h1>Daily report</h1><p className="sub">Saved every morning while OpsPilot is running.</p></div><div className="row"><select style={{ width: 'auto' }} aria-label="Which report" value={d} onChange={(e) => setD(e.target.value)}><option value="now">Right now</option>{dates.data?.map((x) => <option key={x} value={x}>{day(x)}</option>)}</select>
    <button className="btn" disabled={busy} onClick={() => act(() => call('/reports', 'POST', {}), 'Report saved')}>Save now</button><button className="btn" disabled={!q.data} onClick={() => { void copy(parts(q.data!).map(([h, l, e]) => `${h}\n${l.map((x) => `- ${x.text}`).join('\n') || e}`).join('\n\n')); toast('Copied'); }}>Copy as text</button></div></div>
    <Load q={q}>{(r) => <div className="cols">{parts(r).map(([h, l, e]) => <section className="sheet pad tight" key={h}><h2>{h}</h2>{l.map((x, i) => x.id ? <button className="link" style={{ fontWeight: 400, color: 'inherit' }} key={i} onClick={() => openTask(x.id!)}>{x.text}</button> : <p key={i}>{x.text}</p>)}{!l.length && <p className="sub">{e}</p>}</section>)}</div>}</Load></div>;
}

export function Activity() {
  const q = useData<{ id: number; at: string; actor: string; action: string; detail: string }[]>('/audit');
  return <div className="stack"><div className="tight"><h1>Activity log</h1><p className="sub">Everything OpsPilot and you have changed. Entries cannot be edited or removed.</p></div><Load q={q}>{(l) => <div className="sheet scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>{l.map((x) => <tr key={x.id}><td style={{ whiteSpace: 'nowrap' }}>{when(x.at)}</td><td>{x.actor}</td><td>{x.action}</td><td style={{ overflowWrap: 'anywhere' }}>{x.detail}</td></tr>)}</tbody></table></div>}</Load></div>;
}
