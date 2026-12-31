// Runs install.ps1 against a bad connection: nothing published at first, then a server that keeps dropping the download.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

const exe = readFileSync('out/OpsPilot-Setup.exe'), sum = readFileSync('out/OpsPilot-Setup.exe.sha256');
const script = readFileSync('windows/install.ps1'), loader = readFileSync('install.ps1'); let cuts = 0;
let published = false, sumFile = false, drops = 0, resumed = 0;
const server = createServer((q, s) => {
  if (q.url.endsWith('.ps1')) {
    const body = q.url === '/install.ps1' ? loader : script; const cut = q.url === '/cut.ps1' || (body === script && cuts > 0 && cuts--);
    s.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-length': body.length });
    if (cut) s.write(body.subarray(0, 1400), () => setTimeout(() => s.destroy(), 200)); else s.end(body); return;
  }
  if (!published) { s.writeHead(404).end(); return; }
  if (q.url === '/about') { s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ assets: [{ name: 'OpsPilot-Setup.exe', digest: `sha256:${String(sum).split(' ')[0].toLowerCase()}` }] })); return; }
  if (q.url.endsWith('.sha256')) {
    if (!sumFile) { s.writeHead(404).end(); return; } s.writeHead(200, { 'content-type': 'application/octet-stream' }).end(sum); return; }
  const from = Number(/bytes=(\d+)-/.exec(q.headers.range ?? '')?.[1] ?? 0); if (from) resumed++;
  s.writeHead(from ? 206 : 200, { 'content-length': exe.length - from, ...(from ? { 'content-range': `bytes ${from}-${exe.length - 1}/${exe.length}` } : {}) });
  if (drops < 3) { drops++; s.write(exe.subarray(from, from + 6_000_000), () => setTimeout(() => s.destroy(), 300)); } else s.end(exe.subarray(from));
}).listen(4999, '127.0.0.1');
const run = (url = 'install.ps1') => new Promise((done) => {
  let out = ''; const p = spawn('powershell', ['-c', `irm http://127.0.0.1:4999/${url} | iex`], { env: { ...process.env, OPSPILOT_TEST_FROM: 'http://127.0.0.1:4999' }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('close', () => done(out));
});
const need = (ok, what, out) => { if (!ok) { console.log(out); console.error(`Failed: ${what}`); process.exit(1); } console.log(`OK  ${what}`); };
let out = await run('cut.ps1'); need(/Missing closing/.test(out), 'a script cut in half fails without running anything', out);
cuts = 4; out = await run(); need(cuts === 0, 'the small script tries again when the real one arrives cut in half', out); need(/not been published/.test(out), 'says so when nothing is published', out);
published = true; out = await run();
need(/is installed/.test(out) && drops === 3 && resumed === 3, 'the one-line command carries on after three dropped connections', `${out} drops ${drops} resumed ${resumed}`);
sumFile = true; out = await run(); need(/is installed/.test(out), 'it also works with a checksum file', out);
server.close(); process.exit(0);
