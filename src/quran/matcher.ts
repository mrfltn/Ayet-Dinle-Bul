import { compactArabic } from './normalize';

/**
 * Ses tanımadan gelen Arapça yazıyı Kuran'daki ayetlerle eşleştirir.
 *
 * Nasıl çalışır:
 * 1. Bütün Kuran boşluksuz tek bir uzun yazı haline getirilir ve her harfin
 *    hangi ayete ait olduğu not edilir.
 * 2. Duyulan yazının 4 harflik parçaları Kuran'da aranır; parçaların denk geldiği
 *    yerler "oy" toplar. En çok oy alan yerler aday olur.
 * 3. Her aday için duyulan yazı ile Kuran'daki o bölüm harf harf karşılaştırılır
 *    (kaç harf farklı?) ve bir benzerlik puanı çıkarılır.
 */

export type Surah = { tr: string; ar: string; ayahCount: number };
/** [sure no, ayet no, Arapça metin, Türkçe meal] */
export type AyahRow = [number, number, string, string];
export type QuranData = { surahs: Surah[]; ayahs: AyahRow[] };

export type Match = {
  /** Eşleşmenin en çok denk geldiği ayet */
  surah: number;
  ayah: number;
  /** Duyulan bölüm birden fazla ayete yayılıyorsa son ayet */
  ayahEnd: number;
  /** 0 ile 1 arası benzerlik puanı */
  score: number;
};

const GRAM = 4;
/** Çok sık geçen parçalar (ör. "الله") ayırt edici olmadığı için oylamaya katılmaz. */
const MAX_GRAM_FREQ = 1500;
const BUCKET = 8;
const CANDIDATES = 40;
/** Bundan kısa yazılar (harf sayısı) güvenilir eşleştirme için yetersiz. */
export const MIN_QUERY_LETTERS = 8;

export class QuranMatcher {
  private corpus: string;
  /** corpus'taki her harfin ait olduğu ayetin sırası (0..6235) */
  private letterAyah: Uint16Array;
  private index = new Map<string, number[]>();
  /** Her ayetin corpus içindeki başlangıç harfi (son eleman: corpus uzunluğu) */
  private ayahStart: Int32Array;
  /** Ayetlerin kelime sınırları (harf sırası olarak), gerektiğinde hesaplanır */
  private wordEndsCache = new Map<number, number[]>();

  constructor(private data: QuranData) {
    const parts: string[] = [];
    const owners: number[] = [];
    this.ayahStart = new Int32Array(data.ayahs.length + 1);
    let offset = 0;
    data.ayahs.forEach((row, i) => {
      const text = compactArabic(row[2]);
      this.ayahStart[i] = offset;
      offset += text.length;
      parts.push(text);
      for (let k = 0; k < text.length; k++) owners.push(i);
    });
    this.corpus = parts.join('');
    this.ayahStart[data.ayahs.length] = offset;
    this.letterAyah = Uint16Array.from(owners);

    for (let p = 0; p + GRAM <= this.corpus.length; p++) {
      const g = this.corpus.substr(p, GRAM);
      const list = this.index.get(g);
      if (list) list.push(p);
      else this.index.set(g, [p]);
    }
  }

  surahName(n: number): Surah {
    return this.data.surahs[n - 1];
  }

  ayahRow(surah: number, ayah: number): AyahRow | undefined {
    return this.data.ayahs.find((r) => r[0] === surah && r[1] === ayah);
  }

  /** Ayetin genel sırası (0..6235) */
  indexOf(surah: number, ayah: number): number {
    return this.data.ayahs.findIndex((r) => r[0] === surah && r[1] === ayah);
  }

  rowAt(index: number): AyahRow {
    return this.data.ayahs[index];
  }

  get ayahTotal() {
    return this.data.ayahs.length;
  }

  /**
   * Canlı takip için: duyulan yazının, [fromIdx, toIdx] ayetleri arasında nerede bittiğini bulur.
   * Dönen `index` okuyucunun şu an bulunduğu ayet, `word` o ayette okunan son kelime.
   */
  locate(heard: string, fromIdx: number, toIdx: number): { index: number; word: number; letter: number; score: number } | null {
    const query = compactArabic(heard);
    if (query.length < 6) return null;
    fromIdx = Math.max(0, fromIdx);
    toIdx = Math.min(this.data.ayahs.length - 1, toIdx);
    const al = alignInside(query, this.corpus, this.ayahStart[fromIdx], this.ayahStart[toIdx + 1]);
    const score = 1 - al.distance / query.length;
    const last = Math.max(al.start, al.end - 1);
    return { ...this.positionAt(last), letter: last, score };
  }

  /** Kuran'daki harf sırasından (boşluksuz metinde) ayet ve kelimeyi bulur. */
  positionAt(letter: number): { index: number; word: number } {
    const pos = Math.max(0, Math.min(this.corpus.length - 1, Math.floor(letter)));
    const index = this.letterAyah[pos];
    const inAyah = pos - this.ayahStart[index];
    const ends = this.wordEnds(index);
    let word = ends.findIndex((e) => inAyah < e);
    if (word < 0) word = ends.length - 1;
    return { index, word };
  }

  /** Ayetin ilk harfinin Kuran'daki sırası */
  ayahLetter(index: number): number {
    return this.ayahStart[index];
  }

  /** Ayetteki her kelimenin bittiği harf sırası (boşluksuz, sadeleştirilmiş metinde) */
  wordEnds(index: number): number[] {
    let ends = this.wordEndsCache.get(index);
    if (!ends) {
      const words = this.data.ayahs[index][2].split(/\s+/).filter(Boolean);
      ends = [];
      // Sadeleştirme kelimeler arası harf birleştirebildiği için önekleri ayrı ayrı ölçüyoruz.
      for (let k = 1; k <= words.length; k++) ends.push(compactArabic(words.slice(0, k).join(' ')).length);
      this.wordEndsCache.set(index, ends);
    }
    return ends;
  }

  /** En iyi eşleşmeleri (en fazla `limit` tane, farklı ayetler) puana göre sıralı döndürür. */
  find(heard: string, limit = 3): Match[] {
    const query = compactArabic(heard);
    if (query.length < MIN_QUERY_LETTERS) return [];

    const votes = new Map<number, number>();
    for (let q = 0; q + GRAM <= query.length; q++) {
      const positions = this.index.get(query.substr(q, GRAM));
      if (!positions || positions.length > MAX_GRAM_FREQ) continue;
      const weight = 1 / Math.log2(2 + positions.length);
      for (const p of positions) {
        const bucket = Math.floor((p - q) / BUCKET);
        votes.set(bucket, (votes.get(bucket) ?? 0) + weight);
      }
    }

    const buckets = [...votes.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, CANDIDATES)
      .map(([b]) => b);

    const scored: { start: number; end: number; score: number }[] = [];
    const slack = Math.max(BUCKET * 2, Math.ceil(query.length * 0.3));
    for (const b of buckets) {
      const from = Math.max(0, b * BUCKET - slack);
      const to = Math.min(this.corpus.length, b * BUCKET + BUCKET + query.length + slack);
      const al = alignInside(query, this.corpus, from, to);
      scored.push({ start: al.start, end: al.end, score: 1 - al.distance / query.length });
    }
    scored.sort((a, b) => b.score - a.score);

    const results: Match[] = [];
    const seen = new Set<string>();
    for (const s of scored) {
      const m = this.toMatch(s.start, s.end, s.score);
      const key = `${m.surah}:${m.ayah}`;
      if (seen.has(key)) continue;
      seen.add(key);
      results.push(m);
      if (results.length >= limit) break;
    }
    return results;
  }

  private toMatch(start: number, end: number, score: number): Match {
    const counts = new Map<number, number>();
    for (let p = start; p < end; p++) {
      const a = this.letterAyah[p];
      counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    let best = this.letterAyah[start];
    let bestCount = -1;
    for (const [a, c] of counts) {
      if (c > bestCount || (c === bestCount && a < best)) {
        best = a;
        bestCount = c;
      }
    }
    const first = this.data.ayahs[this.letterAyah[start]];
    const last = this.data.ayahs[this.letterAyah[Math.max(start, end - 1)]];
    const main = this.data.ayahs[best];
    // Birden fazla ayete yayılıyorsa ve hepsi aynı suredeyse aralığı göster.
    const spans = first[0] === last[0] && last[1] > first[1];
    return {
      surah: main[0],
      ayah: spans ? first[1] : main[1],
      ayahEnd: spans ? last[1] : main[1],
      score: Math.max(0, score),
    };
  }
}

/**
 * `query` yazısının tamamını, `text` içinde [from, to) aralığındaki en benzer bölümle
 * hizalar (Sellers algoritması). Başlangıç ve bitiş serbest, sadece aradaki farklar sayılır.
 */
export function alignInside(query: string, text: string, from: number, to: number) {
  const n = query.length;
  const width = to - from;
  // prev[j]: query'nin ilk i harfi, text[from + j - 1]'de biten en iyi hizalama
  let prev = new Int32Array(width + 1);
  let prevStart = new Int32Array(width + 1);
  let cur = new Int32Array(width + 1);
  let curStart = new Int32Array(width + 1);
  for (let j = 0; j <= width; j++) {
    prev[j] = 0;
    prevStart[j] = j;
  }
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    curStart[0] = 0;
    const qc = query.charCodeAt(i - 1);
    for (let j = 1; j <= width; j++) {
      const sub = prev[j - 1] + (qc === text.charCodeAt(from + j - 1) ? 0 : 1);
      const del = prev[j] + 1; // query'deki harf Kuran'da yok
      const ins = cur[j - 1] + 1; // Kuran'daki harf duyulmamış
      if (sub <= del && sub <= ins) {
        cur[j] = sub;
        curStart[j] = prevStart[j - 1];
      } else if (del <= ins) {
        cur[j] = del;
        curStart[j] = prevStart[j];
      } else {
        cur[j] = ins;
        curStart[j] = curStart[j - 1];
      }
    }
    [prev, cur] = [cur, prev];
    [prevStart, curStart] = [curStart, prevStart];
  }
  let bestJ = 0;
  for (let j = 1; j <= width; j++) if (prev[j] < prev[bestJ]) bestJ = j;
  return { distance: prev[bestJ], start: from + prevStart[bestJ], end: from + bestJ };
}
