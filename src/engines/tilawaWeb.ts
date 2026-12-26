/**
 * Canlı takip motoru: Tilawa (github.com/yazinsai/tilawa, MIT lisanslı).
 *
 * Tilawa, okuyucuyu kelime kelime takip etmek için yapılmış, telefonda çalışan bir yapay zekâ.
 * Sesi 0,3 saniyelik parçalar halinde alır ve "şu an şu ayetin şu kelimesi okunuyor" der.
 * Model dosyaları (~40 MB) ve Kuran referansı uygulamanın kendi adresinden (public/tilawa) yüklenir.
 */

export type WordRef = { surah: number; ayah: number; word: number };
export type Position = {
  state: 'acquiring' | 'locked' | 'ambiguous' | 'lost';
  observed: { word: WordRef; confidence?: number }[];
  timeMs: number;
};

type Session = {
  subscribe(listener: (e: { type: string } & Partial<Position>) => void): () => void;
  pushAudio(samples: Float32Array, sampleRate: number): Promise<unknown>;
  end(): Promise<unknown>;
  dispose(): void;
};

export type TilawaEngine = {
  startFreeRecitation(): Session;
  /** Mushaf (Osmanlı hattı) kelimeleri, ayet sırasıyla: words[ayetSırası][kelime] */
  words: string[][];
};

let enginePromise: Promise<TilawaEngine> | null = null;
const progressListeners = new Set<(fraction: number) => void>();
let lastFraction = 0;

function baseUrl() {
  const path = window.location.pathname;
  return window.location.origin + path.slice(0, path.lastIndexOf('/') + 1);
}

/** Tilawa'yı bir kez yükler; sonraki çağrılar aynısını döndürür. */
export function loadTilawa(onProgress?: (fraction: number) => void): Promise<TilawaEngine> {
  if (onProgress) {
    progressListeners.add(onProgress);
    onProgress(lastFraction);
  }
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    const root = baseUrl();
    const assetBase = root + 'tilawa/';
    // Metro'nun bu dosyayı paketlemeye çalışmaması için içe aktarmayı çalışma anında yapıyoruz.
    const importUrl = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const [lib, reference] = await Promise.all([
      importUrl(root + 'vendor/tilawa.mjs'),
      fetch(assetBase + 'reference/ref-v6-45.json').then((r) => {
        if (!r.ok) throw new Error('Kuran referansı yüklenemedi');
        return r.json();
      }),
    ]);
    const tilawa = await lib.createTilawa({
      assetBase,
      reference,
      wasmPaths: assetBase + 'ort/',
      telemetry: false,
      onProgress: (p: { stage: string; fraction: number }) => {
        // İndirmenin çoğu model dosyaları; referans zaten yüklü.
        if (p.stage !== 'model') return;
        lastFraction = p.fraction;
        progressListeners.forEach((l) => l(p.fraction));
      },
    });
    lastFraction = 1;
    progressListeners.forEach((l) => l(1));
    progressListeners.clear();
    const dict: string[][] = reference.dict;
    // Bazı küçük tecvid işaretleri (ör. iklab mimi ۭ) birçok telefon yazı tipinde yok ve kutu olarak görünüyor;
    // kelimeyi değiştirmedikleri için ekranda göstermiyoruz.
    const clean = (w: string) => w.replace(/[\u06DF\u06E0\u06E2\u06E3\u06E8\u06EA-\u06ED]/g, '');
    const words: string[][] = (reference.packedAyahs as [number, number, number[]][]).map((a) => a[2].map((i) => clean(dict[i][0])));
    return { startFreeRecitation: () => tilawa.startFreeRecitation(), words };
  })();
  // Hata olursa bir sonraki denemede tekrar yüklemeyi deneyelim.
  enginePromise.catch(() => {
    enginePromise = null;
  });
  return enginePromise;
}
