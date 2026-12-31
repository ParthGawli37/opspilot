import type { Layout } from '../server/db.ts';

export interface Target { zone: 'screen' | 'nav' | 'small'; index: number }
/** Drops things that no longer exist, and puts anything missing back in the navigation bar, so nothing can be lost. */
export function tidy(saved: Layout | null, start: Layout): Required<Layout> {
  if (!saved) return { small: [], ...start };
  const all = new Set([...start.screen.map((p) => p.id), ...start.nav]); const seen = new Set<string>();
  const once = (id: string) => all.has(id) && !seen.has(id) && !!seen.add(id);
  const screen = saved.screen.filter((p) => once(p.id)); const small = (saved.small ?? []).filter((p) => once(p.id)); const nav = saved.nav.filter(once);
  // A newly connected account shows itself on the dashboard. Anything else that is new waits in the bar.
  const fresh = start.screen.filter((p) => p.id.startsWith('acct:') && !seen.has(p.id)); fresh.forEach((p) => seen.add(p.id));
  return { screen: [...screen, ...fresh], small, nav: [...nav, ...[...all].filter((id) => !seen.has(id))] };
}
/** The panel sharing a row with this one that should take its space, unless the panel that follows already fits there. */
function neighbour(screen: Layout['screen'], at: number) {
  const rows: number[] = []; let used = 0, row = 0;
  for (const p of screen) { if (used + p.w > 12) { row++; used = 0; } used += p.w; rows.push(row); }
  const mates = screen.filter((_, i) => rows[i] === rows[at] && i !== at); const next = screen[rows.lastIndexOf(rows[at]) + 1];
  const left = 12 - mates.reduce((n, p) => n + p.w, 0);
  return mates.length && next && next.w > left ? { id: mates.at(-1)!.id, w: mates.at(-1)!.w + screen[at].w } : undefined;
}
/** Moves one item. The index counts positions as they look before the move. A collapsed panel keeps its size and remembers its place. */
export function move(l: Layout, id: string, to: Target, w: number, h: number | null = null): Required<Layout> {
  const tiny = l.small ?? []; const from = { screen: l.screen.findIndex((p) => p.id === id), nav: l.nav.indexOf(id), small: tiny.findIndex((p) => p.id === id) };
  const old = l.screen[from.screen] ?? tiny[from.small]; const item = old ? { id, w: old.w, h: old.h } : { id, w, h };
  const lent = to.zone === 'small' && from.screen >= 0 ? neighbour(l.screen, from.screen) : tiny[from.small]?.lent;
  const back = to.zone === 'screen' && from.small >= 0 && lent;
  const screen = l.screen.filter((p) => p.id !== id).map((p) => (to.zone === 'small' && from.screen >= 0 && p.id === lent?.id ? { ...p, w: lent.w } : back && p.id === back.id && p.w === back.w ? { ...p, w: p.w - item.w } : p)), nav = l.nav.filter((n) => n !== id), small = tiny.filter((p) => p.id !== id);
  const at = from[to.zone] >= 0 && from[to.zone] < to.index ? to.index - 1 : to.index;
  if (to.zone === 'screen') screen.splice(at, 0, item);
  else if (to.zone === 'nav') nav.splice(at, 0, id);
  else small.splice(at, 0, { ...item, at: from.screen >= 0 ? from.screen : tiny[from.small]?.at ?? 0, ...(lent ? { lent } : {}) });
  return { screen, small, nav };
}
