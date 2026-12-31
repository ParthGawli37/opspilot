import { createHash } from 'node:crypto';
import type { BrowserContext, Page } from 'playwright-core';
import { type Db, getSettings, getState, setState } from '../db.ts';
import { addDocument, openZip } from '../documents.ts';
import { addMessage, upsertConversation } from '../engine.ts';
import { now, nowIso } from '../time.ts';
import type { Connector, ConnectorStatus, Ctx } from './types.ts';
import { readPage, type Snapshot } from './whatsapp-page.ts';
import { parseExport, parseLabel } from './whatsapp-parse.ts';

const hash = (...s: string[]) => createHash('sha256').update(s.join('\u0000')).digest('hex').slice(0, 24);
const key = (name: string, sender: string, at: Date, body: string) => hash(name, sender, String(Math.floor(at.getTime() / 60_000)), body);

/**
 * EXPERIMENTAL. Opens WhatsApp Web in a normal, visible Chrome or Edge window that the user signs in to, and reads the screen.
 * It makes no attempt to hide that it is automated. It cannot send, reply, react, forward or delete.
 */
export class WhatsApp implements Connector {
  readonly id = 'whatsapp'; readonly label = 'WhatsApp'; readonly everyMinutes = 0.33;
  private ctx: Ctx; private browser: BrowserContext | null = null; private page: Page | null = null;
  private screen: Snapshot['screen'] | null = null; private error: string | null = null;
  private url: string; private launch: { headless: boolean; executablePath?: string };
  /** Names on screen, kept in memory only, so the user can choose which to watch. */
  visibleChats: string[] = [];
  constructor(ctx: Ctx, opts: { url?: string; headless?: boolean; executablePath?: string } = {}) {
    this.ctx = ctx; this.url = opts.url ?? 'https://web.whatsapp.com/';
    this.launch = { headless: opts.headless ?? false, executablePath: opts.executablePath };
  }
  isConnected(): boolean { return !!this.page; }
  status(): ConnectorStatus {
    const lastSync = getState<string>(this.ctx.db, 'sync.whatsapp');
    if (this.error) return { state: 'error', detail: this.error, lastSync };
    if (!this.page) return { state: 'off', detail: 'Not running', lastSync };
    if (this.screen === 'sign-in') return { state: 'needs you', detail: 'Scan the QR code in the WhatsApp window with your phone.', lastSync };
    if (this.screen !== 'chats') return { state: 'working', detail: 'Opening WhatsApp Web', lastSync };
    const n = getSettings(this.ctx.db).whatsappChats.length;
    return n ? { state: 'ready', detail: `Watching ${n} ${n === 1 ? 'chat' : 'chats'}`, lastSync } : { state: 'needs you', detail: 'Choose which chats to watch.', lastSync };
  }
  async start(): Promise<void> {
    if (this.page) return;
    if (!getSettings(this.ctx.db).whatsappAcceptedRisk) throw new Error('Read and accept the WhatsApp notice first.');
    const { chromium } = await import('playwright-core');
    // Chrome if it is installed, otherwise Edge, which comes with Windows. Each keeps its own sign-in.
    const tries = this.launch.executablePath ? [{ dir: 'whatsapp-profile', executablePath: this.launch.executablePath }] : [{ dir: 'whatsapp-profile', channel: 'chrome' }, { dir: 'whatsapp-profile-edge', channel: 'msedge' }];
    for (const { dir, ...which } of tries) if (!this.browser) this.browser = await chromium.launchPersistentContext(`${this.ctx.dataDir}/${dir}`, { headless: this.launch.headless, viewport: null, ...which }).catch(() => null);
    if (!this.browser) { this.error = 'Neither Chrome nor Edge could be opened. Close any WhatsApp window left from last time and try again.'; throw new Error(this.error); }
    this.error = null;
    this.browser.on('close', () => { this.browser = null; this.page = null; this.screen = null; });
    this.page = this.browser.pages()[0] ?? (await this.browser.newPage());
    await this.page.goto(this.url, { waitUntil: 'domcontentloaded' });
    this.ctx.db.audit('You', 'started WhatsApp watching', null, null, 'Read-only');
  }
  async stop(): Promise<void> {
    const b = this.browser; this.browser = null; this.page = null; this.screen = null; this.error = null;
    await b?.close();
    this.ctx.db.audit('You', 'stopped WhatsApp watching', null, null);
  }
  async sync(): Promise<number> {
    if (!this.page) return 0;
    let snap: Snapshot;
    try { snap = await this.page.evaluate(readPage); this.error = null; }
    catch { this.error = 'The WhatsApp window could not be read. Stop and start it again.'; return 0; }
    this.screen = snap.screen;
    if (snap.screen !== 'chats') return 0;
    this.visibleChats = [...new Set([...snap.chats.map((c) => c.name), ...(snap.open ? [snap.open.name] : [])])];
    const n = storeSnapshot(this.ctx.db, snap);
    setState(this.ctx.db, 'sync.whatsapp', nowIso());
    return n;
  }
}

/** Only chats the user picked are stored. Everything else on the screen is dropped here. */
export function storeSnapshot(db: Db, snap: Snapshot): number {
  const s = getSettings(db); const watched = new Set(s.whatsappChats); let n = 0;
  return db.tx(() => {
    if (snap.open && watched.has(snap.open.name)) {
      const conv = upsertConversation(db, { connector: 'whatsapp', externalId: snap.open.name, name: snap.open.name, isGroup: snap.open.isGroup });
      for (const m of snap.open.messages) {
        const p = parseLabel(m.label, s.dayFirst);
        if (!p) continue;
        const sender = m.mine ? s.myNames[0] ?? 'You' : p.sender;
        if (seen(db, conv.id, m.text, p.at)) continue;
        if (addMessage(db, conv, { externalId: key(snap.open.name, sender, p.at, m.text), sender, isMe: m.mine, body: m.text, sentAt: p.at.toISOString() })) n++;
      }
    }
    for (const c of snap.chats) {
      if (!watched.has(c.name) || c.name === snap.open?.name || !c.preview || /^(typing|recording audio|online|photo|video|sticker|gif|you deleted|this message was deleted)/i.test(c.preview)) continue;
      const conv = upsertConversation(db, { connector: 'whatsapp', externalId: c.name, name: c.name });
      // "Leo: sent it" in a group names the sender. "Update: sent it" from one person does not.
      const m = /^(~?\s?[^:\n]{1,40}):\s(.+)$/s.exec(c.preview);
      const named = m && (m[1] === 'You' || m[1].startsWith('~') || conv.is_group || db.get('SELECT 1 FROM people WHERE name=?', m[1]));
      const g = named ? m : null;
      const mine = g?.[1] === 'You'; const body = g ? g[2] : c.preview; const at = now();
      // The same preview stays on screen until something new arrives, so compare it with recent messages.
      if (db.all<{ body: string }>('SELECT body FROM messages WHERE conversation_id=? ORDER BY sent_at DESC, id DESC LIMIT 5', conv.id).some((m) => m.body === body)) continue;
      if (addMessage(db, conv, { externalId: `preview:${key(c.name, g?.[1] ?? c.name, at, body)}`, sender: mine ? s.myNames[0] ?? 'You' : g?.[1].replace(/^~\s?/, '') ?? c.name, isMe: mine, body, sentAt: at.toISOString(), partial: true })) n++;
    }
    return n;
  });
}
/**
 * The chat list and an open chat can show the same message. The list gives no time, so a message first seen
 * there was stored with the time we saw it, which is never earlier than when it was sent.
 */
function seen(db: Db, convId: number, body: string, at: Date): boolean {
  return !!db.get(`SELECT 1 FROM messages WHERE conversation_id=? AND body=? AND (
      (partial=1 AND sent_at>=?) OR ABS(CAST(strftime('%s',sent_at) AS INTEGER)-?)<60)`,
    convId, body, new Date(at.getTime() - 60_000).toISOString(), Math.floor(at.getTime() / 1000));
}

/** Brings in a chat from WhatsApp's own "Export chat" button. This is the supported, risk-free route. */
export async function importExport(ctx: Pick<Ctx, 'db' | 'ai' | 'dataDir'>, fileName: string, data: Buffer, isMe: (sender: string) => boolean): Promise<{ name: string; messages: number; documents: number }> {
  const files = /\.zip$/i.test(fileName) ? openZip(data) : [{ name: fileName, data }];
  const chat = files.find((f) => /^(_chat|WhatsApp Chat.*)\.txt$/i.test(f.name)) ?? files.find((f) => /\.txt$/i.test(f.name));
  if (!chat) throw new Error('No chat was found in that file. Use Export chat in WhatsApp and upload the .txt or .zip it makes.');
  const list = parseExport(chat.data.toString('utf8'), getSettings(ctx.db).dayFirst);
  if (!list.length) throw new Error('That file does not look like a WhatsApp export.');
  const others = new Set(list.filter((m) => !isMe(m.sender)).map((m) => m.sender));
  const name = /(?:WhatsApp Chat (?:with|-) )(.+?)(?: \(\d+\))?\.(?:txt|zip)$/i.exec(/_chat\.txt$/i.test(chat.name) ? fileName : chat.name)?.[1] ?? [...others].slice(0, 3).join(', ');
  const ids = new Map<string, number>(); let n = 0;
  const conv = ctx.db.tx(() => {
    const c = upsertConversation(ctx.db, { connector: 'whatsapp', externalId: name, name, isGroup: others.size > 1 });
    for (const m of list) {
      const me = isMe(m.sender); const sender = me ? getSettings(ctx.db).myNames[0] ?? m.sender : m.sender;
      if (seen(ctx.db, c.id, m.body, m.at)) continue;
      const id = addMessage(ctx.db, c, { externalId: key(name, sender, m.at, m.body), sender, isMe: me, body: m.body, sentAt: m.at.toISOString() });
      if (id) { n++; if (m.attachment) ids.set(m.attachment, id); }
    }
    return c;
  });
  let documents = 0;
  for (const f of files) {
    const mid = ids.get(f.name);
    if (f === chat || !mid) continue;
    const r = await addDocument(ctx.db, ctx.ai, `${ctx.dataDir}/files`, { name: f.name, data: f.data, messageId: mid, vendorId: conv.vendor_id, projectId: conv.project_id, from: list.find((m) => m.attachment === f.name)?.sender });
    if (!r.duplicate) documents++;
  }
  ctx.db.audit('You', 'imported a WhatsApp chat', 'conversation', conv.id, `${name}: ${n} messages`);
  return { name, messages: n, documents };
}
