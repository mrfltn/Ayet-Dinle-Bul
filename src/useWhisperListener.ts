import { useCallback, useEffect, useRef, useState } from 'react';
import { Match, QuranMatcher } from './quran/matcher';
import { ListenState, MAX_LISTEN_MS, MIN_SCORE } from './useAyahListener';
import { loadWhisper, MicRecorder, SAMPLE_RATE, transcribe } from './engines/whisperWeb';
import { loadTilawa, Position, TilawaEngine } from './engines/tilawaWeb';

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

/** Canlı takipte her tanımada kullanılan son sesli kısım (kısa = daha güncel ve hızlı) */
const FOLLOW_WINDOW_S = 12;
const FOLLOW_STEP_S = 2;
const FOLLOW_SCORE = 0.6;
/** Takipte bu kadar tur üst üste yer bulunamazsa okuyucu başka yere geçmiş olabilir */
const FOLLOW_MISSES = 3;
/** Başlangıçta varsayılan okuma hızı (boşluksuz harf / sesli saniye); takipte öğrenilir */
const DEFAULT_RATE = 6;
/** Son tanımadan sonra en fazla bu kadar sesli saniye tahminle ilerlenir */
const MAX_AHEAD_S = 10;
/** Tahmin bu kadar harften az gerideyse üçgen geri gitmez, bekler */
const BACKSTEP_LETTERS = 10;
/** Takip en fazla bu kadar sürer (pil için) */
const FOLLOW_MAX_MS = 45 * 60 * 1000;

/** Tilawa takibe başlarken son bu kadar saniyelik sesi de dinler (yeri hemen bulsun diye). */
const TILAWA_PREROLL_S = 20;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** ties: aynı puanla uyan diğer ayetler (aynı cümle Kuran'da birden fazla yerde geçiyorsa) */
type Best = { match: Match; heard: string; letters: number; ambiguous: boolean; ties: Match[]; voicedAt: number };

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
  /** Kullanıcı tahmine dokundu: aramayı bitirip takibe geç */
  const acceptRequested = useRef(false);

  useEffect(() => () => recorder.current?.stop(), []);

  /**
   * Canlı takip (Tilawa ile): ses 0,3 saniyelik parçalar halinde Tilawa'ya verilir, o da
   * okunan ayeti ve kelimeyi anında söyler. Okuyucu susunca üçgen de bekler.
   */
  const followTilawa = useCallback(
    async (rec: MicRecorder, engine: TilawaEngine, best: Best, alive: () => boolean) => {
      if (!matcher) return;
      let index = matcher.indexOf(best.match.surah, best.match.ayahEnd);
      let word = 0;
      let lost = false;
      let lastLogged = -1;
      const publish = () => {
        if (index !== lastLogged) {
          lastLogged = index;
          console.debug('[takip] ayet', matcher.rowAt(index)[1], performance.now());
        }
        setState({ kind: 'following', index, word, heard: best.heard, lost, words: engine.words });
      };
      publish();

      const session = engine.startFreeRecitation();
      session.subscribe((e) => {
        if (e.type !== 'position' || !alive() || stopRequested.current) return;
        const p = e as Position;
        if (p.state === 'lost') {
          lost = true;
          publish();
          return;
        }
        // Tilawa emin değilse (aynı cümle birkaç yerde geçiyorsa) şu anki yere en yakın adayı seçiyoruz.
        let pick: { idx: number; word: number } | null = null;
        for (const c of p.observed) {
          const idx = matcher.indexOf(c.word.surah, c.word.ayah);
          if (idx < 0) continue;
          const near = idx >= index - 2 && idx <= index + 6;
          if (p.state === 'locked' || near) {
            pick = { idx, word: c.word.word - 1 };
            break;
          }
        }
        if (!pick) return;
        index = pick.idx;
        word = Math.max(0, pick.word);
        lost = false;
        publish();
      });
      const push = (data: Float32Array) => {
        session.pushAudio(data, SAMPLE_RATE).catch((err) => console.error('[tilawa] ses hatası', err));
      };
      // Önce son birkaç saniyeyi veriyoruz ki Tilawa okuyucunun yerini hemen bulsun.
      push(rec.last(TILAWA_PREROLL_S));
      const unsubscribe = rec.onChunk(push);

      const startedAt = Date.now();
      while (alive() && !stopRequested.current && Date.now() - startedAt < FOLLOW_MAX_MS) await sleep(300);
      unsubscribe();
      session.dispose();
      rec.stop();
      recorder.current = null;
      if (!alive()) return;
      const row = matcher.rowAt(index);
      setState({ kind: 'found', heard: best.heard, matches: [{ surah: row[0], ayah: row[1], ayahEnd: row[1], score: 1 }] });
    },
    [matcher],
  );

  /**
   * Canlı takip: okuyucu ilerledikçe hangi ayette ve kelimede olduğunu bulur.
   * Sadece bulunan yerin biraz öncesi ve sonrasına bakar; bulamazsa bütün Kuran'da arar.
   */
  const follow = useCallback(
    async (rec: MicRecorder, asr: Awaited<ReturnType<typeof loadWhisper>>, best: Best, alive: () => boolean) => {
      if (!matcher) return;
      /*
       * Zamanlama: Yapay zekâ sesi birkaç saniye geç yazıya döker. Bu yüzden üçgen tanımayı beklemez:
       * - Her tanıma sonucu, o sesin kaydedildiği anda okuyucunun nerede olduğunu söyler (çapa).
       * - O andan beri ne kadar SESLİ süre geçtiyse, okuyucunun hızıyla çarpıp ileri tahmin ederiz.
       *   Okuyucu durunca sesli süre artmaz, üçgen de durur.
       * - Yeni tanıma geldikçe çapa ve okuma hızı düzeltilir.
       */
      let index = matcher.indexOf(best.match.surah, best.match.ayahEnd);
      const first = matcher.locate(best.heard, index - 2, index + 2);
      let anchor = {
        letter: first && first.score >= FOLLOW_SCORE ? first.letter : matcher.ayahLetter(index),
        voiced: best.voicedAt,
        index: first && first.score >= FOLLOW_SCORE ? first.index : index,
      };
      let rate = DEFAULT_RATE;
      let rateSamples = 0;
      let shown = anchor.letter;
      let heard = best.heard;
      let misses = 0;
      let lost = false;

      let lastLogged = -1;
      const publish = () => {
        const voicedNow = rec.voicedSeconds();
        const ahead = Math.min(MAX_AHEAD_S, Math.max(0, voicedNow - anchor.voiced));
        // Çapanın en fazla 3 ayet ötesine kadar tahmin ediyoruz.
        const limit = matcher.ayahLetter(Math.min(matcher.ayahTotal, anchor.index + 3)) - 1;
        const est = Math.min(limit, anchor.letter + (lost ? 0 : rate * ahead));
        if (est >= shown || shown - est > BACKSTEP_LETTERS) shown = est;
        const pos = matcher.positionAt(shown);
        if (pos.index !== lastLogged) {
          lastLogged = pos.index;
          console.debug('[takip] ayet', matcher.rowAt(pos.index)[1], performance.now());
        }
        setState({ kind: 'following', index: pos.index, word: pos.word, heard, lost });
      };
      publish();
      const ticker = setInterval(() => {
        if (alive() && !stopRequested.current) publish();
      }, 200);

      const startedAt = Date.now();
      let processedVoiced = rec.voicedSeconds();
      try {
        while (alive() && !stopRequested.current && Date.now() - startedAt < FOLLOW_MAX_MS) {
          const voiced = rec.voicedSeconds();
          if (voiced - processedVoiced < FOLLOW_STEP_S) {
            await sleep(200);
            continue;
          }
          processedVoiced = voiced;
          const voicedAt = voiced;
          const text = await transcribe(asr, rec.voiced(FOLLOW_WINDOW_S));
          if (!alive() || stopRequested.current) break;
          if (!text) continue;
          heard = text;
          const cur = matcher.positionAt(shown).index;
          const r = matcher.locate(text, cur - 3, cur + 6);
          // Geri gitmeyi en fazla bir ayetle sınırlıyoruz (okuyucu bazen bir öncekini tekrar eder).
          if (r && r.score >= FOLLOW_SCORE && r.index >= cur - 1) {
            // Okuma hızını iki çapa arasından öğren (sesli saniye başına harf).
            const dv = voicedAt - anchor.voiced;
            const dl = r.letter - anchor.letter;
            if (dv >= 1.5 && dl > 0) {
              const observed = Math.max(1.5, Math.min(15, dl / dv));
              rate = rateSamples === 0 ? observed : rate * 0.6 + observed * 0.4;
              rateSamples++;
            }
            anchor = { letter: r.letter, voiced: voicedAt, index: r.index };
            misses = 0;
            lost = false;
          } else if (++misses >= FOLLOW_MISSES) {
            // Okuyucu başka bir yere geçmiş olabilir: bütün Kuran'da ara.
            const [g, second] = matcher.find(text, 2);
            const letters = text.replace(/\s/g, '').length;
            if (g && g.score >= CONFIDENT_SCORE && letters >= 15 && (!second || second.score < g.score - 0.05)) {
              const gi = matcher.indexOf(g.surah, g.ayahEnd);
              const r2 = matcher.locate(text, gi - 2, gi + 1);
              anchor = { letter: r2 ? r2.letter : matcher.ayahLetter(gi), voiced: voicedAt, index: r2 ? r2.index : gi };
              shown = anchor.letter;
              misses = 0;
              lost = false;
            } else lost = true;
          }
          publish();
        }
      } catch (e) {
        console.error(e);
      }
      clearInterval(ticker);
      rec.stop();
      recorder.current = null;
      if (!alive()) return;
      // Takip bitince son okunan ayetin kartını gösteriyoruz.
      const row = matcher.rowAt(matcher.positionAt(shown).index);
      setState({ kind: 'found', heard, matches: [{ surah: row[0], ayah: row[1], ayahEnd: row[1], score: 1 }] });
    },
    [matcher],
  );

  const start = useCallback(async () => {
    if (!matcher) return;
    const id = ++run.current;
    stopRequested.current = false;
    acceptRequested.current = false;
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
    console.debug('[takip] mikrofon açıldı', performance.now());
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
        if (acceptRequested.current) break;
        const finalPass = stopRequested.current || timeUp;
        const voiced = rec.voicedSeconds();
        const ready = voiced >= FIRST_WINDOW_S && voiced - processedVoiced >= STEP_S;
        if (!finalPass && !ready) {
          await sleep(300);
          continue;
        }
        if (voiced - processedVoiced >= 0.5) {
          processedVoiced = voiced;
          const voicedAt = voiced;
          const text = await transcribe(asr, rec.voiced(WINDOW_S));
          if (!alive()) return;
          if (acceptRequested.current) break;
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
              const cand = { match: m, heard: text, letters, ambiguous, ties, voicedAt };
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
    if (!alive()) {
      rec.stop();
      return;
    }

    // Ayet bulunduysa (kendiliğinden ya da kullanıcı tahmine dokunduysa) canlı takibe geç.
    const accepted = !stopRequested.current && best && (acceptRequested.current || best.match.score >= MIN_SCORE) && Date.now() - startedAt < MAX_LISTEN_MS;
    if (accepted && best) {
      // Takip için Tilawa'yı kullanıyoruz; yüklenemezse eski yönteme (Whisper ile tahmin) dönüyoruz.
      let engine: TilawaEngine | null = null;
      try {
        engine = await loadTilawa();
      } catch (e) {
        console.error('Tilawa yüklenemedi', e);
      }
      if (!alive()) {
        rec.stop();
        return;
      }
      if (engine) await followTilawa(rec, engine, best, alive);
      else await follow(rec, asr, best, alive);
      return;
    }

    rec.stop();
    recorder.current = null;
    if (best && best.match.score >= MIN_SCORE) {
      // En iyi sonucu veren yazıyla alternatifleri de çıkarıyoruz.
      const matches = matcher.find(best.heard, 3).filter((m) => m.score >= MIN_SCORE);
      setState({ kind: 'found', heard: best.heard, matches: matches.length ? matches : [best.match] });
    } else {
      setState({ kind: 'notFound', heard: lastHeard });
    }
  }, [matcher, follow, followTilawa]);

  /** Kullanıcı ekrandaki tahmine dokundu: beklemeden onu sonuç olarak göster. */
  const accept = useCallback(() => {
    const best = bestRef.current;
    if (!best || !matcher) return;
    acceptRequested.current = true;
    // Takip ekranını hemen açıyoruz; arama turu bitince takip kaldığı yerden sürer.
    const index = matcher.indexOf(best.match.surah, best.match.ayahEnd);
    setState({ kind: 'following', index, word: 0, heard: best.heard, lost: false });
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
    // Takip motorunu da (Tilawa) ayet bulma modeli bittikten sonra arkadan indiriyoruz.
    loadWhisper()
      .then(() => loadTilawa())
      .catch(() => {});
  }, []);

  return { state, start, stop, reset, preload, accept };
}
