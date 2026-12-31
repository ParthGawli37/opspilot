import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { serve } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { unzipSync } from 'fflate';
import { agentView, chat, carryOut, explain, sortWork } from '../server/agent.ts';
import { buildApi } from '../server/api.ts';
import { createApp } from '../server/app.ts';
import { ask } from '../server/assistant.ts';
import { getSettings, setState } from '../server/db.ts';
import { addMessage, createTask, unansweredQuestions, updateTask, upsertConversation } from '../server/engine.ts';
import { extractWithRules } from '../server/extract-rules.ts';
import { mcpBundle, mcpScript } from '../server/mcp-bundle.ts';
import { noteFor, setAside, sortByRules } from '../server/notes.ts';
import type { ProviderId } from '../server/providers.ts';
import { readNewMessages } from '../server/reader.ts';
import { today } from '../server/time.ts';
import { remind, reminders, todos } from '../server/todo.ts';
import { proposals, taskViews } from '../server/views.ts';

interface Call { url: string; auth: string; body: any }
/** A stand-in for every AI service. `reply` gets the prompt and returns the object the model would write. */
function make(provider: ProviderId, reply: (c: Call, n: number) => unknown | Response) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, o: RequestInit) => {
    const c = { url: String(url), auth: new Headers(o.headers).get('authorization') ?? '', body: o.body ? JSON.parse(String(o.body)) : null }; calls.push(c);
    const r = reply(c, calls.length); if (r instanceof Response) return r;
    const text = typeof r === 'string' ? r : JSON.stringify(r);
    return Response.json(provider === 'openai' ? { status: 'completed', output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text, annotations: [{ type: 'url_citation', url: 'https://docs.example', title: 'Docs' }] }] }] } : { choices: [{ finish_reason: 'stop', message: { content: text } }] });
  }) as typeof fetch;
  const a = createApp({ dataDir: mkdtempSync(join(tmpdir(), 'opspilot-')), port: 4317, dbPath: ':memory:', fetch: fetcher });
  setState(a.db, 'myNames', ['Sam']); setState(a.db, 'provider', provider);
  const secret = provider === 'claude' ? 'anthropic' : provider; a.secrets.set(secret, 'test-key-1234');
  return { ...a, calls };
}
type A = ReturnType<typeof make>;
let n = 0;
const say = (a: A, chatName: string, sender: string, body: string, daysAgo = 0) => addMessage(a.db, upsertConversation(a.db, { connector: 'whatsapp', externalId: chatName, name: chatName, isGroup: true }), { externalId: `m${n++}`, sender, isMe: sender === 'Sam', body, sentAt: new Date(Date.now() - daysAgo * 86_400_000 - 60_000).toISOString() })!;
const dataOf = (c: Call) => { const t: string = c.body.input ? c.body.input[0].content[0].text : c.body.messages[1].content; return JSON.parse(/<data>([\s\S]*?)<\/data>/.exec(t)![1]); };
const item = (messageId: number, quote: string) => ({ messageId, type: 'request', title: 'Send the invoice', detail: '', quote, owner: 'Sam', blockedPerson: null, vendor: null, project: null, deadlinePhrase: null, priority: 'normal', confidence: 0.9, relatedTaskId: null });

for (const [p, host] of [['openai', 'api.openai.com'], ['gemini', 'generativelanguage.googleapis.com'], ['nvidia', 'integrate.api.nvidia.com']] as const) test(`${p} reads messages, and its quotes are still checked`, async () => {
  const a = make(p, (c) => { const m = dataOf(c).messages.at(-1); return { items: [item(m.messageId, 'send the invoice'), { ...item(m.messageId, 'never said'), title: 'Made up' }] }; });
  say(a, 'Ops', 'Leo', 'Sam please send the invoice'); await readNewMessages(a.db, a.ai);
  assert.deepEqual(taskViews(a.db).map((t) => t.title), ['Send the invoice']);
  const c = a.calls[0]; assert.equal(new URL(c.url).host, host); assert.equal(c.auth, 'Bearer test-key-1234'); assert.equal(c.body.model, a.ai.provider.model);
  const schema = p === 'openai' ? c.body.text.format.schema : c.body.response_format.json_schema.schema; assert.ok(!/"(minimum|maximum|\$schema)":/.test(JSON.stringify(schema)));
  if (p === 'openai') assert.equal(c.body.store, false);
});

test('a model without schema support, fenced JSON, thinking text and one bad reply are all handled', async () => {
  const a = make('nvidia', (c, i) => (c.body.response_format ? new Response('{"message":"response_format not supported"}', { status: 400 }) : i === 2 ? 'Sure! Here you go' : '<think>hmm {"x":1}</think>\n```json\n{"ok": true}\n```'));
  await a.ai.test(); assert.equal(a.calls.length, 3); await a.ai.test(); assert.equal(a.calls.length, 4); // It remembers, and does not try the schema again.
});
test('busy services are tried again, and other problems are explained without showing the key', async () => {
  let a = make('gemini', (_, i) => (i < 3 ? new Response('', { status: 429, headers: { 'retry-after': '0' } }) : { ok: true })); await a.ai.test(); assert.equal(a.calls.length, 3);
  for (const [status, body, says] of [[401, 'bad test-key-1234', /did not accept the API key/], [404, '', /does not have that model/], [429, '{"error":{"code":"insufficient_quota"}}', /no credit left/], [418, '{"message":"key test-key-1234 odd"}', /turned the request down \(418\): key the key odd/]] as const) {
    a = make('openai', () => new Response(body, { status })); await assert.rejects(a.ai.test(), (e: Error) => says.test(e.message) && !e.message.includes('test-key'));
  }
});
test('research works with ChatGPT, and says so when the chosen AI cannot search', async () => {
  const a = make('openai', () => 'Reissue the key.'); const r = await ask(a.db, a.ai, 'Research why the API key fails');
  assert.deepEqual([r.text, r.sources], ['Reissue the key.', [{ url: 'https://docs.example', title: 'Docs' }]]); assert.deepEqual(a.calls[0].body.tools, [{ type: 'web_search' }]);
  const b = make('nvidia', () => ''); assert.match((await ask(b.db, b.ai, 'Research why the API key fails')).text, /works with Claude or ChatGPT. You are using NVIDIA NIM/); assert.equal(b.calls.length, 0);
});
test('without a key for the chosen AI nothing is sent, and the built-in reader does the work', async () => {
  const a = make('nvidia', () => { throw new Error('no'); }); setState(a.db, 'provider', 'gemini');
  say(a, 'Ops', 'Leo', 'Please send the GST certificate'); await readNewMessages(a.db, a.ai); await sortWork(a.db, a.ai); assert.equal(a.calls.length, 0); assert.equal(taskViews(a.db).length, 1);
});

test('the agent sorts the list, but cannot wave away close deadlines, your own tasks or approvals', async () => {
  const verdicts: Record<string, string> = { Noise: 'ignore', Later: 'later', Due: 'ignore', Mine: 'ignore', Main: 'today' };
  const a = make('nvidia', (c) => { const d = dataOf(c); return d.items ? { items: d.items.map((i: any) => ({ key: i.key, verdict: i.title ? verdicts[i.title] : 'accept', meaning: `About ${i.title ?? i.suggestion}`, why: 'Because.', steps: ['Open it', 'Finish it'], minutes: 5, waitDays: 3 })) } : { message: 'Hi Leo, any news?' }; });
  const id = Object.fromEntries(Object.keys(verdicts).map((title) => [title, createTask(a.db, { title, owner: 'Sam', priority: 'high', deadline: title === 'Due' ? today() : null }, title === 'Mine' ? 'You' : 'OpsPilot')]));
  const chase = createTask(a.db, { title: 'Chase', owner: 'Leo', status: 'Waiting for Vendor', next_follow_up: today() }, 'You');
  for (const kind of ['approve', 'complete']) a.db.insert('proposals', { kind, title: kind, payload: '{}', created_at: '' });
  verdicts.Chase = 'today'; await sortWork(a.db, a.ai);
  assert.deepEqual([...setAside(a.db).keys()], [id.Noise, id.Later]); assert.ok(taskViews(a.db).every((t) => t.status !== 'Completed' && t.status !== 'Cancelled'));
  assert.deepEqual(new Set(todos(a.db).map((t) => t.taskId)), new Set([id.Due, id.Mine, id.Main, chase]));
  const main = todos(a.db).find((t) => t.taskId === id.Main)!; assert.deepEqual([main.meaning, main.step, main.minutes], ['About Main', 'Open it', 5]);
  assert.deepEqual(proposals(a.db).map((p) => [p.kind, noteFor(a.db, `proposal:${p.id}`)!.verdict]), [['complete', 'accept'], ['approve', 'ask']]);
  assert.equal(a.db.get<{ n: number }>('SELECT COUNT(*) n FROM drafts')!.n, 1);
  const before = a.calls.length; await sortWork(a.db, a.ai); assert.equal(a.calls.length, before); // Nothing new, nothing sent.
  updateTask(a.db, id.Noise, { priority: 'urgent' }, 'Leo'); assert.ok(!setAside(a.db).has(id.Noise)); // New facts bring it back.
  assert.equal(agentView(a.db, a.ai).aside.length, 1);
});
test('the agent looks things up, only suggests, and acts on a click', async () => {
  const a = make('gemini', (c, i) => (i === 1 ? { look: { tool: 'list_tasks', text: 'invoice', id: null }, reply: '', actions: [] }
    : { look: null, reply: 'Finish the invoice first.', actions: [{ do: 'steps', taskId: 1, text: '1. Open the file\n- Send it', date: null }, { do: 'done', taskId: 1, text: null, date: null }, { do: 'done', taskId: 99, text: null, date: null }, { do: 'deadline', taskId: 1, text: null, date: 'soon' }] }));
  createTask(a.db, { title: 'Send invoice', owner: 'Sam' }, 'You');
  const r = await chat(a.db, a.ai, [{ role: 'user', text: 'What first?' }], null);
  assert.equal(dataOf(a.calls[1]).lookedUp[0].tool, 'list_tasks'); assert.match(a.calls[1].body.messages[1].content, /The user says: What first\?$/);
  assert.deepEqual(r.actions.map((x) => x.label), ['Save 2 steps on "Send invoice"', 'Mark "Send invoice" as done']); assert.equal(taskViews(a.db)[0].status, 'New');
  for (const x of r.actions) await carryOut(a.db, a.ai, x.action);
  assert.deepEqual(noteFor(a.db, 'task:1')!.steps.map((s) => s.text), ['Open the file', 'Send it']); assert.equal(taskViews(a.db)[0].status, 'Completed');
});
test('the agent explains a task', async () => {
  const a = make('nvidia', () => ({ meaning: 'Send the bill.', steps: ['Find it'], minutes: 10 })); const id = createTask(a.db, { title: 'Invoice' }, 'You'); await explain(a.db, a.ai, id);
  assert.equal(noteFor(a.db, `task:${id}`)!.meaning, 'Send the bill.');
});

test('old chat history and announcements are set aside without an AI, and can be brought back', async () => {
  const a = make('claude', () => ''); a.secrets.remove('anthropic');
  say(a, 'Ops', 'Leo', 'Please share the old logo files', 40); say(a, 'Ops', 'Leo', 'Please share the GST certificate'); await readNewMessages(a.db, a.ai); sortByRules(a.db); remind(a.db);
  assert.deepEqual([...setAside(a.db).values()].map((x) => /older chat/.test(x.why)), [true]); assert.equal(todos(a.db).length, 1); assert.equal(reminders(a.db).due.length, 0);
  const news = 'What is new\n• Menus are fixed\n• Login will send a code\n• The bill has been approved\n1. Payments completed\n- Export is done\n| a | b is pending approval |\nPlease share your feedback by Friday';
  assert.deepEqual(extractWithRules({ id: 1, body: news, sender: 'Leo', is_me: 0, partial: 0 }).map((i) => i.title), ['Share your feedback']);
  assert.equal(extractWithRules({ id: 1, body: 'Please send the privacy page link <This message was edited>', sender: 'Leo', is_me: 0, partial: 0 })[0].title, 'Send the privacy page link');
  assert.equal(unansweredQuestions(a.db).length, 0);
});

test('AI apps can read over HTTP and through the desktop connector, only when switched on, and never write', { skip: existsSync(mcpScript) ? false : 'Run npm run build first' }, async () => {
  const a = make('claude', () => ''); createTask(a.db, { title: 'Send invoice', owner: 'Sam' }, 'You'); a.secrets.set('github.x', 'hidden-token');
  const probe = serve({ fetch: () => new Response(), port: 0 }); const port = await new Promise<number>((ok) => probe.on('listening', () => ok((probe.address() as { port: number }).port))); probe.close();
  const srv = serve({ fetch: buildApi({ ...a, port }).fetch, port, hostname: '127.0.0.1' }); const url = `http://127.0.0.1:${port}/mcp`;
  const stdio = () => new StdioClientTransport({ command: process.execPath, args: [mcpScript], env: { ...process.env as Record<string, string>, OPSPILOT_PORT: String(port) } });
  const text = (r: any) => r.content[0].text as string; const clients: Client[] = []; const connect = async (t: any) => { const c = new Client({ name: 't', version: '1' }); await c.connect(t); clients.push(c); return c; };
  try {
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 403);
    const desk = await connect(stdio()); assert.ok((await desk.callTool({ name: 'overview', arguments: {} })).isError);
    setState(a.db, 'mcpOn', true);
    for (const origin of ['https://evil.example', 'null']) assert.equal((await fetch(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/tasks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":"x"}' })).status, 403);
    for (const c of [desk, await connect(new StreamableHTTPClientTransport(new URL(url)))]) {
      const { tools } = await c.listTools(); assert.equal(tools.length, 11); assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
      assert.match(text(await c.callTool({ name: 'list_tasks', arguments: { search: 'invoice' } })), /"Send invoice"/);
      const all = await Promise.all(tools.map((t) => c.callTool({ name: t.name, arguments: t.name === 'get_task' ? { id: 1 } : {} }))); assert.ok(all.every((r: any) => !r.isError)); assert.ok(!JSON.stringify(all).includes('hidden-token'));
    }
    assert.ok(a.db.get("SELECT 1 FROM audit WHERE actor='AI app'")); assert.equal(taskViews(a.db).length, 1);
    srv.close(); (srv as any).closeAllConnections(); const off: any = await desk.callTool({ name: 'overview', arguments: {} }); assert.match(text(off), /OpsPilot is not running/);
    const zip = unzipSync(await mcpBundle('1.0.0', port)); const m = JSON.parse(Buffer.from(zip['manifest.json']).toString()); assert.equal(m.server.mcp_config.env.OPSPILOT_PORT, String(port)); assert.ok(zip[m.server.entry_point].length > 1000);
  } finally { for (const c of clients) await c.close().catch(() => {}); srv.close(); }
});
test('new settings are kept, and unknown services are refused', async () => {
  const a = make('claude', () => ''); const api = buildApi(a); const patch = (b: object) => api.request('http://localhost:4317/api/settings', { method: 'PATCH', headers: { host: 'localhost:4317', origin: 'http://localhost:4317', 'content-type': 'application/json' }, body: JSON.stringify(b) });
  assert.equal((await patch({ provider: 'nvidia', models: { nvidia: 'a/b' } })).status, 200); assert.equal(a.ai.model, 'a/b'); assert.equal((await patch({ provider: 'other' })).status, 400); assert.equal(getSettings(a.db).model, 'claude-opus-5-6');
});
