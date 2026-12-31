import { Hono } from 'hono';
import { z } from 'zod';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { readFileSync } from 'node:fs';
import { Action, agentState, agentView, carryOut, chat, explain } from './agent.ts';
import type { Ai } from './ai.ts';
import { ask, makeDraft, research } from './assistant.ts';
import type { ClickUp } from './connectors/clickup.ts';
import type { GitHub } from './connectors/github.ts';
import type { Gmail } from './connectors/gmail.ts';
import type { Connector } from './connectors/types.ts';
import { importExport, type WhatsApp } from './connectors/whatsapp.ts';
import { type Db, DEFAULT_SETTINGS, getSettings, setState } from './db.ts';
import { addDocument, MAX_FILE } from './documents.ts';
import { addDependency, createTask, decideProposal, setMilestone, tick, updateTask } from './engine.ts';
import { readNewMessages, readerState } from './reader.ts';
import type { Secrets } from './secrets.ts';
import { samePerson } from './text.ts';
import { nowIso, today } from './time.ts';
import { lookUpTool } from './lookups.ts';
import { mcpServer } from './mcp.ts';
import { mcpBundle, mcpScript } from './mcp-bundle.ts';
import { allNotes, laterDate, noteFor, saveNote, taskBasis } from './notes.ts';
import { PROVIDER_IDS, PROVIDERS, providerOfSecret } from './providers.ts';
import { TOOL_NAMES, type ToolName } from './tools.ts';
import { getVoice, voiceFile, voiceStatus } from './voice.ts';
import { ITEM_TYPES, MILESTONE_STATUSES, PRIORITIES, STORED_STATUSES, TASK_KINDS, type TaskStatus } from './types.ts';
import { accounts, accountView } from './accounts.ts';
import { dayPlan } from './plan.ts';
import { reminders, remind, setTodo, snooze, todos } from './todo.ts';
import { blockerBoard, buildReport, dashboard, proposals, taskViews, vendorViews } from './views.ts';

export interface App {
  db: Db; secrets: Secrets; ai: Ai; dataDir: string; port: number; demo: boolean;
  gmail: Gmail; clickup: ClickUp; whatsapp: WhatsApp; github: GitHub; connectors: Connector[];
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.');
const id = z.number().int().positive();
const text = (n: number) => z.string().trim().max(n);
const TaskBody = z.object({
  title: text(200).min(1), description: text(5000), kind: z.enum(TASK_KINDS), status: z.enum(STORED_STATUSES as [TaskStatus, ...TaskStatus[]]),
  priority: z.enum(PRIORITIES), project_id: id.nullable(), vendor_id: id.nullable(), owner: text(100).nullable(),
  blocked_person: text(100).nullable(), deadline: date.nullable(), next_follow_up: date.nullable(),
}).partial().strict();
const VendorBody = z.object({
  name: text(100).min(1), aliases: text(300), contact_name: text(100).nullable(), email: text(200).nullable(), phone: text(50).nullable(),
  website: text(300).nullable(), notes: text(5000), follow_up_days: z.number().int().min(1).max(60).nullable(),
}).partial().strict();
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 10:00.');
const Days = z.number().int().min(1).max(60);
const SettingsBody = z.object({
  myNames: z.array(text(100).min(1)).max(10), autoCreateConfidence: z.number().min(0).max(1), reportHour: z.number().int().min(0).max(23),
  replyHours: z.number().min(1).max(240), dayFirst: z.boolean(), model: text(80).min(1), useAi: z.boolean(), gmailQuery: text(500),
  whatsappChats: z.array(text(200).min(1)).max(100), whatsappAcceptedRisk: z.boolean(),
  followUpDays: z.object({ urgent: Days, high: Days, normal: Days, low: Days }), soonDays: z.number().int().min(0).max(30),
  provider: z.enum(PROVIDER_IDS), models: z.partialRecord(z.enum(PROVIDER_IDS), text(120).min(1)), mcpOn: z.boolean(), agentOn: z.boolean(), day: z.object({ start: hhmm, end: hhmm, lunch: hhmm }).refine((d) => d.start < d.end, 'The day has to end after it starts.'), speak: z.boolean(), voiceLang: z.enum(['english', 'hindi', 'marathi']),
  layout: z.object({ screen: z.array(z.object({ id: text(300), w: z.number().int().min(3).max(12), h: z.number().int().min(120).max(3000).nullable() })).max(100), nav: z.array(text(300)).max(100),
    small: z.array(z.object({ id: text(300), w: z.number().int().min(3).max(12), h: z.number().int().min(120).max(3000).nullable(), at: z.number().int().min(0).max(100), lent: z.object({ id: text(300), w: z.number().int().min(3).max(12) }).optional() })).max(100).default([]) }).nullable(),
}).partial().strict();
/** From the brief. Each step is tracked on its own. */
export const SMS_ONBOARDING: [string, string][] = [
  ['DLT registration', 'dlt,entity id,principal entity'], ['Company KYC', 'kyc,gst,pan,incorporation'], ['Sender ID', 'sender id,senderid,header'],
  ['Template approval', 'template,templates'], ['API activation', 'api key,api activation,api access,api'], ['SMS credits', 'credits,credit,recharge,balance'], ['Testing', 'testing,test sms,test message'],
];

export const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export function buildApi(a: App): Hono {
  const { db } = a; const app = new Hono();
  const hosts = new Set([`localhost:${a.port}`, `127.0.0.1:${a.port}`]);
  // Only this computer's own browser page may talk to the server. This stops other websites reaching it.
  app.use('*', async (c, next) => {
    if (!hosts.has(c.req.header('host') ?? '')) return c.json({ error: 'Unknown host.' }, 403);
    if (c.req.method !== 'GET') {
      const o = c.req.header('origin');
      // AI apps on this computer are programs, not web pages, so they send no origin. A web page always does.
      if (!o && /^\/mcp(\/call)?$/.test(c.req.path) && getSettings(db).mcpOn) return next();
      if (!o || !hosts.has(o.replace(/^http:\/\//, ''))) return c.json({ error: 'Requests must come from the OpsPilot page.' }, 403);
    }
    await next();
    c.header('X-Frame-Options', 'DENY'); c.header('Cross-Origin-Opener-Policy', 'same-origin'); c.header('Cross-Origin-Embedder-Policy', 'require-corp'); c.header('X-Content-Type-Options', 'nosniff'); c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'");
  });
  app.onError((e, c) => c.json({ error: e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.') || 'Request'}: ${i.message}`).join(' ') : e.message }, 400));

  const run = async (name: ToolName, args: unknown) => {
    if (!getSettings(db).mcpOn) throw new Error('Reading from other apps is switched off in OpsPilot, under Connections.');
    const out = JSON.stringify(lookUpTool(db, name, args ?? {})); db.audit('AI app', 'read your work', null, null, `${name} ${JSON.stringify(args ?? {}).slice(0, 200)}`); return out;
  };
  const mcp = createMcpHandler(() => mcpServer(VERSION, run));
  app.all('/mcp', (c) => (getSettings(db).mcpOn ? mcp.fetch(c.req.raw) : c.json({ error: 'Switched off in OpsPilot, under Connections.' }, 403)));
  app.post('/mcp/call', async (c) => {
    if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'JSON only.' }, 415);
    const b = z.object({ name: z.enum(TOOL_NAMES), args: z.unknown() }).parse(await c.req.json()); return c.json({ text: await run(b.name, b.args) });
  });

  const api = new Hono();
  const num = (s: string) => id.parse(Number(s));
  const later = () => void readNewMessages(db, a.ai).catch((e) => { readerState.lastError = String(e); });
  const need = <T>(x: T | undefined, what: string): T => { if (!x) throw new Error(`That ${what} no longer exists.`); return x; };

  api.get('/dashboard', (c) => { remind(db); return c.json({ ...dashboard(db), todos: todos(db), reminders: reminders(db), plan: dayPlan(db) }); });
  api.get('/accounts/:id', (c) => c.json(accountView(a, c.req.param('id'))));
  api.post('/todos', async (c) => { const b = z.object({ key: z.string().regex(/^(do|chase|reply|assign):\d+$/), done: z.boolean() }).parse(await c.req.json()); setTodo(db, b.key, b.done); return c.json({ ok: true }); });
  api.post('/reminders', async (c) => {
    const b = z.object({ title: text(200).min(1), at: z.iso.datetime() }).parse(await c.req.json());
    const n = db.insert('reminders', { key: `mine:${crypto.randomUUID()}`, title: b.title, due_at: b.at, state: 'open' }); db.audit('You', 'set a reminder', 'reminder', n, b.title); return c.json({ id: n });
  });
  api.post('/reminders/:id', async (c) => { snooze(db, num(c.req.param('id')), z.object({ hours: z.number().min(0.25).max(24 * 30).nullable() }).parse(await c.req.json()).hours); return c.json({ ok: true }); });
  api.get('/agent', (c) => c.json(agentView(db, a.ai)));
  api.post('/agent', async (c) => {
    const b = z.object({ messages: z.array(z.object({ role: z.enum(['user', 'agent']), text: text(6000).min(1) })).min(1).max(40), taskId: id.nullable().default(null) }).parse(await c.req.json());
    return c.json(await chat(db, a.ai, b.messages, b.taskId));
  });
  api.post('/agent/do', async (c) => { const r = await carryOut(db, a.ai, Action.parse(await c.req.json())); tick(db); return c.json(r); });
  api.post('/agent/sort', (c) => { agentState.notBefore = 0; agentState.lastError = null; return c.json({ ok: true }); });
  api.post('/tasks/:id/explain', async (c) => { await explain(db, a.ai, num(c.req.param('id'))); return c.json({ ok: true }); });
  api.post('/tasks/:id/steps', async (c) => {
    const n = num(c.req.param('id')); const b = z.object({ index: z.number().int().min(0), done: z.boolean() }).parse(await c.req.json());
    const note = noteFor(db, `task:${n}`); if (!note?.steps[b.index]) throw new Error('That step no longer exists.');
    note.steps[b.index].done = b.done; saveNote(db, note.key, { steps: note.steps }); db.audit('You', b.done ? 'finished a step' : 'reopened a step', 'task', n, note.steps[b.index].text); return c.json({ ok: true });
  });
  /** Puts a task aside for some days, or brings it back. The user's choice outranks the agent's. */
  api.post('/tasks/:id/aside', async (c) => {
    const n = num(c.req.param('id')); const { days } = z.object({ days: z.number().int().min(0).max(30) }).parse(await c.req.json()); const t = need(taskViews(db, 't.id=?', n)[0], 'task');
    saveNote(db, `task:${n}`, { verdict: days ? 'later' : 'today', show_on: days ? laterDate(days) : null, why: days ? 'You set this aside.' : 'You brought this back.', basis: taskBasis(t), by: 'You' });
    db.audit('You', days ? 'set aside' : 'brought back', 'task', n, days ? `for ${days} days` : ''); return c.json({ ok: true });
  });
  /** Takes a meeting the planner misread out of the day. */
  api.post('/plan/remove', async (c) => { const { key } = z.object({ key: z.string().regex(/^event:\d+$/) }).parse(await c.req.json()); saveNote(db, key, { verdict: 'ignore', by: 'You' }); db.audit('You', 'took a meeting off the plan', 'message', Number(key.split(':')[1])); return c.json({ ok: true }); });
  api.get('/voice', (c) => c.json(voiceStatus(a.dataDir)));
  api.post('/voice', (c) => { void getVoice(a.dataDir, fetch); return c.json({ ok: true }); });
  app.get('/voice-model/whisper-base/*', (c) => voiceFile(a.dataDir, c.req.path.slice('/voice-model/whisper-base/'.length)));
  api.post('/ai/test', async (c) => { const t = Date.now(); await a.ai.test(); return c.json({ name: a.ai.provider.label, seconds: Math.max(1, Math.round((Date.now() - t) / 1000)) }); });
  api.get('/ai/models', async (c) => c.json(await a.ai.models()));
  api.get('/mcp-bundle', async (c) => { const f = await mcpBundle(VERSION, a.port); return c.body(new Uint8Array(f), 200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="OpsPilot.mcpb"' }); });
  api.get('/meta', (c) => c.json({
    demo: a.demo, layout: getSettings(db).layout, accounts: accounts(a), tray: process.argv.includes('--tray'), due: reminders(db).due.map((r) => ({ id: r.id, title: r.title })), me: getSettings(db).myNames[0] ?? null, ai: a.ai.ready, aiName: a.ai.provider.label, aiSearch: a.ai.ready && a.ai.provider.search, speak: getSettings(db).speak, voiceLang: getSettings(db).voiceLang, readerError: readerState.lastError, reviewCount: (() => { const n = allNotes(db); return proposals(db).filter((p) => n.get(`proposal:${p.id}`)?.verdict !== 'ignore').length; })(),
    unread: db.get<{ n: number }>('SELECT COUNT(*) n FROM messages WHERE processed_by IS NULL')!.n,
    projects: db.all('SELECT id,name FROM projects ORDER BY name'), vendors: db.all('SELECT id,name FROM vendors ORDER BY name'),
    people: db.all<{ name: string }>('SELECT name FROM people ORDER BY name').map((p) => p.name),
  }, 200, { 'content-type': 'application/json; charset=utf-8' })); // Windows PowerShell, which runs the tray, needs the charset named.

  api.get('/tasks', (c) => c.json(taskViews(db)));
  api.post('/tasks', async (c) => { const b = TaskBody.required({ title: true }).parse(await c.req.json()); return c.json({ id: createTask(db, b, 'You') }); });
  api.get('/tasks/:id', (c) => {
    const t = need(taskViews(db, 't.id=?', num(c.req.param('id')))[0], 'task');
    return c.json({
      ...t, note: noteFor(db, `task:${t.id}`) ?? null,
      sources: db.all(`SELECT s.quote,s.confidence,m.id message_id,m.sender,m.sent_at,m.body,c.name conversation,c.connector,c.url FROM task_sources s JOIN messages m ON m.id=s.message_id JOIN conversations c ON c.id=m.conversation_id WHERE s.task_id=? ORDER BY m.sent_at DESC`, t.id),
      blocks: db.all("SELECT t.id,t.title FROM task_dependencies d JOIN tasks t ON t.id=d.task_id WHERE d.depends_on_id=? AND t.status NOT IN ('Completed','Cancelled')", t.id),
      drafts: db.all('SELECT id,recipient,tone,body,method,created_at,copied_at FROM drafts WHERE task_id=? ORDER BY id DESC LIMIT 5', t.id),
      research: db.all<{ sources: string }>('SELECT question,answer,sources,created_at FROM research WHERE task_id=? ORDER BY id DESC', t.id).map((r) => ({ ...r, sources: JSON.parse(r.sources) })),
      escalations: db.all('SELECT note,created_at FROM escalations WHERE task_id=? ORDER BY id DESC', t.id),
      history: db.all("SELECT at,actor,action,detail FROM audit WHERE entity='task' AND entity_id=? ORDER BY id DESC LIMIT 40", t.id),
    });
  });
  api.patch('/tasks/:id', async (c) => { updateTask(db, num(c.req.param('id')), TaskBody.parse(await c.req.json()), 'You'); tick(db); return c.json({ ok: true }); });
  api.post('/tasks/:id/dependencies', async (c) => { addDependency(db, num(c.req.param('id')), z.object({ dependsOn: id }).parse(await c.req.json()).dependsOn, 'You'); return c.json({ ok: true }); });
  api.delete('/tasks/:id/dependencies/:dep', (c) => {
    const [t, d] = [num(c.req.param('id')), num(c.req.param('dep'))];
    if (db.run('DELETE FROM task_dependencies WHERE task_id=? AND depends_on_id=?', t, d).changes) db.audit('You', 'removed dependency', 'task', t, `no longer waits on task ${d}`);
    return c.json({ ok: true });
  });
  api.post('/tasks/:id/draft', async (c) => c.json(await makeDraft(db, a.ai, num(c.req.param('id')), z.object({ tone: z.enum(['friendly', 'firm']) }).parse(await c.req.json()).tone)));
  api.post('/drafts/:id/copied', (c) => { const d = num(c.req.param('id')); db.update('drafts', d, { copied_at: nowIso() }); db.audit('You', 'copied a draft', 'draft', d); return c.json({ ok: true }); });
  api.post('/tasks/:id/research', async (c) => {
    const t = need(taskViews(db, 't.id=?', num(c.req.param('id')))[0], 'task');
    return c.json(await research(db, a.ai, z.object({ question: text(2000).min(5) }).parse(await c.req.json()).question, t.id));
  });
  api.post('/tasks/:id/escalate', async (c) => {
    const t = need(taskViews(db, 't.id=?', num(c.req.param('id')))[0], 'task'); const { note } = z.object({ note: text(1000).min(3) }).parse(await c.req.json());
    db.insert('escalations', { task_id: t.id, vendor_id: t.vendor_id, note, created_at: nowIso() }); db.audit('You', 'recorded an escalation', 'task', t.id, note);
    return c.json({ ok: true });
  });

  api.get('/review', (c) => { const n = allNotes(db); return c.json(proposals(db).map((p) => { const x = n.get(`proposal:${p.id}`); return { ...p, payload: JSON.parse(p.payload), advice: x ? { verdict: x.verdict, meaning: x.meaning, why: x.why } : null }; })); });
  api.post('/review', async (c) => { const b = z.object({ ids: z.array(id).min(1).max(500), accept: z.boolean() }).parse(await c.req.json()); let n = 0; for (const x of new Set(b.ids)) if (db.get("SELECT 1 FROM proposals WHERE id=? AND state='open'", x)) { decideProposal(db, x, b.accept); n++; } return c.json({ done: n }); });
  api.post('/review/:id', async (c) => { decideProposal(db, num(c.req.param('id')), z.object({ accept: z.boolean() }).parse(await c.req.json()).accept); return c.json({ ok: true }); });

  api.get('/vendors', (c) => c.json(vendorViews(db)));
  api.post('/vendors', async (c) => {
    const { template, ...b } = VendorBody.required({ name: true }).extend({ template: z.enum(['none', 'sms']).default('none') }).strict().parse(await c.req.json());
    const v = db.tx(() => {
      const n = db.insert('vendors', b);
      if (template === 'sms') SMS_ONBOARDING.forEach(([title, keywords], position) => db.insert('milestones', { vendor_id: n, title, keywords, position, updated_at: nowIso() }));
      db.audit('You', 'added vendor', 'vendor', n, b.name); return n;
    });
    return c.json({ id: v });
  });
  api.get('/vendors/:id', (c) => {
    const v = need(vendorViews(db).find((x) => x.id === num(c.req.param('id'))), 'vendor');
    return c.json({
      ...v, tasks: taskViews(db, 't.vendor_id=?', v.id),
      messages: db.all(`SELECT DISTINCT m.id,m.sender,m.sent_at,m.body,c.name conversation,c.connector FROM messages m JOIN conversations c ON c.id=m.conversation_id LEFT JOIN people p ON p.name=m.sender WHERE c.vendor_id=? OR p.vendor_id=? ORDER BY m.sent_at DESC LIMIT 30`, v.id, v.id),
      documents: db.all('SELECT id,name,state,added_at FROM documents WHERE vendor_id=? ORDER BY id DESC', v.id),
      escalations: db.all('SELECT e.note,e.created_at,t.title task FROM escalations e LEFT JOIN tasks t ON t.id=e.task_id WHERE e.vendor_id=? ORDER BY e.id DESC', v.id),
    });
  });
  api.patch('/vendors/:id', async (c) => { const v = num(c.req.param('id')); const b = VendorBody.parse(await c.req.json()); db.update('vendors', v, b); db.audit('You', 'updated vendor', 'vendor', v, Object.keys(b).join(', ')); return c.json({ ok: true }); });
  api.put('/vendors/:id/projects', async (c) => {
    const v = num(c.req.param('id')); const { projectIds } = z.object({ projectIds: z.array(id).max(50) }).parse(await c.req.json());
    db.tx(() => { db.run('DELETE FROM vendor_projects WHERE vendor_id=?', v); for (const p of projectIds) db.run('INSERT INTO vendor_projects VALUES(?,?)', v, p); db.audit('You', 'changed vendor projects', 'vendor', v); });
    return c.json({ ok: true });
  });
  api.post('/vendors/:id/milestones', async (c) => {
    const v = num(c.req.param('id')); const b = z.object({ title: text(100).min(1) }).parse(await c.req.json());
    const position = db.get<{ n: number }>('SELECT COALESCE(MAX(position),-1)+1 n FROM milestones WHERE vendor_id=?', v)!.n;
    const m = db.insert('milestones', { vendor_id: v, title: b.title, keywords: b.title.toLowerCase(), position, updated_at: nowIso() }); db.audit('You', 'added milestone', 'milestone', m, b.title); return c.json({ id: m });
  });
  api.patch('/milestones/:id', async (c) => {
    const n = num(c.req.param('id')); const { status, ...b } = z.object({ status: z.enum(MILESTONE_STATUSES), title: text(100).min(1), keywords: text(300) }).partial().strict().parse(await c.req.json());
    if (status) setMilestone(db, n, status);
    if (Object.keys(b).length) { db.update('milestones', n, b); db.audit('You', 'edited milestone', 'milestone', n, Object.values(b).join(', ')); }
    return c.json({ ok: true });
  });
  api.delete('/milestones/:id', (c) => {
    const n = num(c.req.param('id')); const m = need(db.get<{ title: string }>('SELECT title FROM milestones WHERE id=?', n), 'milestone');
    db.tx(() => { db.run("UPDATE proposals SET milestone_id=NULL, state=CASE WHEN state='open' THEN 'dismissed' ELSE state END WHERE milestone_id=?", n); db.run('DELETE FROM milestones WHERE id=?', n); db.audit('You', 'removed milestone', 'milestone', n, m.title); });
    return c.json({ ok: true });
  });
  api.get('/people', (c) => c.json(db.all('SELECT id,name,email,role,vendor_id FROM people ORDER BY name')));
  api.post('/people', async (c) => { const { name } = z.object({ name: text(100).min(1) }).parse(await c.req.json()); const n = db.insert('people', { name }); db.audit('You', 'added person', 'person', n, name); return c.json({ id: n }); });
  api.patch('/people/:id', async (c) => {
    const n = num(c.req.param('id')); const b = z.object({ role: z.enum(['unknown', 'developer', 'internal', 'vendor']), vendor_id: id.nullable() }).partial().strict().parse(await c.req.json());
    db.update('people', n, b); db.audit('You', 'updated person', 'person', n, Object.entries(b).map(([k, v]) => `${k.replace('_id', '')}: ${v}`).join(', ')); return c.json({ ok: true });
  });
  api.patch('/projects/:id', async (c) => { const n = num(c.req.param('id')); const { name } = z.object({ name: text(100).min(1) }).parse(await c.req.json()); db.update('projects', n, { name }); db.audit('You', 'renamed project', 'project', n, name); return c.json({ ok: true }); });
  api.post('/projects', async (c) => { const { name } = z.object({ name: text(100).min(1) }).parse(await c.req.json()); const p = db.insert('projects', { name }); db.audit('You', 'added project', 'project', p, name); return c.json({ id: p }); });

  api.get('/blockers', (c) => c.json(blockerBoard(db)));
  api.get('/conversations', (c) => c.json(db.all(`SELECT c.*, COUNT(m.id) count, MAX(m.sent_at) last, v.name vendor, p.name project FROM conversations c LEFT JOIN messages m ON m.conversation_id=c.id LEFT JOIN vendors v ON v.id=c.vendor_id LEFT JOIN projects p ON p.id=c.project_id GROUP BY c.id HAVING count>0 ORDER BY last DESC`)));
  api.get('/conversations/:id', (c) => {
    const n = num(c.req.param('id')); const conv = need(db.get<object>('SELECT * FROM conversations WHERE id=?', n), 'conversation');
    const found = db.all<{ message_id: number }>('SELECT e.* FROM extractions e JOIN messages m ON m.id=e.message_id WHERE m.conversation_id=?', n);
    const messages = db.all<{ id: number }>('SELECT * FROM (SELECT id,sender,is_me,body,sent_at,partial,processed_by FROM messages WHERE conversation_id=? ORDER BY sent_at DESC,id DESC LIMIT 200) ORDER BY sent_at,id', n);
    return c.json({ ...conv, messages: messages.map((m) => ({ ...m, found: found.filter((f) => f.message_id === m.id) })), documents: db.all('SELECT d.id,d.name,d.state FROM documents d JOIN messages m ON m.id=d.message_id WHERE m.conversation_id=?', n) });
  });
  api.patch('/conversations/:id', async (c) => { const b = z.object({ vendor_id: id.nullable(), project_id: id.nullable() }).partial().strict().parse(await c.req.json()); const n = num(c.req.param('id')); db.update('conversations', n, b); db.audit('You', 'linked a conversation', 'conversation', n); return c.json({ ok: true }); });
  api.get('/messages/:id', (c) => c.json(need(db.get<object>('SELECT m.id,m.conversation_id FROM messages m WHERE m.id=?', num(c.req.param('id'))), 'message')));
  api.patch('/extractions/:id', async (c) => {
    const n = num(c.req.param('id')); const b = z.object({ type: z.enum(ITEM_TYPES), dismissed: z.boolean() }).partial().strict().parse(await c.req.json());
    const e = need(db.get<{ type: string; title: string; original_type: string | null; task_id: number | null }>('SELECT * FROM extractions WHERE id=?', n), 'finding');
    if (b.type && b.type !== e.type) {
      db.update('extractions', n, { type: b.type, original_type: e.original_type ?? e.type }); db.audit('You', 'corrected a finding', 'extraction', n, `${e.title}: ${e.type} to ${b.type}`);
      const kind = ({ request: 'request', commitment: 'commitment', approval_needed: 'approval', blocker: 'blocker' } as const)[b.type as 'request'];
      if (e.task_id && kind) updateTask(db, e.task_id, { kind }, 'You', 'Corrected from the message.');
    }
    if (b.dismissed) { db.update('extractions', n, { dismissed: 1 }); db.audit('You', 'marked a finding as not relevant', 'extraction', n, e.title); }
    return c.json({ ok: true });
  });

  api.post('/ask', async (c) => { const { question } = z.object({ question: text(2000).min(2) }).parse(await c.req.json()); return c.json(await ask(db, a.ai, question)); });
  api.get('/reports', (c) => c.json(db.all<{ date: string }>('SELECT date FROM reports ORDER BY date DESC LIMIT 60').map((r) => r.date)));
  api.get('/reports/:date', (c) => {
    const d = c.req.param('date'); if (d === 'now') return c.json(buildReport(db));
    return c.json(JSON.parse(need(db.get<{ data: string }>('SELECT data FROM reports WHERE date=?', date.parse(d)), 'report').data));
  });
  api.post('/reports', async (c) => { await saveReport(a); return c.json({ date: today() }); });
  api.get('/audit', (c) => c.json(db.all('SELECT * FROM audit ORDER BY id DESC LIMIT 300')));

  api.get('/connections', (c) => c.json({
    settings: getSettings(db), ai: { id: a.ai.id, model: a.ai.model, hasKey: a.ai.hasKey, providers: PROVIDER_IDS.map((p) => ({ id: p, ...PROVIDERS[p], hasKey: a.secrets.has(PROVIDERS[p].secret) })) },
    mcp: { url: `http://127.0.0.1:${a.port}/mcp`, node: process.execPath, script: mcpScript }, hasGoogleId: a.secrets.has('gmail.clientId'),
    redirect: `http://127.0.0.1:${a.port}/oauth/gmail`, accounts: { gmail: a.gmail.accounts(), clickup: a.clickup.accounts(), github: a.github.owners() }, visibleChats: a.whatsapp.visibleChats,
    connectors: a.connectors.map((x) => ({ id: x.id, label: x.label, connected: x.isConnected(), ...x.status() })),
    documents: db.all('SELECT id,name,state,added_at FROM documents ORDER BY id DESC LIMIT 50'),
  }));
  api.patch('/settings', async (c) => {
    const b = SettingsBody.parse(await c.req.json());
    for (const [k, v] of Object.entries(b)) if (k in DEFAULT_SETTINGS) setState(db, k, v);
    if (b.provider || b.models || b.model) { agentState.notBefore = 0; agentState.lastError = null; readerState.lastError = null; }
    if (Object.keys(b).some((k) => k !== 'layout')) db.audit('You', 'changed settings', null, null, Object.keys(b).join(', ')); return c.json({ ok: true });
  });
  const KEYS = { anthropic: 'Claude API key', openai: 'OpenAI API key', gemini: 'Gemini API key', nvidia: 'NVIDIA API key', 'gmail.clientId': 'Google client ID', 'gmail.clientSecret': 'Google client secret'} as const;
  api.put('/secrets/:name', async (c) => {
    const n = z.enum(Object.keys(KEYS) as [keyof typeof KEYS]).parse(c.req.param('name')); const { value } = z.object({ value: text(4000).min(5) }).parse(await c.req.json());
    a.secrets.set(n, value); db.audit('You', 'saved a credential', null, null, KEYS[n]); if (providerOfSecret(n)) { agentState.notBefore = 0; agentState.lastError = null; db.run('UPDATE messages SET attempts=0 WHERE processed_by IS NULL'); } return c.json({ ok: true });
  });
  api.delete('/secrets/:name', (c) => {
    const n = z.enum(['anthropic', 'openai', 'gemini', 'nvidia']).parse(c.req.param('name')); a.secrets.remove(n); db.audit('You', 'removed a credential', null, null, KEYS[n]); return c.json({ ok: true });
  });
  api.post('/connections/github', async (c) => { const b = z.object({ owner: text(39).min(1), token: text(400).min(10) }).parse(await c.req.json()); a.github.addOwner(b.owner, b.token); return c.json({ ok: true }); });
  api.delete('/connections/github/:owner', (c) => { a.github.removeOwner(c.req.param('owner')); return c.json({ ok: true }); });
  api.post('/connections/clickup', async (c) => { const b = z.object({ name: text(60).min(1), token: text(400).min(10) }).parse(await c.req.json()); a.clickup.addAccount(b.name, b.token); return c.json({ ok: true }); });
  api.delete('/connections/clickup/:name', (c) => { a.clickup.removeAccount(c.req.param('name')); return c.json({ ok: true }); });
  api.delete('/connections/gmail/:email', (c) => { a.gmail.removeAccount(c.req.param('email')); return c.json({ ok: true }); });
  api.post('/connections/gmail/start', (c) => c.json({ url: a.gmail.startSignIn(`http://127.0.0.1:${a.port}`) }));
  app.get('/oauth/gmail', async (c) => {
    let msg = '';
    try { if (c.req.query('error')) throw new Error('Google sign-in was cancelled.'); msg = `${await a.gmail.finishSignIn(c.req.query('code') ?? '', c.req.query('state') ?? '')} is connected. Close this tab, then add your next address from Connections.`; }
    catch (e) { msg = e instanceof Error ? e.message : 'Google sign-in failed.'; }
    return c.text(msg);
  });
  api.post('/connections/whatsapp/start', async (c) => { await a.whatsapp.start(); return c.json({ ok: true }); });
  api.post('/connections/whatsapp/stop', async (c) => { await a.whatsapp.stop(); return c.json({ ok: true }); });
  api.post('/connections/:id/sync', async (c) => {
    const x = need(a.connectors.find((k) => k.id === c.req.param('id')), 'connector'); if (a.demo) throw new Error('The sample workspace has no real accounts to check.'); if (!x.isConnected()) throw new Error(`${x.label} is not connected.`);
    const added = await x.sync(); later(); return c.json({ added });
  });

  const upload = async (c: { req: { header(n: string): string | undefined; formData(): Promise<FormData> } }) => {
    if (Number(c.req.header('content-length') ?? 0) > 520 * 1024 * 1024) throw new Error('That upload is too large.');
    const form = await c.req.formData(); return { form, files: form.getAll('file').filter((f): f is File => f instanceof File) };
  };
  api.post('/documents', async (c) => {
    const { form, files } = await upload(c); const pick = (k: string) => (form.get(k) ? num(String(form.get(k))) : null); const out = [];
    for (const f of files) { if (f.size > MAX_FILE) throw new Error(`${f.name} is larger than 25 MB.`); out.push({ name: f.name, ...(await addDocument(db, a.ai, `${a.dataDir}/files`, { name: f.name, data: Buffer.from(await f.arrayBuffer()), vendorId: pick('vendor'), projectId: pick('project') })) }); }
    later(); return c.json(out);
  });
  api.post('/import/whatsapp', async (c) => {
    const { files } = await upload(c); const names = getSettings(db).myNames; const out = [];
    if (!names.length) throw new Error('Add your own name in Connections first, so OpsPilot knows which messages are yours.');
    for (const f of files) out.push(await importExport({ db, ai: a.ai, dataDir: a.dataDir }, f.name, Buffer.from(await f.arrayBuffer()), (s) => names.some((n) => samePerson(n, s))));
    later(); return c.json(out);
  });
  app.route('/api', api);
  return app;
}

export async function saveReport(a: Pick<App, 'db' | 'ai'>): Promise<void> {
  const { db, ai } = a;
  if (ai.ready) {
    try {
      const d = dashboard(db); const open = new Map(taskViews(db, "t.status NOT IN ('Completed','Cancelled')").map((t) => [t.id, t]));
      const items = (await ai.recommend({ date: d.today, tasks: d.attention.slice(0, 25).map(({ task: t, reasons }) => ({ taskId: t.id, title: t.title, owner: t.owner, vendor: t.vendor, blockedPerson: t.blocked_person, deadline: t.deadline, status: t.displayStatus, reasons })) })).filter((r) => open.has(r.taskId));
      setState(db, 'recommendations', { at: nowIso(), items });
    } catch (e) { readerState.lastError = e instanceof Error ? e.message : String(e); }
  }
  const r = buildReport(db);
  db.run('INSERT INTO reports VALUES(?,?,?) ON CONFLICT(date) DO UPDATE SET data=excluded.data, created_at=excluded.created_at', r.date, JSON.stringify(r), nowIso());
  db.audit('OpsPilot', 'wrote the daily report', null, null, r.date);
}
