import { getState, setState } from '../db.ts';
import { addMessage, syncExternal, upsertConversation } from '../engine.ts';
import { localDate, nowIso } from '../time.ts';
import type { Priority, TaskStatus } from '../types.ts';
import { type Connector, type ConnectorStatus, type Ctx, getJson } from './types.ts';

const API = 'https://api.clickup.com/api/v2';
interface CuTask { id: string; name: string; url: string; text_content?: string; status: { status: string; type: string }; priority: { priority: string } | null; due_date: string | null; date_updated: string; assignees: { username: string }[]; list?: { id: string; name: string } }

export function mapStatus(s: { status: string; type: string }): TaskStatus {
  if (s.type === 'closed' || s.type === 'done') return /cancel|won'?t/i.test(s.status) ? 'Cancelled' : 'Completed';
  if (/block|stuck|hold/i.test(s.status)) return 'Blocked';
  if (/vendor|client|external/i.test(s.status)) return 'Waiting for Vendor';
  if (/review|waiting|approval|qa|test/i.test(s.status)) return 'Waiting for Internal Team';
  if (/progress|doing|active|develop/i.test(s.status)) return 'In Progress';
  return s.type === 'open' ? 'New' : 'Pending';
}

/** One token already covers every workspace its owner can see. More tokens can be added for other ClickUp logins. */
export class ClickUp implements Connector {
  readonly id = 'clickup'; readonly label = 'ClickUp'; readonly everyMinutes = 10;
  private ctx: Ctx; private errors = new Map<string, string>();
  constructor(ctx: Ctx) { this.ctx = ctx; }
  accounts(): string[] { return getState<string[]>(this.ctx.db, 'clickup.accounts') ?? []; }
  addAccount(name: string, token: string): void {
    this.ctx.secrets.set(`clickup.token.${name}`, token);
    setState(this.ctx.db, 'clickup.accounts', [...this.accounts().filter((a) => a !== name), name]);
    this.errors.delete(name); this.ctx.db.audit('You', 'connected ClickUp', null, null, name);
  }
  removeAccount(name: string): void {
    this.ctx.secrets.remove(`clickup.token.${name}`);
    setState(this.ctx.db, 'clickup.accounts', this.accounts().filter((a) => a !== name));
    this.errors.delete(name); this.ctx.db.audit('You', 'disconnected ClickUp', null, null, name);
  }
  isConnected(): boolean { return this.accounts().length > 0; }
  status(): ConnectorStatus {
    const lastSync = getState<string>(this.ctx.db, 'sync.clickup');
    if (this.errors.size) return { state: 'error', detail: [...this.errors].map(([a, e]) => `${a}: ${e}`).join(' '), lastSync };
    return this.isConnected() ? { state: 'ready', detail: `Reading ${this.accounts().join(' and ')}`, lastSync } : { state: 'off', detail: 'Not connected', lastSync };
  }
  async sync(): Promise<number> {
    let n = 0;
    for (const a of this.accounts()) {
      try { n += await this.pull(a); this.errors.delete(a); }
      catch (e) { this.errors.set(a, e instanceof Error ? e.message : String(e)); }
    }
    setState(this.ctx.db, 'sync.clickup', nowIso());
    if (this.errors.size) throw new Error([...this.errors.values()].join(' '));
    return n;
  }
  private async pull(account: string): Promise<number> {
    const { db, secrets } = this.ctx;
    const auth = { Authorization: secrets.get(`clickup.token.${account}`)! };
    const started = nowIso(); const sinceKey = `clickup.since.${account}`;
    const { teams } = await getJson<{ teams: { id: string }[] }>(this.ctx, `${API}/team`, auth);
    const last = getState<string>(db, sinceKey);
    let n = 0;
    for (const team of teams) {
      for (let page = 0; page < 50; page++) {
        const q = new URLSearchParams({ page: String(page), subtasks: 'true', include_closed: last ? 'true' : 'false', ...(last ? { date_updated_gt: String(Date.parse(last) - 60_000) } : {}) });
        const { tasks } = await getJson<{ tasks: CuTask[] }>(this.ctx, `${API}/team/${encodeURIComponent(team.id)}/task?${q}`, auth);
        for (const t of tasks) if (this.store(account, t)) n++;
        if (tasks.length < 100) break;
      }
    }
    setState(db, sinceKey, started);
    return n;
  }
  private store(account: string, t: CuTask): boolean {
    const { db } = this.ctx;
    const state = `${t.name}|${t.status.status}|${t.priority?.priority ?? ''}|${t.due_date ?? ''}|${t.assignees.map((a) => a.username).join(',')}`;
    return db.tx(() => {
      const conv = upsertConversation(db, { connector: 'clickup', externalId: `${account}:${t.list?.id ?? 'tasks'}`, name: `ClickUp: ${t.list?.name ?? 'Tasks'}`, isGroup: true });
      const body = `${t.name}. Status: ${t.status.status}.${t.assignees.length ? ` Assigned to ${t.assignees.map((a) => a.username).join(', ')}.` : ''}`;
      const mid = addMessage(db, conv, { externalId: `${t.id}:${t.date_updated}`, sender: 'ClickUp', isMe: false, body, sentAt: new Date(Number(t.date_updated)).toISOString(), processedBy: 'clickup' });
      if (!mid) return false;
      const priority: Priority = ({ urgent: 'urgent', high: 'high', normal: 'normal', low: 'low' } as const)[t.priority?.priority ?? 'normal'] ?? 'normal';
      syncExternal(db, { ref: `clickup:${t.id}`, url: t.url, state, messageId: mid, quote: body, task: {
        title: t.name, description: t.text_content ?? '', status: mapStatus(t.status), priority, owner: t.assignees[0]?.username ?? null,
        deadline: t.due_date ? localDate(new Date(Number(t.due_date))) : null, project_id: conv.project_id, vendor_id: conv.vendor_id } }, 'ClickUp');
      return true;
    });
  }
}
