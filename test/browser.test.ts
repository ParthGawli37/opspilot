import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createApp } from '../server/app.ts';
import { setState } from '../server/db.ts';

const chrome = process.env.CHROME_PATH ?? ['/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
// A stand-in laid out like WhatsApp Web. It counts every click, key press and request, so the test can prove there were none.
const PAGE = `<!doctype html><div id="pane-side"><div role="listitem"><span title="Dev team">Dev team</span><span title="">Lena: Please share the staging URL</span></div>
<div role="listitem"><span title="Family">Family</span><span title="x">Dinner?</span></div></div>
<div id="main"><header><span title="Textline onboarding">Textline onboarding</span></header>
<div class="message-in"><div class="copyable-text" data-pre-plain-text="[10:32, 06/01/2027] Leo: "><span class="selectable-text">Please share the PAN card by Friday.</span></div></div>
<div class="message-out"><div class="copyable-text" data-pre-plain-text="[10:40, 06/01/2027] Sam: "><span class="selectable-text">Will do</span></div></div>
<div contenteditable="true"></div></div>
<script>window.touched=[];for(const e of ['click','mousedown','keydown','input','focusin','scroll'])document.addEventListener(e,()=>touched.push(e),true)</script>`;

test('the WhatsApp connector reads the watched chats from a real browser and touches nothing', { skip: chrome ? false : 'Chrome is not installed' }, async () => {
  let hits = 0;
  const s = createServer((q, r) => { if (q.url === '/') hits++; r.setHeader('content-type', 'text/html'); r.end(q.url === '/' ? PAGE : ''); }).listen(0);
  const a = createApp({ dataDir: mkdtempSync(join(tmpdir(), 'opspilot-')), port: 1, dbPath: ':memory:', whatsapp: { url: `http://127.0.0.1:${(s.address() as AddressInfo).port}/`, headless: true, executablePath: chrome } });
  try {
    setState(a.db, 'myNames', ['Sam']); setState(a.db, 'whatsappChats', ['Dev team', 'Textline onboarding']);
    await assert.rejects(a.whatsapp.start(), /accept the WhatsApp notice/);
    setState(a.db, 'whatsappAcceptedRisk', true);
    await a.whatsapp.start();
    assert.equal(await a.whatsapp.sync(), 3); assert.equal(await a.whatsapp.sync(), 0);
    const rows = a.db.all<{ sender: string; body: string; is_me: number }>('SELECT sender,body,is_me FROM messages ORDER BY id').map((r) => `${r.sender}|${r.body}|${r.is_me}`);
    assert.deepEqual(rows, ['Leo|Please share the PAN card by Friday.|0', 'Sam|Will do|1', 'Dev team|Lena: Please share the staging URL|0']);
    assert.deepEqual(a.whatsapp.visibleChats, ['Dev team', 'Family', 'Textline onboarding']);
    const page = (a.whatsapp as unknown as { page: { evaluate(s: string): Promise<unknown> } }).page;
    assert.deepEqual(await page.evaluate('touched'), []); assert.equal(hits, 1);
  } finally { await a.whatsapp.stop(); s.close(); }
});
