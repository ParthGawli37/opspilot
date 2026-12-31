import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Db } from './db.ts';
import { nowIso } from './time.ts';

/** AES-256-GCM. The key is OPSPILOT_KEY (64 hex characters), or a private file made on first run. */
export class Secrets {
  private db: Db;
  private key: Buffer;
  constructor(db: Db, keyFile: string) {
    this.db = db;
    const env = process.env.OPSPILOT_KEY;
    if (env) {
      if (!/^[0-9a-f]{64}$/i.test(env)) throw new Error('OPSPILOT_KEY must be 64 hex characters.');
      this.key = Buffer.from(env, 'hex');
    } else {
      if (!existsSync(keyFile)) {
        mkdirSync(dirname(keyFile), { recursive: true, mode: 0o700 });
        writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
      }
      this.key = Buffer.from(readFileSync(keyFile, 'utf8').trim(), 'hex');
    }
  }
  set(name: string, value: string): void {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(name));
    const data = Buffer.concat([c.update(value, 'utf8'), c.final()]);
    const packed = [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
    this.db.run('INSERT INTO secrets(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', name, packed, nowIso());
  }
  get(name: string): string | null {
    const r = this.db.get<{ value: string }>('SELECT value FROM secrets WHERE key=?', name);
    if (!r) return null;
    const [iv, tag, data] = r.value.split('.').map((s) => Buffer.from(s, 'base64'));
    const d = createDecipheriv('aes-256-gcm', this.key, iv);
    d.setAAD(Buffer.from(name)); d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  }
  has(name: string): boolean { return !!this.db.get('SELECT 1 FROM secrets WHERE key=?', name); }
  remove(name: string): void { this.db.run('DELETE FROM secrets WHERE key=?', name); }
}
