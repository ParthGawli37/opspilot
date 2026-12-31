import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { agentView, Suggested } from '../server/agent.ts';
import type { Reply } from '../server/assistant.ts';
import type { Todo } from '../server/todo.ts';
import type { TaskView } from '../server/types.ts';
import { call, day, DraftBox, Empty, Load, plural, useAct, useData, useUi } from './lib.tsx';
import { canSpeak, hush, speak, useVoice } from './voice.ts';

type View = ReturnType<typeof agentView>;
interface Entry { you: boolean; text: string; actions?: (Suggested & { state?: 'done' | 'busy' })[]; draft?: { id: number; body: string }; taskIds?: number[]; messageIds?: number[]; sources?: { title: string; url: string }[]; bad?: boolean }
/** Kept while the page is open, so moving around OpsPilot does not lose the conversation. */
let kept: Entry[] = []; let opening: { text?: string; taskId?: number; voice?: boolean } | null = null;
export const startAgent = (o: { text?: string; taskId?: number; voice?: boolean }) => { opening = o; dispatchEvent(new Event('agent')); };

const Mic = () => <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2.500a2.500 2.500 0 0 0-2.500 2.500v4.500a2.500 2.500 0 0 0 5 0V5A2.500 2.500 0 0 0 10 2.500M4.500 9.500a5.500 5.500 0 0 0 11 0M10 15v2.500" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>;
export const TalkButton = () => { const { go } = useUi(); return <button className="talk" onClick={() => { go('ask'); startAgent({ voice: true }); }}><Mic />Talk to the agent</button>; };

const Time = ({ n }: { n?: number | null }) => (n ? <span className="small sub">about {n < 60 ? plural(n, 'minute') : plural(Math.round(n / 30) / 2, 'hour')}</span> : null);
/** The first few things to do, each explained, with one small step to start on. */
export function Focus({ todos, count = 3 }: { todos: Todo[]; count?: number }) {
  const { openTask, openMessage, go, meta } = useUi(); const { act, busy } = useAct(); const q = useData<View>('/agent');
  const left = todos.filter((t) => !t.done); const top = left.slice(0, count);
  const help = (t: Todo) => { go('ask'); startAgent({ taskId: t.taskId ?? undefined, text: `Help me with this: ${t.title}` }); };
  return <div className="tight">
    <div className="focus">{top.map((t, i) => <article className="sheet pad tight" key={t.key}><div className="head"><h3>{i === 0 ? 'Start here' : i === 1 ? 'Then' : 'After that'}</h3><Time n={t.minutes} /></div>
      <button className="link plain big" onClick={() => (t.taskId ? openTask(t.taskId) : t.messageId && openMessage(t.messageId))}>{t.title}</button>
      {t.meaning && <p className="sub">{t.meaning}</p>}{t.step && <p className="small"><b>First step:</b> {t.step}</p>}
      <div className="row end">{t.kind !== 'assign' && <button className="btn" disabled={busy} onClick={() => act(() => call('/todos', 'POST', { key: t.key, done: true }), t.kind === 'chase' ? 'Noted. The next follow-up date is set.' : 'Done')}>{t.kind === 'chase' ? 'I followed up' : t.kind === 'reply' ? 'I replied' : 'Done'}</button>}
        {t.taskId && <button className="btn" disabled={busy} onClick={() => act(() => call(`/tasks/${t.taskId}/aside`, 'POST', { days: 1 }), 'Set aside until tomorrow')}>Tomorrow</button>}{meta.ai && <button className="link" onClick={() => help(t)}>Help me with this</button>}</div></article>)}
      {!top.length && <div className="sheet"><Empty>Nothing needs you right now. Take the time off.</Empty></div>}</div>
    <Load q={q}>{(a) => <Status a={a} more={left.length - top.length} />}</Load></div>;
}
function Status({ a, more }: { a: View; more: number }) {
  const { go } = useUi(); const { act } = useAct(); const parts: ReactNode[] = [];
  if (more > 0) parts.push(`${more} more on your list.`);
  if (a.aside.length) parts.push(<button className="link" key="a" onClick={() => go('ask')}>{plural(a.aside.length, 'thing')} set aside for you.</button>);
  if (a.suggestions.dismiss) parts.push(<button className="link" key="s" onClick={() => go('review')}>{plural(a.suggestions.dismiss, 'suggestion')} you can clear in one click.</button>);
  return <p className="small sub">{a.error ? <><span className="late-text">The agent stopped: {a.error}</span> <button className="link" onClick={() => act(() => call('/agent/sort', 'POST', {}), 'Trying again')}>Try again</button> </> : a.on && a.working ? `The agent is going through ${plural(a.left, 'item')}. ` : ''}
    {parts.map((p, i) => <span key={i}>{p} </span>)}{!a.on && <>{a.aside.length || a.suggestions.dismiss ? 'Sorted by simple rules. ' : ''}<button className="link" onClick={() => go('connections')}>Add an AI key</button> to have the agent explain and sort everything.</>}</p>;
}

const EXAMPLES = ['What should I do first?', 'Plan my day', 'What can safely wait until tomorrow?', 'Make my list simpler', "Who hasn't replied to me?", 'What happened in WhatsApp today?'];
const YES = /^\W*(yes|yeah|yep|ok(ay)?|sure|do it|do that|do all|go ahead|yes,? (please|do it|go ahead)|haan|ha|theek hai|kar do|haan,? kar do|हाँ|हां|कर दो)\W*$/i;
export function AgentPage() {
  const { meta, openTask, openMessage, refresh, toast, go } = useUi(); const { act, busy } = useAct(); const view = useData<View>('/agent'); const tasks = useData<TaskView[]>('/tasks');
  const [log, setLog] = useState<Entry[]>(kept); const [text, setText] = useState(''); const [wait, setWait] = useState(false); const [about, setAbout] = useState<number | null>(null); const [hands, setHands] = useState(false); const [talking, setTalking] = useState(false);
  const end = useRef<HTMLDivElement>(null); const now = useRef({ log, wait, about, hands, meta }); now.current = { log, wait, about, hands, meta };
  const write = (f: (l: Entry[]) => Entry[]) => setLog((l) => { kept = f(l); return kept; });
  const say = (s: string) => { const again = () => { setTalking(false); if (now.current.hands) void voice.listen(); }; if (now.current.meta.speak && canSpeak) { setTalking(true); speak(s, again); } else again(); };
  const run = async (at: number, i: number): Promise<boolean> => {
    const mark = (state: 'done' | 'busy' | undefined, draft?: Entry['draft']) => write((l) => l.map((e, n) => (n === at ? { ...e, ...(draft ? { draft } : {}), actions: e.actions?.map((x, k) => (k === i ? { ...x, state } : x)) } : e)));
    const a = now.current.log[at].actions![i]; mark('busy');
    try { const r = await call<{ draft?: Entry['draft'] }>('/agent/do', 'POST', a.action); mark('done', r.draft); refresh(); return true; } catch (e) { mark(undefined); toast((e as Error).message); return false; }
  };
  const runAll = async (at: number) => { let n = 0; for (const [i, a] of now.current.log[at].actions!.entries()) if (!a.state && await run(at, i)) n++; return n; };
  const send = async (q: string, taskId = now.current.about) => {
    q = q.trim(); if (q.length < 2 || now.current.wait) return; hush(); setTalking(false); setText('');
    const before = now.current.log; write((l) => [...l, { you: true, text: q }]);
    const last = before.length - 1; const open = before[last]?.actions?.filter((a) => !a.state).length ?? 0;
    if (open && YES.test(q)) { const n = await runAll(last); const s = n === open ? `Done. ${n === 1 ? 'That is' : `Those ${n} are`} taken care of.` : `${n} of ${open} worked.`; write((l) => [...l, { you: false, text: s }]); say(s); return; }
    setWait(true);
    try {
      let r: Entry;
      if (meta.ai && !/^\s*(research|look up)\b/i.test(q)) {
        const x = await call<{ text: string; actions: Suggested[]; taskIds: number[] }>('/agent', 'POST', { messages: [...before.filter((e) => !e.bad && e.text).slice(-12).map((e) => ({ role: e.you ? 'user' : 'agent', text: e.text.slice(0, 6000) })), { role: 'user', text: q }], taskId });
        r = { you: false, ...x };
      } else { const x = await call<Reply>('/ask', 'POST', { question: q }); r = { you: false, text: x.text, draft: x.draft, taskIds: x.taskIds, messageIds: x.messageIds, sources: x.sources }; }
      write((l) => [...l, r]); refresh(); say(r.text + (r.actions?.length ? ` ${r.actions.length === 1 ? 'Shall I do that?' : 'Shall I do these?'}` : ''));
    } catch (e) { write((l) => [...l, { you: false, text: (e as Error).message, bad: true }]); setHands(false); } finally { setWait(false); }
  };
  const voice = useVoice(meta.voiceLang, (s) => void send(s), (s) => { toast(s); setHands(false); });
  useEffect(() => { const start = () => { const o = opening; opening = null; if (!o) return; if (o.taskId) setAbout(o.taskId); if (o.voice) void voice.listen(); else if (o.text) void send(o.text, o.taskId ?? null); }; start(); addEventListener('agent', start); return () => { removeEventListener('agent', start); hush(); }; }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [log.length, wait]);
  const set = (s: object) => act(() => call('/settings', 'PATCH', s)); const v = voice.state; const title = (id: number) => tasks.data?.find((t) => t.id === id)?.title ?? `Task ${id}`;
  const micLabel = v === 'listening' ? 'Listening. Click when you are done' : v === 'getting' ? `Getting the voice model, ${voice.percent}%` : v === 'starting' ? 'Starting the microphone' : v === 'writing' ? 'Writing down what you said' : 'Speak';
  return <div className="stack"><div className="tight"><h1>Agent</h1><p className="sub">{meta.ai ? `Type or speak. It uses ${meta.aiName}, looks things up in your own work, and asks before changing anything.` : 'Type or speak. Without an AI key it answers simple questions about your work.'}</p></div>
    <div className="desk"><section className="talkbox">
      <div className="chat wide-chat" aria-live="polite">{!log.length && <div className="row">{EXAMPLES.map((e) => <button className="btn" key={e} onClick={() => send(e)}>{e}</button>)}</div>}
        {log.map((x, i) => (x.you ? <p className="asked" key={i}>{x.text}</p> : x.bad ? <p className="notice bad" key={i}>{x.text}</p> : <div className="sheet pad tight" key={i}><p className="said">{x.text}</p>{x.draft && <DraftBox key={x.draft.id} d={x.draft} />}
          {!!x.actions?.length && <div className="tight">{x.actions.map((a, k) => <div className="doit" key={k}><span>{a.label}</span><button className="btn" disabled={!!a.state} onClick={() => run(i, k)}>{a.state === 'done' ? 'Done' : 'Do it'}</button></div>)}
            {x.actions.filter((a) => !a.state).length > 1 && <div><button className="btn main-btn" onClick={() => runAll(i)}>Do all of these</button></div>}</div>}
          {x.sources?.map((s) => <a className="small" key={s.url} href={/^https?:/.test(s.url) ? s.url : undefined} target="_blank" rel="noreferrer">{s.title}</a>)}
          {(!!x.taskIds?.length || !!x.messageIds?.length) && <div className="row small"><span className="sub">About</span>{x.taskIds?.slice(0, 6).map((t) => <button className="link" key={t} onClick={() => openTask(t)}>{title(t).slice(0, 48)}</button>)}{x.messageIds?.slice(0, 6).map((m, n) => <button className="link" key={m} onClick={() => openMessage(m)}>Message {n + 1}</button>)}</div>}</div>))}
        {wait && <p className="sub">Thinking</p>}<div ref={end} /></div>
      <div className="askdock">{about && <p className="small"><span className="sub">Talking about</span> {title(about)} <button className="link" onClick={() => setAbout(null)}>Something else</button></p>}
        <form className="askbar" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          <button type="button" className={`mic ${v}`} style={{ '--level': voice.level } as React.CSSProperties} aria-label={micLabel} title={micLabel} disabled={v === 'writing'} onClick={() => (v === 'off' ? void voice.listen() : v === 'listening' ? voice.finish() : voice.cancel())}><Mic /></button>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={v === 'off' ? 'Tell the agent what you need' : micLabel} aria-label="Message to the agent" />{talking && <button type="button" className="btn" onClick={() => { hush(); setTalking(false); }}>Stop talking</button>}<button className="btn main-btn" disabled={wait || !text.trim()}>Send</button></form>
        <div className="row small"><label className="row check"><input type="checkbox" checked={meta.speak} onChange={(e) => { if (!e.target.checked) hush(); void set({ speak: e.target.checked }); }} />Answer aloud</label>
          <label className="row check"><input type="checkbox" checked={hands} onChange={(e) => { setHands(e.target.checked); if (e.target.checked && v === 'off') void voice.listen(); if (!e.target.checked) voice.cancel(); }} />Keep listening after each answer</label>
          <label className="row check">I speak<select value={meta.voiceLang} onChange={(e) => set({ voiceLang: e.target.value })}><option value="english">English</option><option value="hindi">Hindi</option><option value="marathi">Marathi</option></select></label>
          {log.length > 0 && <button className="link" onClick={() => { write(() => []); setAbout(null); hush(); }}>Clear</button>}</div></div></section>
      <aside className="tight"><Load q={view}>{(a) => <>
        <div className="sheet pad tight"><h2>What it is doing</h2><p className="sub">{!a.on ? meta.ai ? 'Background sorting is off.' : 'Add an AI key and the agent goes through everything by itself: what matters today, what each thing means, and which small steps finish it.' : a.error ? <span className="late-text">{a.error}</span> : a.working ? `Going through ${plural(a.left, 'item')}. You can keep working.` : 'Everything has been looked at. New messages are sorted as they arrive.'}</p>
          <div className="row">{meta.ai ? <><label className="row check"><input type="checkbox" checked={a.on} onChange={(e) => set({ agentOn: e.target.checked })} />Work in the background</label>{a.error && <button className="link" onClick={() => act(() => call('/agent/sort', 'POST', {}), 'Trying again')}>Try again</button>}</> : <button className="btn" onClick={() => go('connections')}>Add an AI key</button>}</div>
          <p className="small sub">It reads, sorts, explains and prepares messages. Finishing, cancelling or changing a task takes your click, or your "yes".</p></div>
        <div className="sheet"><div className="pad head"><h2>Set aside for you</h2><span className="sub">{a.aside.length}</span></div><div className="list">{a.aside.slice(0, 60).map((x) => <div className="pad tight slim" key={x.id}><button className="link plain" onClick={() => openTask(x.id)}>{x.title}</button><p className="small sub">{x.why}{x.until ? ` Back on ${day(x.until)}.` : ''}</p><div><button className="link small" disabled={busy} onClick={() => act(() => call(`/tasks/${x.id}/aside`, 'POST', { days: 0 }), 'Back on your list')}>Bring back</button></div></div>)}{!a.aside.length && <Empty>Nothing is set aside.</Empty>}</div></div></>}</Load></aside></div></div>;
}
