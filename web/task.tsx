import { useEffect, useRef, useState } from 'react';
import type { Note } from '../server/notes.ts';
import { startAgent } from './agent.tsx';
import { PRIORITIES, STORED_STATUSES, type TaskView } from '../server/types.ts';
import { call, DraftBox, due, Empty, Load, Status, Sure, useAct, useData, useUi, when } from './lib.tsx';

interface Detail extends TaskView { note: Note | null;
  sources: { quote: string; confidence: number | null; message_id: number; sender: string; sent_at: string; conversation: string; connector: string; url: string | null }[];
  blocks: { id: number; title: string }[]; drafts: { id: number; recipient: string | null; tone: string; body: string; created_at: string; copied_at: string | null }[];
  research: { question: string; answer: string; sources: { title: string; url: string }[]; created_at: string }[];
  escalations: { note: string; created_at: string }[]; history: { at: string; actor: string; action: string; detail: string }[];
}
export function TaskDrawer({ id, close }: { id: number; close(): void }) {
  const q = useData<Detail>(`/tasks/${id}`); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const from = document.activeElement as HTMLElement | null; ref.current?.focus(); const k = (e: KeyboardEvent) => e.key === 'Escape' && close(); addEventListener('keydown', k); return () => { removeEventListener('keydown', k); from?.focus?.(); }; }, []);
  return <><div className="veil" onClick={close} />
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Task" tabIndex={-1} ref={ref}>
      <div className="head" style={{ marginBottom: 14 }}><span className="sub small">Task {id}</span><button className="btn" onClick={close}>Close</button></div>
      <Load q={q}>{(t) => <Body key={t.id} t={t} />}</Load>
    </div></>;
}
function Body({ t }: { t: Detail }) {
  const { meta, openTask, openMessage, go } = useUi(); const { act, busy } = useAct(); const all = useData<TaskView[]>('/tasks');
  const [note, setNote] = useState(''); const [ask, setAsk] = useState('');
  const save = (patch: object) => act(() => call(`/tasks/${t.id}`, 'PATCH', patch), 'Saved');
  const text = (k: 'title' | 'owner' | 'blocked_person' | 'description', label: string) => <label className="field">{label}
    <input key={String(t[k])} defaultValue={t[k] ?? ''} list={k === 'owner' || k === 'blocked_person' ? 'people' : undefined} onBlur={(e) => { const v = e.target.value.trim(); if (v !== (t[k] ?? '') && (v || k !== 'title')) save({ [k]: v || (k === 'description' ? '' : null) }); }} /></label>;
  const pick = (k: 'project_id' | 'vendor_id', label: string, opts: { id: number; name: string }[]) => <label className="field">{label}
    <select value={t[k] ?? ''} onChange={(e) => save({ [k]: e.target.value ? Number(e.target.value) : null })}><option value="">None</option>{opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></label>;
  const date = (k: 'deadline' | 'next_follow_up', label: string) => <label className="field">{label}
    <input type="date" key={String(t[k])} defaultValue={t[k] ?? ''} onBlur={(e) => { if (e.target.value !== (t[k] ?? '')) save({ [k]: e.target.value || null }); }} /></label>;
  return <div className="stack">
    <datalist id="people">{meta.people.map((p) => <option key={p} value={p} />)}</datalist>
    <div className="tight"><h2>{t.title}</h2><div className="row"><Status s={t.displayStatus} />{due(t) && <span className={t.daysToDeadline! < 0 ? 'late-text' : 'sub'}>{due(t)}</span>}<Sure n={t.created_by === 'OpsPilot' ? t.confidence : null} /></div></div>
    <section className="sheet pad tight">{t.note?.meaning ? <p>{t.note.meaning}</p> : <p className="sub">{meta.ai ? 'Ask the agent what this means and how to finish it.' : 'Add an AI key in Connections, and the agent can explain this and split it into steps.'}</p>}
      {t.note?.steps.map((s, i) => <label className="row check" key={i} style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}><input type="checkbox" checked={s.done} onChange={(e) => act(() => call(`/tasks/${t.id}/steps`, 'POST', { index: i, done: e.target.checked }))} /><span className={s.done ? 'struck' : ''}>{s.text}</span></label>)}
      <div className="row">{meta.ai && <><button className="btn main-btn" onClick={() => { go('ask'); startAgent({ taskId: t.id, text: 'Help me finish this, one small step at a time.' }); }}>Help me with this</button><button className="btn" disabled={busy} onClick={() => act(() => call(`/tasks/${t.id}/explain`, 'POST', {}), 'Explained')}>{busy ? 'Working' : t.note?.meaning ? 'Explain in more detail' : 'Explain it simply'}</button></>}<button className="btn" disabled={busy} onClick={() => act(() => call(`/tasks/${t.id}/aside`, 'POST', { days: 1 }), 'Set aside until tomorrow')}>Not today</button></div></section>
    <section className="sheet pad form2">
      <label className="field">Status<select value={t.status} onChange={(e) => save({ status: e.target.value })}>{STORED_STATUSES.map((s) => <option key={s}>{s}</option>)}</select></label>
      <label className="field">Priority<select value={t.priority} onChange={(e) => save({ priority: e.target.value })}>{PRIORITIES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select></label>
      {text('owner', 'Owner')}{text('blocked_person', 'Who is blocked')}{date('deadline', 'Deadline')}{date('next_follow_up', 'Next follow-up')}
      {pick('project_id', 'Project', meta.projects)}{pick('vendor_id', 'Vendor', meta.vendors)}
      <div style={{ gridColumn: '1/-1' }} className="tight">{text('title', 'Title')}{text('description', 'Notes')}</div>
    </section>

    <section className="tight"><h2>Where this came from</h2>
      <div className="sheet list">{t.sources.map((s) => <div className="pad tight" key={s.message_id + s.quote}>
        <p className="quote">{s.quote}</p>
        <div className="row small"><span className="sub">{s.sender} in {s.conversation}, {when(s.sent_at)}</span><Sure n={s.confidence} /><button className="link" onClick={() => openMessage(s.message_id)}>Show in conversation</button></div></div>)}
        {!t.sources.length && <Empty>You added this task yourself.</Empty>}</div>
      {t.external_url && <a href={t.external_url} target="_blank" rel="noreferrer">Open the original</a>}</section>

    <section className="tight"><h2>Waits on</h2><div className="sheet pad tight">
      {t.dependsOn.map((d) => <div className="row" key={d.id}><button className="link" onClick={() => openTask(d.id)}>{d.title}</button>{d.done && <span className="tag good">Done</span>}<button className="link small" onClick={() => act(() => call(`/tasks/${t.id}/dependencies/${d.id}`, 'DELETE'), 'Removed')}>Remove</button></div>)}
      <select aria-label="Add a task this waits on" value="" onChange={(e) => act(() => call(`/tasks/${t.id}/dependencies`, 'POST', { dependsOn: Number(e.target.value) }), 'Added')}><option value="">Add a task this waits on</option>{(all.data ?? []).filter((x) => x.id !== t.id && !['Completed', 'Cancelled'].includes(x.status) && !t.dependsOn.some((d) => d.id === x.id)).map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}</select>
      {t.blocks.length > 0 && <p className="sub">Holding up: {t.blocks.map((b) => <button className="link" style={{ marginRight: 10 }} key={b.id} onClick={() => openTask(b.id)}>{b.title}</button>)}</p>}
    </div></section>

    <section className="tight"><h2>Follow up</h2><div className="sheet pad tight">
      <div className="row"><button className="btn" disabled={busy} onClick={() => act(() => call(`/tasks/${t.id}/draft`, 'POST', { tone: 'friendly' }), 'Draft ready')}>Draft a follow-up</button>
        <button className="btn" disabled={busy} onClick={() => act(() => call(`/tasks/${t.id}/draft`, 'POST', { tone: 'firm' }), 'Draft ready')}>Draft a firmer one</button></div>
      {t.drafts[0] && <><p className="small sub">To {t.drafts[0].recipient ?? 'nobody named yet'}, written {when(t.drafts[0].created_at)}</p><DraftBox key={t.drafts[0].id} d={t.drafts[0]} /></>}
      <form className="row" onSubmit={(e) => { e.preventDefault(); void act(() => call(`/tasks/${t.id}/escalate`, 'POST', { note }), 'Escalation recorded').then(() => setNote('')); }}>
        <input style={{ flex: 1 }} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Who you escalated to, and how" aria-label="Escalation note" /><button className="btn" disabled={note.trim().length < 3}>Record escalation</button></form>
      {t.escalations.map((x) => <p className="small" key={x.created_at}>{when(x.created_at)}: {x.note}</p>)}
    </div></section>

    {(meta.aiSearch || t.research.length > 0) && <section className="tight"><h2>Research</h2><div className="sheet pad tight">
      {meta.aiSearch && <form className="tight" onSubmit={(e) => { e.preventDefault(); void act(() => call<{ text: string; by: string }>(`/tasks/${t.id}/research`, 'POST', { question: ask }), (r) => (r.by === 'ai' ? 'Research finished' : r.text)); }}>
        <textarea rows={2} value={ask} onChange={(e) => setAsk(e.target.value)} aria-label="What to research" placeholder="Describe the technical problem. Leave out passwords and keys." />
        <div className="row"><button className="btn" disabled={busy || ask.trim().length < 5}>{busy ? 'Working' : 'Search the web'}</button></div></form>}
      {t.research.map((r) => <div className="tight" key={r.created_at}><h3>{r.question}</h3><p className="said">{r.answer}</p><p className="small">{r.sources.map((s) => <a key={s.url} href={/^https?:/.test(s.url) ? s.url : undefined} target="_blank" rel="noreferrer" style={{ display: 'block' }}>{s.title}</a>)}</p></div>)}
    </div></section>}

    <section className="tight"><h2>History</h2><div className="sheet pad tight">{t.history.map((h, i) => <p className="small" key={i}><span className="sub">{when(h.at)}</span> {h.actor} {h.action}. {h.detail}</p>)}</div></section>
  </div>;
}
