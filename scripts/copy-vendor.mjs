// Tarayıcı sürümü için yapay zekâ kütüphanelerini public/ altına koyar.
// Böylece web sürümü dışarıdaki bir CDN'e bağlı kalmaz.
// - transformers.js + ONNX Runtime (ayeti bulan Whisper modeli için) -> public/vendor
// - Tilawa (canlı takip motoru) + kendi ONNX Runtime dosyaları + Kuran referansı -> public/vendor, public/tilawa
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const out = new URL('public/vendor/', root);
mkdirSync(out, { recursive: true });
cpSync(new URL('node_modules/@huggingface/transformers/dist/transformers.min.js', root), new URL('transformers.min.js', out));

// transformers.js kendi ONNX Runtime sürümünü kullanır (iç içe kurulmuş olabilir).
const nested = new URL('node_modules/@huggingface/transformers/node_modules/onnxruntime-web/dist/', root);
const ortDist = existsSync(nested) ? nested : new URL('node_modules/onnxruntime-web/dist/', root);
for (const f of readdirSync(ortDist)) {
  if (/^ort-wasm-simd-threaded\.asyncify\.(mjs|wasm)$/.test(f)) cpSync(new URL(f, ortDist), new URL(f, out));
}

// Tilawa: tek bir dosya halinde paketliyoruz; uygulama onu çalışırken yükler.
if (existsSync(new URL('node_modules/@tilawa/core/', root))) {
  await build({
    stdin: { contents: "export * from '@tilawa/core/web';", resolveDir: new URL('.', root).pathname },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    outfile: new URL('tilawa.mjs', out).pathname,
    logLevel: 'warning',
    // Ekran kartı (WebGPU) desteğine gerek yok; düz WASM sürümü indirmeyi yarıya düşürür (~15 MB).
    alias: { 'onnxruntime-web/all': 'onnxruntime-web/wasm' },
  });
  const tilawa = new URL('public/tilawa/', root);
  mkdirSync(new URL('reference/', tilawa), { recursive: true });
  mkdirSync(new URL('ort/', tilawa), { recursive: true });
  cpSync(new URL('node_modules/@tilawa/core/assets/ref-v6-45.json', root), new URL('reference/ref-v6-45.json', tilawa));
  const tOrt = new URL('node_modules/onnxruntime-web/dist/', root);
  for (const f of readdirSync(tOrt)) {
    if (/^ort-wasm-simd-threaded\.(mjs|wasm)$/.test(f)) cpSync(new URL(f, tOrt), new URL(`ort/${f}`, tilawa));
  }
}
console.log('vendor:', readdirSync(out).join(', '));
