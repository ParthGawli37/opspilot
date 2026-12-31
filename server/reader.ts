import type { Ai } from './ai.ts';
import { type Db, getSettings } from './db.ts';
import { applyItem, tick, vendorNames } from './engine.ts';
import { extractWithRules } from './extract-rules.ts';
import type { Conversation, ExtractedItem, Message, Task, Vendor } from './types.ts';

const BATCH = 30;
let running = false;
export const readerState: { lastError: string | null } = { lastError: null };

/** Reads every new message once. Falls back to the rule reader without a key, or after the AI fails three times. */
export async function readNewMessages(db: Db, ai: Ai): Promise<number> {
  if (running) return 0;
  running = true;
  let read = 0;
  try {
    const convs = db.all<Conversation>('SELECT DISTINCT c.* FROM conversations c JOIN messages m ON m.conversation_id=c.id WHERE m.processed_by IS NULL');
    for (const conv of convs) {
      for (;;) {
        const fresh = db.all<Message>('SELECT * FROM messages WHERE conversation_id=? AND processed_by IS NULL ORDER BY sent_at,id LIMIT ?', conv.id, BATCH);
        if (!fresh.length) break;
        let items: ExtractedItem[]; let method: 'ai' | 'rules' = 'rules';
        if (ai.ready && fresh[0].attempts < 3) {
          try {
            const context = db.all<Message>('SELECT * FROM messages WHERE conversation_id=? AND processed_by IS NOT NULL ORDER BY sent_at DESC,id DESC LIMIT 12', conv.id).reverse();
            const tasks = db.all<Task>("SELECT id,title,status FROM tasks WHERE status NOT IN ('Completed','Cancelled') ORDER BY updated_at DESC LIMIT 80");
            items = await ai.extract(conv, context, fresh, tasks, {
              vendors: db.all<Vendor>('SELECT * FROM vendors').flatMap(vendorNames),
              projects: db.all<{ name: string }>('SELECT name FROM projects').map((p) => p.name),
              me: getSettings(db).myNames[0] ?? 'You',
            });
            method = 'ai';
            readerState.lastError = null;
          } catch (e) {
            readerState.lastError = e instanceof Error ? e.message : String(e);
            for (const m of fresh) db.run('UPDATE messages SET attempts=attempts+1 WHERE id=?', m.id);
            break; // Leave them unread. The next pass tries again.
          }
        } else items = fresh.flatMap((m) => extractWithRules(m, { isDocument: conv.connector === 'document' }));
        const order = new Map(fresh.map((m, i) => [m.id, i]));
        items.sort((a, b) => order.get(a.messageId)! - order.get(b.messageId)!);
        db.tx(() => {
          for (const item of items) applyItem(db, item, method);
          for (const m of fresh) db.run('UPDATE messages SET processed_by=? WHERE id=?', method, m.id);
        });
        read += fresh.length;
      }
    }
    tick(db);
  } finally { running = false; }
  return read;
}
