import type { App } from './api.ts';
import { getSettings } from './db.ts';
import { unansweredQuestions } from './engine.ts';
import { taskViews } from './views.ts';

export interface Account { id: string; label: string; kind: 'gmail' | 'whatsapp' | 'chat' | 'github' | 'clickup'; name: string }
const ORDER = { chat: 'WhatsApp', whatsapp: 'WhatsApp', gmail: 'Gmail', github: 'GitHub', clickup: 'ClickUp' };

/** Everything that gets its own panel: each address, each GitHub source, each ClickUp login, WhatsApp, and each watched chat. */
export function accounts(a: Pick<App, 'db' | 'gmail' | 'github' | 'clickup' | 'whatsapp'>): Account[] {
  const mk = (kind: Account['kind'], name: string, label = name): Account => ({ id: `${kind === 'chat' ? 'chat' : 'acct'}:${kind}:${name}`, kind, name, label });
  const chats = getSettings(a.db).whatsappChats;
  const wa = a.whatsapp.isConnected() || chats.length > 0 || a.db.get("SELECT 1 FROM conversations WHERE connector='whatsapp'");
  return [...(wa ? [mk('whatsapp', 'WhatsApp')] : []), ...a.gmail.accounts().map((x) => mk('gmail', x)), ...a.github.owners().map((x) => mk('github', x, `${x} on GitHub`)), ...a.clickup.accounts().map((x) => mk('clickup', x, `${x} on ClickUp`)), ...chats.map((x) => mk('chat', x))];
}
export function accountView(a: App, id: string) {
  const { db } = a; const acc = accounts(a).find((x) => x.id === id); if (!acc) throw new Error('That account is not connected any more.');
  const mine = db.all<{ id: number; external_id: string; connector: string }>('SELECT id,external_id,connector FROM conversations').filter((c) => {
    const x = c.external_id.toLowerCase(), n = acc.name.toLowerCase();
    if (acc.kind === 'whatsapp') return c.connector === 'whatsapp';
    if (acc.kind === 'chat') return c.connector === 'whatsapp' && x === n;
    return c.connector === acc.kind && x.startsWith(n + (acc.kind === 'github' ? '/' : ':'));
  }).map((c) => c.id);
  const list = mine.join(',') || '0'; // Numbers from our own table, so safe to place in the query.
  const connector = a.connectors.find((c) => c.id === (acc.kind === 'chat' ? 'whatsapp' : acc.kind))!;
  const names = db.all<{ id: number; name: string }>(`SELECT id,name FROM conversations WHERE id IN (${list})`);
  return {
    ...acc, source: ORDER[acc.kind], connector: connector.id, status: connector.status(),
    tasks: taskViews(db, `t.status NOT IN ('Completed','Cancelled') AND EXISTS(SELECT 1 FROM task_sources s JOIN messages m ON m.id=s.message_id WHERE s.task_id=t.id AND m.conversation_id IN (${list}))`).sort((x, y) => (x.deadline ?? '9').localeCompare(y.deadline ?? '9')),
    questions: unansweredQuestions(db).filter((q) => mine.includes(q.conversation_id)),
    messages: db.all<{ id: number; sender: string; body: string; sent_at: string; conversation_id: number }>(`SELECT id,sender,substr(body,1,300) body,sent_at,conversation_id FROM messages WHERE conversation_id IN (${list}) ORDER BY sent_at DESC,id DESC LIMIT 25`).map((m) => ({ ...m, conversation: names.find((n) => n.id === m.conversation_id)!.name })),
  };
}
