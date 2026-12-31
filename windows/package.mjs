// Gathers everything the installed app needs into out/app, including Node.js itself. Run on Windows or Linux: node windows/package.mjs
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const NODE = 'v24.24.0';
const base = `https://nodejs.org/dist/${NODE}`; const app = 'out/app';
const get = async (path) => { const r = await fetch(`${base}/${path}`); if (!r.ok) throw new Error(`${path}: ${r.status}`); return Buffer.from(await r.arrayBuffer()); };

rmSync('out', { recursive: true, force: true }); mkdirSync(app, { recursive: true });
execSync('npm run build', { stdio: 'inherit' });
for (const p of ['server', 'web/dist', 'dist', 'windows/tray.ps1', 'windows/opspilot.ico', 'package.json', 'package-lock.json', 'README.md']) cpSync(p, `${app}/${p}`, { recursive: true });
execSync('npm ci --omit=dev --ignore-scripts --no-audit --no-fund', { cwd: app, stdio: 'inherit' });
const [exe, sums, license] = await Promise.all([get('win-x64/node.exe'), get('SHASUMS256.txt'), fetch(`https://raw.githubusercontent.com/nodejs/node/${NODE}/LICENSE`).then((r) => { if (!r.ok) throw new Error('Node.js license'); return r.text(); })]);
const want = sums.toString().split('\n').find((l) => l.endsWith('  win-x64/node.exe'))?.split(' ')[0];
if (!want || createHash('sha256').update(exe).digest('hex') !== want) throw new Error('The Node.js download does not match its published checksum.');
writeFileSync(`${app}/node.exe`, exe); writeFileSync(`${app}/NODE-LICENSE.txt`, license);
console.log(`Ready in ${app}, with Node.js ${NODE}`);
