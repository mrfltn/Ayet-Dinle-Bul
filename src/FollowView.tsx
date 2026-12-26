import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, LayoutRectangle, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { QuranMatcher } from './quran/matcher';

const C = {
  bg: '#EEEEEE',
  page: '#FBFBF7',
  blue: '#0048FF',
  muted: '#5A82FF',
  line: '#D6E0FF',
  onBlue: '#FFFFFF',
  pointer: 'rgba(76, 175, 80, 0.65)',
  medal: '#8A8A1E',
};
const NATIVE = Platform.OS !== 'web';

function toArabicDigits(n: number) {
  return String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);
}

/** Ekranda gösterilen kelime: durak işaretleri (ۖ ۗ ...) önceki kelimeye eklenir. */
type DisplayWord = { text: string; firstToken: number; lastToken: number };

function displayWords(text: string): DisplayWord[] {
  const out: DisplayWord[] = [];
  text
    .split(/\s+/)
    .filter(Boolean)
    .forEach((t, k) => {
      const hasLetter = /[\u0621-\u064A]/.test(t);
      if (!hasLetter && out.length) {
        out[out.length - 1].text += ' ' + t;
        out[out.length - 1].lastToken = k;
      } else out.push({ text: t, firstToken: k, lastToken: k });
    });
  return out;
}

type Props = {
  matcher: QuranMatcher;
  index: number;
  word: number;
  lost: boolean;
  /** Varsa mushaf (Osmanlı hattı) kelimeleri; takip motoru kelime sırasını bunlara göre verir. */
  words?: string[][];
  onStop: () => void;
};

/** Ekranda aynı anda gösterilen ayet aralığı (uzun surelerde hız için) */
const BEFORE = 8;
const AFTER = 40;

/**
 * Canlı takip ekranı: sure mushaf gibi kesintisiz satırlar halinde gösterilir. Yarı saydam yeşil
 * üçgen okunan kelimenin altında durur ve okumayla birlikte ilerler; sayfa da yavaşça akar.
 */
export function FollowView({ matcher, index, word, lost, words, onStop }: Props) {
  const { height } = useWindowDimensions();
  const current = matcher.rowAt(index);
  const surahNo = current[0];
  const surah = matcher.surahName(surahNo);
  const firstOfSurah = useMemo(() => matcher.indexOf(surahNo, 1), [matcher, surahNo]);
  const lastOfSurah = firstOfSurah + surah.ayahCount - 1;

  // Gösterilen aralık: okunan yer kenarlara yaklaşınca kaydırılır (her adımda değişip sayfa zıplamasın).
  const [range, setRange] = useState(() => ({
    from: Math.max(firstOfSurah, index - BEFORE),
    to: Math.min(lastOfSurah, index + AFTER),
  }));
  useEffect(() => {
    const outside = index < range.from || index > range.to;
    const nearEnd = index > range.to - 10 && range.to < lastOfSurah;
    if (outside || nearEnd) {
      setRange({ from: Math.max(firstOfSurah, index - BEFORE), to: Math.min(lastOfSurah, index + AFTER) });
    }
  }, [index, range, firstOfSurah, lastOfSurah]);

  const ayahs = useMemo(() => {
    const list = [];
    for (let i = range.from; i <= range.to; i++) {
      const row = matcher.rowAt(i);
      const mushaf = words?.[i];
      list.push({
        index: i,
        number: row[1],
        words: mushaf ? mushaf.map((text, k) => ({ text, firstToken: k, lastToken: k })) : displayWords(row[2]),
      });
    }
    return list;
  }, [matcher, range, words]);

  // Okunan kelimenin ekrandaki yeri
  const layouts = useRef(new Map<string, LayoutRectangle>());
  const [layoutVersion, setLayoutVersion] = useState(0);
  const currentWord = useMemo(() => {
    const a = ayahs.find((x) => x.index === index);
    if (!a) return null;
    const k = a.words.findIndex((w) => word <= w.lastToken);
    return `${index}:${k < 0 ? a.words.length - 1 : k}`;
  }, [ayahs, index, word]);

  const pointerX = useRef(new Animated.Value(-100)).current;
  const pointerY = useRef(new Animated.Value(-100)).current;
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const placed = useRef(false);

  useEffect(() => {
    if (!currentWord) return;
    const l = layouts.current.get(currentWord);
    if (!l) return;
    const x = l.x + l.width / 2 - POINTER_W / 2;
    const y = l.y + l.height - POINTER_H * 0.75;
    if (!placed.current) {
      pointerX.setValue(x);
      pointerY.setValue(y);
      placed.current = true;
    } else {
      Animated.parallel([
        Animated.timing(pointerX, { toValue: x, duration: 350, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
        Animated.timing(pointerY, { toValue: y, duration: 350, easing: Easing.out(Easing.quad), useNativeDriver: NATIVE }),
      ]).start();
    }
    // Okunan satır ekranın üst üçte birinde kalsın; sayfa yumuşakça akar.
    scroll.current?.scrollTo({ y: Math.max(0, l.y + PAGE_PADDING - height * 0.3), animated: true });
  }, [currentWord, layoutVersion, height, pointerX, pointerY]);

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.liveRow}>
          <LiveDot />
          <Text style={styles.liveText}>{lost ? 'Okunan yer aranıyor…' : 'Canlı takip'}</Text>
        </View>
        <Text style={styles.surahTr}>
          {surah.tr} Suresi · {current[1]}. ayet
        </Text>
      </View>

      <ScrollView ref={scroll} style={styles.scroll} contentContainerStyle={styles.pageWrap}>
        <View style={styles.page}>
          {range.from === firstOfSurah && <Text style={styles.surahAr}>{surah.ar}</Text>}
          <View style={styles.flow}>
            {ayahs.map((a) => (
              <React.Fragment key={a.index}>
                {a.words.map((w, k) => {
                  const key = `${a.index}:${k}`;
                  return (
                    <Text
                      key={key}
                      style={styles.word}
                      onLayout={(e) => {
                        layouts.current.set(key, e.nativeEvent.layout);
                        if (key === currentWord) setLayoutVersion((v) => v + 1);
                      }}
                    >
                      {w.text}
                    </Text>
                  );
                })}
                <View style={styles.medal}>
                  <Text style={styles.medalText}>{toArabicDigits(a.number)}</Text>
                </View>
              </React.Fragment>
            ))}
            <Animated.View pointerEvents="none" style={[styles.pointer, { transform: [{ translateX: pointerX }, { translateY: pointerY }] }]} />
          </View>
        </View>
      </ScrollView>

      <View style={styles.footer}>
        <Pressable accessibilityRole="button" onPress={onStop} style={({ pressed }) => [styles.stop, pressed && { opacity: 0.7 }]}>
          <Text style={styles.stopText}>Takibi bitir</Text>
        </Pressable>
        <Text style={styles.tip}>Daha iyi bir sonuç için imama yakın bir noktada bulunun.</Text>
      </View>
    </View>
  );
}

function LiveDot() {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 0.25, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: NATIVE }),
        Animated.timing(v, { toValue: 1, duration: 700, easing: Easing.inOut(Easing.ease), useNativeDriver: NATIVE }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return <Animated.View style={[styles.dot, { opacity: v }]} />;
}

const POINTER_W = 30;
const POINTER_H = 34;
const PAGE_PADDING = 14;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  header: {
    paddingTop: 52,
    paddingBottom: 10,
    paddingHorizontal: 20,
    backgroundColor: C.bg,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    alignItems: 'center',
  },
  liveRow: { flexDirection: 'row', alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.blue, marginRight: 8 },
  liveText: { color: C.muted, fontSize: 14, fontWeight: '600' },
  surahTr: { color: C.blue, fontSize: 20, fontWeight: '700', marginTop: 4 },
  scroll: { flex: 1 },
  pageWrap: { padding: 10, paddingBottom: 400 },
  page: { backgroundColor: C.page, borderRadius: 14, padding: PAGE_PADDING, borderWidth: 1, borderColor: C.line },
  surahAr: { color: C.blue, fontSize: 26, textAlign: 'center', marginBottom: 10 },
  // Kelimeler sağdan sola, satır satır akar.
  flow: { flexDirection: 'row-reverse', flexWrap: 'wrap', alignItems: 'center', position: 'relative' },
  word: { color: C.blue, fontSize: 30, lineHeight: 64, paddingHorizontal: 5, writingDirection: 'rtl' },
  medal: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 3,
    borderColor: C.medal,
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 5,
    backgroundColor: '#F3F3D2',
  },
  medalText: { color: '#333', fontSize: 14, fontWeight: '700' },
  pointer: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    borderLeftWidth: POINTER_W / 2,
    borderRightWidth: POINTER_W / 2,
    borderBottomWidth: POINTER_H,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: C.pointer,
  },
  footer: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 24, backgroundColor: C.bg, alignItems: 'center' },
  stop: { backgroundColor: C.blue, borderRadius: 24, paddingHorizontal: 32, paddingVertical: 12 },
  stopText: { color: C.onBlue, fontSize: 17, fontWeight: '600' },
  tip: { color: C.blue, opacity: 0.5, fontSize: 12, textAlign: 'center', marginTop: 8 },
});
