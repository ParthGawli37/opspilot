import type { Conversation, ExtractedItem, Message, Priority, Task, TaskKind, TaskStatus, Vendor } from './types.ts';
import { type Db, getSettings } from './db.ts';
import { addBusinessDays, addDays, lastWorkday, now, nowIso, resolveDeadline, today } from './time.ts';
import { clip, containsQuote, dice, mentions, overlap, samePerson, tokens } from './text.ts';

const CLOSED = ['Completed', 'Cancelled'];
export const isOpen = (t: Pick<Task, 'status'>): boolean => !CLOSED.includes(t.status);
export const isWaiting = (s: string): boolean => s === 'Waiting for Vendor' || s === 'Waiting for Internal Team';

export interface IncomingMessage {
  externalId: string; sender: string; senderEmail?: string | null; isMe: boolean; body: string; sentAt: string; partial?: boolean;
  /** Set when a connector already knows what the message means, so no reader is needed. */
  processedBy?: string;
}
export interface IncomingConversation { connector: string; externalId: string; name: string; isGroup?: boolean; url?: string | null }

export function upsertConversation(db: Db, c: IncomingConversation): Conversation {
  const found = db.get<Conversation>('SELECT * FROM conversations WHERE connector=? AND external_id=?', c.connector, c.externalId);
  if (found) {
    if (c.isGroup && !found.is_group) db.update('conversations', found.id, { is_group: 1 });
    return found;
  }
  const vendors = db.all<Vendor>('SELECT * FROM vendors');
  const vendor = vendors.find((v) => vendorNames(v).some((n) => mentions(c.name, n)));
  const project = db.all<{ id: number; name: string }>('SELECT * FROM projects').find((p) => mentions(c.name, p.name));
  const id = db.insert('conversations', {
    connector: c.connector, external_id: c.externalId, name: c.name, is_group: c.isGroup ? 1 : 0,
    vendor_id: vendor?.id, project_id: project?.id, url: c.url,
  });
  return db.get<Conversation>('SELECT * FROM conversations WHERE id=?', id)!;
}

export function addMessage(db: Db, conv: Conversation, m: IncomingMessage): number | null {
  if (!m.body.trim()) return null;
  if (db.get('SELECT 1 FROM messages WHERE conversation_id=? AND external_id=?', conv.id, m.externalId)) return null;
  const id = db.insert('messages', {
    conversation_id: conv.id, external_id: m.externalId, sender: m.sender, sender_email: m.senderEmail,
    is_me: m.isMe ? 1 : 0, body: m.body, sent_at: m.sentAt, partial: m.partial ? 1 : 0,
    processed_by: m.processedBy, received_at: nowIso(),
  });
  if (!m.isMe && conv.connector !== 'document' && conv.connector !== 'clickup' && conv.connector !== 'github') rememberPerson(db, conv, m);
  return id;
}

function rememberPerson(db: Db, conv: Conversation, m: IncomingMessage): void {
  if (/^\+?[\d\s()-]+$/.test(m.sender)) return;
  const known = db.get<{ id: number; email: string | null }>('SELECT id,email FROM people WHERE name=?', m.sender);
  if (known) { if (!known.email && m.senderEmail) db.update('people', known.id, { email: m.senderEmail }); return; }
  const domain = m.senderEmail?.split('@')[1]?.toLowerCase();
  const byDomain = domain && !/^(gmail|outlook|yahoo|hotmail)\./.test(domain)
    ? db.all<Vendor>('SELECT * FROM vendors WHERE email IS NOT NULL').find((v) => v.email!.toLowerCase().endsWith('@' + domain)) : undefined;
  const vendorId = byDomain?.id ?? (conv.is_group ? null : conv.vendor_id);
  db.insert('people', { name: m.sender, email: m.senderEmail, vendor_id: vendorId, role: vendorId ? 'vendor' : 'unknown' });
  if (byDomain && !conv.vendor_id) { db.update('conversations', conv.id, { vendor_id: byDomain.id }); conv.vendor_id = byDomain.id; }
}

export const vendorNames = (v: Vendor): string[] => [v.name, ...v.aliases.split(',').map((s) => s.trim()).filter(Boolean)];

/** When to chase next. Business days only, sooner for urgent work, never later than the day before the deadline. */
export function followUpDate(db: Db, t: Pick<Task, 'status' | 'priority' | 'deadline' | 'vendor_id'>, from = today()): string | null {
  if (CLOSED.includes(t.status)) return null;
  const vendorDays = t.vendor_id ? db.get<{ d: number | null }>('SELECT follow_up_days d FROM vendors WHERE id=?', t.vendor_id)?.d : null;
  const byPriority = getSettings(db).followUpDays;
  const base = isWaiting(t.status) || t.status === 'Blocked' ? Math.min(vendorDays ?? 99, byPriority[t.priority]) : byPriority[t.priority] + 1;
  let date = addBusinessDays(from, base);
  if (t.deadline) { const before = lastWorkday(addDays(t.deadline, -1)); if (before > from && before < date) date = before; }
  return date;
}

export interface NewTask {
  title: string; description?: string; kind?: TaskKind; status?: TaskStatus; priority?: Priority;
  project_id?: number | null; vendor_id?: number | null; owner?: string | null; blocked_person?: string | null;
  deadline?: string | null; next_follow_up?: string | null; confidence?: number | null;
  external_ref?: string | null; external_url?: string | null; external_state?: string | null;
}
export function createTask(db: Db, t: NewTask, actor: string, why = ''): number {
  const at = nowIso();
  const row = { status: 'New' as TaskStatus, priority: 'normal' as Priority, kind: 'task' as TaskKind, ...t };
  const id = db.insert('tasks', {
    ...row, title: clip(row.title.trim(), 200), created_by: actor, waiting_since: at, created_at: at, updated_at: at,
    completed_at: row.status === 'Completed' ? at : null,
    next_follow_up: t.next_follow_up ?? followUpDate(db, { status: row.status, priority: row.priority, deadline: t.deadline ?? null, vendor_id: t.vendor_id ?? null }),
  });
  db.audit(actor, 'created task', 'task', id, why || row.title);
  return id;
}

export type TaskPatch = Partial<Pick<Task, 'title' | 'description' | 'kind' | 'status' | 'priority' | 'project_id' | 'vendor_id' | 'owner' | 'blocked_person' | 'deadline' | 'next_follow_up' | 'external_state'>>;
export function updateTask(db: Db, id: number, patch: TaskPatch, actor: string, why = ''): void {
  const cur = db.get<Task>('SELECT * FROM tasks WHERE id=?', id);
  if (!cur) throw new Error('That task no longer exists.');
  const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && cur[k as keyof Task] !== v)) as TaskPatch;
  if (!Object.keys(changed).length) return;
  const next = { ...cur, ...changed };
  const extra: Record<string, string | null> = { updated_at: nowIso() };
  if (changed.status) {
    extra.waiting_since = nowIso();
    extra.completed_at = changed.status === 'Completed' ? nowIso() : null;
  }
  if (changed.next_follow_up === undefined && (changed.status || changed.priority || changed.deadline !== undefined)) extra.next_follow_up = followUpDate(db, next);
  db.update('tasks', id, { ...changed, ...extra });
  const said = Object.entries(changed).filter(([k]) => k !== 'external_state').map(([k, v]) => `${k.replaceAll('_', ' ')}: ${cur[k as keyof Task] ?? 'none'} to ${v ?? 'none'}`).join('; ');
  if (said) db.audit(actor, 'updated task', 'task', id, why ? `${said}. ${why}` : said);
}

export function addDependency(db: Db, taskId: number, dependsOn: number, actor: string): void {
  if (taskId === dependsOn) throw new Error('A task cannot depend on itself.');
  // Walk up from the new parent. Meeting the task again would make a loop.
  const loop = db.get(`WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT d.depends_on_id FROM task_dependencies d JOIN up ON d.task_id=up.id) SELECT 1 FROM up WHERE id=?`, dependsOn, taskId);
  if (loop) throw new Error('Those tasks would end up waiting on each other.');
  if (db.run('INSERT OR IGNORE INTO task_dependencies VALUES(?,?)', taskId, dependsOn).changes) db.audit(actor, 'added dependency', 'task', taskId, `waits on task ${dependsOn}`);
}

const linkSource = (db: Db, taskId: number, item: ExtractedItem): void => {
  db.run('INSERT OR IGNORE INTO task_sources VALUES(?,?,?,?)', taskId, item.messageId, item.quote, item.confidence);
};

interface Ctx { vendorId: number | null; projectId: number | null; conv: Conversation; msg: Message }

function findMatch(db: Db, item: ExtractedItem, ctx: Ctx, loose: boolean): { task: Task; score: number } | null {
  const open = db.all<Task & { conv: number }>(
    `SELECT t.*, EXISTS(SELECT 1 FROM task_sources s JOIN messages m ON m.id=s.message_id WHERE s.task_id=t.id AND m.conversation_id=?) conv
     FROM tasks t WHERE t.status NOT IN ('Completed','Cancelled')`, ctx.conv.id);
  if (item.relatedTaskId) { const t = open.find((x) => x.id === item.relatedTaskId); if (t) return { task: t, score: 1 }; }
  const a = tokens(`${item.title} ${loose ? item.quote : ''}`);
  let best: { task: Task; score: number } | null = null;
  for (const t of open) {
    // Two different vendors are never the same piece of work, however alike the words are.
    if (ctx.vendorId && t.vendor_id && ctx.vendorId !== t.vendor_id) continue;
    // Being stuck on something is not the same piece of work as doing it. Those are joined as a dependency instead.
    if (!loose && (item.type === 'blocker') !== (t.kind === 'blocker')) continue;
    const b = tokens(t.title);
    const alike = loose ? Math.max(dice(a, b), overlap(a, b) * 0.8) : dice(a, b);
    if (alike < (loose ? 0.3 : 0.5)) continue;
    const score = alike + (ctx.vendorId && t.vendor_id === ctx.vendorId ? 0.15 : 0) + (t.conv ? 0.1 : 0) + (ctx.projectId && t.project_id === ctx.projectId ? 0.05 : 0);
    if (score >= (loose ? 0.45 : 0.6) && (!best || score > best.score)) best = { task: t, score };
  }
  return best;
}

function findMilestone(db: Db, item: ExtractedItem, vendorId: number | null): { id: number; title: string } | null {
  // Sending paperwork is not the same as the step being finished, so "I have shared the KYC documents" does not count.
  if (!vendorId || /\b(shared|sent|submitted|uploaded)\b/i.test(item.quote)) return null;
  const text = `${item.title} ${item.quote}`;
  let best: { id: number; title: string } | null = null; let top = 0;
  for (const m of db.all<{ id: number; title: string; keywords: string }>("SELECT id,title,keywords FROM milestones WHERE vendor_id=? AND status<>'Done'", vendorId)) {
    const n = m.keywords.split(',').map((k) => k.trim()).filter(Boolean).filter((k) => mentions(text, k)).length;
    if (n > top) { top = n; best = m; }
  }
  return best;
}

export function propose(db: Db, p: { kind: string; title: string; payload: object; taskId?: number | null; milestoneId?: number | null; item?: ExtractedItem }): void {
  const dup = db.get(`SELECT 1 FROM proposals WHERE state='open' AND kind=? AND task_id IS ? AND milestone_id IS ? AND (? OR title=?)`,
    p.kind, p.taskId, p.milestoneId, p.taskId || p.milestoneId ? 1 : 0, p.title);
  if (dup) return;
  const id = db.insert('proposals', {
    kind: p.kind, title: p.title, payload: JSON.stringify(p.payload), task_id: p.taskId, milestone_id: p.milestoneId,
    message_id: p.item?.messageId, quote: p.item?.quote, confidence: p.item?.confidence, created_at: nowIso(),
  });
  db.audit('OpsPilot', 'asked for review', 'proposal', id, p.title);
}

const KIND: Partial<Record<ExtractedItem['type'], TaskKind>> = { request: 'request', commitment: 'commitment', approval_needed: 'approval', blocker: 'blocker' };

/** Takes one extracted item, checks it, and turns it into a task, a task update, or a question for the user. */
export function applyItem(db: Db, item: ExtractedItem, method: 'ai' | 'rules'): void {
  const msg = db.get<Message>('SELECT * FROM messages WHERE id=?', item.messageId);
  if (!msg) return;
  if (!containsQuote(msg.body, item.quote)) {
    db.audit('OpsPilot', 'rejected an unsupported finding', 'message', msg.id, `The quote was not in the message: ${clip(item.title, 100)}`);
    return;
  }
  const s = getSettings(db);
  const conv = db.get<Conversation>('SELECT * FROM conversations WHERE id=?', msg.conversation_id)!;
  const vendors = db.all<Vendor>('SELECT * FROM vendors');
  const text = `${item.vendor ?? ''} ${item.title} ${item.quote}`;
  const person = db.get<{ vendor_id: number | null; role: string }>('SELECT vendor_id,role FROM people WHERE name=?', msg.sender);
  const vendorId = vendors.find((v) => vendorNames(v).some((n) => mentions(text, n)))?.id ?? conv.vendor_id ?? person?.vendor_id ?? null;
  const projects = db.all<{ id: number; name: string }>('SELECT * FROM projects');
  let projectId = projects.find((p) => mentions(`${item.project ?? ''} ${text}`, p.name))?.id ?? conv.project_id;
  if (!projectId && vendorId) {
    const own = db.all<{ project_id: number }>('SELECT project_id FROM vendor_projects WHERE vendor_id=?', vendorId);
    if (own.length === 1) projectId = own[0].project_id;
  }
  const ctx: Ctx = { vendorId, projectId, conv, msg };
  const phraseOk = item.deadlinePhrase && containsQuote(msg.body, item.deadlinePhrase);
  const deadline = phraseOk ? resolveDeadline(item.deadlinePhrase, msg.sent_at, s.dayFirst) : null;
  const extractionId = db.insert('extractions', {
    message_id: msg.id, type: item.type, title: item.title, detail: item.detail, quote: item.quote,
    confidence: item.confidence, method, created_at: nowIso(),
  });
  const attach = (taskId: number) => { linkSource(db, taskId, item); db.update('extractions', extractionId, { task_id: taskId }); };

  if (item.type === 'completion' || item.type === 'approval_granted') {
    const match = findMatch(db, item, ctx, true);
    const ms = findMilestone(db, item, vendorId);
    if (!match && !ms) return;
    if (match) attach(match.task.id);
    const what = ms && (item.type === 'approval_granted' || !match) ? ms.title : match!.task.title;
    // Finished work and approvals always wait for the user, however sure the reader is.
    propose(db, { kind: item.type === 'completion' ? 'complete' : 'approve', title: item.type === 'completion' ? `Mark as done: ${what}` : `Mark as approved: ${what}`,
      payload: { taskId: match?.task.id ?? null, milestoneId: ms?.id ?? null, milestone: ms?.title ?? null }, taskId: match?.task.id, milestoneId: ms?.id, item });
    return;
  }
  if (item.type === 'status_update') {
    const match = findMatch(db, item, ctx, true);
    if (!match) return;
    attach(match.task.id);
    if (['New', 'Pending'].includes(match.task.status) && item.confidence >= s.autoCreateConfidence) {
      updateTask(db, match.task.id, { status: 'In Progress' }, 'OpsPilot', `${msg.sender} said: "${clip(item.quote, 120)}"`);
    }
    return;
  }
  const kind = KIND[item.type];
  if (!kind) return; // Questions, decisions and requirements are kept and shown, but are not tasks.

  const match = findMatch(db, item, ctx, false);
  if (match) {
    const t = match.task;
    attach(t.id);
    const patch: TaskPatch = {};
    if (deadline && !t.deadline) patch.deadline = deadline;
    if (item.type === 'commitment' && !t.owner) patch.owner = item.owner ?? msg.sender;
    updateTask(db, t.id, patch, 'OpsPilot', `${msg.sender} said: "${clip(item.quote, 120)}"`);
    if (deadline && t.deadline && deadline !== t.deadline) {
      propose(db, { kind: 'deadline', title: `Move the deadline to ${deadline}: ${t.title}`, payload: { taskId: t.id, deadline, was: t.deadline }, taskId: t.id, item });
    }
    return;
  }
  const row = shapeTask(db, item, kind, ctx, deadline, s.myNames);
  if (item.confidence < s.autoCreateConfidence) {
    propose(db, { kind: 'create', title: `Add a task: ${item.title}`, payload: { task: row, extractionId }, item });
    return;
  }
  const id = createTask(db, row, 'OpsPilot', `${msg.sender} in ${conv.name}: "${clip(item.quote, 160)}"`);
  attach(id);
  if (kind === 'blocker') linkBlocker(db, id, item, ctx);
}

function shapeTask(db: Db, item: ExtractedItem, kind: TaskKind, ctx: Ctx, deadline: string | null, myNames: string[]): NewTask {
  const { msg, conv, vendorId, projectId } = ctx;
  const me = myNames[0] ?? 'You';
  const people = db.all<{ name: string; vendor_id: number | null; role: string }>('SELECT name,vendor_id,role FROM people');
  const isMine = (n: string | null) => !!n && (samePerson(n, me) || myNames.some((x) => samePerson(n, x)));
  const other = people.find((p) => p.name === conv.name)?.name
    ?? db.get<{ sender: string }>('SELECT sender FROM messages WHERE conversation_id=? AND is_me=0 ORDER BY sent_at DESC', conv.id)?.sender ?? null;
  let owner = item.owner;
  if (!owner) {
    const named = [...myNames.map((name) => ({ name })), ...people].find((p) => p.name !== msg.sender && [p.name, p.name.split(' ')[0]].some((n) => new RegExp(`^(hi |hey |hello )?@?${n.replace(/[^\p{L}\p{N} ]/gu, '')}\\b`, 'iu').test(item.quote)))?.name;
    if (kind === 'commitment') owner = msg.is_me ? me : msg.sender;
    else if (kind === 'request') owner = named ?? (msg.is_me ? (conv.is_group ? null : other) : conv.is_group ? null : me);
    else if (kind === 'approval') owner = named ?? null;
  }
  if (!owner && !msg.is_me && /\b(your (side|end|approval|sign-?off|confirmation)|from you)\b/i.test(item.quote)) owner = me;
  if (isMine(owner)) owner = me;
  const ownerVendor = owner ? people.find((p) => samePerson(p.name, owner))?.vendor_id : null;
  let status: TaskStatus = 'New';
  if (kind === 'blocker') status = 'Blocked';
  else if (kind === 'approval') status = owner === me ? 'Pending' : vendorId ? 'Waiting for Vendor' : 'Waiting for Internal Team';
  else if (owner && owner !== me) status = ownerVendor || (vendorId && !conv.is_group) ? 'Waiting for Vendor' : 'Waiting for Internal Team';
  else if (kind === 'commitment') status = 'Pending';
  const senderIsVendor = !!people.find((p) => p.name === msg.sender)?.vendor_id;
  const blocked = kind === 'blocker' ? item.blockedPerson ?? (msg.is_me ? me : senderIsVendor ? null : msg.sender) : null;
  return { title: item.title, description: item.detail, kind, status, priority: item.priority, project_id: projectId, vendor_id: vendorId, owner, blocked_person: blocked, deadline, confidence: item.confidence };
}

/** Joins a blocker to the open work it seems to be waiting for. */
function linkBlocker(db: Db, id: number, item: ExtractedItem, ctx: Ctx): void {
  if (!ctx.vendorId) return;
  const a = tokens(`${item.title} ${item.quote}`);
  const c = db.all<Task>(`SELECT * FROM tasks WHERE status NOT IN ('Completed','Cancelled') AND kind<>'blocker' AND vendor_id=? AND id<>?`, ctx.vendorId, id)
    .map((t) => ({ t, n: overlap(a, tokens(t.title)) })).filter((x) => x.n >= 0.4).sort((x, y) => y.n - x.n)[0];
  if (c) {
    addDependency(db, id, c.t.id, 'OpsPilot');
    if (c.t.owner) updateTask(db, id, { owner: c.t.owner }, 'OpsPilot', 'Same owner as the work it waits on.');
  }
}

export interface ExternalTask {
  ref: string; url: string; state: string; task: NewTask; messageId: number; quote: string;
}
/** For ClickUp and GitHub, where the other tool already tracks the status. The user's own edits stay until the source changes again. */
export function syncExternal(db: Db, e: ExternalTask, source: string): void {
  const cur = db.get<Task>('SELECT * FROM tasks WHERE external_ref=?', e.ref);
  let id: number;
  if (!cur) {
    if (e.task.status === 'Completed' || e.task.status === 'Cancelled') return;
    id = createTask(db, { ...e.task, external_ref: e.ref, external_url: e.url, external_state: e.state, confidence: 1 }, source, `From ${source}: ${e.task.title}`);
  } else {
    if (cur.external_state === e.state) return;
    id = cur.id;
    const { title, status, priority, owner, deadline } = e.task;
    updateTask(db, id, { title, status, priority, owner, deadline, external_state: e.state }, source, `Changed in ${source}.`);
  }
  db.run('INSERT OR IGNORE INTO task_sources VALUES(?,?,?,1)', id, e.messageId, e.quote);
}

export function decideProposal(db: Db, id: number, accept: boolean): void {
  const p = db.get<{ id: number; kind: string; title: string; payload: string; message_id: number | null; quote: string | null; confidence: number | null; state: string }>('SELECT * FROM proposals WHERE id=?', id);
  if (!p || p.state !== 'open') throw new Error('That suggestion was already handled.');
  const d = JSON.parse(p.payload);
  const why = p.quote ? `Evidence: "${clip(p.quote, 160)}"` : '';
  db.tx(() => {
    db.update('proposals', id, { state: accept ? 'accepted' : 'dismissed', decided_at: nowIso() });
    db.audit('You', accept ? 'accepted a suggestion' : 'dismissed a suggestion', 'proposal', id, p.title);
    if (!accept) { if (d.extractionId) db.update('extractions', d.extractionId, { dismissed: 1 }); return; }
    if (p.kind === 'create') {
      const t = createTask(db, d.task, 'You', why);
      if (p.message_id) db.run('INSERT OR IGNORE INTO task_sources VALUES(?,?,?,?)', t, p.message_id, p.quote, p.confidence);
      if (d.extractionId) db.update('extractions', d.extractionId, { task_id: t });
    } else if (p.kind === 'complete' || p.kind === 'approve') {
      if (d.taskId) updateTask(db, d.taskId, { status: 'Completed' }, 'You', why);
      if (d.milestoneId) setMilestone(db, d.milestoneId, 'Done', p.message_id);
    } else if (p.kind === 'deadline') updateTask(db, d.taskId, { deadline: d.deadline }, 'You', why);
    else if (p.kind === 'unblock') updateTask(db, d.taskId, { status: 'In Progress' }, 'You', 'Everything it was waiting for is done.');
  });
  tick(db);
}

export function setMilestone(db: Db, id: number, status: string, evidence: number | null = null): void {
  const m = db.get<{ title: string; status: string }>('SELECT title,status FROM milestones WHERE id=?', id);
  if (!m) throw new Error('That milestone no longer exists.');
  db.update('milestones', id, { status, evidence_message_id: evidence, updated_at: nowIso() });
  db.audit('You', 'updated milestone', 'milestone', id, `${m.title}: ${m.status} to ${status}`);
}

/** Regular housekeeping. Fast, needs no AI, and is safe to run as often as you like. */
export function tick(db: Db): void {
  const free = db.all<Task>(`SELECT t.* FROM tasks t WHERE t.status='Blocked'
    AND EXISTS(SELECT 1 FROM task_dependencies d WHERE d.task_id=t.id)
    AND NOT EXISTS(SELECT 1 FROM task_dependencies d JOIN tasks p ON p.id=d.depends_on_id WHERE d.task_id=t.id AND p.status NOT IN ('Completed','Cancelled'))`);
  for (const t of free) {
    if (db.get(`SELECT 1 FROM proposals WHERE kind='unblock' AND task_id=? AND created_at>=?`, t.id, t.waiting_since)) continue;
    propose(db, { kind: 'unblock', title: `No longer blocked: ${t.title}`, payload: { taskId: t.id }, taskId: t.id });
  }
}

export interface OpenQuestion { id: number; title: string; quote: string; sender: string; sent_at: string; conversation: string; conversation_id: number; message_id: number; hours: number }
/** Questions from other people that nobody else has written after. */
export function unansweredQuestions(db: Db): OpenQuestion[] {
  const cutoff = new Date(now().getTime() - getSettings(db).replyHours * 3_600_000).toISOString();
  return db.all<Omit<OpenQuestion, 'hours'>>(`SELECT e.id, e.title, e.quote, m.sender, m.sent_at, c.name conversation, c.id conversation_id, m.id message_id
    FROM extractions e JOIN messages m ON m.id=e.message_id JOIN conversations c ON c.id=m.conversation_id
    WHERE e.type='question' AND e.dismissed=0 AND m.is_me=0 AND m.sent_at<=? AND c.connector IN ('whatsapp','gmail')
    AND NOT EXISTS(SELECT 1 FROM messages r WHERE r.conversation_id=m.conversation_id AND r.sent_at>m.sent_at AND r.sender<>m.sender)
    ORDER BY m.sent_at`, cutoff).map((q) => ({ ...q, hours: Math.floor((now().getTime() - Date.parse(q.sent_at)) / 3_600_000) }));
}
