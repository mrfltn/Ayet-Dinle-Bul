import { useCallback, useEffect, useRef, useState } from 'react';
import { Match, QuranMatcher } from './quran/matcher';
import { ListenState, MAX_LISTEN_MS } from './useAyahListener';
import { MicRecorder, SAMPLE_RATE } from './engines/whisperWeb';
import { loadTilawa, Position, TilawaEngine } from './engines/tilawaWeb';

/** Takip en fazla bu kadar sürer (pil için) */
const FOLLOW_MAX_MS = 45 * 60 * 1000;
/** Tahmini ekranda göstermek için o ayetten en az bu kadar kelime duyulmuş olmalı */
const GUESS_MIN_WORDS = 3;
/** "Telefonun duyduğu" kutusunda gösterilen son kelime sayısı */
const HEARD_WORDS = 8;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Candidate = { index: number; word: number; match: Match };

/**
 * Ayeti bulma ve canlı takip, ikisi de Tilawa ile (web sürümü).
 *
 * Mikrofon sesi 0,3 saniyelik parçalar halinde Tilawa'ya verilir. Tilawa okunan yerden emin olunca
 * ("locked") takip ekranı açılır ve aynı dinleme kesintisiz sürer. Emin olana kadar en yakın
 * tahminler ekranda gösterilir; kullanıcı tahmine dokunarak beklemeden takibe geçebilir.
 */
export function useTilawaListener(matcher: QuranMatcher | null) {
  const [state, setState] = useState<ListenState>({ kind: 'idle' });
  /** Tilawa yüklenemediyse uygulama eski yönteme (Whisper) geçer. */
  const [failed, setFailed] = useState(false);
  const run = useRef(0);
  const recorder = useRef<MicRecorder | null>(null);
  const stopRequested = useRef(false);
  const acceptRequested = useRef(false);
  const guessRef = useRef<Candidate[]>([]);

  useEffect(() => () => recorder.current?.stop(), []);

  const start = useCallback(async () => {
    if (!matcher) return;
    const id = ++run.current;
    stopRequested.current = false;
    acceptRequested.current = false;
    guessRef.current = [];
    const alive = () => run.current === id;

    let engine: TilawaEngine;
    try {
      setState({ kind: 'loading', progress: 0 });
      engine = await loadTilawa((f) => {
        if (alive()) setState({ kind: 'loading', progress: f });
      });
    } catch (e) {
      console.error('Tilawa yüklenemedi', e);
      if (!alive()) return;
      setFailed(true);
      setState({ kind: 'error', message: 'Yapay zekâ modeli yüklenemedi. İnternet bağlantınızı kontrol edip tekrar deneyin.' });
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

    const toCandidate = (c: Position['observed'][number]): Candidate | null => {
      const index = matcher.indexOf(c.word.surah, c.word.ayah);
      if (index < 0) return null;
      const match = { surah: c.word.surah, ayah: c.word.ayah, ayahEnd: c.word.ayah, score: Math.max(0.6, c.confidence ?? 0.6) };
      return { index, word: Math.max(0, c.word.word - 1), match };
    };
    const heardOf = (c: Candidate) => engine.words[c.index].slice(Math.max(0, c.word + 1 - HEARD_WORDS), c.word + 1).join(' ');

    let phase = 'search' as 'search' | 'follow';
    let cur = null as Candidate | null;
    let lost = false;
    let lastLogged = -1;
    const publishFollow = () => {
      if (!cur) return;
      if (cur.index !== lastLogged) {
        lastLogged = cur.index;
        console.debug('[takip] ayet', cur.match.ayah, performance.now());
      }
      setState({ kind: 'following', index: cur.index, word: cur.word, heard: heardOf(cur), lost, words: engine.words });
    };
    const beginFollow = (c: Candidate) => {
      phase = 'follow';
      cur = c;
      lost = false;
      publishFollow();
    };

    const session = engine.startFreeRecitation();
    session.subscribe((e) => {
      if (e.type !== 'position' || !alive() || stopRequested.current) return;
      const p = e as Position;
      const cands = p.observed.map(toCandidate).filter((c): c is Candidate => !!c);

      if (phase === 'search') {
        if (p.state === 'locked' && cands[0]) {
          beginFollow(cands[0]);
          return;
        }
        // Henüz emin değil: aynı kısım birkaç ayette geçiyor olabilir. Tahminleri gösteriyoruz.
        const seen = new Set<number>();
        const guesses = cands.filter((c) => !seen.has(c.index) && seen.add(c.index)).slice(0, 3);
        if (!guesses.length || guesses[0].word + 1 < GUESS_MIN_WORDS) return;
        guessRef.current = guesses;
        setState({
          kind: 'listening',
          heard: heardOf(guesses[0]),
          best: guesses[0].match,
          ties: guesses.slice(1).map((g) => g.match),
          startedAt,
        });
        return;
      }

      // Takip: Tilawa emin değilse şu anki yere en yakın adayı seçiyoruz.
      if (p.state === 'lost') {
        lost = true;
        publishFollow();
        return;
      }
      const at = cur!.index;
      const pick = cands.find((c) => p.state === 'locked' || (c.index >= at - 2 && c.index <= at + 6));
      if (!pick) return;
      cur = pick;
      lost = false;
      publishFollow();
    });
    const unsubscribe = rec.onChunk((data) => {
      session.pushAudio(data, SAMPLE_RATE).catch((err) => console.error('[tilawa] ses hatası', err));
    });

    try {
      while (alive() && !stopRequested.current) {
        await sleep(200);
        if (phase === 'search') {
          if (acceptRequested.current && guessRef.current[0]) beginFollow(guessRef.current[0]);
          else if (Date.now() - startedAt >= MAX_LISTEN_MS) break;
        } else if (Date.now() - startedAt >= FOLLOW_MAX_MS) break;
      }
    } finally {
      unsubscribe();
      session.dispose();
      rec.stop();
      if (recorder.current === rec) recorder.current = null;
    }
    if (!alive()) return;

    if (phase === 'follow' && cur) {
      // Takip bitince son okunan ayetin kartını gösteriyoruz.
      const c: Candidate = cur;
      setState({ kind: 'found', heard: heardOf(c), matches: [{ ...c.match, score: 1 }] });
      return;
    }
    const guesses = guessRef.current;
    if (guesses.length) setState({ kind: 'found', heard: heardOf(guesses[0]), matches: guesses.map((g) => g.match) });
    else setState({ kind: 'notFound', heard: '' });
  }, [matcher]);

  /** Kullanıcı ekrandaki tahmine dokundu: beklemeden takibe geç. */
  const accept = useCallback(() => {
    acceptRequested.current = true;
  }, []);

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
    loadTilawa().catch(() => {});
  }, []);

  return { state, start, stop, reset, preload, accept, failed };
}
