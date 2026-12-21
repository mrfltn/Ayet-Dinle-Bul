import { useCallback, useEffect, useRef, useState } from 'react';
import { Match, QuranMatcher } from './quran/matcher';
import { ListenState, MAX_LISTEN_MS, MIN_SCORE } from './useAyahListener';
import { loadWhisper, MicRecorder, transcribe } from './engines/whisperWeb';

/** Bu kadar ses toplanmadan ilk tanıma denenmez (saniye). */
const FIRST_WINDOW_S = 5;
/** Her tanımada en fazla son kaç saniyelik ses kullanılır (Whisper en fazla 30 sn işler). */
const WINDOW_S = 28;
/** İki tanıma arasında en az bu kadar yeni ses birikmeli (saniye). */
const STEP_S = 3;
/** Bundan sessiz pencereler atlanır (Whisper sessizlikte uydurabiliyor). */
const SILENCE_LEVEL = 0.004;
const CONFIDENT_SCORE = 0.75;
const CONFIDENT_LETTERS = 18;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Best = { match: Match; heard: string; letters: number; ambiguous: boolean };

function better(a: Best | null, b: Best) {
  if (!a) return true;
  // Aynı ayet daha uzun bir yazıyla tekrar bulunduysa yenisi daha güvenilir.
  if (a.match.surah === b.match.surah && a.match.ayah === b.match.ayah) return b.letters >= a.letters || b.match.score > a.match.score;
  // Puanı yüksek olan; eşitse daha uzun yazıdan çıkan sonuç
  return b.match.score > a.match.score + 0.02 || (Math.abs(b.match.score - a.match.score) <= 0.02 && b.letters > a.letters);
}

export function useWhisperListener(matcher: QuranMatcher | null) {
  const [state, setState] = useState<ListenState>({ kind: 'idle' });
  const run = useRef(0);
  const recorder = useRef<MicRecorder | null>(null);
  const stopRequested = useRef(false);

  useEffect(() => () => recorder.current?.stop(), []);

  const start = useCallback(async () => {
    if (!matcher) return;
    const id = ++run.current;
    stopRequested.current = false;
    const alive = () => run.current === id;

    let asr;
    try {
      setState({ kind: 'loading', progress: 0 });
      asr = await loadWhisper(({ loaded, total }) => {
        if (alive() && total > 0) setState({ kind: 'loading', progress: loaded / total });
      });
    } catch (e) {
      if (alive()) setState({ kind: 'error', message: 'Yapay zekâ modeli yüklenemedi. İnternet bağlantınızı kontrol edip tekrar deneyin.' });
      console.error(e);
      return;
    }
    if (!alive()) return;

    const rec = new MicRecorder();
    try {
      await rec.start();
    } catch (e) {
      console.error(e);
      if (alive()) setState({ kind: 'error', message: 'Mikrofon açılamadı. Safari\'de mikrofon iznini verip tekrar deneyin.' });
      return;
    }
    recorder.current = rec;
    const startedAt = Date.now();
    setState({ kind: 'listening', heard: '', startedAt });

    let best: Best | null = null;
    let lastHeard = '';
    let processedAt = 0;
    try {
      while (alive()) {
        const timeUp = Date.now() - startedAt >= MAX_LISTEN_MS;
        const finalPass = stopRequested.current || timeUp;
        const ready = rec.seconds >= FIRST_WINDOW_S && rec.seconds - processedAt >= STEP_S;
        if (!finalPass && !ready) {
          await sleep(250);
          continue;
        }
        if (rec.seconds - processedAt >= 1 && rec.level(Math.min(WINDOW_S, rec.seconds)) > SILENCE_LEVEL) {
          processedAt = rec.seconds;
          const text = await transcribe(asr, rec.last(WINDOW_S));
          if (!alive()) return;
          if (text) {
            lastHeard = text;
            const [m, second] = matcher.find(text, 3);
            const letters = text.replace(/\s/g, '').length;
            if (m && letters >= 12) {
              // Aynı ifade Kuran'da birden fazla yerde geçiyorsa (ör. "فبأي آلاء ربكما تكذبان")
              // hangisi olduğunu anlamak için dinlemeye devam ederiz.
              const ambiguous = !!second && second.score >= m.score - 0.1;
              const cand = { match: m, heard: text, letters, ambiguous };
              if (better(best, cand)) best = cand;
              if (m.score >= CONFIDENT_SCORE && letters >= CONFIDENT_LETTERS && !ambiguous) {
                best = cand;
                setState({ kind: 'listening', heard: text, best: m, startedAt });
                break;
              }
            }
            setState({ kind: 'listening', heard: text, best: best?.match, startedAt });
          }
        } else {
          processedAt = rec.seconds;
        }
        if (finalPass) break;
      }
    } catch (e) {
      console.error(e);
      if (alive()) setState({ kind: 'error', message: 'Ses tanıma sırasında bir hata oluştu. Tekrar deneyin.' });
      rec.stop();
      return;
    }
    rec.stop();
    recorder.current = null;
    if (!alive()) return;

    if (best && best.match.score >= MIN_SCORE) {
      // En iyi sonucu veren yazıyla alternatifleri de çıkarıyoruz.
      const matches = matcher.find(best.heard, 3).filter((m) => m.score >= MIN_SCORE);
      setState({ kind: 'found', heard: best.heard, matches: matches.length ? matches : [best.match] });
    } else {
      setState({ kind: 'notFound', heard: lastHeard });
    }
  }, [matcher]);

  const stop = useCallback(() => {
    stopRequested.current = true;
  }, []);

  const reset = useCallback(() => {
    run.current++;
    recorder.current?.stop();
    recorder.current = null;
    setState({ kind: 'idle' });
  }, []);

  /** Modeli kullanıcı butona basmadan önce indirmeye başlar. */
  const preload = useCallback(() => {
    loadWhisper().catch(() => {});
  }, []);

  return { state, start, stop, reset, preload };
}
