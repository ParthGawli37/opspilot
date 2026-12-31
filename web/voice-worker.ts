import { type AutomaticSpeechRecognitionPipeline, env, pipeline } from '@huggingface/transformers';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

// Everything comes from OpsPilot on this computer. The page's rules would block anything else.
env.allowRemoteModels = false; env.allowLocalModels = true; env.localModelPath = '/voice-model/'; env.useBrowserCache = false; env.useWasmCache = false;
env.backends.onnx.wasm!.wasmPaths = { wasm }; env.backends.onnx.wasm!.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
let model: Promise<AutomaticSpeechRecognitionPipeline> | null = null;
addEventListener('message', async (e: MessageEvent<{ id: number; audio?: Float32Array; language: string }>) => {
  const { id, audio, language } = e.data;
  try {
    model ??= pipeline('automatic-speech-recognition', 'whisper-base', { dtype: 'q8', device: 'wasm' }) as Promise<AutomaticSpeechRecognitionPipeline>;
    const run = await model;
    const out = audio ? await run(audio, { language, task: 'transcribe' }) : null;
    postMessage({ id, text: Array.isArray(out) ? out[0].text : out?.text ?? '' });
  } catch (x) { model = null; postMessage({ id, error: x instanceof Error ? x.message : String(x) }); }
});
