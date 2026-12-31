import type { Ai } from '../ai.ts';
import type { Db } from '../db.ts';
import type { Secrets } from '../secrets.ts';

export interface Ctx { db: Db; secrets: Secrets; ai: Ai; dataDir: string; fetch: typeof fetch }
export interface ConnectorStatus { state: 'off' | 'ready' | 'working' | 'needs you' | 'error'; detail: string; lastSync: string | null }

/**
 * Every source sits behind this interface. It has no way to send, reply, edit or delete, on purpose:
 * a connector can only bring information in.
 */
export interface Connector {
  readonly id: string;
  readonly label: string;
  readonly everyMinutes: number;
  isConnected(): boolean;
  status(): ConnectorStatus;
  /** Brings in what is new and returns how many messages or items that was. */
  sync(): Promise<number>;
}

/** Reads JSON with GET only. */
export async function getJson<T>(ctx: Ctx, url: string, headers: Record<string, string>): Promise<T> {
  const res = await ctx.fetch(url, { method: 'GET', headers, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) {
    const host = new URL(url).hostname;
    if (res.status === 401) throw new Error(`${host} refused the sign-in. Connect it again.`);
    if (res.status === 403) throw new Error(`${host} refused access. Check the permissions you gave, or wait if you hit its limit.`);
    if (res.status === 429) throw new Error(`${host} asked us to slow down. It will be tried again later.`);
    throw new Error(`${host} answered with error ${res.status}.`);
  }
  return res.json() as Promise<T>;
}
