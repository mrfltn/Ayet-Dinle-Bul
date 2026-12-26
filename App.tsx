import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { QuranData, QuranMatcher, Match } from './src/quran/matcher';
import { ListenState, MAX_LISTEN_MS, SURE_SCORE, useAyahListener } from './src/useAyahListener';
import { useWhisperListener } from './src/useWhisperListener';
import { useTilawaListener } from './src/useTilawaListener';
import { FollowView } from './src/FollowView';

/**
 * Web sürümü: ayeti bulma ve takip Tilawa ile. Tilawa yüklenemezse (ya da adrese ?engine=whisper
 * eklenirse) eski yöntem: Whisper ile bulma.
 */
function useWebListener(matcher: QuranMatcher | null) {
  const tilawa = useTilawaListener(matcher);
  const whisper = useWhisperListener(matcher);
  const forceWhisper = new URLSearchParams(window.location.search).get('engine') === 'whisper';
  return forceWhisper || tilawa.failed ? whisper : tilawa;
}

// iPhone uygulamasında (şimdilik) telefonun dikte özelliği.
const useListener = Platform.OS === 'web' ? useWebListener : useAyahListener;

const COLORS = {
  bg: '#EEEEEE',
  card: '#FFFFFF',
  accent: '#0048FF',
  text: '#0048FF',
  /** İkincil yazılar: aynı mavinin açık tonu */
  muted: '#5A82FF',
  /** Buton üzerindeki yazı */
  onAccent: '#FFFFFF',
  line: '#D6E0FF',
};

function useMatcher() {
  const [matcher, setMatcher] = useState<QuranMatcher | null>(null);
  useEffect(() => {
    // Kuran dizinini ilk ekran çizildikten sonra hazırlıyoruz ki açılış takılmasın.
    const id = setTimeout(() => {
      const data: QuranData = require('./src/data/quran.json');
      setMatcher(new QuranMatcher(data));
    }, 50);
    return () => clearTimeout(id);
  }, []);
  return matcher;
}

export default function App() {
  const matcher = useMatcher();
  const { state, start, stop, reset, preload, accept } = useListener(matcher);
  useEffect(() => {
    // Modeli butona basılmadan önce indirmeye başlıyoruz ki bekleme kısalsın.
    if (matcher) preload();
  }, [matcher, preload]);

  if (state.kind === 'following' && matcher) {
    return (
      <>
        <StatusBar style="dark" />
        <FollowView matcher={matcher} index={state.index} word={state.word} lost={state.lost} words={state.words} onStop={stop} />
      </>
    );
  }

  return (
    <View style={styles.container}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>Kuran Takip</Text>
        <Text style={styles.subtitle}>Okunan ayeti dinler, sure ve ayet numarasını bulur</Text>

        {state.kind === 'found' ? (
          <>
            <Results matches={state.matches} matcher={matcher!} />
            <Heard text={state.heard} />
          </>
        ) : (
          <View style={styles.center}>
            <ListenButton
              listening={state.kind === 'listening'}
              retry={state.kind === 'notFound' || state.kind === 'error'}
              disabled={!matcher || state.kind === 'loading'}
              onPress={state.kind === 'listening' ? stop : start}
            />
            <StatusText state={state} ready={!!matcher} matcher={matcher} onAccept={accept} />
          </View>
        )}

        {state.kind !== 'found' && (
          <View style={styles.footer}>
            <Text style={styles.tip}>Daha iyi bir sonuç için imama yakın bir noktada bulunun.</Text>
          </View>
        )}

        {state.kind === 'found' && (
          <Pressable style={styles.secondaryButton} onPress={reset}>
            <Text style={styles.secondaryButtonText}>Tekrar dinle</Text>
          </Pressable>
        )}
      </ScrollView>
    </View>
  );
}

function ListenButton(props: { listening: boolean; retry: boolean; disabled: boolean; onPress: () => void }) {
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!props.listening) {
      pulse.stopAnimation();
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.timing(pulse, { toValue: 1, duration: 1400, easing: Easing.out(Easing.ease), useNativeDriver: Platform.OS !== 'web' }),
    );
    loop.start();
    return () => loop.stop();
  }, [props.listening, pulse]);

  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.6] });
  const ringOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 0] });

  return (
    <View style={styles.buttonWrap}>
      {props.listening && (
        <Animated.View style={[styles.ring, { transform: [{ scale: ringScale }], opacity: ringOpacity }]} />
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.listening ? 'Dinlemeyi durdur' : props.retry ? 'Tekrar dinle' : 'Dinle'}
        disabled={props.disabled}
        onPress={props.onPress}
        style={({ pressed }) => [styles.button, (pressed || props.disabled) && { opacity: 0.7 }]}
      >
        {props.disabled ? (
          <ActivityIndicator color={COLORS.onAccent} />
        ) : (
          <Text style={[styles.buttonText, props.retry && { fontSize: 24, textAlign: 'center' }]}>
            {props.listening ? 'Durdur' : props.retry ? 'Tekrar\ndinle' : 'Dinle'}
          </Text>
        )}
      </Pressable>
    </View>
  );
}

function StatusText({ state, ready, matcher, onAccept }: { state: ListenState; ready: boolean; matcher: QuranMatcher | null; onAccept: () => void }) {
  if (!ready) return <Text style={styles.status}>Hazırlanıyor…</Text>;
  switch (state.kind) {
    case 'loading':
      return (
        <Text style={styles.status}>
          Yapay zekâ modeli indiriliyor… %{Math.round(state.progress * 100)}
          {'\n'}
          <Text style={styles.hint}>Sadece ilk seferde iner (yaklaşık 70 MB, Wi-Fi önerilir).</Text>
        </Text>
      );
    case 'idle':
      return <Text style={styles.status}>Butona basın ve telefonu okunan sese yaklaştırın.</Text>;
    case 'listening':
      return (
        <View style={styles.center}>
          <ListeningPhase since={state.startedAt} />
          {state.best && matcher && state.best.score >= 0.6 ? (
            // Dinleme sürerken o ana kadarki en iyi tahmini gösteriyoruz.
            <Pressable accessibilityRole="button" onPress={onAccept} style={({ pressed }) => [styles.guess, pressed && { opacity: 0.7 }]}>
              <Text style={styles.guessLabel}>
                {state.ties?.length ? 'Okunan kısım birkaç ayette aynen geçiyor' : 'Şu an en yakın tahmin'}
              </Text>
              {[state.best, ...(state.ties ?? [])].map((m) => (
                <Text key={`${m.surah}:${m.ayah}`} style={styles.guessText}>
                  {matcher.surahName(m.surah).tr} Suresi, {ayahLabel(m)}
                </Text>
              ))}
              <Text style={styles.guessAction}>
                {state.ties?.length ? 'Hangisi olduğunu anlamak için dinliyorum. Beklemek istemezseniz dokunun.' : 'Doğruysa dokunun, takibe başlayalım'}
              </Text>
            </Pressable>
          ) : (
            <Text style={styles.hint}>Ayet bitince "Durdur"a basabilirsiniz.</Text>
          )}
          <Heard text={state.heard} />
        </View>
      );
    case 'notFound':
      return (
        <View style={styles.center}>
          <Text style={styles.status}>
            {state.heard
              ? `${MAX_LISTEN_MS / 60000} dakika dinlendi ama ayet bulunamadı. "Tekrar dinle"ye basarak yeniden deneyin.`
              : 'Hiç ses duyulmadı. Telefonu sese yaklaştırıp "Tekrar dinle"ye basın.'}
          </Text>
          <Heard text={state.heard} />
        </View>
      );
    case 'error':
      return <Text style={[styles.status, { color: '#D93025' }]}>{state.message}</Text>;
    default:
      return null;
  }
}

function toArabicDigits(n: number) {
  return String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
}

// Her 30 saniyede bir değişen, hafifçe yanıp sönen dinleme yazıları
const PHASES = ['Dinleniyor…', 'Dinleme devam ediyor…', 'Biraz daha sürecek…', 'Tarama uzadı…'];
const PHASE_MS = MAX_LISTEN_MS / PHASES.length;

function ListeningPhase({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  const blink = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(blink, { toValue: 0.35, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== 'web' }),
        Animated.timing(blink, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.ease), useNativeDriver: Platform.OS !== 'web' }),
      ]),
    );
    loop.start();
    return () => {
      clearInterval(id);
      loop.stop();
    };
  }, [blink]);
  const phase = Math.min(PHASES.length - 1, Math.floor((now - since) / PHASE_MS));
  return <Animated.Text style={[styles.phase, { opacity: blink }]}>{PHASES[phase]}</Animated.Text>;
}

/** Telefonun duyduğu yazı. Neden bulunamadığını anlamak için gösteriyoruz. */
function Heard({ text }: { text: string }) {
  if (!text) return null;
  return (
    <View style={styles.heardBox}>
      <Text style={styles.heardLabel}>Telefonun duyduğu:</Text>
      <Text style={styles.heard}>{text}</Text>
    </View>
  );
}

function ayahLabel(m: Match) {
  return m.ayahEnd !== m.ayah ? `${m.ayah}-${m.ayahEnd}. ayetler` : `${m.ayah}. ayet`;
}

function Results({ matches, matcher }: { matches: Match[]; matcher: QuranMatcher }) {
  const [best, ...others] = matches;
  const surah = matcher.surahName(best.surah);
  const rows = useMemo(() => {
    const list = [];
    for (let a = best.ayah; a <= best.ayahEnd; a++) {
      const row = matcher.ayahRow(best.surah, a);
      if (row) list.push(row);
    }
    return list;
  }, [best, matcher]);

  return (
    <View>
      <View style={styles.card}>
        <Text style={styles.surahAr}>{surah.ar}</Text>
        <Text style={styles.surahTr}>
          {surah.tr} Suresi · {ayahLabel(best)}
        </Text>
        <Text style={styles.meta}>
          {best.surah}. sure · benzerlik %{Math.round(best.score * 100)}
        </Text>
        {best.score < SURE_SCORE && (
          <Text style={styles.unsure}>Emin değilim, en yakın tahmin bu. Daha uzun dinleyerek tekrar deneyebilirsiniz.</Text>
        )}
        {rows.map((row) => (
          <View key={row[1]} style={styles.ayahBlock}>
            <Text style={styles.arabic}>
              {row[2]} ﴿{toArabicDigits(row[1])}﴾
            </Text>
            <Text style={styles.meal}>{row[3]}</Text>
          </View>
        ))}
        <Text style={styles.source}>Meal: Diyanet İşleri</Text>
      </View>

      {others.length > 0 && (
        <View style={styles.others}>
          <Text style={styles.othersTitle}>Diğer olasılıklar</Text>
          {others.map((m) => (
            <Text key={`${m.surah}:${m.ayah}`} style={styles.otherItem}>
              {matcher.surahName(m.surah).tr} Suresi, {ayahLabel(m)} (%{Math.round(m.score * 100)})
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.bg },
  scroll: { padding: 24, paddingTop: 72, paddingBottom: 48, flexGrow: 1 },
  title: { color: COLORS.accent, fontSize: 32, fontWeight: '700', textAlign: 'center' },
  subtitle: { color: COLORS.muted, fontSize: 15, textAlign: 'center', marginTop: 6, marginBottom: 40 },
  center: { alignItems: 'center' },
  buttonWrap: { width: 220, height: 220, alignItems: 'center', justifyContent: 'center', marginVertical: 24 },
  ring: { position: 'absolute', width: 180, height: 180, borderRadius: 90, backgroundColor: COLORS.accent },
  button: {
    width: 180,
    height: 180,
    borderRadius: 90,
    backgroundColor: COLORS.accent,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: COLORS.accent,
    shadowOpacity: 0.25,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  buttonText: { color: COLORS.onAccent, fontSize: 30, fontWeight: '700' },
  status: { color: COLORS.text, fontSize: 16, textAlign: 'center', marginTop: 8, lineHeight: 22 },
  guess: { marginTop: 14, paddingVertical: 10, paddingHorizontal: 18, borderRadius: 14, backgroundColor: COLORS.card, borderWidth: 1, borderColor: COLORS.line },
  guessLabel: { color: COLORS.muted, fontSize: 12, textAlign: 'center' },
  guessAction: { color: COLORS.accent, fontSize: 13, textAlign: 'center', marginTop: 6 },
  guessText: { color: COLORS.text, fontSize: 18, fontWeight: '600', textAlign: 'center', marginTop: 2 },
  footer: { flexGrow: 1, justifyContent: 'flex-end', paddingTop: 32 },
  tip: { color: COLORS.text, opacity: 0.5, fontSize: 13, textAlign: 'center' },
  phase: { color: COLORS.accent, fontSize: 20, fontWeight: '600', textAlign: 'center', marginTop: 8 },
  hint: { color: COLORS.muted, fontSize: 13, textAlign: 'center', marginTop: 6 },
  heardBox: { marginTop: 20, alignSelf: 'stretch' },
  heardLabel: { color: COLORS.muted, fontSize: 13, textAlign: 'center' },
  heard: { color: COLORS.text, fontSize: 20, textAlign: 'center', marginTop: 6, writingDirection: 'rtl', lineHeight: 34 },
  unsure: { color: '#B26A00', fontSize: 14, textAlign: 'center', marginBottom: 8 },
  card: { backgroundColor: COLORS.card, borderRadius: 20, padding: 20, borderWidth: 1, borderColor: COLORS.line },
  surahAr: { color: COLORS.accent, fontSize: 28, textAlign: 'center' },
  surahTr: { color: COLORS.text, fontSize: 24, fontWeight: '700', textAlign: 'center', marginTop: 8 },
  meta: { color: COLORS.muted, fontSize: 13, textAlign: 'center', marginTop: 4, marginBottom: 12 },
  ayahBlock: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.line, paddingTop: 14, marginTop: 10 },
  arabic: { color: COLORS.text, fontSize: 26, lineHeight: 48, textAlign: 'right', writingDirection: 'rtl' },
  meal: { color: COLORS.muted, fontSize: 16, lineHeight: 23, marginTop: 10 },
  source: { color: COLORS.muted, fontSize: 12, marginTop: 14, textAlign: 'right' },
  others: { marginTop: 20 },
  othersTitle: { color: COLORS.muted, fontSize: 14, marginBottom: 6 },
  otherItem: { color: COLORS.text, fontSize: 15, marginBottom: 4 },
  secondaryButton: {
    marginTop: 28,
    alignSelf: 'center',
    borderColor: COLORS.accent,
    borderWidth: 1.5,
    borderRadius: 24,
    paddingHorizontal: 28,
    paddingVertical: 12,
  },
  secondaryButtonText: { color: COLORS.accent, fontSize: 17, fontWeight: '600' },
});
