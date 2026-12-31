import { spawn } from 'node:child_process'; import { readFileSync } from 'node:fs'; import { createServer } from 'node:net';
const full = readFileSync('probe-old.ps1');
createServer((c) => { c.on('error', () => {}); c.once('data', (d) => { const [, mode, n] = /GET \/(\w+)\/(\d+)/.exec(String(d)); const b = full.subarray(0, Number(n) || full.length);
  const h = 'HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n';
  if (mode === 'close') c.end(h + '\r\n' + b); else c.end(`${h}Transfer-Encoding: chunked\r\n\r\n${b.length.toString(16)}\r\n${b}\r\n` + (mode === 'chunked' ? '0\r\n\r\n' : '')); }); }).listen(4998, '127.0.0.1');
for (const u of ['close/0', 'close/500', 'close/900', 'close/1400', 'close/2500', 'close/3745', 'chunked/1400', 'half/1400']) await new Promise((r) => { let o = ''; const p = spawn('powershell', ['-c', `irm http://127.0.0.1:4998/${u} | iex`], { env: { ...process.env, OPSPILOT_TEST_FROM: 'http://127.0.0.1:1' } }); p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; }); p.on('close', () => { console.log(`PROBE ${u}: ${o.replace(/\s+/g, ' ').slice(0, 260)}`); r(); }); });
process.exit(0);
