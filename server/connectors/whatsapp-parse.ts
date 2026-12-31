export interface WaMessage { sender: string; body: string; at: Date; attachment?: string }

const clean = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\ufeff]/g, '').replace(/[\u202f\u00a0]/g, ' ');
const HEAD = /^\[?(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([ap])?\.?\s?(m)?\.?\]?\s*(?:-\s*)?(.*)$/i;

export function makeDate(a: string, b: string, c: string, h: string, min: string, s: string | undefined, ap: string | undefined, dayFirst: boolean): Date | null {
  let [y, m, d] = a.length === 4 ? [+a, +b, +c] : dayFirst ? [+c, +b, +a] : [+c, +a, +b];
  if (y < 100) y += 2000;
  if (m > 12) [m, d] = [d, m];
  let hour = +h;
  if (ap) hour = (hour % 12) + (ap.toLowerCase() === 'p' ? 12 : 0);
  if (m < 1 || m > 12 || d < 1 || d > 31 || hour > 23) return null;
  return new Date(y, m - 1, d, hour, +min, +(s ?? 0));
}

/** Reads the text file that WhatsApp's own "Export chat" makes, on Android and iPhone. */
export function parseExport(text: string, dayFirstDefault = true): WaMessage[] {
  const lines = clean(text).split(/\r?\n/);
  const heads = lines.map((l) => HEAD.exec(l));
  let dayFirst = dayFirstDefault;
  for (const h of heads) { if (!h || h[1].length === 4) continue; if (+h[1] > 12) { dayFirst = true; break; } if (+h[2] > 12) { dayFirst = false; break; } }
  const out: WaMessage[] = [];
  let cur: WaMessage | null = null;
  lines.forEach((line, i) => {
    const h = heads[i];
    const at = h && makeDate(h[1], h[2], h[3], h[4], h[5], h[6], h[7], dayFirst);
    if (!h || !at) { if (cur) cur.body += '\n' + line; return; }
    const m = /^([^:]{1,80}):\s([\s\S]*)$/.exec(h[9]);
    if (!m) { cur = null; return; } // "X added Y" and the encryption notice are not messages.
    cur = { sender: m[1].trim(), body: m[2], at };
    out.push(cur);
  });
  for (const m of out) {
    const f = /^(.+\.\w{2,5}) \(file attached\)/.exec(m.body) ?? /^<attached: (.+)>/.exec(m.body);
    if (f) m.attachment = f[1].trim();
    m.body = m.body.trim();
  }
  return out.filter((m) => m.body && !/^(<Media omitted>|(image|video|audio|sticker|GIF) omitted|This message was deleted|You deleted this message|null)$/i.test(m.body));
}

/** WhatsApp Web labels each text message like "[10:32, 31/12/2026] Leo: ". */
export function parseLabel(label: string, dayFirst = true): { sender: string; at: Date } | null {
  const m = /^\[(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([ap])?\.?\s?m?\.?,\s*(\d{1,4})[/.-](\d{1,2})[/.-](\d{1,4})\]\s*(.+?):\s*$/i.exec(clean(label));
  if (!m) return null;
  const at = makeDate(m[5], m[6], m[7], m[1], m[2], m[3], m[4], dayFirst);
  return at ? { sender: m[8], at } : null;
}
