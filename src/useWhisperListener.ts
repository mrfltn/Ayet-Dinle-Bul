import { useCallback, useEffect, useRef, useState } from 'react';
import { Match, QuranMatcher } from './quran/matcher';
import { ListenState, MAX_LISTEN_MS, MIN_SCORE } from './useAyahListener';
import { loadWhisper, MicRecorder, transcribe } from './engines/whisperWeb';

/** Bu kadar sesli (okunan) kısım toplanmadan ilk tanıma denenmez (saniye). */
const FIRST_WINDOW_S = 3;
/** Her tanımada en fazla son kaç saniyelik ses kullanılır (Whisper en fazla 30 sn işler). */
const WINDOW_S = 28;
/** İki tanıma arasında en az bu kadar yeni sesli kısım birikmeli (saniye). */
const STEP_S = 2.5;
const CONFIDENT_SCORE = 0.75;
const CONFIDENT_LETTERS = 18;
/** Aynı ayet art arda bu kadar turda en iyi tahmin çıkarsa sonuç kabul edilir. */
const STABLE_ROUNDS = 2;
const STABLE_SCORE = 0.65;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ties: aynı puanla uyan diğer ayetler (aynı cümle Kuran'da birden fazla yerde geçiyorsa) */
type Best = { match: Match; heard: string; letters: number; ambiguous: boolean; ties: Match[] };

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
  /** Ekranda gösterilen en iyi tahmin (kullanıcı tahmine dokunursa bu gösterilir) */
  const bestRef = useRef<Best | null>(null);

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
    bestRef.current = null;
    let lastHeard = '';
    let streak = { key: '', count: 0 };
    // Sessiz aralar sayılmaz: sadece okunan kısımların süresine bakıyoruz.
    let processedVoiced = 0;
    try {
      while (alive()) {
        const timeUp = Date.now() - startedAt >= MAX_LISTEN_MS;
        const finalPass = stopRequested.current || timeUp;
        const voiced = rec.voicedSeconds();
        const ready = voiced >= FIRST_WINDOW_S && voiced - processedVoiced >= STEP_S;
        if (!finalPass && !ready) {
          await sleep(300);
          continue;
        }
        if (voiced - processedVoiced >= 0.5) {
          processedVoiced = voiced;
          const text = await transcribe(asr, rec.voiced(WINDOW_S));
          if (!alive()) return;
          if (text) {
            lastHeard = text;
            const found = matcher.find(text, 3);
            const [m, second] = found;
            const letters = text.replace(/\s/g, '').length;
            if (m && letters >= 12) {
              // Aynı ifade Kuran'da birden fazla yerde geçiyorsa (ör. "فبأي آلاء ربكما تكذبان")
              // hangisi olduğunu anlamak için dinlemeye devam ederiz.
              const ambiguous = !!second && second.score >= m.score - 0.1;
              const ties = found.slice(1).filter((x) => x.score >= m.score - 0.03);
              const cand = { match: m, heard: text, letters, ambiguous, ties };
              if (better(best, cand)) best = cand;
              bestRef.current = best;

              // Aynı ayet art arda tahmin ediliyorsa (ve aynı puanla başka bir ayete de uymuyorsa) kabul et.
              // Hafızın okuyuşu yazıya biraz hatalı dökülse bile tahmin tutarlıysa doğrudur.
              const key = `${m.surah}:${m.ayah}`;
              const tie = !!second && second.score >= m.score - 0.03;
              streak = key === streak.key && m.score >= STABLE_SCORE && !tie ? { key, count: streak.count + 1 } : { key, count: m.score >= STABLE_SCORE && !tie ? 1 : 0 };
              const stable = streak.count >= STABLE_ROUNDS;

              // Kısa da olsa Kuran'da tek bir yere çok net uyuyorsa beklemeden gösteriyoruz.
              const clearlyUnique = m.score >= 0.85 && letters >= 12 && (!second || second.score <= m.score - 0.2);
              if ((m.score >= CONFIDENT_SCORE && letters >= CONFIDENT_LETTERS && !ambiguous) || clearlyUnique || stable) {
                best = cand;
                setState({ kind: 'listening', heard: text, best: m, startedAt });
                break;
              }
            }
            setState({ kind: 'listening', heard: text, best: best?.match, ties: best?.ties, startedAt });
          }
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

  /** Kullanıcı ekrandaki tahmine dokundu: beklemeden onu sonuç olarak göster. */
  const accept = useCallback(() => {
    const best = bestRef.current;
    if (!best || !matcher) return;
    run.current++;
    recorder.current?.stop();
    recorder.current = null;
    const matches = matcher.find(best.heard, 3).filter((m) => m.score >= MIN_SCORE);
    const first = matches.find((m) => m.surah === best.match.surah && m.ayah === best.match.ayah);
    setState({ kind: 'found', heard: best.heard, matches: first ? [first, ...matches.filter((m) => m !== first)] : [best.match, ...matches] });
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

  return { state, start, stop, reset, preload, accept };
}
