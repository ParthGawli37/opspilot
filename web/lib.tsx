import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import type { Account } from '../server/accounts.ts';
import type { Layout } from '../server/db.ts';
import type { TaskView } from '../server/types.ts';

export async function call<T = unknown>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const form = body instanceof FormData;
  const res = await fetch('/api' + path, { method, headers: body && !form ? { 'content-type': 'application/json' } : {}, body: form ? body : body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({ error: 'OpsPilot gave an answer this page could not read.' }));
  if (!res.ok) throw new Error(data.error ?? 'That did not work.');
  return data as T;
}
export interface Meta { demo: boolean; layout: Layout | null; accounts: Account[]; tray: boolean; due: { id: number; title: string }[]; me: string | null; ai: boolean; aiName: string; aiSearch: boolean; speak: boolean; voiceLang: string; readerError: string | null; reviewCount: number; unread: number; projects: { id: number; name: string }[]; vendors: { id: number; name: string }[]; people: string[] }
export interface Ui { meta: Meta; version: number; refresh(): void; toast(s: string): void; openTask(id: number): void; openMessage(id: number): void; go(p: string): void }
export const UiContext = createContext<Ui>(null as unknown as Ui);
export const useUi = () => useContext(UiContext);

/** Loads data, and loads it again whenever something on the page changes it. */
export function useData<T>(path: string | null): { data: T | null; error: string | null } {
  const { version } = useUi(); const [s, set] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null });
  useEffect(() => {
    if (!path) return; let live = true;
    call<T>(path).then((data) => live && set({ path, data, error: null }), (e: Error) => live && set((o) => ({ path, data: o.path === path ? o.data : null, error: e.message })));
    return () => { live = false; };
  }, [path, version]);
  return s.path === path ? s : { data: null, error: null };
}
/** Runs an action, says how it went, and reloads the page's data. */
export function useAct() {
  const { refresh, toast } = useUi(); const [busy, setBusy] = useState(false);
  const act = useCallback(async <T,>(fn: () => Promise<T>, done?: string | ((r: T) => string)): Promise<T | undefined> => {
    setBusy(true);
    try { const r = await fn(); if (done) toast(typeof done === 'string' ? done : done(r)); refresh(); return r; }
    catch (e) { toast((e as Error).message); return undefined; } finally { setBusy(false); }
  }, [refresh, toast]);
  return { act, busy };
}

export const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
export const day = (ymd: string) => new Date(ymd + 'T00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
export const due = (t: Pick<TaskView, 'daysToDeadline'>) => { const n = t.daysToDeadline; return n === null ? null : n < 0 ? `${plural(-n, 'day')} late` : n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due in ${n} days`; };
export const tone = (s: string) => (s === 'Overdue' || s === 'Blocked' || s === 'At risk' ? 'late' : s.startsWith('Waiting') || s === 'Needs care' ? 'wait' : s === 'Completed' || s === 'On track' ? 'good' : '');
export const TYPE_LABEL: Record<string, string> = { request: 'Request', commitment: 'Commitment', approval_needed: 'Approval needed', approval_granted: 'Approval given', question: 'Question', blocker: 'Blocker', decision: 'Decision', requirement: 'Requirement', status_update: 'Progress', completion: 'Completed' };
export const Status = ({ s }: { s: string }) => <span className={`tag ${tone(s)}`}>{s}</span>;
export const Sure = ({ n }: { n: number | null }) => (n === null ? null : <span className="small sub" title="How sure OpsPilot is about this reading">{Math.round(n * 100)}% sure</span>);
export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;
export function Load<T>({ q, children }: { q: { data: T | null; error: string | null }; children: (d: T) => ReactNode }) {
  if (q.data) return <>{children(q.data)}</>;
  return <p className={q.error ? 'notice bad' : 'sub'} role="status">{q.error ?? 'Loading'}</p>;
}
export async function copy(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
}
export function DraftBox({ d }: { d: { id: number; body: string; recipient?: string | null } }) {
  const [body, set] = useState(d.body); const { act } = useAct();
  return <div className="tight">
    <textarea rows={5} value={body} onChange={(e) => set(e.target.value)} aria-label="Draft message" />
    <div className="row"><button className="btn main-btn" onClick={() => act(async () => { await copy(body); await call(`/drafts/${d.id}/copied`, 'POST', {}); }, 'Copied. Paste it wherever you want to send it.')}>Copy message</button>
      <span className="small sub">OpsPilot never sends messages.</span></div>
  </div>;
}
