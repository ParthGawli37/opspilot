const STOP = new Set(('a an the to of for and or in on at by with from is are was be been it its this that these those i we you he she they my our your their us me him her them ' +
  'please pls kindly can could would will shall may need needs needed want have has had do does did get got let also just any some still yet now today tomorrow asap once so if as not no yes hi hello hey thanks thank ok okay sir maam team urgently urgent immediately ' +
  'send share provide give check update confirm complete completed done submit submitted follow up regarding about waiting pending').split(' '));
const SYN: Record<string, string> = {
  docs: 'document', documentation: 'document', doc: 'document', certificate: 'document', creds: 'credential', credentials: 'credential',
  key: 'credential', keys: 'credential', approve: 'approval', approved: 'approval', approvals: 'approval', activate: 'activation', activated: 'activation',
  registered: 'registration', register: 'registration', senderid: 'sender', header: 'sender', recharge: 'credit', credits: 'credit', test: 'testing', tests: 'testing',
};
export function tokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (STOP.has(w)) continue;
    const base = SYN[w] ?? (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
    out.add(SYN[base] ?? base);
  }
  return out;
}
const shared = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;
/** 0 to 1: how alike two titles are. */
export function dice(a: Set<string>, b: Set<string>): number { return a.size + b.size ? (2 * shared(a, b)) / (a.size + b.size) : 0; }
/** 0 to 1: how much of the shorter text appears in the longer one. */
export function overlap(a: Set<string>, b: Set<string>): number { const n = Math.min(a.size, b.size); return n ? shared(a, b) / n : 0; }

const flat = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
export const containsQuote = (body: string, quote: string): boolean => flat(quote).length > 0 && flat(body).includes(flat(quote));

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-word, case-insensitive name match. */
export const mentions = (text: string, name: string): boolean =>
  name.trim().length > 1 && new RegExp(`(^|[^\\p{L}\\p{N}])${esc(name.trim())}($|[^\\p{L}\\p{N}])`, 'iu').test(text);
export function samePerson(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const x = a.trim().toLowerCase(), y = b.trim().toLowerCase();
  return x === y || x.split(/\s+/)[0] === y || y.split(/\s+/)[0] === x;
}
export const clip = (s: string, n: number): string => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');
