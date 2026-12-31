/**
 * The only code that touches the WhatsApp Web page. It runs inside the page, looks at what is already
 * on screen and returns plain text. It never clicks, types, scrolls or focuses anything.
 * WhatsApp changes its page without notice. When it does, this file is what needs fixing.
 */
export interface Snapshot {
  screen: 'sign-in' | 'chats' | 'loading';
  chats: { name: string; preview: string }[];
  open: { name: string; isGroup: boolean; messages: { label: string; text: string; mine: boolean }[] } | null;
}
export function readPage(): Snapshot {
  const text = (e: Element | null | undefined) => (e?.textContent ?? '').trim();
  const pane = document.querySelector('#pane-side');
  if (!pane) return { screen: document.querySelector('canvas, [data-ref]') ? 'sign-in' : 'loading', chats: [], open: null };
  const chats = [...pane.querySelectorAll('[role="listitem"], [role="row"]')].map((row) => {
    const titles = [...row.querySelectorAll('span[title]')];
    return { name: titles[0]?.getAttribute('title')?.trim() ?? '', preview: text(titles[1]) || (titles[1]?.getAttribute('title') ?? '') };
  }).filter((c) => c.name);
  const main = document.querySelector('#main');
  if (!main) return { screen: 'chats', chats, open: null };
  const head = main.querySelector('header');
  const nameEl = head?.querySelector('span[title]') ?? head?.querySelector('span[dir="auto"]');
  const messages = [...main.querySelectorAll('[data-pre-plain-text]')].map((el) => ({
    label: el.getAttribute('data-pre-plain-text') ?? '',
    text: text(el.querySelector('span.selectable-text') ?? el),
    mine: !!el.closest('.message-out'),
  })).filter((m) => m.text);
  const senders = new Set(messages.filter((m) => !m.mine).map((m) => m.label.replace(/^\[.*?\]\s*/, '')));
  const name = nameEl?.getAttribute('title')?.trim() || text(nameEl);
  return { screen: 'chats', chats, open: name ? { name, isGroup: senders.size > 1, messages } : null };
}
