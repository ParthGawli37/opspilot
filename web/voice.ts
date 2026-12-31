import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from './lib.tsx';

export type VoiceState = 'off' | 'getting' | 'starting' | 'listening' | 'writing';
let worker: Worker | null = null; let next = 0;
/** Turns a recording into text inside this page. Without audio it only warms the model up. */
function toText(language: string, audio?: Float32Array): Promise<string> {
  worker ??= new Worker(new URL('./voice-worker.ts', import.meta.url), { type: 'module' });
  const w = worker, id = ++next;
  return new Promise((ok, no) => { const on = (e: MessageEvent<{ id: number; text?: string; error?: string }>) => { if (e.data.id !== id) return; w.removeEventListener('message', on); if (e.data.error) no(new Error('The voice model could not start. Reload the page and try again.')); else ok(e.data.text!.trim()); }; w.addEventListener('message', on); w.postMessage({ id, audio, language }); });
}

const plain = (s: string) => s.replace(/```[\s\S]*?```/g, ' ').replace(/https?:\/\/\S+/g, 'link').replace(/[*_#`>|]/g, '').replace(/^\s*[-•]\s*/gm, '');
export const canSpeak = 'speechSynthesis' in window;
export function hush(): void { if (canSpeak) speechSynthesis.cancel(); }
/** Reads text aloud with the voices built into the computer. Short pieces, because some browsers cut long ones off. */
export function speak(text: string, done?: () => void): void {
  hush(); if (!canSpeak) return done?.();
  const voices = speechSynthesis.getVoices(); const lang = /[\u0900-\u097f]/.test(text) ? 'hi' : 'en';
  const voice = voices.find((v) => v.lang.replace('_', '-') === `${lang}-IN` && v.localService) ?? voices.find((v) => v.lang.startsWith(lang) && v.localService);
  const parts = plain(text).match(/[^.!?।\n]+[.!?।]*/g)?.map((s) => s.trim()).filter(Boolean) ?? []; if (!parts.length) return done?.();
  parts.forEach((p, i) => { const u = new SpeechSynthesisUtterance(p); if (voice) { u.voice = voice; u.lang = voice.lang; } if (i === parts.length - 1 && done) u.onend = done; speechSynthesis.speak(u); });
}

/** Listens until the speaker pauses, then hands over the words. */
export function useVoice(language: string, onText: (s: string) => void, onProblem: (s: string) => void) {
  const [state, setState] = useState<VoiceState>('off'); const [percent, setPercent] = useState(0); const [level, setLevel] = useState(0);
  const stop = useRef<((keep: boolean) => void) | null>(null); const wanted = useRef(false); const live = useRef({ onText, onProblem, language }); live.current = { onText, onProblem, language };
  const cancel = useCallback(() => { wanted.current = false; stop.current?.(false); setState('off'); }, []);
  useEffect(() => cancel, []);
  const listen = useCallback(async () => {
    if (wanted.current) return; wanted.current = true; hush(); let mic: MediaStream | null = null; let ctx: AudioContext | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser does not offer a microphone here.');
      setState('starting');
      try { mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
      catch (e) { throw new Error((e as Error).name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this page in the browser, then try again.' : 'No microphone was found.'); }
      let v = await call<{ ready: boolean; busy: boolean; percent: number; error: string | null }>('/voice');
      if (!v.ready) {
        setState('getting'); await call('/voice', 'POST', {});
        do { await new Promise((r) => setTimeout(r, 700)); v = await call('/voice'); setPercent(v.percent); if (!wanted.current) return; } while (v.busy);
        if (!v.ready) throw new Error(v.error ?? 'The voice model could not be downloaded.');
        setState('starting');
      }
      void toText(live.current.language).catch(() => {}); if (!wanted.current) return;
      ctx = new AudioContext(); const an = ctx.createAnalyser(); an.fftSize = 1024; ctx.createMediaStreamSource(mic).connect(an); const buf = new Float32Array(an.fftSize);
      const rec = new MediaRecorder(mic); const bits: Blob[] = []; rec.ondataavailable = (e) => bits.push(e.data);
      setState('listening'); rec.start(); const t0 = Date.now(); let heard = 0, quiet = 0, floor = 0.01;
      const keep = await new Promise<boolean>((ok) => {
        const end = (k: boolean) => { clearInterval(tick); stop.current = null; ok(k); }; stop.current = end;
        const tick = setInterval(() => {
          an.getFloatTimeDomainData(buf); const loud = Math.sqrt(buf.reduce((n, x) => n + x * x, 0) / buf.length); setLevel(Math.min(1, loud * 8)); const t = Date.now();
          if (t - t0 < 300) floor = Math.max(0.006, Math.min(0.03, loud * 2)); else if (loud > floor) { heard += 60; quiet = 0; } else quiet += 60;
          if ((heard > 240 && quiet > 1500) || t - t0 > 28_000) end(heard > 240); else if (heard <= 240 && t - t0 > 9000) end(false);
        }, 60);
      });
      await new Promise((r) => { rec.onstop = r; rec.stop(); }); mic.getTracks().forEach((t) => t.stop()); setLevel(0);
      if (!keep || !wanted.current) return;
      setState('writing'); const at16 = new AudioContext({ sampleRate: 16_000 }); let audio: Float32Array;
      try { audio = (await at16.decodeAudioData(await new Blob(bits).arrayBuffer())).getChannelData(0).slice(); } finally { void at16.close(); }
      const text = await toText(live.current.language, audio); if (!wanted.current) return;
      if (text.replace(/[\[(].*?[\])]/g, '').trim().length < 2) throw new Error('I did not catch that. Try again a little closer to the microphone.');
      wanted.current = false; setState('off'); live.current.onText(text);
    } catch (e) { if (wanted.current) live.current.onProblem((e as Error).message); }
    finally { wanted.current = false; stop.current = null; mic?.getTracks().forEach((t) => t.stop()); void ctx?.close(); setLevel(0); setState('off'); }
  }, []);
  /** Ends the sentence now instead of waiting for a pause. */
  const finish = useCallback(() => stop.current?.(true), []);
  return { state, percent, level, listen, finish, cancel };
}
