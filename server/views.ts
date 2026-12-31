import { type Db, getSettings, getState } from './db.ts';
import { isOpen, isWaiting, unansweredQuestions } from './engine.ts';
import { clip } from './text.ts';
import { addDays, daysBetween, localDate, now, nowIso, today } from './time.ts';
import type { Task, TaskView, Vendor } from './types.ts';

export function taskViews(db: Db, where = '1=1', ...params: (string | number)[]): TaskView[] {
  const rows = db.all<Task & { project: string | null; vendor: string | null; sourceCount: number }>(
    `SELECT t.*, p.name project, v.name vendor, (SELECT COUNT(DISTINCT message_id) FROM task_sources s WHERE s.task_id=t.id) sourceCount
     FROM tasks t LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN vendors v ON v.id=t.vendor_id WHERE ${where}`, ...params);
  const deps = db.all<{ task_id: number; id: number; title: string; status: string }>('SELECT d.task_id, t.id, t.title, t.status FROM task_dependencies d JOIN tasks t ON t.id=d.depends_on_id');
  const t0 = today();
  return rows.map((t) => ({
    ...t,
    displayStatus: isOpen(t) && t.deadline && t.deadline < t0 ? 'Overdue' : t.status,
    waitingDays: Math.max(0, daysBetween(localDate(new Date(t.waiting_since)), t0)),
    daysToDeadline: t.deadline ? daysBetween(t0, t.deadline) : null,
    dependsOn: deps.filter((d) => d.task_id === t.id).map((d) => ({ id: d.id, title: d.title, done: !isOpen({ status: d.status as Task['status'] }) })),
  }));
}
export const openTasks = (db: Db): TaskView[] => taskViews(db, "t.status NOT IN ('Completed','Cancelled')");

export interface Attention { task: TaskView; score: number; reasons: string[]; next: string }
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Ranks open work with fixed rules, so the order can always be explained. */
export function attention(db: Db, list = openTasks(db)): Attention[] {
  const t0 = today(); const { soonDays } = getSettings(db);
  const blocks = new Map<number, number>();
  for (const t of list) for (const d of t.dependsOn) if (!d.done) blocks.set(d.id, (blocks.get(d.id) ?? 0) + 1);
  return list.map((task) => {
    let score = 0; const reasons: string[] = []; const left = task.daysToDeadline;
    if (left !== null && left < 0) { score += 50 + Math.min(30, -left * 3); reasons.push(`Overdue by ${days(-left)}`); }
    else if (left === 0) { score += 40; reasons.push('Due today'); }
    else if (left !== null && left <= soonDays) { score += 25; reasons.push(`Due in ${days(left)}`); }
    if (task.status === 'Blocked') { score += 30; reasons.push(task.blocked_person ? `${task.blocked_person} is blocked` : 'Blocked'); }
    if (task.next_follow_up && task.next_follow_up <= t0 && (isWaiting(task.status) || task.status === 'Blocked')) { score += 25; reasons.push('Follow-up due'); }
    if (blocks.get(task.id)) { score += 20; reasons.push(`Holding up ${blocks.get(task.id)} other ${blocks.get(task.id) === 1 ? 'task' : 'tasks'}`); }
    if (task.kind === 'approval') { score += 10; reasons.push('Approval outstanding'); }
    if (score && task.priority === 'urgent') score += 25;
    if (score && task.priority === 'high') score += 10;
    if (!score && task.priority === 'urgent') { score = 25; reasons.push('Urgent'); }
    return { task, score, reasons, next: nextAction(task) };
  }).filter((a) => a.score >= 20).sort((a, b) => b.score - a.score || a.task.id - b.task.id);
}

export function nextAction(t: TaskView): string {
  const dep = t.dependsOn.find((d) => !d.done);
  if (dep) return `Clear "${clip(dep.title, 60)}" first.`;
  if (t.status === 'Waiting for Vendor') return `Follow up with ${t.owner ?? t.vendor ?? 'the vendor'}.`;
  if (t.status === 'Waiting for Internal Team') return t.owner ? `Ask ${t.owner} for an update.` : 'Decide who owns this.';
  if (t.status === 'Blocked') return t.owner ? `Ask ${t.owner} what is needed to clear this.` : t.vendor ? `Raise this with ${t.vendor}.` : 'Find out who can clear this.';
  if ((t.daysToDeadline ?? 0) < 0) return 'Finish it, or agree a new date.';
  return 'Do this next.';
}

export function vendorViews(db: Db) {
  const open = openTasks(db);
  return db.all<Vendor>('SELECT * FROM vendors ORDER BY name').map((v) => {
    const mine = open.filter((t) => t.vendor_id === v.id);
    const last = (me: number) => db.get<{ at: string }>(`SELECT MAX(m.sent_at) at FROM messages m JOIN conversations c ON c.id=m.conversation_id LEFT JOIN people p ON p.name=m.sender
      WHERE c.connector IN ('whatsapp','gmail') AND ((? AND m.is_me=1 AND c.vendor_id=?) OR (NOT ? AND m.is_me=0 AND (p.vendor_id=? OR (c.vendor_id=? AND c.is_group=0))))`, me, v.id, me, v.id, v.id)?.at ?? null;
    const lastResponse = last(0), lastSent = last(1);
    const milestones = db.all<{ id: number; title: string; status: string; keywords: string; evidence_message_id: number | null }>('SELECT id,title,status,keywords,evidence_message_id FROM milestones WHERE vendor_id=? ORDER BY position', v.id);
    const waiting = mine.filter((t) => t.status === 'Waiting for Vendor' || (t.status === 'Blocked' && !t.dependsOn.length));
    const followUps = mine.map((t) => t.next_follow_up).filter((d): d is string => !!d).sort();
    return {
      ...v, lastResponse, lastSent, milestones, openCount: mine.length, waitingCount: waiting.length,
      approvals: mine.filter((t) => t.kind === 'approval').length, nextFollowUp: followUps[0] ?? null,
      notResponding: waiting.length > 0 && (!lastResponse || daysBetween(localDate(new Date(lastResponse)), today()) >= (v.follow_up_days ?? 2)),
      silentDays: lastResponse ? daysBetween(localDate(new Date(lastResponse)), today()) : null,
      projects: db.all<{ id: number; name: string }>('SELECT p.id,p.name FROM projects p JOIN vendor_projects vp ON vp.project_id=p.id WHERE vp.vendor_id=?', v.id),
    };
  });
}
export type VendorView = ReturnType<typeof vendorViews>[number];

export function projectHealth(db: Db, list = openTasks(db)) {
  const t0 = today();
  return db.all<{ id: number; name: string }>('SELECT id,name FROM projects ORDER BY name').map((p) => {
    const mine = list.filter((t) => t.project_id === p.id);
    const overdue = mine.filter((t) => t.displayStatus === 'Overdue').length, blocked = mine.filter((t) => t.status === 'Blocked').length;
    const soon = mine.filter((t) => t.deadline && t.deadline >= t0 && t.deadline <= addDays(t0, 3)).length;
    const health = overdue >= 2 || (overdue && blocked) ? 'At risk' : overdue || blocked ? 'Needs care' : 'On track';
    const why = [overdue && `${overdue} overdue`, blocked && `${blocked} blocked`, soon && `${soon} due within 3 days`].filter(Boolean).join(', ') || (mine.length ? 'Nothing late or blocked' : 'No open work');
    return { ...p, open: mine.length, overdue, blocked, health, why };
  });
}

export function recentUpdates(db: Db, sinceIso: string, limit = 12) {
  return db.all<{ id: number; type: string; title: string; quote: string; confidence: number; method: string; message_id: number; task_id: number | null; sender: string; sent_at: string; conversation: string; connector: string }>(
    `SELECT e.id,e.type,e.title,e.quote,e.confidence,e.method,e.message_id,e.task_id,m.sender,m.sent_at,c.name conversation,c.connector
     FROM extractions e JOIN messages m ON m.id=e.message_id JOIN conversations c ON c.id=m.conversation_id
     WHERE e.dismissed=0 AND m.sent_at>=? ORDER BY m.sent_at DESC, e.id DESC LIMIT ?`, sinceIso, limit);
}
/** Commits, pull requests and builds, which come from GitHub already structured. */
export function codeUpdates(db: Db, sinceIso: string, limit = 12) {
  return db.all<{ id: number; sender: string; body: string; sent_at: string; repo: string; url: string | null }>(
    `SELECT m.id,m.sender,m.body,m.sent_at,c.name repo,c.url FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.connector='github' AND m.sent_at>=? ORDER BY m.sent_at DESC LIMIT ?`, sinceIso, limit);
}

export function proposals(db: Db) {
  return db.all<{ id: number; kind: string; title: string; quote: string | null; confidence: number | null; task_id: number | null; message_id: number | null; created_at: string; sender: string | null; conversation: string | null; sent_at: string | null; payload: string }>(
    `SELECT p.id,p.kind,p.title,p.quote,p.confidence,p.task_id,p.message_id,p.created_at,p.payload,m.sender,m.sent_at,c.name conversation FROM proposals p
     LEFT JOIN messages m ON m.id=p.message_id LEFT JOIN conversations c ON c.id=m.conversation_id WHERE p.state='open' ORDER BY p.id DESC`);
}

export function dashboard(db: Db) {
  const list = openTasks(db); const t0 = today(); const me = getSettings(db).myNames[0] ?? 'You';
  const byWait = (a: TaskView, b: TaskView) => b.waitingDays - a.waitingDays || a.id - b.id;
  const vendor = list.filter((t) => t.status === 'Waiting for Vendor').sort(byWait);
  const team = list.filter((t) => t.status === 'Waiting for Internal Team' || (t.status === 'Blocked' && t.owner !== me)).sort(byWait);
  const recs = getState<{ at: string; items: { taskId: number; action: string; why: string }[] }>(db, 'recommendations');
  const at = attention(db, list);
  const openIds = new Set(list.map((t) => t.id));
  const fresh = recs && now().getTime() - Date.parse(recs.at) < 24 * 3_600_000 ? recs.items.filter((r) => openIds.has(r.taskId)) : [];
  return {
    today: t0, attention: at, you: list.filter((t) => !vendor.includes(t) && !team.includes(t)).sort(byWait), vendor, team,
    approvals: list.filter((t) => t.kind === 'approval'),
    blockers: list.filter((t) => t.status === 'Blocked'),
    upcoming: list.filter((t) => t.deadline && t.deadline >= t0 && t.deadline <= addDays(t0, 7)).sort((a, b) => a.deadline!.localeCompare(b.deadline!)),
    questions: unansweredQuestions(db), projects: projectHealth(db, list),
    updates: recentUpdates(db, new Date(now().getTime() - 3 * 86_400_000).toISOString(), 8),
    code: codeUpdates(db, new Date(now().getTime() - 3 * 86_400_000).toISOString(), 8),
    recommendations: fresh.length ? { byAi: true, items: fresh } : { byAi: false, items: at.slice(0, 4).map((a) => ({ taskId: a.task.id, action: a.next, why: a.reasons.join('. ') })) },
    reviewCount: proposals(db).length,
  };
}

/** Everything stopping a developer, grouped by the person who is stuck. */
export function blockerBoard(db: Db) {
  const groups = new Map<string, TaskView[]>();
  for (const t of openTasks(db)) if (t.status === 'Blocked' || t.kind === 'blocker') {
    const who = t.blocked_person ?? 'Nobody named'; groups.set(who, [...(groups.get(who) ?? []), t]);
  }
  return [...groups].map(([person, tasks]) => ({ person, tasks: tasks.map((t) => ({ ...t, next: nextAction(t) })) })).sort((a, b) => b.tasks.length - a.tasks.length);
}

export function buildReport(db: Db) {
  const since = new Date(now().getTime() - 24 * 3_600_000).toISOString(); const d = dashboard(db);
  const brief = (t: TaskView) => ({ id: t.id, title: t.title, owner: t.owner, vendor: t.vendor, deadline: t.deadline, status: t.displayStatus, waitingDays: t.waitingDays });
  return {
    date: today(), createdAt: nowIso(),
    priorities: d.attention.slice(0, 5).map((a) => ({ ...brief(a.task), reasons: a.reasons, next: a.next })),
    updates: recentUpdates(db, since, 15).map((u) => ({ title: u.title, type: u.type, sender: u.sender, conversation: u.conversation, messageId: u.message_id })),
    code: codeUpdates(db, since, 15).map((c) => ({ body: c.body, repo: c.repo, sender: c.sender })),
    vendorPending: d.vendor.map(brief), approvals: d.approvals.map(brief), blockers: d.blockers.map(brief),
    overdue: openTasks(db).filter((t) => t.displayStatus === 'Overdue').map(brief),
    completed: taskViews(db, "t.status='Completed' AND t.completed_at>=?", since).map(brief),
    questions: d.questions.map((q) => ({ title: q.title, sender: q.sender, conversation: q.conversation, hours: q.hours })),
    recommendations: d.recommendations,
  };
}
