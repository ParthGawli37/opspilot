import { z } from 'zod';
import type { Ai } from './ai.ts';
import { makeDraft } from './assistant.ts';
import { type Db, getSettings } from './db.ts';
import { createTask, updateTask } from './engine.ts';
import { lookUpTool } from './lookups.ts';
import { allNotes, laterDate, mustShow, noteFor, saveNote, setAside, taskBasis } from './notes.ts';
import { clip } from './text.ts';
import { longDate, now, nowIso } from './time.ts';
import { todos } from './todo.ts';
import { TOOL_NAMES, TOOLS } from './tools.ts';
import { PRIORITIES, type Priority } from './types.ts';
import { openTasks, proposals, taskViews } from './views.ts';

export const agentState: { working: boolean; left: number; lastError: string | null; notBefore: number } = { working: false, left: 0, lastError: null, notBefore: 0 };
const BATCH = 12;
const Sorted = z.object({ items: z.array(z.object({
  key: z.string(), verdict: z.enum(['today', 'later', 'ignore', 'accept', 'ask']), meaning: z.string(), why: z.string(), steps: z.array(z.string()), minutes: z.number(), waitDays: z.number(),
})) });
const SORT = `You help one person, a technical operations coordinator who has far too much on their list. Your job is to make the list short and easy.
A simple program collected these items from chats and email. It often mistakes announcements, release notes, copied text and small talk for work, so many items are not real.

Return exactly one entry for every item, with its key unchanged.
- verdict for keys starting "task:":
  - "today": the user themselves has to act or decide soon, and it matters. Be strict. Most items are not this.
  - "later": real, but can wait. Put how many days in waitDays (1 to 14).
  - "ignore": not real work for the user, already dealt with, a duplicate, or an announcement.
- verdict for keys starting "proposal:" (a suggested change to the list):
  - "accept": the quote plainly shows it is right. "ignore": it is wrong, trivial or adds nothing. "ask": the user has to decide. When the kind is "approve", never use "accept".
- meaning: one or two short plain sentences saying what this is about and what is wanted, as you would explain it to a tired friend. Say what technical words mean. Write in English even when the message is not.
- why: one short sentence giving the reason for the verdict.
- steps: for "today" and "later" tasks, one to four small concrete steps, each doable in one sitting, starting with a verb. Otherwise an empty list.
- minutes: your rough guess of the user's own time, or 0.
Use only what is in the data. Do not invent names, dates or facts.`;

interface Pending { key: string; basis: string; data: object; pinned: boolean }
function pending(db: Db): Pending[] {
  const notes = allNotes(db); const { soonDays } = getSettings(db);
  const stale = (key: string, basis: string) => { const n = notes.get(key); return !n || n.by === 'rules' || n.basis !== basis || (n.by === 'ai' && n.verdict === 'later' && !!n.show_on && n.show_on <= laterDate(1) && n.show_on <= nowIso().slice(0, 10)); };
  const source = (id: number) => db.all<{ body: string }>('SELECT s.quote,m.sender,m.sent_at sentAt,c.name conversation,m.body FROM task_sources s JOIN messages m ON m.id=s.message_id JOIN conversations c ON c.id=m.conversation_id WHERE s.task_id=? ORDER BY m.sent_at DESC LIMIT 2', id).map(({ body, ...s }) => ({ ...s, message: clip(body, 500) }));
  const out: Pending[] = [];
  for (const t of openTasks(db)) {
    const key = `task:${t.id}`, basis = taskBasis(t); if (!stale(key, basis)) continue;
    out.push({ key, basis, pinned: t.created_by !== 'OpsPilot' || !!t.external_ref || mustShow(t, soonDays), data: { key, title: t.title, kind: t.kind, status: t.displayStatus, priority: t.priority, owner: t.owner, vendor: t.vendor, project: t.project, deadline: t.deadline, openDays: t.waitingDays, sources: source(t.id) } });
  }
  for (const p of proposals(db)) {
    const key = `proposal:${p.id}`; if (!stale(key, '')) continue;
    const body = p.message_id ? db.get<{ body: string }>('SELECT body FROM messages WHERE id=?', p.message_id)?.body : null;
    out.push({ key, basis: '', pinned: false, data: { key, kind: p.kind, suggestion: p.title, quote: p.quote, sender: p.sender, sentAt: p.sent_at, conversation: p.conversation, message: body ? clip(body, 400) : null } });
  }
  return out;
}

/** Goes through everything not yet looked at, a few at a time. It writes opinions only: no task is finished, changed or removed. */
export async function sortWork(db: Db, ai: Ai): Promise<void> {
  if (agentState.working || !ai.ready || !getSettings(db).agentOn || Date.now() < agentState.notBefore) return;
  agentState.working = true; let done = 0; const missed = new Set<string>();
  try {
    for (;;) {
      const todo = pending(db).filter((p) => !missed.has(p.key)); agentState.left = todo.length; if (!todo.length || !getSettings(db).agentOn || !ai.ready) break;
      const batch = todo.slice(0, BATCH); const got = new Map((await ai.structured(Sorted, SORT, { today: now().toDateString(), user: getSettings(db).myNames[0] ?? 'You', items: batch.map((b) => b.data) })).items.map((i) => [i.key, i]));
      db.tx(() => {
        for (const p of batch) {
          const i = got.get(p.key); if (!i) { missed.add(p.key); continue; }
          const isTask = p.key.startsWith('task:'); let verdict = i.verdict; let days = i.waitDays;
          if (isTask && (verdict === 'accept' || verdict === 'ask')) verdict = 'today';
          if (!isTask && (verdict === 'today' || verdict === 'later' || (verdict === 'accept' && (p.data as { kind: string }).kind === 'approve'))) verdict = 'ask';
          // The user's own tasks, tracked tickets and close deadlines cannot be waved away.
          if (isTask && p.pinned && (verdict === 'ignore' || verdict === 'later')) { verdict = 'today'; days = 0; }
          const old = noteFor(db, p.key);
          saveNote(db, p.key, { verdict, meaning: clip(i.meaning, 400), why: clip(i.why, 240), steps: old?.steps.some((s) => s.done) ? old.steps : i.steps.slice(0, 5).map((s) => ({ text: clip(s, 200), done: false })), minutes: i.minutes > 0 ? Math.min(600, Math.round(i.minutes)) : null, show_on: verdict === 'later' ? laterDate(days || 3) : null, basis: p.basis, by: 'ai' });
          done++;
        }
      });
      agentState.lastError = null;
    }
    // Messages for the first few people to chase are written ahead. They wait to be copied; nothing is sent.
    const recent = new Date(now().getTime() - 3 * 86_400_000).toISOString();
    for (const t of todos(db).filter((x) => x.kind === 'chase' && !x.done && x.taskId).slice(0, 3)) if (!db.get('SELECT 1 FROM drafts WHERE task_id=? AND created_at>?', t.taskId!, recent)) await makeDraft(db, ai, t.taskId!, 'friendly');
  } catch (e) { agentState.lastError = e instanceof Error ? e.message : String(e); agentState.notBefore = Date.now() + 10 * 60_000; }
  finally { agentState.working = false; if (done) db.audit('OpsPilot', 'sorted the list', null, null, `The agent looked at ${done} items and wrote what each one means. Nothing was changed.`); }
}

/** The agent's page and dashboard panel: what to do first, and everything it put to one side. */
export function agentView(db: Db, ai: Ai) {
  const list = openTasks(db); const aside = setAside(db, list); const props = proposals(db); const notes = allNotes(db);
  const count = (v: string) => props.filter((p) => notes.get(`proposal:${p.id}`)?.verdict === v).length;
  return {
    on: ai.ready && getSettings(db).agentOn, name: ai.provider.label, working: agentState.working, left: agentState.left, error: agentState.lastError,
    aside: list.filter((t) => aside.has(t.id)).map((t) => { const n = aside.get(t.id)!; return { id: t.id, title: t.title, why: n.why, meaning: n.meaning, until: n.verdict === 'later' ? n.show_on : null }; }),
    suggestions: { accept: count('accept'), dismiss: count('ignore'), ask: props.length - count('accept') - count('ignore') },
  };
}

const Explained = z.object({ meaning: z.string(), steps: z.array(z.string()), minutes: z.number() });
export async function explain(db: Db, ai: Ai, taskId: number): Promise<void> {
  if (!ai.ready) throw new Error('Add an AI key in Connections, and the agent can explain tasks.');
  const t = taskViews(db, 't.id=?', taskId)[0]; if (!t) throw new Error('That task no longer exists.');
  const r = await ai.structured(Explained, `Explain one piece of work to a busy technical operations coordinator, in plain words.
meaning: two to four short sentences. What this is, who wants it, why it matters and what "finished" looks like. Explain technical words. Say if something important is not known.
steps: two to six small concrete steps in order, each starting with a verb. The first should take under ten minutes.
minutes: a rough guess of the user's own time.
Use only what is in the data.`, lookUpTool(db, 'get_task', { id: taskId }) as object);
  const n = noteFor(db, `task:${taskId}`);
  saveNote(db, `task:${taskId}`, { meaning: clip(r.meaning, 1200), steps: r.steps.slice(0, 8).map((s) => ({ text: clip(s, 240), done: n?.steps.find((o) => o.text === s)?.done ?? false })), minutes: r.minutes > 0 ? Math.min(600, Math.round(r.minutes)) : null, basis: taskBasis(t), by: 'ai' });
}

/** Everything the agent can suggest. Each one waits for a click, and the label the user clicks is written by this file, not by the model. */
const DO = ['steps', 'done', 'drop', 'later', 'owner', 'priority', 'deadline', 'follow_up', 'draft', 'remind', 'new_task'] as const;
export const Action = z.object({ do: z.enum(DO), taskId: z.number().int().nullable(), text: z.string().max(2000).nullable(), date: z.string().max(30).nullable() });
export type Action = z.infer<typeof Action>;
const Turn = z.object({ look: z.object({ tool: z.enum(TOOL_NAMES), text: z.string().nullable(), id: z.number().int().nullable() }).nullable(), reply: z.string(), actions: z.array(Action) });

const CHAT = `You are OpsPilot's agent. You help one person, a technical operations coordinator, get work off their plate so they can rest. Be warm, calm and brief. Use plain words and explain technical ones.

You work in turns. Each turn, either look something up or answer:
- To look something up, set look to one tool and leave reply empty and actions empty. "text" is the search words for list_tasks and search_messages; "id" is the task for get_task. You get the result in the next turn.
- To answer, set look to null and write reply.

Tools: ${TOOL_NAMES.map((n) => `${n} (${TOOLS[n].description})`).join(' ')}

When you answer:
- Give the one next thing to do, not a long list. If they ask for help with a task, explain it simply, then take it one small step at a time and offer to write the message, checklist or text they need.
- Suggest actions the user can apply with one click. Nothing happens until they click. Never say you have done, sent, finished or approved something.
- Actions: steps (text: one step per line), done, drop (not needed), later (date), owner (text), priority (text: low, normal, high or urgent), deadline (date), follow_up (date), draft (text: friendly or firm; writes a message for the user to copy), remind (text and date with time), new_task (text). Dates are YYYY-MM-DD, or YYYY-MM-DDTHH:MM for remind. Every action except remind and new_task needs the taskId.
- Suggest done only if the user says it is finished. At most six actions.
- OpsPilot plans the day in time slots by itself, from the to-do list and replies. To change the plan, suggest later, priority, deadline, remind (a fixed time) or steps.
- Reply in the language the user uses. Your reply is also read aloud, so write short sentences without markdown, links or symbols.
- If they are tired or overwhelmed, say what can safely wait, using the data.
- You cannot send messages, spend money or open anything outside OpsPilot. If the data does not say, say so.`;

export interface Suggested { action: Action; label: string }
export async function chat(db: Db, ai: Ai, messages: { role: 'user' | 'agent'; text: string }[], taskId: number | null): Promise<{ text: string; actions: Suggested[]; taskIds: number[] }> {
  const found: { tool: string; result: unknown }[] = []; const seen = new Set<string>(); const used = new Set<number>();
  if (taskId) { found.push({ tool: 'get_task', result: lookUpTool(db, 'get_task', { id: taskId }) }); used.add(taskId); }
  const start = { today: now().toString(), user: getSettings(db).myNames[0] ?? 'You', overview: lookUpTool(db, 'overview', {}), plan: lookUpTool(db, 'day_plan', {}) };
  for (let i = 0; i < 6; i++) {
    const last = i === 5;
    const t = await ai.structured(Turn, CHAT, { ...start, lookedUp: found, earlierInThisConversation: messages.slice(-13, -1), ...(last ? { note: 'Answer now with what you have.' } : {}) }, `The user says: ${messages.at(-1)!.text}`);
    if (t.look && !last) {
      const id = JSON.stringify(t.look); if (seen.has(id)) { found.push({ tool: t.look.tool, result: 'You already looked this up. Answer now.' }); continue; }
      seen.add(id); let result: unknown;
      try { result = lookUpTool(db, t.look.tool, { ...(t.look.text ? { search: t.look.text, query: t.look.text } : {}), ...(t.look.id ? { id: t.look.id } : {}) }); if (t.look.id && t.look.tool === 'get_task') used.add(t.look.id); }
      catch (e) { result = e instanceof Error ? e.message : String(e); }
      found.push({ tool: t.look.tool, result: clip(JSON.stringify(result), 14_000) }); continue;
    }
    const actions = t.actions.slice(0, 6).flatMap((action) => { try { return [{ action, label: labelFor(db, action) }]; } catch { return []; } }); // An action that cannot work is not shown.
    for (const a of actions) if (a.action.taskId) used.add(a.action.taskId);
    return { text: t.reply.trim() || 'I could not work that out. Try asking in another way.', actions, taskIds: [...used].filter((id) => db.get('SELECT 1 FROM tasks WHERE id=?', id)) };
  }
  throw new Error('The agent could not finish. Try a simpler question.');
}

const DAY = z.iso.date();
function need(db: Db, a: Action) { const t = taskViews(db, 't.id=?', a.taskId ?? 0)[0]; if (!t) throw new Error('That task no longer exists.'); return t; }
const words = (a: Action, max = 200) => { const s = a.text?.trim(); if (!s) throw new Error('Nothing to save.'); return clip(s, max); };
const priority = (a: Action) => { const p = a.text?.trim().toLowerCase() as Priority; if (!PRIORITIES.includes(p)) throw new Error('Unknown priority.'); return p; };
const moment = (a: Action) => { const d = new Date(a.date && a.date.length === 10 ? `${a.date}T09:00` : a.date ?? ''); if (Number.isNaN(d.getTime())) throw new Error('No date.'); return d; };
const lines = (a: Action) => words(a, 2000).split('\n').map((s) => s.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean).slice(0, 10);

export function labelFor(db: Db, a: Action): string {
  if (a.do === 'new_task') return `Add a task: ${words(a)}`;
  if (a.do === 'remind') return `Remind me on ${moment(a).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}: ${words(a)}`;
  const t = `"${clip(need(db, a).title, 70)}"`;
  switch (a.do) {
    case 'steps': return `Save ${lines(a).length} steps on ${t}`;
    case 'done': return `Mark ${t} as done`;
    case 'drop': return `Cancel ${t}`;
    case 'later': return `Set ${t} aside until ${longDate(DAY.parse(a.date))}`;
    case 'owner': return `Give ${t} to ${words(a, 100)}`;
    case 'priority': return `Make ${t} ${priority(a)} priority`;
    case 'deadline': return `Set the deadline of ${t} to ${longDate(DAY.parse(a.date))}`;
    case 'follow_up': return `Follow up on ${t} on ${longDate(DAY.parse(a.date))}`;
    case 'draft': return `Write a message about ${t}`;
  }
}
/** Runs only when the user clicks. */
export async function carryOut(db: Db, ai: Ai, a: Action): Promise<{ draft?: { id: number; body: string }; taskId: number | null }> {
  const label = labelFor(db, a); const why = 'Suggested by the agent.';
  if (a.do === 'new_task') return { taskId: createTask(db, { title: words(a), owner: getSettings(db).myNames[0] ?? 'You', status: 'Pending' }, 'You', why) };
  if (a.do === 'remind') { const id = db.insert('reminders', { key: `mine:${crypto.randomUUID()}`, title: words(a), task_id: a.taskId && db.get('SELECT 1 FROM tasks WHERE id=?', a.taskId) ? a.taskId : null, due_at: moment(a).toISOString(), state: 'open' }); db.audit('You', 'set a reminder', 'reminder', id, words(a)); return { taskId: null }; }
  const t = need(db, a);
  switch (a.do) {
    case 'steps': saveNote(db, `task:${t.id}`, { steps: lines(a).map((text) => ({ text, done: false })), basis: taskBasis(t), by: 'You' }); db.audit('You', 'saved steps', 'task', t.id, label); break;
    case 'later': saveNote(db, `task:${t.id}`, { verdict: 'later', show_on: DAY.parse(a.date), why: 'You set this aside.', basis: taskBasis(t), by: 'You' }); db.audit('You', 'set aside', 'task', t.id, `until ${a.date}`); break;
    case 'done': updateTask(db, t.id, { status: 'Completed' }, 'You', why); break;
    case 'drop': updateTask(db, t.id, { status: 'Cancelled' }, 'You', why); break;
    case 'owner': updateTask(db, t.id, { owner: words(a, 100) }, 'You', why); break;
    case 'priority': updateTask(db, t.id, { priority: priority(a) }, 'You', why); break;
    case 'deadline': updateTask(db, t.id, { deadline: DAY.parse(a.date) }, 'You', why); break;
    case 'follow_up': updateTask(db, t.id, { next_follow_up: DAY.parse(a.date) }, 'You', why); break;
    case 'draft': return { taskId: t.id, draft: await makeDraft(db, ai, t.id, /firm/i.test(a.text ?? '') ? 'firm' : 'friendly') };
  }
  return { taskId: t.id };
}
