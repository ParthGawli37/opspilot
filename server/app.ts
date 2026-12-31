import type Anthropic from '@anthropic-ai/sdk';
import { Ai } from './ai.ts';
import type { App } from './api.ts';
import { ClickUp } from './connectors/clickup.ts';
import { GitHub } from './connectors/github.ts';
import { Gmail } from './connectors/gmail.ts';
import { WhatsApp } from './connectors/whatsapp.ts';
import { Db } from './db.ts';
import { Secrets } from './secrets.ts';

export function createApp(o: { dataDir: string; port: number; demo?: boolean; dbPath?: string; fetch?: typeof fetch; claude?: Anthropic; whatsapp?: ConstructorParameters<typeof WhatsApp>[1] }): App {
  const db = new Db(o.dbPath ?? `${o.dataDir}/opspilot.db`);
  const secrets = new Secrets(db, `${o.dataDir}/secret.key`);
  const ai = new Ai(db, secrets, o.fetch ?? fetch, o.claude);
  const ctx = { db, secrets, ai, dataDir: o.dataDir, fetch: o.fetch ?? fetch };
  const gmail = new Gmail(ctx), clickup = new ClickUp(ctx), whatsapp = new WhatsApp(ctx, o.whatsapp), github = new GitHub(ctx);
  return { db, secrets, ai, dataDir: o.dataDir, port: o.port, demo: !!o.demo, gmail, clickup, whatsapp, github, connectors: [whatsapp, gmail, clickup, github] };
}
