/**
 * Eşleştiriciyi gerçek ses olmadan dener: rastgele ayet parçaları alır, ses tanımanın
 * yapabileceği hatalara benzer bozulmalar ekler ve doğru ayetin bulunup bulunmadığını sayar.
 * Çalıştırma: npx tsx scripts/test-matcher.ts
 */
import { readFileSync } from 'node:fs';
import { QuranMatcher, QuranData } from '../src/quran/matcher';
import { normalizeArabic, compactArabic } from '../src/quran/normalize';

const data: QuranData = JSON.parse(readFileSync(new URL('../src/data/quran.json', import.meta.url), 'utf8'));
let t = Date.now();
const matcher = new QuranMatcher(data);
console.log(`index: ${Date.now() - t} ms`);

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const LETTERS = 'ابتثجحخدذرزسشصضطظعغفقكلمنهوي';

// Kuran'ın kelime dizisi + her kelimenin ayeti
const words: string[] = [];
const owner: number[] = [];
data.ayahs.forEach((r, i) => normalizeArabic(r[2]).split(' ').forEach((w) => { words.push(w); owner.push(i); }));

function corrupt(s: string, rate: number) {
  let out = '';
  for (const ch of s) {
    const r = rand();
    if (ch !== ' ' && r < rate / 3) continue; // harf düştü
    if (ch !== ' ' && r < (2 * rate) / 3) { out += LETTERS[Math.floor(rand() * LETTERS.length)]; continue; }
    if (ch === ' ' && r < rate) continue; // kelimeler birleşti
    out += ch;
  }
  return out;
}

for (const [len, rate] of [[3, 0], [5, 0], [8, 0], [5, 0.1], [8, 0.1], [12, 0.15], [20, 0.2]] as const) {
  let ok = 0, top3 = 0;
  const N = 400;
  let time = 0;
  for (let k = 0; k < N; k++) {
    const start = Math.floor(rand() * (words.length - len));
    const clean = words.slice(start, start + len).join(' ');
    const heard = corrupt(clean, rate);
    const truth = new Set(owner.slice(start, start + len).map((i) => `${data.ayahs[i][0]}:${data.ayahs[i][1]}`));
    const t0 = Date.now();
    const res = matcher.find(heard);
    time += Date.now() - t0;
    const good = (m: { surah: number; ayah: number; ayahEnd: number }) => {
      for (let a = m.ayah; a <= m.ayahEnd; a++) if (truth.has(`${m.surah}:${a}`)) return true;
      // Aynı ifade Kuran'da başka yerde de geçiyorsa o da doğru sayılır
      const row = matcher.ayahRow(m.surah, m.ayah)!;
      return compactArabic(row[2]).includes(compactArabic(clean));
    };
    if (res[0] && good(res[0])) ok++;
    if (res.some(good)) top3++;
  }
  console.log(`${len} kelime, %${rate * 100} hata: ilk sonuç %${((ok / N) * 100).toFixed(1)}, ilk 3 içinde %${((top3 / N) * 100).toFixed(1)}, ort ${(time / N).toFixed(1)} ms`);
}

for (const q of ['بسم الله الرحمن الرحيم', 'الحمد لله رب العالمين', 'قل هو الله احد', 'الله لا اله الا هو الحي القيوم لا تاخذه سنه ولا نوم']) {
  const r = matcher.find(q);
  console.log(q, '=>', r.map((m) => `${matcher.surahName(m.surah).tr} ${m.ayah}${m.ayahEnd !== m.ayah ? '-' + m.ayahEnd : ''} (${m.score.toFixed(2)})`).join(', '));
}
