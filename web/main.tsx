import '@fontsource-variable/schibsted-grotesk';
import './style.css';
import { type CSSProperties, type PointerEvent as RPointer, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { Layout } from '../server/db.ts';
import { AgentPage, TalkButton } from './agent.tsx';
import { Connections } from './connections.tsx';
import { move, type Target, tidy } from './layout.ts';
import { call, type Meta, type Ui, UiContext } from './lib.tsx';
import { AccountPanel, Activity, Blockers, Messages, PANELS, PanelPage, Report, Review, Tasks, Today, Vendors, waiting } from './pages.tsx';
import { TaskDrawer } from './task.tsx';

/** Full pages. They start in the navigation bar, and any of them can sit on the dashboard instead. */
const PAGES: Record<string, { label: string; show(focus: number | null): ReactNode }> = {
  review: { label: 'Review', show: () => <Review /> }, tasks: { label: 'Tasks', show: () => <Tasks /> }, blockers: { label: 'Blockers', show: () => <Blockers /> },
  vendors: { label: 'Vendors', show: () => <Vendors /> }, messages: { label: 'Messages', show: (f) => <Messages focus={f} /> }, ask: { label: 'Agent', show: () => <AgentPage /> },
  report: { label: 'Daily report', show: () => <Report /> }, activity: { label: 'Activity log', show: () => <Activity /> },
};
const isAccount = (id: string) => /^(acct|chat):/.test(id);
/** One small drawing for each panel, used when it is collapsed. */
const ICONS: Record<string, string> = {
  focus: 'M10 2.500a7.500 7.500 0 1 0 0 15 7.500 7.500 0 0 0 0-15M10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6', ask: 'M3 4h14v10H9l-4 3v-3H3zM7 9h.01M10 9h.01M13 9h.01',
  plan: 'M10 2.500a7.500 7.500 0 1 0 0 15 7.500 7.500 0 0 0 0-15M10 6v4l3 1.500',
  todo: 'M3 5l1.5 1.5L7 4M3 12l1.5 1.5L7 11M10 5.5h7M10 12.5h7', reminders: 'M10 3a5 5 0 0 0-5 5v3l-1.500 3h13L15 11V8a5 5 0 0 0-5-5M8.500 17h3', needs: 'M5 17V3h10l-2.500 3.500L15 10H5', holding: 'M3 5h9M3 10h13M3 15h6',
  upcoming: 'M3 5h14v12H3zM3 9h14M7 3v3M13 3v3', approvals: 'M10 2.500l6 2.500v5c0 4-3 6.500-6 7.500-3-1-6-3.500-6-7.500V5zM7.500 10l2 2 3.500-4', questions: 'M7 7.500a3 3 0 1 1 4.500 2.600c-1 .6-1.500 1-1.500 2.400M10 16h.01', projects: 'M2 11h4l2-6 4 10 2-4h4',
  updates: 'M10 5v5l3 2M10 2.500a7.500 7.500 0 1 0 0 15 7.500 7.500 0 0 0 0-15', code: 'M7 6l-4 4 4 4M13 6l4 4-4 4', whatsapp: 'M3 17l1-4a7 7 0 1 1 3 3z', chat: 'M3 4h14v10H9l-4 3v-3H3z', gmail: 'M2.500 5h15v11h-15zM2.500 5.500L10 11l7.500-5.500', github: 'M6 7v7M14 9c0 3-8 1-8 5M6 3.500a1.700 1.700 0 1 0 0 3.500 1.700 1.700 0 0 0 0-3.500M14 5.500a1.700 1.700 0 1 0 0 3.500 1.700 1.700 0 0 0 0-3.500M6 14a1.700 1.700 0 1 0 0 3.500A1.700 1.700 0 0 0 6 14', clickup: 'M4 13c3.500 4 8.500 4 12 0M5 9l5-5 5 5',
  page: 'M5 2.500h7l3 3v12H5zM8 9h4M8 12.500h4',
};
const Icon = ({ id }: { id: string }) => <svg viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[isAccount(id) ? id.split(':')[1] : id] ?? ICONS.page} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const startWidth = (id: string) => (id in PAGES ? 12 : PANELS[id]?.w ?? 6);
const startHeight = (id: string) => (isAccount(id) || id === 'todo' || id === 'plan' || id === 'reminders' ? 440 : null);
/** The layout before the user changes anything: to-dos and reminders, then every account, then the overviews. */
const startLayout = (accounts: Meta['accounts']): Layout => {
  const p = (id: string) => ({ id, w: startWidth(id), h: startHeight(id) }); const own = Object.keys(PANELS).filter((id) => !PANELS[id].bar);
  return { screen: [...own.slice(0, 4), ...accounts.map((a) => a.id).filter((id) => id.startsWith('acct:')), ...own.slice(4)].map(p), nav: ['ask', 'needs', ...accounts.map((a) => a.id).filter((id) => id.startsWith('chat:')), ...Object.keys(PAGES).filter((id) => id !== 'ask')] };
};
const FIXED = ['today', 'connections'];
const here = () => { let p = ''; try { p = decodeURIComponent(location.hash.slice(1)); } catch { /* A mistyped link opens the dashboard. */ } return FIXED.includes(p) || p in PANELS || p in PAGES || isAccount(p) ? p : 'today'; };

/** A wide window has room for half as many columns again. A panel of 12 always fills the row. */
const columns = () => (innerWidth >= 1700 ? 18 : 12);
/** Finds where a dragged item would land. */
function targetAt(x: number, y: number): Target | null {
  const zone = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-zone]'); if (!zone) return null;
  const items = [...zone.querySelectorAll<HTMLElement>('[data-item]')]; const kind = zone.dataset.zone as Target['zone'];
  if (kind === 'nav') {
    const across = getComputedStyle(zone).flexDirection === 'row';
    const i = items.findIndex((e) => { const r = e.getBoundingClientRect(); return across ? x < r.left + r.width / 2 : y < r.top + r.height / 2; });
    return { zone: kind, index: i < 0 ? items.length : i };
  }
  for (const [i, e] of items.entries()) {
    const r = e.getBoundingClientRect(); if (y > r.bottom + 8 || (x > r.right + 8 && y > r.top)) continue;
    const full = r.width > zone.clientWidth * 0.7;
    return { zone: kind, index: (full ? y > r.top + r.height / 2 : x > r.left + r.width / 2) ? i + 1 : i };
  }
  return { zone: kind, index: items.length };
}

function App() {
  const [page, setPage] = useState(here); const [task, setTask] = useState<number | null>(null); const [focus, setFocus] = useState<number | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null); const [down, setDown] = useState(false); const [version, setVersion] = useState(0); const [toast, setToast] = useState('');
  const [mine, setMine] = useState<Layout | null>(null); const [drag, setDrag] = useState<{ id: string; x: number; y: number; to: Target | null } | null>(null); const moved = useRef(false);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const go = useCallback((p: string) => { setFocus(null); setTask(null); location.hash = encodeURIComponent(p); setPage(p); scrollTo(0, 0); }, []);
  useEffect(() => { const h = () => setPage(here()); addEventListener('hashchange', h); const t = setInterval(() => { if (!document.hidden) refresh(); else call<Meta>('/meta').then(setMeta, () => {}); }, 20_000); return () => { removeEventListener('hashchange', h); clearInterval(t); }; }, []);
  useEffect(() => { call<Meta>('/meta').then((m) => { setMeta(m); setDown(false); }, () => setDown(true)); }, [version]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 5000); return () => clearTimeout(t); }, [toast]);
  useEffect(() => {
    if (!meta || meta.tray || !('Notification' in window) || Notification.permission !== 'granted') return;
    let seen: number[] = []; try { seen = JSON.parse(localStorage.getItem('alerted') ?? '[]'); } catch { /* Start again. */ }
    const fresh = meta.due.filter((r) => !seen.includes(r.id));
    // Only what is due now is remembered, so a snoozed reminder alerts again when it comes back.
    localStorage.setItem('alerted', JSON.stringify(meta.due.map((r) => r.id)));
    if (fresh.length && document.hidden) new Notification(fresh.length === 1 ? 'OpsPilot reminder' : `${fresh.length} OpsPilot reminders`, { body: fresh.slice(0, 3).map((r) => r.title).join('\n') });
  }, [meta]);
  const ui = useMemo<Ui | null>(() => meta && { meta, version, refresh, toast: setToast, go, openTask: setTask, openMessage: (id) => { go('messages'); setFocus(id); } }, [meta, version]);
  if (!ui) return <p className="empty">{down ? 'OpsPilot is not running. Start it again, then reload this page.' : 'Loading'}</p>;

  const label = (id: string) => PANELS[id]?.label ?? PAGES[id]?.label ?? ui.meta.accounts.find((a) => a.id === id)?.label ?? id;
  const START = startLayout(ui.meta.accounts);
  const layout = tidy(mine ?? ui.meta.layout, START);
  const save = (l: Layout | null, said?: string) => {
    setMine(l ?? START); if (said) setToast(said);
    call('/settings', 'PATCH', { layout: l }).catch((e: Error) => setToast(`Your layout was not saved. ${e.message}`));
  };
  const put = (id: string, to: Target) => save(move(layout, id, to, startWidth(id), startHeight(id), columns()));
  const grab = (id: string, fromNav: boolean) => (e: RPointer) => {
    if (e.button !== 0 || (fromNav && e.pointerType === 'touch')) return; // On touch, swiping the bar scrolls it.
    const x0 = e.clientX, y0 = e.clientY; let on = false; let to: Target | null = null; let raf = 0; let px = x0, py = y0; moved.current = false;
    if (!fromNav) e.preventDefault();
    const glide = () => { const edge = 70; const by = py < edge ? py - edge : py > innerHeight - edge ? py - innerHeight + edge : 0; if (by) scrollBy(0, by / 5); raf = requestAnimationFrame(glide); };
    const mv = (m: PointerEvent) => {
      px = m.clientX; py = m.clientY;
      if (!on) { if (Math.hypot(px - x0, py - y0) < 6) return; on = true; moved.current = true; document.body.classList.add('dragging'); raf = requestAnimationFrame(glide); if (here() !== 'today') go('today'); }
      to = targetAt(px, py); setDrag({ id, x: px, y: py, to });
    };
    const end = (ok: boolean) => { cancelAnimationFrame(raf); document.body.classList.remove('dragging'); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', no); removeEventListener('keydown', esc); setDrag(null); if (ok && on && to) put(id, to); setTimeout(() => { moved.current = false; }); };
    const up = () => end(true), no = () => end(false), esc = (k: KeyboardEvent) => { if (k.key === 'Escape') end(false); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', no); addEventListener('keydown', esc);
  };
  const size = (id: string, s: { w?: number; h?: number | null }) => ({ ...layout, screen: layout.screen.map((x) => (x.id === id ? { ...x, ...s } : x)) });
  /** Drag the corner of a panel. Width snaps to twelfths of the screen, height is free. */
  const stretch = (id: string) => (e: RPointer) => {
    if (e.button !== 0) return; e.preventDefault();
    const el = (e.currentTarget as HTMLElement).closest<HTMLElement>('.panel')!; const grid = el.parentElement!.getBoundingClientRect(); const box = el.getBoundingClientRect(); const x0 = e.clientX, y0 = e.clientY, top0 = scrollY;
    const start = layout; let next = layout;
    const mv = (m: PointerEvent) => {
      const w = Math.min(12, Math.max(3, Math.round(((box.width + m.clientX - x0) / grid.width) * columns()))); const dy = m.clientY - y0 + scrollY - top0;
      next = size(id, { w: innerWidth <= 760 ? undefined : w, ...(Math.abs(dy) > 8 ? { h: Math.min(3000, Math.max(120, Math.round(box.height + dy))) } : {}) });
      if (innerWidth <= 760) next = { ...next, screen: next.screen.map((x, i) => ({ ...x, w: start.screen[i].w })) };
      setMine(next);
    };
    const end = (ok: boolean) => { document.body.classList.remove('sizing'); removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', no); removeEventListener('keydown', esc); if (ok && next !== start) save(next); else setMine(start); };
    const up = () => end(true), no = () => end(false), esc = (k: KeyboardEvent) => { if (k.key === 'Escape') end(false); };
    document.body.classList.add('sizing'); addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', no); addEventListener('keydown', esc);
  };
  const mark = (zone: Target['zone'], i: number, n: number) => (drag?.to?.zone !== zone ? '' : drag.to.index === i ? ' before' : drag.to.index === n && i === n - 1 ? ' after' : '');
  const custom = JSON.stringify(layout) !== JSON.stringify(tidy(null, START));

  const screen = <Today>{(d) => <>
    {(layout.small.length > 0 || drag) && <div className="dock" data-zone="small" aria-label="Collapsed panels">{layout.small.map((p, i) => { const n = waiting(p.id, d, ui.meta.reviewCount); return <button key={p.id} data-item={p.id} title={`Expand ${label(p.id)}`} className={`chip${drag?.id === p.id ? ' held' : ''}${mark('small', i, layout.small.length)}`} onPointerDown={grab(p.id, true)} onClick={() => { if (!moved.current) put(p.id, { zone: 'screen', index: p.at }); }}><Icon id={p.id} /><span className="name">{label(p.id)}</span>{n > 0 && <span className="count">{n}</span>}</button>; })}
      {drag && !layout.small.length && <span className="small sub">Drop here to collapse</span>}</div>}
    <div className="panels" data-zone="screen">{layout.screen.map((p, i) => <section key={p.id} data-item={p.id} style={{ '--w': p.w, height: p.h ?? undefined } as CSSProperties} className={`panel${p.w > 8 ? ' wide' : ''}${p.w === 12 ? ' whole' : ''}${p.h ? ' sized' : ''}${drag?.id === p.id ? ' held' : ''}${mark('screen', i, layout.screen.length)}`} aria-label={label(p.id)}>
      <header><span className="grip" onPointerDown={grab(p.id, false)} title="Drag to move"><svg viewBox="0 0 10 16" aria-hidden="true"><path d="M2 3h.01M8 3h.01M2 8h.01M8 8h.01M2 13h.01M8 13h.01" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg><h2>{label(p.id)}</h2></span>
        <button className="link small" onClick={() => go(p.id)}>Open</button><button className="fold" aria-label={`Collapse ${label(p.id)}`} title="Collapse" onClick={() => put(p.id, { zone: 'small', index: layout.small.length })}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 10l4-4 4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg></button><details className="menu"><summary aria-label={`Arrange ${label(p.id)}`}>Arrange</summary><div onClick={(e) => (e.currentTarget.parentElement as HTMLDetailsElement).open = false}>
          <button disabled={i === 0} onClick={() => put(p.id, { zone: 'screen', index: i - 1 })}>Move up</button><button disabled={i === layout.screen.length - 1} onClick={() => put(p.id, { zone: 'screen', index: i + 2 })}>Move down</button>
          <button disabled={p.w <= 3} onClick={() => save(size(p.id, { w: Math.max(3, p.w - 3) }))}>Narrower</button><button disabled={p.w >= 12} onClick={() => save(size(p.id, { w: Math.min(12, p.w + 3) }))}>Wider</button>
          <button onClick={() => save(size(p.id, { h: Math.max(120, (p.h ?? 480) - 120) }))}>Shorter</button><button onClick={() => save(size(p.id, { h: Math.min(3000, (p.h ?? 360) + 120) }))}>Taller</button><button disabled={!p.h} onClick={() => save(size(p.id, { h: null }))}>Fit height to content</button>
          <button onClick={() => put(p.id, { zone: 'nav', index: layout.nav.length })}>Move to navigation bar</button></div></details></header>
      <div className="body">{isAccount(p.id) ? <AccountPanel id={p.id} /> : PANELS[p.id] ? PANELS[p.id].show(d) : PAGES[p.id].show(null)}</div><span className="corner" title="Drag to resize" onPointerDown={stretch(p.id)} /></section>)}
      {!layout.screen.length && <div className="sheet wide"><p className="empty">Expand an icon above, or drag something here from the navigation bar.</p></div>}</div>
    <p className="small sub">Drag a panel by its title to move it, by its corner to resize it, or onto the navigation bar. The arrow collapses it to an icon at the top; click the icon to open it again. Drag anything from the bar back here.{custom && <> <button className="link" onClick={() => save(null, 'Layout reset')}>Reset layout</button></>}</p></>}</Today>;
  const tab = (id: string, text: string) => <button key={id} aria-current={page === id ? 'page' : undefined} title={text} onClick={() => { if (!moved.current) go(id); }}><span className="name">{text}</span>{id === 'review' && ui.meta.reviewCount > 0 && <span className="count">{ui.meta.reviewCount}</span>}</button>;

  return <UiContext.Provider value={ui}><div className="shell">
    <nav className="nav" aria-label="Main" data-zone="nav"><div className="brand"><svg viewBox="0 0 34 14" aria-hidden="true"><path d="M2 7h21" stroke="var(--brand)" strokeWidth="5" strokeLinecap="round" /><circle cx="29" cy="7" r="4" fill="var(--wait)" /></svg><span>OpsPilot</span></div>
      <TalkButton />
      {tab('today', 'Today')}{layout.nav.map((id, i) => <div key={id} data-item={id} className={`slot${drag?.id === id ? ' held' : ''}${mark('nav', i, layout.nav.length)}`} onPointerDown={grab(id, true)}>{tab(id, label(id))}</div>)}{tab('connections', 'Connections')}</nav>
    <main className="main">{down && <p className="notice bad" style={{ marginBottom: 14 }}>OpsPilot has stopped running, so this page may be out of date.</p>}
      {ui.meta.demo && page === 'today' && <p className="notice small" style={{ marginBottom: 18 }}>Sample workspace. The people, messages and dates are invented.</p>}
      {page === 'today' ? screen : page === 'connections' ? <Connections /> : <>{layout.nav.includes(page) && <button className="btn small pin" onClick={() => { put(page, { zone: 'screen', index: 0 }); go('today'); }}>Put on dashboard</button>}{isAccount(page) ? <div className="stack"><h1>{label(page)}</h1><AccountPanel id={page} /></div> : PANELS[page] ? <PanelPage id={page} /> : PAGES[page].show(focus)}</>}</main>
    {drag && <div className="ghost" style={{ transform: `translate(${drag.x + 12}px, ${drag.y + 12}px)` }}>{label(drag.id)}</div>}
    {task && <TaskDrawer key={task} id={task} close={() => setTask(null)} />}{toast && <div className="toast" role="status">{toast}</div>}</div></UiContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App />);
