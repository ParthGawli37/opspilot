import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

/** The speech model (OpenAI Whisper base, Apache 2.0). It is fetched once, then runs in the page, so recordings never leave the computer. */
const REVISION = '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c';
export const MODEL = 'onnx-community/whisper-base';
const FILES: Record<string, string | null> = {
  'config.json': null, 'generation_config.json': null, 'preprocessor_config.json': null, 'tokenizer.json': null, 'tokenizer_config.json': null,
  'onnx/encoder_model_quantized.onnx': '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46', 'onnx/decoder_model_merged_quantized.onnx': 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b',
};
const TOTAL = 80_000_000;
export const voiceState: { busy: boolean; got: number; error: string | null } = { busy: false, got: 0, error: null };

const pathOf = (dir: string, f: string) => join(dir, 'voice', REVISION.slice(0, 8), f);
export const voiceReady = (dir: string): boolean => Object.keys(FILES).every((f) => existsSync(pathOf(dir, f)));
export const voiceStatus = (dir: string) => ({ ready: voiceReady(dir), busy: voiceState.busy, percent: Math.min(99, Math.round((voiceState.got / TOTAL) * 100)), error: voiceState.error });

/** Fetches one file, trying again when the connection drops. */
async function getFile(url: string, part: string, sha: string | null, fetcher: typeof fetch): Promise<void> {
  for (let tries = 1; ; tries++) {
    const before = voiceState.got;
    try {
      const r = await fetcher(url); if (!r.ok || !r.body) throw new Error(`The download was refused (${r.status}).`);
      const hash = createHash('sha256'); const out = createWriteStream(part, { mode: 0o600 });
      for await (const chunk of r.body) { hash.update(chunk); voiceState.got += chunk.length; if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok)); }
      await new Promise<void>((ok, bad) => { out.on('error', bad); out.end(ok); });
      if (sha && hash.digest('hex') !== sha) throw new Error('The download arrived damaged. Try again.');
      return;
    } catch (e) { voiceState.got = before; rmSync(part, { force: true }); if (tries >= 4) throw e; await new Promise((ok) => setTimeout(ok, tries * 1000)); }
  }
}

export async function getVoice(dir: string, fetcher: typeof fetch): Promise<void> {
  if (voiceState.busy || voiceReady(dir)) return;
  Object.assign(voiceState, { busy: true, got: 0, error: null });
  try {
    for (const [f, sha] of Object.entries(FILES)) {
      const to = pathOf(dir, f); if (existsSync(to)) { voiceState.got += statSync(to).size; continue; }
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 }); const part = `${to}.part`;
      await getFile(`https://huggingface.co/${MODEL}/resolve/${REVISION}/${f}`, part, sha, fetcher);
      renameSync(part, to);
    }
  } catch (e) { voiceState.error = e instanceof Error && !/fetch failed|terminated/.test(e.message) ? e.message : 'The voice model could not be downloaded. Check the internet connection and try again.'; }
  finally { voiceState.busy = false; }
}
export function voiceFile(dir: string, f: string): Response {
  if (!(f in FILES) || !existsSync(pathOf(dir, f))) return new Response('Not found', { status: 404 });
  const p = pathOf(dir, f);
  return new Response(Readable.toWeb(createReadStream(p)) as ReadableStream, { headers: { 'content-type': f.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'content-length': String(statSync(p).size), 'cache-control': 'max-age=31536000, immutable' } });
}
