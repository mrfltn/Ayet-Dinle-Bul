// Tarayıcı sürümü için yapay zekâ kütüphanesini (transformers.js + ONNX Runtime) public/vendor'a kopyalar.
// Böylece web sürümü dışarıdaki bir CDN'e bağlı kalmaz.
import { cpSync, mkdirSync, readdirSync } from 'node:fs';

const out = new URL('../public/vendor/', import.meta.url);
mkdirSync(out, { recursive: true });
cpSync(new URL('../node_modules/@huggingface/transformers/dist/transformers.min.js', import.meta.url), new URL('transformers.min.js', out));
const ortDist = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url);
for (const f of readdirSync(ortDist)) {
  if (/^ort-wasm-simd-threaded\.asyncify\.(mjs|wasm)$/.test(f)) cpSync(new URL(f, ortDist), new URL(f, out));
}
console.log('vendor:', readdirSync(out).join(', '));
