import { type ReactNode, useState } from 'react';
import type { Settings } from '../server/db.ts';
import type { Provider, ProviderId } from '../server/providers.ts';
import { call, copy, useAct, useData, useUi } from './lib.tsx';

export interface AiInfo { id: ProviderId; model: string; hasKey: boolean; providers: (Provider & { id: ProviderId; hasKey: boolean })[] }
export interface McpInfo { url: string; node: string; script: string }
const Ext = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>;

export function AiCard({ s, ai }: { s: Settings; ai: AiInfo }) {
  const { act, busy } = useAct(); const { meta } = useUi(); const [key, setKey] = useState(''); const [again, setAgain] = useState(false);
  const p = ai.providers.find((x) => x.id === ai.id)!; const models = useData<string[]>(p.hasKey ? `/ai/models?for=${p.id}` : null);
  const set = (x: Partial<Settings>, said = 'Saved') => act(() => call('/settings', 'PATCH', x), said);
  const model = (m: string) => { m = m.trim(); if (m && m !== ai.model) void set(p.id === 'claude' ? { model: m } : { models: { ...s.models, [p.id]: m } }); };
  return <section className="sheet pad tight"><div className="head"><h2>AI for the agent</h2><span className={`tag ${meta.ai ? 'good' : ''}`}>{meta.ai ? `${p.label} is on` : 'Off'}</span></div>
    <p className="sub">Optional. OpsPilot's own reader is free and stays on this computer. With a key, the AI you choose reads your messages, sorts your list and powers the agent. If it fails, the built-in reader takes over.</p>
    <div className="choice" role="radiogroup" aria-label="Which AI to use">{ai.providers.map((x) => <label key={x.id} className={x.id === ai.id ? 'on' : ''}><input type="radio" name="provider" checked={x.id === ai.id} disabled={busy} onChange={() => { setKey(''); setAgain(false); void set({ provider: x.id }, `${x.label} chosen`); }} />{x.label}{x.hasKey && <span className="small sub">key saved</span>}</label>)}</div>
    <p className="small notice">The text of your messages and tasks is sent to {p.company} while this is on. {p.note}</p>
    {meta.readerError && <p className="late-text small">Last problem: {meta.readerError}</p>}
    {p.hasKey && !again ? <><label className="field">Model<input key={ai.model} list="models" defaultValue={ai.model} onBlur={(e) => model(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') model(e.currentTarget.value); }} /></label><datalist id="models">{models.data?.map((m) => <option key={m} value={m} />)}</datalist>
      <p className="small sub">{models.error ?? (p.search ? 'Research can search the web with this one.' : 'Research on the web needs Claude or ChatGPT. Everything else works.')}</p>
      <div className="row"><button className="btn main-btn" disabled={busy} onClick={() => act(() => call<{ name: string; seconds: number }>('/ai/test', 'POST', {}), (r) => `${r.name} answered in ${r.seconds} s`)}>{busy ? 'Working' : 'Test it'}</button><label className="row check"><input type="checkbox" checked={s.useAi} onChange={(e) => set({ useAi: e.target.checked })} />Use it</label><button className="link" onClick={() => setAgain(true)}>Change key</button><button className="link" onClick={() => act(() => call(`/secrets/${p.secret}`, 'DELETE'), 'Key removed')}>Remove key</button></div></>
      : <form className="tight" onSubmit={(e) => { e.preventDefault(); void act(async () => { await call(`/secrets/${p.secret}`, 'PUT', { value: key }); await call('/settings', 'PATCH', { useAi: true }); return call<{ name: string; seconds: number }>('/ai/test', 'POST', {}); }, (r) => `Connected. ${r.name} answered in ${r.seconds} s`).then(() => { setKey(''); setAgain(false); }); }}>
        <label className="field">{p.label} API key<input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={p.id === 'nvidia' ? 'nvapi-…' : ''} /></label><div className="row"><button className="btn main-btn" disabled={key.trim().length < 5 || busy}>{busy ? 'Checking' : 'Save and test'}</button><Ext href={p.keyUrl}>Get a key</Ext></div></form>}</section>;
}

function Line({ text }: { text: string }) { const { toast } = useUi(); return <div className="cmd"><code>{text}</code><button className="btn small" onClick={() => { void copy(text); toast('Copied'); }}>Copy</button></div>; }
export function McpCard({ on, mcp, demo }: { on: boolean; mcp: McpInfo; demo: boolean }) {
  const { act } = useAct(); const name = demo ? 'opspilot-sample' : 'opspilot';
  return <section className="sheet pad tight"><div className="head"><h2>Use OpsPilot in Claude, ChatGPT and Gemini</h2><span className={`tag ${on ? 'good' : ''}`}>{on ? 'On' : 'Off'}</span></div>
    <p className="sub">AI apps on this computer can look up your tasks, blockers, vendors and messages through a connector (MCP). They can only read. What they read goes to the company behind that app, and each look-up is in the activity log.</p>
    <label className="row check"><input type="checkbox" checked={on} onChange={(e) => act(() => call('/settings', 'PATCH', { mcpOn: e.target.checked }), e.target.checked ? 'Switched on' : 'Switched off')} />Let AI apps on this computer read OpsPilot</label>
    {on && <div className="tight"><details open><summary>Claude desktop app</summary><ol><li><a href="/api/mcp-bundle" download>Download OpsPilot.mcpb</a> and open it.</li><li>Claude shows what it does. Choose Install.</li></ol></details>
      <details><summary>ChatGPT desktop app and Codex</summary><ol><li>In the app, open Settings, then MCP servers, then Add server.</li><li>Name it {name}, choose Streamable HTTP, paste this address, save and restart.</li></ol><Line text={mcp.url} /><p className="small sub">Or in a terminal, with Codex installed:</p><Line text={`codex mcp add ${name} --url ${mcp.url}`} /></details>
      <details><summary>Gemini CLI</summary><Line text={`gemini mcp add --transport http -s user ${name} ${mcp.url}`} /></details>
      <details><summary>Claude Code</summary><Line text={`claude mcp add --transport http --scope user ${name} ${mcp.url}`} /></details>
      <details><summary>Another app</summary><p className="small sub">Give it this address, or this command if it asks for one.</p><Line text={mcp.url} /><Line text={`"${mcp.node}" "${mcp.script}"`} /></details>
      <p className="small sub">The websites and phone apps of ChatGPT, Claude and Gemini cannot reach your computer, so this works in the desktop and command-line apps only. OpsPilot has to be running.</p></div>}</section>;
}
