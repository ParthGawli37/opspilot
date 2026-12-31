import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { unzipSync } from 'fflate';
import type { Ai } from './ai.ts';
import type { Db } from './db.ts';
import { addMessage, upsertConversation } from './engine.ts';
import { nowIso } from './time.ts';

const IMAGES: Record<string, 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
const TEXT = ['.txt', '.md', '.csv', '.tsv', '.json', '.log', '.eml'];
export const SUPPORTED = ['.pdf', '.docx', '.xlsx', ...TEXT, ...Object.keys(IMAGES)];
export const MAX_FILE = 25 * 1024 * 1024;

export async function textOf(name: string, data: Buffer, ai: Ai): Promise<{ text: string; state: string }> {
  const ext = extname(name).toLowerCase();
  if (TEXT.includes(ext)) return { text: data.toString('utf8'), state: 'read' };
  if (ext === '.pdf') {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const { text } = await extractText(await getDocumentProxy(new Uint8Array(data)), { mergePages: true });
    return text.trim() ? { text, state: 'read' } : { text: '', state: 'No text found. It may be a scan; save its pages as images to have Claude read them.' };
  }
  if (ext === '.docx') return { text: (await (await import('mammoth')).default.extractRawText({ buffer: data })).value, state: 'read' };
  if (ext === '.xlsx') {
    const { default: readXlsx } = await import('read-excel-file/node');
    const sheets = await readXlsx(data);
    return { text: sheets.map((s) => `${s.sheet}\n${s.data.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : c ?? '')).join(' | ')).join('\n')}`).join('\n\n'), state: 'read' };
  }
  if (ext in IMAGES) return ai.ready ? { text: await ai.readImage(data, IMAGES[ext]), state: 'read' } : { text: '', state: 'Saved. Images need a Claude API key to be read.' };
  return { text: '', state: 'Saved, but this file type cannot be read yet.' };
}

/** Keeps the original file and stores its text as a source message, so findings can point back to it. */
export async function addDocument(db: Db, ai: Ai, dir: string, f: { name: string; data: Buffer; vendorId?: number | null; projectId?: number | null; messageId?: number | null; from?: string }): Promise<{ id: number; state: string; duplicate: boolean }> {
  if (f.data.length > MAX_FILE) throw new Error(`${f.name} is larger than 25 MB.`);
  const sha = createHash('sha256').update(f.data).digest('hex');
  const dup = db.get<{ id: number; state: string }>('SELECT id,state FROM documents WHERE sha256=?', sha);
  if (dup) return { ...dup, duplicate: true };
  let got: { text: string; state: string };
  try { got = await textOf(f.name, f.data, ai); }
  catch (e) { got = { text: '', state: `Saved, but it could not be read: ${e instanceof Error ? e.message : e}` }; }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, sha + extname(f.name).toLowerCase().replace(/[^.a-z0-9]/g, '')); // Never use the sender's file name as a path.
  writeFileSync(path, f.data, { mode: 0o600 });
  return db.tx(() => {
    let messageId = f.messageId ?? null;
    if (got.text.trim()) {
      const conv = upsertConversation(db, { connector: 'document', externalId: sha, name: f.name });
      db.update('conversations', conv.id, { vendor_id: f.vendorId ?? conv.vendor_id, project_id: f.projectId ?? conv.project_id });
      for (const [i, part] of split(got.text, 8000).entries()) {
        const id = addMessage(db, conv, { externalId: `${sha}:${i}`, sender: f.from ?? f.name, isMe: false, body: part, sentAt: nowIso() });
        if (i === 0) messageId ??= id;
      }
    }
    const id = db.insert('documents', { name: f.name, mime: extname(f.name).slice(1), path, sha256: sha, size: f.data.length, state: got.state, message_id: messageId, vendor_id: f.vendorId, project_id: f.projectId, added_at: nowIso() });
    db.audit(f.from ? 'OpsPilot' : 'You', 'added a document', 'document', id, f.name);
    return { id, state: got.state, duplicate: false };
  });
}

function split(text: string, size: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > size) {
    let at = rest.lastIndexOf('\n', size);
    if (at < size / 2) at = rest.lastIndexOf(' ', size);
    if (at < size / 2) at = size;
    out.push(rest.slice(0, at)); rest = rest.slice(at);
  }
  return [...out, rest].filter((s) => s.trim());
}

/** Opens a WhatsApp export zip. Sizes are capped so that a hostile zip cannot fill memory. */
export function openZip(data: Buffer): { name: string; data: Buffer }[] {
  let total = 0;
  const files = unzipSync(new Uint8Array(data), { filter: (f) => {
    if (f.originalSize > MAX_FILE || !SUPPORTED.includes(extname(f.name).toLowerCase())) return false;
    total += f.originalSize;
    if (total > 500 * 1024 * 1024) throw new Error('That zip is too large to open.');
    return true;
  } });
  return Object.entries(files).map(([name, d]) => ({ name: name.split('/').at(-1)!, data: Buffer.from(d) }));
}
