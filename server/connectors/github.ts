import { getState, setState } from '../db.ts';
import { addMessage, syncExternal, upsertConversation } from '../engine.ts';
import { now, nowIso } from '../time.ts';
import type { Conversation, Priority, TaskKind, TaskStatus } from '../types.ts';
import { type Connector, type ConnectorStatus, type Ctx, getJson } from './types.ts';

const API = 'https://api.github.com';
interface Repo { full_name: string; html_url: string; default_branch: string; pushed_at: string | null; updated_at: string; archived: boolean; fork: boolean }
interface Issue { number: number; title: string; html_url: string; state: string; updated_at: string; user: { login: string }; labels: { name: string }[]; assignees: { login: string }[]; pull_request?: { merged_at: string | null }; draft?: boolean }
interface Commit { sha: string; html_url: string; commit: { message: string; author: { name: string; date: string } }; author: { login: string } | null }
interface Run { id: number; workflow_id: number; name: string; conclusion: string | null; status: string; html_url: string; updated_at: string; head_branch: string }

/** Watches any number of accounts and organisations. Each has its own token, because a fine-grained token covers only one owner. */
export class GitHub implements Connector {
  readonly id = 'github'; readonly label = 'GitHub'; readonly everyMinutes = 10;
  private ctx: Ctx; private errors = new Map<string, string>();
  constructor(ctx: Ctx) { this.ctx = ctx; }

  owners(): string[] { return getState<string[]>(this.ctx.db, 'github.owners') ?? []; }
  addOwner(owner: string, token: string): void {
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) throw new Error('That is not a GitHub account or organisation name.');
    const key = owner.toLowerCase();
    this.ctx.secrets.set(`github.${key}`, token);
    setState(this.ctx.db, 'github.owners', [...this.owners().filter((o) => o.toLowerCase() !== key), owner]);
    this.ctx.db.audit('You', 'connected GitHub', null, null, owner);
  }
  removeOwner(owner: string): void {
    this.ctx.secrets.remove(`github.${owner.toLowerCase()}`);
    setState(this.ctx.db, 'github.owners', this.owners().filter((o) => o !== owner));
    this.errors.delete(owner);
    this.ctx.db.audit('You', 'disconnected GitHub', null, null, owner);
  }
  isConnected(): boolean { return this.owners().length > 0; }
  status(): ConnectorStatus {
    const lastSync = getState<string>(this.ctx.db, 'sync.github');
    if (this.errors.size) return { state: 'error', detail: [...this.errors].map(([o, e]) => `${o}: ${e}`).join(' '), lastSync };
    return this.isConnected() ? { state: 'ready', detail: `Watching ${this.owners().join(' and ')}`, lastSync } : { state: 'off', detail: 'Not connected', lastSync };
  }

  async sync(): Promise<number> {
    const started = nowIso(); let n = 0;
    for (const owner of this.owners()) {
      // One account failing must not stop the others.
      try { n += await this.pullOwner(owner); this.errors.delete(owner); }
      catch (e) { this.errors.set(owner, e instanceof Error ? e.message : String(e)); }
    }
    setState(this.ctx.db, 'sync.github', started);
    if (this.errors.size) throw new Error([...this.errors.values()].join(' '));
    return n;
  }
  private get<T>(owner: string, path: string): Promise<T> {
    return getJson<T>(this.ctx, API + path, { Authorization: `Bearer ${this.ctx.secrets.get(`github.${owner.toLowerCase()}`)}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'opspilot' });
  }
  private async pullOwner(owner: string): Promise<number> {
    const who = await this.get<{ type: string }>(owner, `/users/${owner}`);
    const base = who.type === 'Organization' ? `/orgs/${owner}/repos?sort=pushed` : '/user/repos?affiliation=owner&sort=pushed';
    const repos: Repo[] = [];
    for (let page = 1; page <= 5; page++) {
      const r = await this.get<Repo[]>(owner, `${base}&per_page=100&page=${page}`);
      repos.push(...r); if (r.length < 100) break;
    }
    const key = `github.since.${owner.toLowerCase()}`;
    const started = nowIso();
    const since = getState<string>(this.ctx.db, key) ?? new Date(now().getTime() - 14 * 86_400_000).toISOString();
    let n = 0;
    for (const r of repos) {
      if (r.archived || r.full_name.split('/')[0].toLowerCase() !== owner.toLowerCase()) continue;
      n += await this.pullRepo(owner, r, since);
    }
    setState(this.ctx.db, key, started);
    return n;
  }
  private async pullRepo(owner: string, repo: Repo, since: string): Promise<number> {
    const { db } = this.ctx; const p = `/repos/${repo.full_name}`; let n = 0;
    const conv = upsertConversation(db, { connector: 'github', externalId: repo.full_name, name: repo.full_name, isGroup: true, url: repo.html_url });
    const issues = await this.get<Issue[]>(owner, `${p}/issues?state=all&sort=updated&since=${encodeURIComponent(since)}&per_page=100`).catch(empty);
    for (const i of issues.reverse()) n += this.storeIssue(conv, repo, i);
    if (repo.pushed_at && repo.pushed_at >= since) {
      const commits = await this.get<Commit[]>(owner, `${p}/commits?since=${encodeURIComponent(since)}&per_page=50`).catch(empty);
      for (const c of commits.reverse()) {
        const who = c.author?.login ?? c.commit.author.name;
        n += this.note(conv, c.sha, who, `Commit to ${repo.default_branch}: ${c.commit.message.split('\n')[0]}`, c.commit.author.date) ? 1 : 0;
      }
    }
    const open = db.get("SELECT 1 FROM tasks WHERE external_ref LIKE ? AND status NOT IN ('Completed','Cancelled')", `github:${repo.full_name}:ci:%`);
    if (open || (repo.pushed_at && repo.pushed_at >= since)) {
      const { workflow_runs } = await this.get<{ workflow_runs: Run[] }>(owner, `${p}/actions/runs?branch=${encodeURIComponent(repo.default_branch)}&status=completed&per_page=30`).catch(() => ({ workflow_runs: [] as Run[] }));
      const seen = new Set<number>();
      for (const r of workflow_runs) { if (seen.has(r.workflow_id)) continue; seen.add(r.workflow_id); n += this.storeRun(conv, repo, r); }
    }
    return n;
  }
  private note(conv: Conversation, id: string, sender: string, body: string, at: string): number | null {
    return addMessage(this.ctx.db, conv, { externalId: id, sender, isMe: false, body, sentAt: new Date(at).toISOString(), processedBy: 'github' });
  }
  private storeIssue(conv: Conversation, repo: Repo, i: Issue): number {
    const pr = !!i.pull_request; const what = pr ? 'Pull request' : 'Issue';
    const labels = i.labels.map((l) => l.name.toLowerCase());
    const state = i.pull_request?.merged_at ? 'merged' : i.draft ? 'draft' : i.state;
    const body = `${what} #${i.number} is ${state}: ${i.title}`;
    return this.ctx.db.tx(() => {
      const mid = this.note(conv, `${pr ? 'pr' : 'issue'}:${i.number}:${i.updated_at}`, i.user.login, body, i.updated_at);
      if (!mid) return 0;
      const blocked = labels.some((l) => /block/.test(l));
      const kind: TaskKind = blocked ? 'blocker' : pr ? 'approval' : 'task';
      const status: TaskStatus = i.state === 'closed' ? (pr && state !== 'merged' ? 'Cancelled' : 'Completed') : blocked ? 'Blocked' : pr ? (i.draft ? 'In Progress' : 'Waiting for Internal Team') : 'New';
      const priority: Priority = labels.some((l) => /critical|urgent|p0/.test(l)) ? 'urgent' : blocked || labels.some((l) => /bug|high|p1/.test(l)) ? 'high' : 'normal';
      syncExternal(this.ctx.db, { ref: `github:${repo.full_name}:${i.number}`, url: i.html_url, state: `${i.title}|${state}|${labels.join()}|${i.assignees.map((a) => a.login).join()}`, messageId: mid, quote: body,
        task: { title: `${pr ? 'Review' : 'Resolve'} ${repo.full_name.split('/')[1]} #${i.number}: ${i.title}`, kind, status, priority, owner: i.assignees[0]?.login ?? null, blocked_person: blocked ? i.assignees[0]?.login ?? i.user.login : null, project_id: conv.project_id, vendor_id: conv.vendor_id } }, 'GitHub');
      return 1;
    });
  }
  private storeRun(conv: Conversation, repo: Repo, r: Run): number {
    const failed = ['failure', 'timed_out', 'startup_failure'].includes(r.conclusion ?? '');
    if (!failed && r.conclusion !== 'success') return 0;
    const ref = `github:${repo.full_name}:ci:${r.workflow_id}`;
    if (!failed && !this.ctx.db.get('SELECT 1 FROM tasks WHERE external_ref=?', ref)) return 0;
    const body = `${r.name} ${failed ? 'failed' : 'passed'} on ${r.head_branch}`;
    return this.ctx.db.tx(() => {
      const mid = this.note(conv, `run:${r.id}`, 'GitHub Actions', body, r.updated_at);
      if (!mid) return 0;
      syncExternal(this.ctx.db, { ref, url: r.html_url, state: failed ? 'failing' : 'passing', messageId: mid, quote: body,
        task: { title: `Fix failing ${r.name} on ${repo.full_name.split('/')[1]}`, kind: 'blocker', status: failed ? 'Blocked' : 'Completed', priority: 'high', owner: null, project_id: conv.project_id, vendor_id: conv.vendor_id } }, 'GitHub');
      return 1;
    });
  }
}
/** A repository with issues turned off, or with no commits yet, answers with an error. Sign-in and rate-limit errors still surface. */
function empty(e: Error): never[] { if (/error (404|409|410|451)/.test(e.message)) return []; throw e; }
