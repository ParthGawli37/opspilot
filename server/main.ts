import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApi, saveReport } from './api.ts';
import { createApp } from './app.ts';
import { getSettings } from './db.ts';
import { seedDemo } from './demo.ts';
import { tick } from './engine.ts';
import { sortWork } from './agent.ts';
import { sortByRules } from './notes.ts';
import { remindPlan } from './plan.ts';
import { readNewMessages } from './reader.ts';
import { now, today } from './time.ts';
import { remind } from './todo.ts';

const root = resolve(fileURLToPath(import.meta.url), '../..');
const demo = process.argv.includes('--demo');
const port = Number(process.env.PORT ?? (demo ? 4318 : 4317));
// The sample workspace has its own folder, so it can never mix with real data.
const dataDir = process.env.OPSPILOT_DATA ?? resolve(root, demo ? 'data/demo' : 'data/live');
// Started from the Windows tray there is no terminal, so what would be printed goes to a file.
const tray = process.argv.includes('--tray');
if (tray) {
  mkdirSync(dataDir, { recursive: true }); const log = resolve(dataDir, 'opspilot.log'); writeFileSync(log, '');
  const say = (...x: unknown[]) => appendFileSync(log, `${new Date().toISOString()} ${x.map((e) => (e instanceof Error ? e.stack : String(e))).join(' ')}\n`);
  console.log = console.error = console.warn = say;
  process.on('uncaughtException', (e) => { say(e); process.exit(1); });
}
const a = createApp({ dataDir, port, demo });
if (demo) await seedDemo(a);

const app = buildApi(a);
const web = resolve(root, 'web/dist');
if (!existsSync(web)) { console.error('The page has not been built yet. Run: npm run build'); process.exit(1); }
const rel = relative(process.cwd(), web) || '.';
app.use('/*', serveStatic({ root: rel }));
app.get('*', serveStatic({ path: 'index.html', root: rel }));
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => console.log(`OpsPilot is running${demo ? ' with sample data' : ''}: http://localhost:${port}`));

const lastRun = new Map<string, number>(); const busy = new Set<string>();
const timer = setInterval(async () => {
  for (const c of a.connectors) {
    if (demo || busy.has(c.id) || !c.isConnected() || Date.now() - (lastRun.get(c.id) ?? 0) < c.everyMinutes * 60_000) continue;
    busy.add(c.id); lastRun.set(c.id, Date.now());
    c.sync().catch(() => { /* Shown on the Connections page. */ }).finally(() => busy.delete(c.id));
  }
  if (busy.has('core')) return;
  busy.add('core');
  try {
    await readNewMessages(a.db, a.ai); tick(a.db); a.db.tx(() => sortByRules(a.db)); remind(a.db); remindPlan(a.db); void sortWork(a.db, a.ai);
    if (now().getHours() >= getSettings(a.db).reportHour && !a.db.get('SELECT 1 FROM reports WHERE date=?', today())) await saveReport(a);
  } catch (e) { console.error(e); } finally { busy.delete('core'); }
}, 15_000);

const stop = () => { clearInterval(timer); void a.whatsapp.stop().catch(() => {}).finally(() => { server.close(); process.exit(0); }); };
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, stop);
// The tray holds this input open. It closes when the tray quits, or if the tray ever crashes.
if (tray) process.stdin.on('end', stop).on('error', stop).resume();
