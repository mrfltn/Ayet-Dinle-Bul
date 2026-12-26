import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import { Match, QuranMatcher } from './quran/matcher';

/** Bu puanın üstünde ve yeterince uzun bir yazıda dinlemeyi erken bitiririz. */
const CONFIDENT_SCORE = 0.8;
const CONFIDENT_LETTERS = 18;
/** Bu puanın altındaki eşleşmeler "bulunamadı" sayılır. */
export const MIN_SCORE = 0.5;
/** Bu puanın altındaki sonuçlar "emin değilim" etiketiyle gösterilir. */
export const SURE_SCORE = 0.7;
/** En fazla bu kadar süre dinlenir. Camide kelimeler arası 10-15 sn olabildiği için 2 dakika. */
export const MAX_LISTEN_MS = 120000;

export type ListenState =
  | { kind: 'idle' }
  | { kind: 'loading'; progress: number }
  | { kind: 'listening'; heard: string; best?: Match; ties?: Match[]; startedAt: number }
  | { kind: 'found'; heard: string; matches: Match[] }
  /** Canlı takip: index = okunan ayetin genel sırası, word = o ayette okunan kelime */
  | { kind: 'following'; index: number; word: number; heard: string; lost: boolean; words?: string[][] }
  | { kind: 'notFound'; heard: string }
  | { kind: 'error'; message: string };

const ERROR_MESSAGES: Record<string, string> = {
  'not-allowed': 'Mikrofon veya konuşma tanıma izni verilmedi. Ayarlardan izin verip tekrar deneyin.',
  'service-not-allowed': 'Bu cihazda konuşma tanıma kullanılamıyor. iPhone\'da Ayarlar > Genel > Klavye > Dikte\'yi açın.',
  'language-not-supported': 'Bu cihaz Arapça konuşma tanımayı desteklemiyor.',
  network: 'İnternet bağlantısı gerekiyor. Bağlantınızı kontrol edin.',
  'audio-capture': 'Mikrofon açılamadı.',
};

function startRecognizer() {
  ExpoSpeechRecognitionModule.start({
    lang: 'ar-SA',
    interimResults: true,
    continuous: true,
    maxAlternatives: 1,
    addsPunctuation: false,
    iosTaskHint: 'dictation',
  });
}

export function useAyahListener(matcher: QuranMatcher | null) {
  const [state, setState] = useState<ListenState>({ kind: 'idle' });
  /** Kesinleşmiş (artık değişmeyecek) duyulan yazı */
  const finalText = useRef('');
  /** finalText + henüz kesinleşmemiş son parça */
  const heardText = useRef('');
  const finished = useRef(true);
  const startedAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    if (timer.current) clearTimeout(timer.current);
    ExpoSpeechRecognitionModule.abort();
    const heard = heardText.current.trim();
    const matches = matcher ? matcher.find(heard).filter((m) => m.score >= MIN_SCORE) : [];
    setState(matches.length ? { kind: 'found', heard, matches } : { kind: 'notFound', heard });
  }, [matcher]);

  useSpeechRecognitionEvent('result', (event) => {
    if (finished.current) return;
    const transcript = event.results[0]?.transcript ?? '';
    if (event.isFinal) finalText.current += ' ' + transcript;
    heardText.current = event.isFinal ? finalText.current : finalText.current + ' ' + transcript;
    const best = matcher?.find(heardText.current, 1)[0];
    setState({ kind: 'listening', heard: heardText.current.trim(), best, startedAt: startedAt.current });
    const letters = heardText.current.replace(/\s/g, '').length;
    if (best && best.score >= CONFIDENT_SCORE && letters >= CONFIDENT_LETTERS) finish();
  });

  // Telefon/tarayıcı, okuyucu durakladığında (sessizlikte) tanımayı kendiliğinden kapatabiliyor.
  // Süre dolmadıysa duyulanları saklayıp dinlemeye kaldığımız yerden devam ediyoruz.
  useSpeechRecognitionEvent('end', () => {
    if (finished.current) return;
    finalText.current = heardText.current;
    if (Date.now() - startedAt.current < MAX_LISTEN_MS - 1000) {
      try {
        startRecognizer();
        return;
      } catch {
        // yeniden başlatılamadıysa duyulanlarla aramaya geç
      }
    }
    finish();
  });

  useSpeechRecognitionEvent('error', (event) => {
    if (finished.current) return;
    // "no-speech": bir süre ses duyulmadı; ardından gelen "end" ile dinlemeye devam ediyoruz.
    if (event.error === 'no-speech' || event.error === 'aborted') return;
    finished.current = true;
    if (timer.current) clearTimeout(timer.current);
    setState({ kind: 'error', message: ERROR_MESSAGES[event.error] ?? `Bir hata oluştu (${event.error}).` });
  });

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const start = useCallback(async () => {
    const perm = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!perm.granted) {
      setState({ kind: 'error', message: ERROR_MESSAGES['not-allowed'] });
      return;
    }
    finalText.current = '';
    heardText.current = '';
    finished.current = false;
    startedAt.current = Date.now();
    setState({ kind: 'listening', heard: '', startedAt: startedAt.current });
    startRecognizer();
    timer.current = setTimeout(finish, MAX_LISTEN_MS);
  }, [finish]);

  const reset = useCallback(() => {
    if (!finished.current) {
      finished.current = true;
      ExpoSpeechRecognitionModule.abort();
    }
    if (timer.current) clearTimeout(timer.current);
    setState({ kind: 'idle' });
  }, []);

  return { state, start, stop: finish, reset, preload: () => {}, accept: finish };
}
