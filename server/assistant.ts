import type { Ai } from './ai.ts';
import { type Db, getSettings } from './db.ts';
import { unansweredQuestions, vendorNames } from './engine.ts';
import { planText } from './plan.ts';
import { clip, mentions, samePerson, tokens } from './text.ts';
import { longDate, now, nowIso } from './time.ts';
import { todos } from './todo.ts';
import type { TaskView, Vendor } from './types.ts';
import { attention, codeUpdates, nextAction, openTasks, taskViews, vendorViews } from './views.ts';

export interface Reply { text: string; taskIds: number[]; messageIds: number[]; draft?: { id: number; body: string }; sources?: { title: string; url: string }[]; by: 'ai' | 'rules' }
const list = (ts: TaskView[]) => ts.map((t) => `- ${t.title}${t.owner ? ` (${t.owner}` : ' (no owner'}, ${t.displayStatus.toLowerCase()}${t.deadline ? `, due ${t.deadline}` : ''})`).join('\n');

function people(db: Db): string[] {
  const s = new Set(db.all<{ name: string }>('SELECT name FROM people').map((p) => p.name));
  for (const t of openTasks(db)) { if (t.owner) s.add(t.owner); if (t.blocked_person) s.add(t.blocked_person); }
  return [...s].sort((a, b) => b.length - a.length);
}
function tasksFor(db: Db, q: string): { name: string; tasks: TaskView[] } | null {
  const open = openTasks(db);
  const vendor = db.all<Vendor>('SELECT * FROM vendors').find((v) => vendorNames(v).some((n) => mentions(q, n)) || (!!v.contact_name && mentions(q, v.contact_name.split(' ')[0])));
  const person = people(db).find((p) => mentions(q, p) || mentions(q, p.split(' ')[0]));
  if (vendor && !(person && !mentions(q, vendor.name))) return { name: vendor.name, tasks: open.filter((t) => t.vendor_id === vendor.id) };
  if (person) return { name: person, tasks: open.filter((t) => samePerson(t.owner, person) || samePerson(t.blocked_person, person)) };
  return vendor ? { name: vendor.name, tasks: open.filter((t) => t.vendor_id === vendor.id) } : null;
}

/** Answers from the database alone. Used without an API key, and to choose what the AI gets to see. */
function lookUp(db: Db, q: string): Reply {
  const say = (text: string, tasks: TaskView[] = [], messageIds: number[] = []): Reply => ({ text, taskIds: tasks.map((t) => t.id), messageIds, by: 'rules' });
  if (/\b(my (day|plan|schedule)|day plan|plan (for )?(today|tomorrow)|schedule)\b/i.test(q)) return say(planText(db));
  const open = openTasks(db); const about = tasksFor(db, q);
  if (!about && /\b(what|where) (should|do) i (do |start)|do first|start with|simpl|too much|overwhelm/i.test(q)) {
    const first = todos(db).filter((x) => !x.done); if (!first.length) return say('Nothing needs you right now. Take a break.');
    const rest = first.length - 3; return say(`Only think about ${first.length === 1 ? 'this' : 'these'}:\n${first.slice(0, 3).map((x) => `- ${x.title}`).join('\n')}${rest > 0 ? `\nThe other ${rest} can come after.` : ''}`, open.filter((t) => first.slice(0, 3).some((x) => x.taskId === t.id)));
  }
  if (!about && /\b(can|could|safely) .*(wait|later|tomorrow)|postpone/i.test(q)) {
    const now = new Set(todos(db).map((x) => x.taskId)); const w = open.filter((t) => !now.has(t.id) && t.status !== 'Blocked' && t.kind !== 'approval');
    return say(w.length ? `Nothing on these is due today, so they can wait:\n${list(w.slice(0, 8))}${w.length > 8 ? `\nAnd ${w.length - 8} more.` : ''}` : 'Nothing is clearly safe to leave. Your plan for the day shows what fits.', w.slice(0, 8));
  }
  if (/what happened|happened in|summar|today in|new in/i.test(q)) {
    const convs = db.all<{ id: number; name: string; connector: string }>('SELECT id,name,connector FROM conversations');
    const named = convs.filter((c) => mentions(q, c.name));
    const pick = named.length ? named : /whatsapp|group/i.test(q) ? convs.filter((c) => c.connector === 'whatsapp') : /git ?hub|repo|commit/i.test(q) ? convs.filter((c) => c.connector === 'github') : convs;
    const start = now(); start.setHours(0, 0, 0, 0);
    const ids = new Set(pick.map((c) => c.id));
    const ms = db.all<{ id: number; conversation_id: number; sender: string; body: string; name: string }>('SELECT m.id,m.conversation_id,m.sender,m.body,c.name FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.sent_at>=? ORDER BY m.sent_at', start.toISOString()).filter((m) => ids.has(m.conversation_id));
    if (!ms.length) return say('No new messages today in the conversations OpsPilot can see.');
    return say(`${ms.length} ${ms.length === 1 ? 'message' : 'messages'} today:\n${ms.slice(-15).map((m) => `- ${m.sender} in ${m.name}: ${clip(m.body.replace(/\s+/g, ' '), 160)}`).join('\n')}`, [], ms.slice(-15).map((m) => m.id));
  }
  if (/block|stuck|stopping/i.test(q)) {
    const b = open.filter((t) => t.status === 'Blocked' && (!about || samePerson(t.blocked_person, about.name) || about.tasks.includes(t)));
    return say(b.length ? `${about ? `${about.name} has` : 'There are'} ${b.length} open ${b.length === 1 ? 'blocker' : 'blockers'}:\n${b.map((t) => `- ${t.title}. ${t.owner ? `${t.owner} owns it` : 'Nobody owns it yet'}, open ${t.waitingDays} days. ${nextAction(t)}`).join('\n')}` : `Nothing is recorded as blocking ${about?.name ?? 'anyone'}.`, b);
  }
  if (/vendor/i.test(q) && /(respond|repl|silent|quiet|heard)/i.test(q)) {
    const v = vendorViews(db).filter((x) => x.notResponding);
    return say(v.length ? `Waiting on a reply from:\n${v.map((x) => `- ${x.name}: ${x.silentDays === null ? 'no reply on record' : `last reply ${x.silentDays} days ago`}, ${x.waitingCount} open`).join('\n')}` : 'Every vendor with open work has replied recently.', open.filter((t) => t.status === 'Waiting for Vendor' && v.some((x) => x.id === t.vendor_id)));
  }
  if (/\bwho\b.*(repl|respond|answer|got back)|waiting (on|for)/i.test(q) && !about) {
    const w = open.filter((t) => t.status.startsWith('Waiting'));
    return say(w.length ? `You are waiting on:\n${list(w)}` : 'You are not waiting on anyone.', w);
  }
  if (/approv|sign.?off/i.test(q)) {
    const a = open.filter((t) => t.kind === 'approval' && (!about || about.tasks.includes(t)));
    return say(a.length ? `${a.length} ${a.length === 1 ? 'approval is' : 'approvals are'} outstanding:\n${list(a)}` : 'No approvals are outstanding.', a);
  }
  if (/overdue|late\b|missed/i.test(q)) {
    const o = open.filter((t) => t.displayStatus === 'Overdue' && (!about || about.tasks.includes(t)));
    return say(o.length ? `${o.length} overdue:\n${list(o)}` : 'Nothing is overdue.', o);
  }
  if (about) return say(about.tasks.length ? `${about.tasks.length} open with ${about.name}:\n${list(about.tasks)}` : `Nothing is open with ${about.name}.`, about.tasks);
  if (/attention|today|priorit|focus|next|urgent/i.test(q)) {
    const a = attention(db, open).slice(0, 6);
    return say(a.length ? `Start with these:\n${a.map((x) => `- ${x.task.title}. ${x.reasons.join('. ')}. ${x.next}`).join('\n')}` : 'Nothing needs you right now.', a.map((x) => x.task));
  }
  const want = tokens(q);
  const hits = taskViews(db).map((t) => ({ t, n: [...tokens(`${t.title} ${t.vendor ?? ''} ${t.project ?? ''}`)].filter((x) => want.has(x)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n).slice(0, 6).map((x) => x.t);
  return say(hits.length ? `The closest tasks I found:\n${list(hits)}` : 'I could not find anything about that. Try a person, a vendor, "overdue", "approvals" or "blocked".', hits);
}

export async function ask(db: Db, ai: Ai, question: string): Promise<Reply> {
  if (/^\s*(draft|write|compose)\b/i.test(question)) {
    const about = tasksFor(db, question);
    const t = about && attention(db, about.tasks)[0]?.task || about?.tasks[0];
    if (!t) return { text: 'Tell me who the message is for, for example "Draft a follow-up for Textline".', taskIds: [], messageIds: [], by: 'rules' };
    const draft = await makeDraft(db, ai, t.id, /firm|escalat|strong/i.test(question) ? 'firm' : 'friendly');
    return { text: `Here is a draft about "${t.title}". Nothing has been sent.`, draft, taskIds: [t.id], messageIds: [], by: draft.by };
  }
  if (/^\s*(research|find (a|the) (fix|solution)|look up)\b/i.test(question)) return research(db, ai, question, null);
  const base = lookUp(db, question);
  if (!ai.ready) return base;
  const open = openTasks(db); const want = tokens(question);
  const recent = db.all<{ id: number; sender: string; body: string; sent_at: string; conversation: string }>('SELECT m.id,m.sender,m.body,m.sent_at,c.name conversation FROM messages m JOIN conversations c ON c.id=m.conversation_id ORDER BY m.sent_at DESC LIMIT 1500');
  const picked = new Set(base.messageIds);
  const msgs = recent.map((m, i) => ({ m, n: (picked.has(m.id) ? 10 : 0) + [...tokens(`${m.body} ${m.sender} ${m.conversation}`)].filter((x) => want.has(x)).length + (i < 25 ? 0.5 : 0) })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 50).map((x) => x.m);
  const context = {
    now: nowIso(), user: getSettings(db).myNames[0] ?? 'You',
    tasks: open.map((t) => ({ id: t.id, title: t.title, status: t.displayStatus, kind: t.kind, owner: t.owner, blockedPerson: t.blocked_person, vendor: t.vendor, project: t.project, deadline: t.deadline, openDays: t.waitingDays, waitsOn: t.dependsOn.filter((d) => !d.done).map((d) => d.title) })),
    needsAttention: attention(db, open).slice(0, 10).map((a) => ({ id: a.task.id, reasons: a.reasons })),
    vendors: vendorViews(db).map((v) => ({ name: v.name, contact: v.contact_name, daysSinceReply: v.silentDays, milestones: v.milestones.map((m) => `${m.title}: ${m.status}`) })),
    unansweredQuestions: unansweredQuestions(db).map((q) => ({ messageId: q.message_id, from: q.sender, question: q.quote, hours: q.hours })),
    code: codeUpdates(db, new Date(now().getTime() - 3 * 86_400_000).toISOString(), 25).map((c) => ({ messageId: c.id, repo: c.repo, by: c.sender, what: c.body })),
    messages: msgs.sort((a, b) => a.sent_at.localeCompare(b.sent_at)),
  };
  try {
    const a = await ai.answer(question, context);
    const known = (table: string, ids: number[]) => [...new Set(ids)].filter((id) => db.get(`SELECT 1 FROM ${table} WHERE id=?`, id));
    return { text: a.answer, taskIds: known('tasks', a.taskIds), messageIds: known('messages', a.messageIds), by: 'ai' };
  } catch (e) {
    return { ...base, text: `${base.text}\n\n${ai.provider.label} could not answer, so this comes from the task list only. (${e instanceof Error ? e.message : e})` };
  }
}

export async function makeDraft(db: Db, ai: Ai, taskId: number, tone: 'friendly' | 'firm'): Promise<{ id: number; body: string; by: 'ai' | 'rules' }> {
  const t = taskViews(db, 't.id=?', taskId)[0];
  if (!t) throw new Error('That task no longer exists.');
  const me = getSettings(db).myNames[0] ?? 'You';
  const contact = t.vendor_id ? db.get<{ n: string | null }>('SELECT contact_name n FROM vendors WHERE id=?', t.vendor_id)?.n : null;
  const to = t.owner && t.owner !== me ? t.owner : contact ?? null;
  let body = ''; let by: 'ai' | 'rules' = 'rules';
  if (ai.ready) {
    const sources = db.all<{ sender: string; sent_at: string; body: string }>('SELECT DISTINCT m.sender,m.sent_at,m.body FROM task_sources s JOIN messages m ON m.id=s.message_id WHERE s.task_id=? ORDER BY m.sent_at DESC LIMIT 8', taskId);
    body = await ai.draft({ from: me, to, task: { title: t.title, status: t.displayStatus, deadline: t.deadline, openDays: t.waitingDays, holdingUp: db.all<{ title: string; blocked_person: string | null }>("SELECT t.title,t.blocked_person FROM task_dependencies d JOIN tasks t ON t.id=d.task_id WHERE d.depends_on_id=? AND t.status NOT IN ('Completed','Cancelled')", taskId) }, messages: sources }, tone === 'firm' ? 'firm but polite, making clear this is now holding up work' : 'friendly and brief');
    by = 'ai';
  }
  if (!body) {
    const hi = to ? `Hi ${to.split(' ')[0]},` : 'Hi,'; const what = `"${t.title}"`;
    const since = t.waitingDays > 0 ? ` It has been open for ${t.waitingDays} ${t.waitingDays === 1 ? 'day' : 'days'}.` : '';
    body = tone === 'firm'
      ? `${hi} ${what} is still open on our side and it is now holding up work.${since} Please confirm today who is handling it and the date it will be done. If something is needed from us, tell me now and I will arrange it.`
      : `${hi} a quick follow-up on ${what}.${since} Could you share where it stands and when we can expect it${t.deadline ? `? We were working towards ${longDate(t.deadline)}.` : '?'} Let me know if you need anything from our side.`;
  }
  const id = db.insert('drafts', { task_id: taskId, vendor_id: t.vendor_id, recipient: to, tone, body, method: by, created_at: nowIso() });
  db.audit('OpsPilot', 'wrote a draft', 'task', taskId, `${tone} message to ${to ?? 'nobody named'}. Not sent.`);
  return { id, body, by };
}

export async function research(db: Db, ai: Ai, question: string, taskId: number | null): Promise<Reply> {
  if (!ai.ready || !ai.provider.search) return { text: ai.ready ? `Research needs web search, which works with Claude or ChatGPT. You are using ${ai.provider.label}. You can switch in Connections.` : 'Research needs a Claude or ChatGPT API key. Add one in Connections.', taskIds: taskId ? [taskId] : [], messageIds: [], by: 'rules' };
  const r = await ai.research(question);
  db.insert('research', { task_id: taskId, question, answer: r.answer, sources: JSON.stringify(r.sources), created_at: nowIso() });
  db.audit('You', 'asked for research', taskId ? 'task' : null, taskId, clip(question, 160));
  return { text: r.answer, sources: r.sources, taskIds: taskId ? [taskId] : [], messageIds: [], by: 'ai' };
}
