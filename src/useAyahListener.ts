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
const MIN_SCORE = 0.55;
/** En fazla bu kadar süre dinlenir. */
const MAX_LISTEN_MS = 20000;

export type ListenState =
  | { kind: 'idle' }
  | { kind: 'listening'; heard: string; best?: Match }
  | { kind: 'found'; heard: string; matches: Match[] }
  | { kind: 'notFound'; heard: string }
  | { kind: 'error'; message: string };

const ERROR_MESSAGES: Record<string, string> = {
  'not-allowed': 'Mikrofon veya konuşma tanıma izni verilmedi. Ayarlardan izin verip tekrar deneyin.',
  'service-not-allowed': 'Bu cihazda konuşma tanıma kullanılamıyor.',
  'language-not-supported': 'Bu cihaz Arapça konuşma tanımayı desteklemiyor.',
  network: 'İnternet bağlantısı gerekiyor. Bağlantınızı kontrol edin.',
  'audio-capture': 'Mikrofon açılamadı.',
};

export function useAyahListener(matcher: QuranMatcher | null) {
  const [state, setState] = useState<ListenState>({ kind: 'idle' });
  const finalText = useRef('');
  const heardText = useRef('');
  const finished = useRef(false);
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
    setState({ kind: 'listening', heard: heardText.current.trim(), best });
    const letters = heardText.current.replace(/\s/g, '').length;
    if (best && best.score >= CONFIDENT_SCORE && letters >= CONFIDENT_LETTERS) finish();
  });

  useSpeechRecognitionEvent('end', () => {
    if (!finished.current) finish();
  });

  useSpeechRecognitionEvent('error', (event) => {
    if (finished.current) return;
    // "no-speech": hiçbir şey duyulmadı. Diğer hatalar için açıklama gösteriyoruz.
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
    setState({ kind: 'listening', heard: '' });
    ExpoSpeechRecognitionModule.start({
      lang: 'ar-SA',
      interimResults: true,
      continuous: true,
      maxAlternatives: 1,
      addsPunctuation: false,
      iosTaskHint: 'dictation',
    });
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

  return { state, start, stop: finish, reset };
}
