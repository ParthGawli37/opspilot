import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
export default defineConfig({ base: './', plugins: [react()], resolve: { alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' } }, worker: { format: 'es' }, build: { outDir: 'dist', emptyOutDir: true, modulePreload: { polyfill: false } } });
