/**
 * Tarayıcıda çalışan Kuran'a özel ses tanıma.
 *
 * Tarteel'in Kuran tilavetiyle eğitilmiş Whisper modelini (8-bit ONNX) transformers.js ile
 * doğrudan telefonda çalıştırır. Model ve kütüphane uygulamanın kendi adresinden yüklenir
 * (public/vendor ve public/models), ilk yüklemeden sonra tarayıcı önbelleğinde kalır.
 */

import { Chunk, collectVoiced, rms, voicedSeconds, voiceThreshold } from './voiced';

export const SAMPLE_RATE = 16000;
const KEEP_SECONDS = 180;

/**
 * Kullanılan model klasörü (public/models altında). "tiny" modeli "base"in yarısı boyutunda ve
 * yaklaşık 3 kat hızlı; denediğimiz hafız kayıtlarında aynı sonuçları verdi.
 * Adres çubuğuna ?model=base eklenerek büyük model denenebilir.
 */
function modelId() {
  const q = new URLSearchParams(window.location.search).get('model');
  return q === 'base' ? 'whisper-quran' : 'whisper-quran-tiny';
}

type Asr = (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string } | { text: string }[]>;

export type LoadProgress = { loaded: number; total: number };

let asrPromise: Promise<Asr> | null = null;
const progressListeners = new Set<(p: LoadProgress) => void>();
let lastProgress: LoadProgress | null = null;

function baseUrl() {
  // Expo web sürümü GitHub Pages'te /Ayet-Dinle-Bul/ altında yayınlanıyor.
  const path = window.location.pathname;
  return window.location.origin + path.slice(0, path.lastIndexOf('/') + 1);
}

/** Modeli bir kez yükler; sonraki çağrılar aynı modeli döndürür. */
export function loadWhisper(onProgress?: (p: LoadProgress) => void): Promise<Asr> {
  if (onProgress) {
    progressListeners.add(onProgress);
    if (lastProgress) onProgress(lastProgress);
  }
  if (asrPromise) return asrPromise;
  asrPromise = (async () => {
    const root = baseUrl();
    // Metro'nun bu dosyayı paketlemeye çalışmaması için içe aktarmayı çalışma anında yapıyoruz.
    const importUrl = new Function('u', 'return import(u)') as (u: string) => Promise<any>;
    const tf = await importUrl(root + 'vendor/transformers.min.js');
    tf.env.allowRemoteModels = false;
    tf.env.allowLocalModels = true;
    // Tam adres (http://...) verilirse kütüphane dosyaların varlığını kontrol etmeyip tokenizer'ı
    // atlıyor; bu yüzden sitenin kök yolunu (ör. /Ayet-Dinle-Bul/models/) veriyoruz.
    tf.env.localModelPath = new URL(root).pathname + 'models/';
    tf.env.backends.onnx.wasm.wasmPaths = root + 'vendor/';
    // GitHub Pages çok iş parçacığına izin vermediği için tek iş parçacığı kullanıyoruz.
    tf.env.backends.onnx.wasm.numThreads = 1;
    // Modeli ayrı bir iş parçacığında (worker) çalıştır: ana iş parçacığı kilitlenirse mikrofon sesi kaybolur.
    tf.env.backends.onnx.wasm.proxy = true;

    const files = new Map<string, LoadProgress>();
    const asr = await tf.pipeline('automatic-speech-recognition', modelId(), {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (e: { status: string; file?: string; loaded?: number; total?: number }) => {
        if (e.status !== 'progress' || !e.file) return;
        files.set(e.file, { loaded: e.loaded ?? 0, total: e.total ?? 0 });
        let loaded = 0;
        let total = 0;
        for (const f of files.values()) {
          loaded += f.loaded;
          total += f.total;
        }
        lastProgress = { loaded, total };
        progressListeners.forEach((l) => l({ loaded, total }));
      },
    });
    return asr as Asr;
  })();
  asrPromise.then(
    () => progressListeners.clear(),
    () => {
      asrPromise = null;
      lastProgress = null;
      progressListeners.clear();
    },
  );
  return asrPromise;
}

export async function transcribe(asr: Asr, audio: Float32Array): Promise<string> {
  const t = performance.now();
  const out = await asr(audio, { language: 'arabic', task: 'transcribe' });
  const text = (Array.isArray(out) ? out[0] : out).text.trim();
  console.info(`[ayet] ${(audio.length / SAMPLE_RATE).toFixed(1)} sn ses, tanıma ${Math.round(performance.now() - t)} ms: ${text}`);
  return text;
}

/** Mikrofondan 16 kHz tek kanallı ses toplar. */
// Ses iş parçacığında çalışan küçük kaydedici: gelen ses bloklarını ~0,1 sn'lik paketler halinde gönderir.
const WORKLET_SOURCE = `
class AyetRecorder extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(4096); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(4096); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor('ayet-recorder', AyetRecorder);
`;

export class MicRecorder {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private node: AudioNode | null = null;
  private chunks: Chunk[] = [];
  private length = 0;
  private droppedVoiced = 0;
  private threshold = Infinity;
  private listeners = new Set<(data: Float32Array) => void>();

  /** Yeni gelen her ses parçasını (16 kHz) dinler; dinlemeyi bırakmak için dönen fonksiyonu çağırın. */
  onChunk(listener: (data: Float32Array) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new Ctx();
    await this.ctx.resume();
    const source = this.ctx.createMediaStreamSource(this.stream);
    const rate = this.ctx.sampleRate;
    const onData = (input: Float32Array) => {
      const data = resample(input, rate, SAMPLE_RATE);
      this.chunks.push({ data, rms: rms(data) });
      this.length += data.length;
      this.listeners.forEach((l) => l(data));
      // Uzun takipte bellek dolmasın: son 3 dakikayı tutuyoruz.
      while (this.length - this.chunks[0].data.length > KEEP_SECONDS * SAMPLE_RATE) {
        const old = this.chunks.shift()!;
        this.length -= old.data.length;
        // Atılan sesli kısmı da sayıyoruz ki toplam sesli süre hep artsın.
        if (old.rms > this.threshold) this.droppedVoiced += old.data.length / SAMPLE_RATE;
      }
    };

    // Ses, tarayıcının ayrı ses iş parçacığında (AudioWorklet) toplanır; böylece yapay zekâ
    // çalışırken bile hiçbir parça kaybolmaz.
    if (this.ctx.audioWorklet) {
      const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'application/javascript' }));
      await this.ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const worklet = new AudioWorkletNode(this.ctx, 'ayet-recorder');
      worklet.port.onmessage = (e) => onData(e.data as Float32Array);
      source.connect(worklet);
      this.node = worklet;
    } else {
      const proc = this.ctx.createScriptProcessor(4096, 1, 1);
      proc.onaudioprocess = (e) => onData(e.inputBuffer.getChannelData(0));
      source.connect(proc);
      this.node = proc;
    }
    // Bazı tarayıcılar işlemcinin çalışması için çıkışa bağlı olmasını istiyor (çıkış sessiz).
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    this.node.connect(mute);
    mute.connect(this.ctx.destination);
  }

  /** Toplanan sesin uzunluğu (saniye) */
  get seconds() {
    return this.length / SAMPLE_RATE;
  }

  /** Son `seconds` saniyelik sesi döndürür. */
  last(seconds: number): Float32Array {
    const want = Math.min(this.length, Math.floor(seconds * SAMPLE_RATE));
    const out = new Float32Array(want);
    let pos = want;
    for (let i = this.chunks.length - 1; i >= 0 && pos > 0; i--) {
      const c = this.chunks[i].data;
      const take = Math.min(pos, c.length);
      out.set(c.subarray(c.length - take), pos - take);
      pos -= take;
    }
    return out;
  }

  /** Şimdiye kadar duyulan sesli (okunan) kısımların toplam süresi (saniye); hiç azalmaz */
  voicedSeconds(): number {
    this.threshold = voiceThreshold(this.chunks);
    return this.droppedVoiced + voicedSeconds(this.chunks, SAMPLE_RATE);
  }

  /** Sessiz aralar atılmış, en yeni sesli kısımlardan oluşan en fazla `seconds` saniyelik ses */
  voiced(seconds: number): Float32Array {
    return collectVoiced(this.chunks, seconds, SAMPLE_RATE);
  }

  /** Son `seconds` saniyedeki ortalama ses seviyesi (0..1) */
  level(seconds = 0.5): number {
    const a = this.last(seconds);
    if (!a.length) return 0;
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += a[i] * a[i];
    return Math.sqrt(sum / a.length);
  }

  stop() {
    this.node?.disconnect();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close();
    this.node = null;
    this.stream = null;
    this.ctx = null;
  }
}

function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return new Float32Array(input);
  // Basit ortalama alarak örnek sayısını düşürüyoruz (yüksek frekanslı gürültüyü de süzer).
  const ratio = from / to;
  const out = new Float32Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.min(input.length, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let k = a; k < b; k++) sum += input[k];
    out[i] = sum / (b - a);
  }
  return out;
}
