/**
 * Sessiz araları atıp sadece okunan (sesli) kısımları birleştirir.
 *
 * Camide hafız kelimeler arasında 10-15 saniye bekleyebiliyor. Yapay zekâ en fazla 30 saniyelik
 * ses işleyebildiği için, sessizlikleri çıkarınca aynı pencereye çok daha fazla kelime sığıyor
 * ve model sessizlikte kelime uydurmuyor.
 */

export type Chunk = { data: Float32Array; rms: number };

/** Sesli parçanın öncesinden ve sonrasından eklenen kısım (kelime baş/sonları kesilmesin diye) */
const PAD_BEFORE_S = 0.3;
const PAD_AFTER_S = 0.5;
/** Birleştirilen iki sesli bölüm arasına konan kısa sessizlik */
const GAP_S = 0.3;
/** Mutlak sessizlik eşiği: bunun altı her durumda sessiz sayılır */
const MIN_THRESHOLD = 0.003;

export function rms(data: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
  return data.length ? Math.sqrt(sum / data.length) : 0;
}

function percentile(values: number[], p: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/**
 * Ortamın gürültü seviyesine göre sesli/sessiz eşiğini hesaplar.
 * Gürültü tabanı: en sessiz %15'lik dilim. Okuma, bunun belirgin şekilde üstünde olmalı.
 */
export function voiceThreshold(chunks: Chunk[]): number {
  const levels = chunks.map((c) => c.rms);
  const floor = percentile(levels, 0.15);
  const loud = percentile(levels, 0.9);
  return Math.max(MIN_THRESHOLD, Math.min(floor * 3, loud * 0.5));
}

/** Her parçanın sesli kısma dahil olup olmadığı (öncesi/sonrası payı ile) */
export function voicedMask(chunks: Chunk[], sampleRate: number): boolean[] {
  const thr = voiceThreshold(chunks);
  const mask = chunks.map(() => false);
  const avgLen = chunks.length ? chunks.reduce((n, c) => n + c.data.length, 0) / chunks.length : 1;
  const before = Math.ceil((PAD_BEFORE_S * sampleRate) / avgLen);
  const after = Math.ceil((PAD_AFTER_S * sampleRate) / avgLen);
  chunks.forEach((c, i) => {
    if (c.rms <= thr) return;
    for (let k = Math.max(0, i - before); k <= Math.min(chunks.length - 1, i + after); k++) mask[k] = true;
  });
  return mask;
}

/** Toplam sesli süre (saniye) */
export function voicedSeconds(chunks: Chunk[], sampleRate: number): number {
  const mask = voicedMask(chunks, sampleRate);
  let n = 0;
  chunks.forEach((c, i) => {
    if (mask[i]) n += c.data.length;
  });
  return n / sampleRate;
}

/** En yeni sesli kısımlardan, en fazla `maxSeconds` uzunluğunda tek bir ses oluşturur. */
export function collectVoiced(chunks: Chunk[], maxSeconds: number, sampleRate: number): Float32Array {
  const mask = voicedMask(chunks, sampleRate);
  const max = Math.floor(maxSeconds * sampleRate);
  const gap = new Float32Array(Math.floor(GAP_S * sampleRate));
  const parts: Float32Array[] = [];
  let total = 0;
  for (let i = chunks.length - 1; i >= 0 && total < max; i--) {
    if (!mask[i]) {
      // Bir sesli bölümün başına geldik: araya kısa bir boşluk koy.
      if (parts.length && parts[parts.length - 1] !== gap && total + gap.length < max) {
        parts.push(gap);
        total += gap.length;
      }
      continue;
    }
    const d = chunks[i].data;
    const take = Math.min(d.length, max - total);
    parts.push(take === d.length ? d : d.subarray(d.length - take));
    total += take;
  }
  if (parts[parts.length - 1] === gap) {
    parts.pop();
    total -= gap.length;
  }
  const out = new Float32Array(total);
  let pos = 0;
  for (let k = parts.length - 1; k >= 0; k--) {
    out.set(parts[k], pos);
    pos += parts[k].length;
  }
  return out;
}
