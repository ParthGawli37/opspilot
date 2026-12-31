import * as chrono from 'chrono-node';

let clock: () => Date = () => new Date();
export const setClock = (fn: () => Date): void => { clock = fn; };
export const now = (): Date => clock();
export const nowIso = (): string => clock().toISOString();

const pad = (n: number) => String(n).padStart(2, '0');
/** Calendar date in the computer's own time zone, as YYYY-MM-DD. */
export const localDate = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = (): string => localDate(now());

const parse = (ymd: string): Date => { const [y, m, d] = ymd.split('-').map(Number); return new Date(y, m - 1, d); };
export const addDays = (ymd: string, n: number): string => { const d = parse(ymd); d.setDate(d.getDate() + n); return localDate(d); };
export const daysBetween = (a: string, b: string): number => Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);
export function addBusinessDays(ymd: string, n: number): string {
  let d = ymd;
  while (n > 0) { d = addDays(d, 1); const w = parse(d).getDay(); if (w !== 0 && w !== 6) n--; }
  return d;
}
/** The same day, or the Friday before when it falls on a weekend. */
export const lastWorkday = (ymd: string): string => { const w = parse(ymd).getDay(); return w === 6 ? addDays(ymd, -1) : w === 0 ? addDays(ymd, -2) : ymd; };
export const longDate = (ymd: string): string => parse(ymd).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });

/** Turns deadline words into a date, relative to when the message was sent. Returns null when unclear. */
export function resolveDeadline(phrase: string | null, sentAt: string, dayFirst = true): string | null {
  if (!phrase) return null;
  const ref = new Date(sentAt);
  const text = phrase.toLowerCase()
    .replace(/\s+tak\b/g, '').replace(/\bkal\b/g, 'tomorrow').replace(/\baaj\b/g, 'today').replace(/\bparson?\b/g, 'in 2 days')
    .replace(/\b(somwar|mangalwar|budhwar|guruwar|shukrawar|shaniwar|raviwar)\b/g, (d) => ({ somwar: 'monday', mangalwar: 'tuesday', budhwar: 'wednesday', guruwar: 'thursday', shukrawar: 'friday', shaniwar: 'saturday', raviwar: 'sunday' })[d]!)
    .replace(/\b(eod|cob|end of (the )?day)\b/g, 'today')
    .replace(/\btoday (tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/g, '$1')
    .replace(/\btomorrow today\b/g, 'tomorrow').replace(/\bday after tomorrow\b/g, 'in 2 days');
  if (/\b(eow|end of (the |this )?week|this week)\b/.test(text)) {
    const d = localDate(ref); return addDays(d, (5 - ref.getDay() + 7) % 7);
  }
  if (/\b(eom|end of (the |this )?month|month end)\b/.test(text)) return localDate(new Date(ref.getFullYear(), ref.getMonth() + 1, 0));
  const parser = dayFirst ? chrono.en.GB : chrono.en;
  const hit = parser.parse(text, ref, { forwardDate: true })[0];
  if (!hit) return null;
  const date = localDate(hit.start.date());
  return date < localDate(ref) ? null : date;
}
