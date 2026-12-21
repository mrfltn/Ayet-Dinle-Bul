/**
 * Dönüştürülen modeli gerçek hafız kayıtlarıyla dener ve bulunan ayeti yazdırır.
 * Kullanım: npx tsx scripts/test-model.mts <model-klasoru> <ses.raw (16 kHz mono float32)> ...
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { env, pipeline } from '@huggingface/transformers';
import { QuranMatcher } from '../src/quran/matcher';

const matcher = new QuranMatcher(JSON.parse(readFileSync(new URL('../src/data/quran.json', import.meta.url), 'utf8')));

const [modelDir, ...files] = process.argv.slice(2);
env.allowRemoteModels = false;
env.localModelPath = path.dirname(path.resolve(modelDir));

const asr = await pipeline('automatic-speech-recognition', path.basename(modelDir), { dtype: 'q8' });
for (const file of files) {
  const buf = readFileSync(file);
  const audio = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  const t = Date.now();
  // Uygulamadaki gibi ilk 10 saniyeyi deniyoruz.
  const clip = audio.subarray(0, 16000 * 10);
  const out = await asr(clip, { language: 'arabic', task: 'transcribe' });
  const text = (Array.isArray(out) ? out[0] : out).text;
  const found = matcher.find(text, 3).map((m) => `${matcher.surahName(m.surah).tr} ${m.ayah}${m.ayahEnd !== m.ayah ? '-' + m.ayahEnd : ''} (%${Math.round(m.score * 100)})`);
  console.log(`${path.basename(file)} (${((Date.now() - t) / 1000).toFixed(1)} sn)\n  duyulan: ${text}\n  bulunan: ${found.join(', ')}`);
}
