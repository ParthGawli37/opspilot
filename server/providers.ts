export const PROVIDER_IDS = ['claude', 'openai', 'gemini', 'nvidia'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export interface Provider {
  label: string; company: string; secret: string; keyUrl: string; model: string;
  /** Used for pictures when the usual model only reads text. */
  imageModel?: string;
  /** Can look things up on the web, which Research needs. */
  search: boolean;
  /** What someone should know before sending work messages there. */
  note: string;
}
export const PROVIDERS: Record<ProviderId, Provider> = {
  claude: { label: 'Claude', company: 'Anthropic', secret: 'anthropic', keyUrl: 'https://platform.claude.com/settings/keys', model: 'claude-opus-5-6', search: true, note: 'Billed to your Claude API account, which is separate from a Claude subscription.' },
  openai: { label: 'ChatGPT', company: 'OpenAI', secret: 'openai', keyUrl: 'https://platform.openai.com/api-keys', model: 'gpt-6.2-sol', search: true, note: 'Billed to your OpenAI API account, which is separate from a ChatGPT subscription.' },
  gemini: { label: 'Gemini', company: 'Google', secret: 'gemini', keyUrl: 'https://aistudio.google.com/apikey', model: 'gemini-3.8-flash', search: false, note: 'On a free key, Google may use your messages to improve its products and people may read them. Use a paid key for work messages.' },
  nvidia: { label: 'NVIDIA NIM', company: 'NVIDIA', secret: 'nvidia', keyUrl: 'https://build.nvidia.com/settings/api-keys', model: 'nvidia/nemotron-3.5-lightning-30b-a3b', imageModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b', search: false, note: 'Check the terms of your key before using it for work messages. Free keys are meant for trying models out.' },
};
export const providerOfSecret = (name: string): ProviderId | undefined => PROVIDER_IDS.find((p) => PROVIDERS[p].secret === name);

const BASE = { openai: 'https://api.openai.com/v1', gemini: 'https://generativelanguage.googleapis.com/v1beta/openai', nvidia: 'https://integrate.api.nvidia.com/v1' };
export type HttpProvider = keyof typeof BASE;
export interface Ask { model: string; system: string; content: string; image?: { mime: string; base64: string }; schema?: object; search?: boolean }
export interface Told { text: string; sources: { title: string; url: string }[] }

class Refused extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }
/** Models that turned down a JSON schema. They get it as instructions only. */
const noSchema = new Set<string>();

/** Talks to ChatGPT, Gemini and NVIDIA over plain HTTPS. The key goes in a header and never into an error message. */
export async function complete(id: HttpProvider, key: string, fetcher: typeof fetch, a: Ask): Promise<Told> {
  const tag = `${id}/${a.model}`;
  if (!a.schema || noSchema.has(tag)) return once(id, key, fetcher, { ...a, schema: undefined });
  try { return await once(id, key, fetcher, a); }
  catch (e) {
    if (!(e instanceof Refused) || (e.status !== 400 && e.status !== 422)) throw e;
    const r = await once(id, key, fetcher, { ...a, schema: undefined });
    noSchema.add(tag); return r;
  }
}

async function once(id: HttpProvider, key: string, fetcher: typeof fetch, a: Ask): Promise<Told> {
  const { label } = PROVIDERS[id];
  const data = a.image && `data:${a.image.mime};base64,${a.image.base64}`;
  if (id === 'openai') {
    const r = await send<OpenAiReply>(id, key, fetcher, '/responses', {
      model: a.model, instructions: a.system, store: false, max_output_tokens: 16000,
      input: [{ role: 'user', content: [{ type: 'input_text', text: a.content }, ...(data ? [{ type: 'input_image', image_url: data }] : [])] }],
      ...(a.schema ? { text: { format: { type: 'json_schema', name: 'reply', strict: true, schema: a.schema } } } : {}),
      ...(a.search ? { tools: [{ type: 'web_search' }] } : {}),
    });
    const parts = (r.output ?? []).flatMap((o) => (o.type === 'message' ? o.content ?? [] : []));
    if (parts.some((p) => p.type === 'refusal')) throw new Error(`${label} declined to answer.`);
    if (r.status !== 'completed') throw new Error(`${label} stopped early (${r.incomplete_details?.reason ?? r.status}).`);
    const sources = new Map(parts.flatMap((p) => (p.annotations ?? []).filter((n) => n.type === 'url_citation' && n.url).map((n) => [n.url!, n.title || n.url!] as const)));
    return { text: parts.map((p) => p.text ?? '').join('').trim(), sources: [...sources].map(([url, title]) => ({ url, title })) };
  }
  const r = await send<ChatReply>(id, key, fetcher, '/chat/completions', {
    model: a.model, max_tokens: id === 'nvidia' ? 8192 : 16000,
    messages: [{ role: 'system', content: a.system }, { role: 'user', content: data ? [{ type: 'text', text: a.content }, { type: 'image_url', image_url: { url: data } }] : a.content }],
    ...(a.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema: a.schema } } } : {}),
  });
  const c = r.choices?.[0];
  if (c?.finish_reason && c.finish_reason !== 'stop') throw new Error(`${label} stopped early (${c.finish_reason}).`);
  return { text: (c?.message?.content ?? '').replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim(), sources: [] };
}
interface OpenAiReply { status: string; incomplete_details?: { reason?: string } | null; output?: { type: string; content?: { type: string; text?: string; annotations?: { type: string; url?: string; title?: string }[] }[] }[] }
interface ChatReply { choices?: { finish_reason?: string | null; message?: { content?: string | null } }[] }

export async function listModels(id: HttpProvider, key: string, fetcher: typeof fetch): Promise<string[]> {
  const r = await send<{ data?: { id: string }[] }>(id, key, fetcher, '/models');
  const all = (r.data ?? []).map((m) => m.id.replace(/^models\//, ''));
  const keep = { openai: /^(gpt|o\d)/, gemini: /^gemini/, nvidia: /./ }[id];
  return all.filter((m) => keep.test(m) && !/embed|audio|realtime|transcribe|tts|image|rerank|moderation/i.test(m)).sort();
}

async function send<T>(id: HttpProvider, key: string, fetcher: typeof fetch, path: string, body?: object): Promise<T> {
  const { label } = PROVIDERS[id];
  for (let tries = 0; ; tries++) {
    let res: Response;
    try {
      res = await fetcher(BASE[id] + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(180_000) });
    } catch (e) { throw new Error(e instanceof Error && e.name === 'TimeoutError' ? `${label} took longer than 3 minutes.` : `${label} could not be reached. Check the internet connection.`); }
    if (res.ok) return await res.json() as T;
    const said = (await res.text()).slice(0, 4000);
    const broke = /insufficient_quota|billing/i.test(said) && res.status === 429;
    if ((res.status === 429 || res.status >= 500) && !broke && tries < 3) {
      const asked = Number(res.headers.get('retry-after') ?? NaN);
      await new Promise((ok) => setTimeout(ok, (Number.isFinite(asked) ? Math.min(asked, 30) : [2, 6, 15][tries]) * 1000));
      continue;
    }
    throw new Refused(res.status, why(label, res.status, broke, said, key));
  }
}
function why(label: string, status: number, broke: boolean, said: string, key: string): string {
  if (status === 401 || (status === 400 && /api.?key.{0,20}(not valid|invalid)/i.test(said))) return `${label} did not accept the API key.`;
  if (broke || status === 402) return `${label} says the account has no credit left.`;
  if (status === 403) return `${label} does not allow this key to use that model.`;
  if (status === 404) return `${label} does not have that model. Pick another in Connections.`;
  if (status === 429) return `${label} is limiting how often this key can be used. OpsPilot will try again later.`;
  if (status >= 500) return `${label} is having trouble right now (${status}).`;
  const m = /"(?:message|detail)"\s*:\s*"((?:[^"\\]|\\.){1,200})/.exec(said)?.[1];
  return `${label} turned the request down (${status})${m ? `: ${m.replaceAll(key, 'the key')}` : '.'}`;
}
