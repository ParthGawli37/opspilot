import { createHash, randomBytes } from 'node:crypto';
import { getSettings, getState, setState } from '../db.ts';
import { addDocument, SUPPORTED } from '../documents.ts';
import { addMessage, upsertConversation } from '../engine.ts';
import { nowIso } from '../time.ts';
import { type Connector, type ConnectorStatus, type Ctx, getJson } from './types.ts';
import { extname } from 'node:path';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
/** Read-only. Google itself will refuse to send, change or delete mail with this permission. */
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

interface Part { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; size?: number; attachmentId?: string }; parts?: Part[] }
interface GmailMessage { id: string; threadId: string; internalDate: string; payload: Part }

/** Any number of Gmail addresses, all signed in through the user's one Google client ID. */
export class Gmail implements Connector {
  readonly id = 'gmail'; readonly label = 'Gmail'; readonly everyMinutes = 5;
  private ctx: Ctx;
  private pending: { state: string; verifier: string; redirect: string } | null = null;
  private tokens = new Map<string, { value: string; until: number }>();
  private errors = new Map<string, string>();
  constructor(ctx: Ctx) { this.ctx = ctx; }

  accounts(): string[] { return getState<string[]>(this.ctx.db, 'gmail.accounts') ?? []; }
  isConnected(): boolean { return this.accounts().length > 0; }
  status(): ConnectorStatus {
    const lastSync = getState<string>(this.ctx.db, 'sync.gmail'); const n = this.accounts().length;
    if (this.errors.size) return { state: 'error', detail: [...this.errors].map(([a, e]) => `${a}: ${e}`).join(' '), lastSync };
    return n ? { state: 'ready', detail: `Reading ${n} ${n === 1 ? 'address' : 'addresses'}`, lastSync } : { state: 'off', detail: 'Not connected', lastSync };
  }
  removeAccount(email: string): void {
    this.ctx.secrets.remove(`gmail.refresh.${email}`);
    setState(this.ctx.db, 'gmail.accounts', this.accounts().filter((a) => a !== email));
    this.tokens.delete(email); this.errors.delete(email);
    this.ctx.db.audit('You', 'disconnected Gmail', null, null, email);
  }

  startSignIn(origin: string): string {
    const clientId = this.ctx.secrets.get('gmail.clientId');
    if (!clientId) throw new Error('Add your Google client ID first.');
    const verifier = randomBytes(48).toString('base64url');
    this.pending = { state: randomBytes(16).toString('hex'), verifier, redirect: `${origin}/oauth/gmail` };
    return 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
      client_id: clientId, redirect_uri: this.pending.redirect, response_type: 'code', scope: SCOPE, state: this.pending.state,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent select_account',
    });
  }
  /** Returns the address that was connected. Signing in again with the same address renews it. */
  async finishSignIn(code: string, state: string): Promise<string> {
    const p = this.pending; this.pending = null;
    if (!p || p.state !== state) throw new Error('This sign-in link is out of date. Start again from Connections.');
    const t = await this.exchange({ grant_type: 'authorization_code', code, code_verifier: p.verifier, redirect_uri: p.redirect });
    if (!t.refresh_token) throw new Error('Google did not give lasting access. Try connecting again.');
    const { emailAddress } = await getJson<{ emailAddress: string }>(this.ctx, `${API}/profile`, { Authorization: `Bearer ${t.access_token}` });
    const email = emailAddress.toLowerCase();
    this.ctx.secrets.set(`gmail.refresh.${email}`, t.refresh_token);
    this.tokens.set(email, { value: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 });
    this.errors.delete(email);
    setState(this.ctx.db, 'gmail.accounts', [...this.accounts().filter((a) => a !== email), email]);
    this.ctx.db.audit('You', 'connected Gmail', null, null, `${email}, read-only access`);
    return email;
  }
  private async exchange(body: Record<string, string>): Promise<{ access_token: string; expires_in: number; refresh_token?: string }> {
    const secret = this.ctx.secrets.get('gmail.clientSecret');
    const res = await this.ctx.fetch('https://oauth2.googleapis.com/token', { method: 'POST', signal: AbortSignal.timeout(30_000),
      body: new URLSearchParams({ client_id: this.ctx.secrets.get('gmail.clientId')!, ...(secret ? { client_secret: secret } : {}), ...body }) });
    if (!res.ok) throw new Error('Google refused the sign-in. Connect this address again.');
    return res.json() as Promise<{ access_token: string; expires_in: number; refresh_token?: string }>;
  }
  private async get<T>(email: string, path: string): Promise<T> {
    let token = this.tokens.get(email);
    if (!token || token.until < Date.now()) {
      const t = await this.exchange({ grant_type: 'refresh_token', refresh_token: this.ctx.secrets.get(`gmail.refresh.${email}`)! });
      token = { value: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
      this.tokens.set(email, token);
    }
    return getJson<T>(this.ctx, API + path, { Authorization: `Bearer ${token.value}` });
  }

  async sync(): Promise<number> {
    let n = 0;
    for (const email of this.accounts()) {
      // One address failing must not stop the others.
      try { n += await this.pull(email); this.errors.delete(email); }
      catch (e) { this.errors.set(email, e instanceof Error ? e.message : String(e)); }
    }
    setState(this.ctx.db, 'sync.gmail', nowIso());
    if (this.errors.size) throw new Error([...this.errors.values()].join(' '));
    return n;
  }
  private async pull(account: string): Promise<number> {
    const { db } = this.ctx; const mine = new Set(this.accounts());
    const sinceKey = `gmail.since.${account}`; const started = nowIso();
    const last = getState<string>(db, sinceKey);
    // Overlap by an hour. Messages already stored are skipped by their id.
    const since = last ? ` after:${Math.floor(Date.parse(last) / 1000) - 3600}` : '';
    const ids: string[] = [];
    let page: string | undefined;
    do {
      const r = await this.get<{ messages?: { id: string }[]; nextPageToken?: string }>(account, '/messages?' + new URLSearchParams({ q: getSettings(db).gmailQuery + since, maxResults: '100', ...(page ? { pageToken: page } : {}) }));
      ids.push(...(r.messages ?? []).map((m) => m.id)); page = r.nextPageToken;
    } while (page && ids.length < 500);
    let added = 0;
    for (const id of ids.reverse()) {
      if (db.get("SELECT 1 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.connector='gmail' AND m.external_id=?", id)) continue;
      const m = await this.get<GmailMessage>(account, `/messages/${id}?format=full`);
      const h = (n: string) => m.payload.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? '';
      const from = /^\s*"?([^"<]*)"?\s*<([^>]+)>/.exec(h('from'));
      const email = (from?.[2] ?? h('from')).trim().toLowerCase();
      const body = bodyOf(m.payload) || h('subject'); const sentAt = new Date(Number(m.internalDate)).toISOString();
      // One email often reaches several of the user's own addresses. Keep the first copy.
      if (db.get(`SELECT 1 FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.connector='gmail' AND c.external_id NOT LIKE ? AND m.sender_email=? AND m.body=? AND ABS(CAST(strftime('%s',m.sent_at) AS INTEGER)-?)<600`, `${account}:%`, email, body, Math.floor(Number(m.internalDate) / 1000))) continue;
      const conv = upsertConversation(db, { connector: 'gmail', externalId: `${account}:${m.threadId}`, name: h('subject') || '(no subject)', isGroup: false, url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}#all/${m.threadId}` });
      const mid = addMessage(db, conv, { externalId: id, sender: from?.[1].trim() || email, senderEmail: email, isMe: mine.has(email), body, sentAt });
      if (!mid) continue;
      added++;
      for (const p of flatten(m.payload)) {
        if (!p.filename || !p.body?.attachmentId || (p.body.size ?? 0) > 20_000_000 || !SUPPORTED.includes(extname(p.filename).toLowerCase())) continue;
        if (/^image\//.test(p.mimeType ?? '') && (p.body.size ?? 0) < 15_000) continue; // Signature logos
        const a = await this.get<{ data: string }>(account, `/messages/${id}/attachments/${p.body.attachmentId}`);
        await addDocument(db, this.ctx.ai, `${this.ctx.dataDir}/files`, { name: p.filename, data: Buffer.from(a.data, 'base64url'), vendorId: conv.vendor_id, projectId: conv.project_id, messageId: mid, from: from?.[1].trim() || email });
      }
    }
    setState(db, sinceKey, started);
    return added;
  }
}

const flatten = (p: Part): Part[] => [p, ...(p.parts ?? []).flatMap(flatten)];
export function bodyOf(payload: Part): string {
  const parts = flatten(payload).filter((p) => !p.filename && p.body?.data);
  const plain = parts.find((p) => p.mimeType === 'text/plain'), html = parts.find((p) => p.mimeType === 'text/html');
  const dec = (p: Part) => Buffer.from(p.body!.data!, 'base64url').toString('utf8');
  const raw = plain ? dec(plain) : html ? dec(html).replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<(br|\/p|\/div|\/tr|\/li)[^>]*>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&') : '';
  return stripQuoted(raw);
}
/** Drops the older emails quoted under a reply. They are stored as their own messages already. */
export function stripQuoted(s: string): string {
  const lines = s.replace(/\r/g, '').split('\n');
  const cut = lines.findIndex((l, i) => /^On .{5,200}wrote:\s*$/.test(l) || (/^On .{5,}/.test(l) && /wrote:\s*$/.test(lines[i + 1] ?? '')) || /^-{2,}\s*(Original|Forwarded) message/i.test(l) || (/^From: /.test(l) && /^(Sent|Date): /.test(lines[i + 1] ?? '')));
  return (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !/^>/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
