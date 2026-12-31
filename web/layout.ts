import type { Layout } from '../server/db.ts';

export interface Target { zone: 'screen' | 'nav' | 'small'; index: number }
const AGENT = ['focus', 'plan'];
/** Drops things that no longer exist, and puts anything missing back in the navigation bar, so nothing can be lost. */
export function tidy(saved: Layout | null, start: Layout): Required<Layout> {
  if (!saved) return { small: [], ...start };
  const all = new Set([...start.screen.map((p) => p.id), ...start.nav]); const seen = new Set<string>();
  const once = (id: string) => all.has(id) && !seen.has(id) && !!seen.add(id);
  const screen = saved.screen.filter((p) => once(p.id)); const small = (saved.small ?? []).filter((p) => once(p.id)); const nav = saved.nav.filter(once);
  // A newly connected account, and the agent's panels after an update, show themselves on the dashboard. Anything else that is new waits in the bar.
  const fresh = start.screen.filter((p) => (p.id.startsWith('acct:') || AGENT.includes(p.id)) && !seen.has(p.id)); fresh.forEach((p) => seen.add(p.id));
  return { screen: [...fresh.filter((p) => AGENT.includes(p.id)), ...screen, ...fresh.filter((p) => !AGENT.includes(p.id))], small, nav: [...nav, ...[...all].filter((id) => !seen.has(id))] };
}
/** The panel sharing a row with this one that should take its space, unless the panel that follows already fits there. */
function neighbour(screen: Layout['screen'], at: number, cols: number) {
  const wide = (p: { w: number }) => (p.w >= 12 ? cols : p.w);
  const rows: number[] = []; let used = 0, row = 0;
  for (const p of screen) { if (used + wide(p) > cols) { row++; used = 0; } used += wide(p); rows.push(row); }
  const mates = screen.filter((_, i) => rows[i] === rows[at] && i !== at); const next = screen[rows.lastIndexOf(rows[at]) + 1];
  const left = cols - mates.reduce((n, p) => n + wide(p), 0);
  return mates.length && next && wide(next) > left ? { id: mates.at(-1)!.id, w: Math.min(12, mates.at(-1)!.w + screen[at].w) } : undefined;
}
/** Moves one item. The index counts positions as they look before the move. A collapsed panel keeps its size and remembers its place. */
export function move(l: Layout, id: string, to: Target, w: number, h: number | null = null, cols = 12): Required<Layout> {
  const tiny = l.small ?? []; const from = { screen: l.screen.findIndex((p) => p.id === id), nav: l.nav.indexOf(id), small: tiny.findIndex((p) => p.id === id) };
  const old = l.screen[from.screen] ?? tiny[from.small]; const item = old ? { id, w: old.w, h: old.h } : { id, w, h };
  const lent = to.zone === 'small' && from.screen >= 0 ? neighbour(l.screen, from.screen, cols) : tiny[from.small]?.lent;
  const back = to.zone === 'screen' && from.small >= 0 && lent;
  const screen = l.screen.filter((p) => p.id !== id).map((p) => (to.zone === 'small' && from.screen >= 0 && p.id === lent?.id ? { ...p, w: lent.w } : back && p.id === back.id && p.w === back.w ? { ...p, w: Math.max(3, p.w - item.w) } : p)), nav = l.nav.filter((n) => n !== id), small = tiny.filter((p) => p.id !== id);
  const at = from[to.zone] >= 0 && from[to.zone] < to.index ? to.index - 1 : to.index;
  if (to.zone === 'screen') screen.splice(at, 0, item);
  else if (to.zone === 'nav') nav.splice(at, 0, id);
  else small.splice(at, 0, { ...item, at: from.screen >= 0 ? from.screen : tiny[from.small]?.at ?? 0, ...(lent ? { lent } : {}) });
  return { screen, small, nav };
}
