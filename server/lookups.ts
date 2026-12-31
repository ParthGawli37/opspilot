import type { Db } from './db.ts';
import { planText } from './plan.ts';
import { unansweredQuestions } from './engine.ts';
import { stepsOf } from './notes.ts';
import { clip, samePerson } from './text.ts';
import { now } from './time.ts';
import { reminders, todos } from './todo.ts';
import { type ToolName, TOOLS } from './tools.ts';
import type { TaskView } from './types.ts';
import { blockerBoard, buildReport, codeUpdates, nextAction, openTasks, proposals, taskViews, vendorViews } from './views.ts';

const brief = (t: TaskView) => ({ id: t.id, title: t.title, status: t.displayStatus, kind: t.kind, priority: t.priority, owner: t.owner, blockedPerson: t.blocked_person, vendor: t.vendor, project: t.project, deadline: t.deadline, nextFollowUp: t.next_follow_up, openDays: t.waitingDays });

/** Answers one tool call from the database. There is no tool here that writes. */
export function lookUpTool(db: Db, name: ToolName, input: unknown): unknown {
  switch (name) {
    case 'overview': {
      const open = openTasks(db); const list = todos(db).filter((t) => !t.done);
      return { today: now().toDateString(), toDo: list.slice(0, 20).map((t) => ({ what: t.title, why: t.why, taskId: t.taskId })), toDoTotal: list.length, reminders: reminders(db).due.slice(0, 10).map((r) => r.title), overdue: open.filter((t) => t.displayStatus === 'Overdue').length, blocked: open.filter((t) => t.status === 'Blocked').length, openTasks: open.length, suggestionsToReview: proposals(db).length };
    }
    case 'day_plan': return { plan: planText(db) };
    case 'list_tasks': {
      const f = TOOLS.list_tasks.input.parse(input); const words = f.search?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      const all = taskViews(db).filter((t) => {
        const open = !['Completed', 'Cancelled'].includes(t.status);
        if (f.status === 'open' ? !open : f.status === 'overdue' ? t.displayStatus !== 'Overdue' : f.status === 'blocked' ? t.status !== 'Blocked' : f.status === 'waiting' ? !t.status.startsWith('Waiting') : f.status === 'completed' ? t.status !== 'Completed' : false) return false;
        if (f.person && !samePerson(t.owner, f.person) && !samePerson(t.blocked_person, f.person)) return false;
        if (f.vendor && !t.vendor?.toLowerCase().includes(f.vendor.toLowerCase())) return false;
        const text = `${t.title} ${t.project ?? ''} ${t.vendor ?? ''}`.toLowerCase(); return words.every((w) => text.includes(w));
      }).sort((a, b) => (a.deadline ?? '9').localeCompare(b.deadline ?? '9') || b.waitingDays - a.waitingDays);
      return { total: all.length, tasks: all.slice(0, f.limit).map(brief) };
    }
    case 'get_task': {
      const t = taskViews(db, 't.id=?', TOOLS.get_task.input.parse(input).id)[0]; if (!t) throw new Error('There is no task with that id.');
      return { ...brief(t), notes: t.description, nextStep: nextAction(t), steps: stepsOf(db, t.id), waitsOn: t.dependsOn,
        cameFrom: db.all('SELECT s.quote,m.sender,m.sent_at sentAt,c.name conversation,substr(m.body,1,1500) message FROM task_sources s JOIN messages m ON m.id=s.message_id JOIN conversations c ON c.id=m.conversation_id WHERE s.task_id=? ORDER BY m.sent_at DESC LIMIT 8', t.id),
        history: db.all("SELECT at,actor,action,detail FROM audit WHERE entity='task' AND entity_id=? ORDER BY id DESC LIMIT 15", t.id) };
    }
    case 'suggestions': { const all = proposals(db); return { total: all.length, suggestions: all.slice(0, TOOLS.suggestions.input.parse(input).limit).map((p) => ({ id: p.id, what: p.title, quote: p.quote, from: p.sender, conversation: p.conversation, sentAt: p.sent_at })) }; }
    case 'blockers': return { stuck: blockerBoard(db).map((g) => ({ person: g.person, on: g.tasks.map((t) => ({ ...brief(t), next: t.next })) })), approvals: openTasks(db).filter((t) => t.kind === 'approval').map(brief) };
    case 'vendors': return vendorViews(db).map((v) => ({ name: v.name, contact: v.contact_name, daysSinceReply: v.silentDays, notResponding: v.notResponding, waitingOnThem: v.waitingCount, steps: v.milestones.map((m) => `${m.title}: ${m.status}`) }));
    case 'search_messages': {
      const f = TOOLS.search_messages.input.parse(input); const words = (f.query?.split(/\s+/).filter(Boolean) ?? []).slice(0, 8);
      const where = words.map(() => "(m.body || ' ' || m.sender || ' ' || c.name) LIKE ? ESCAPE '\\'").join(' AND ') || '1=1';
      return db.all<{ text: string }>(`SELECT m.id,m.sender,m.sent_at sentAt,c.name conversation,c.connector source,m.body text FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.sent_at>=? AND ${where} ORDER BY m.sent_at DESC LIMIT ?`,
        new Date(now().getTime() - f.days * 86_400_000).toISOString(), ...words.map((w) => `%${w.replace(/[\\%_]/g, '\\$&')}%`), f.limit).map((m) => ({ ...m, text: clip(m.text, 1200) }));
    }
    case 'unanswered_questions': return unansweredQuestions(db).map((q) => ({ question: q.quote, from: q.sender, conversation: q.conversation, hours: q.hours }));
    case 'code_changes': return codeUpdates(db, new Date(now().getTime() - TOOLS.code_changes.input.parse(input).days * 86_400_000).toISOString(), 60).map((c) => ({ what: c.body, by: c.sender, repo: c.repo, at: c.sent_at }));
    case 'daily_report': {
      const { date } = TOOLS.daily_report.input.parse(input); if (!date) return buildReport(db);
      const r = db.get<{ data: string }>('SELECT data FROM reports WHERE date=?', date); if (!r) throw new Error('There is no saved report for that day.');
      return JSON.parse(r.data);
    }
  }
}
