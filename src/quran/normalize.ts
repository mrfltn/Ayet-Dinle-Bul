/**
 * Arapça metni karşılaştırmaya uygun sade hale getirir.
 *
 * Ses tanıma harekesiz ve farklı elif/ye biçimleriyle yazı üretir; Kuran metni ise
 * harekeli. İkisini aynı biçime indirgeyerek karşılaştırabiliyoruz.
 */

// Harekeler, tecvid işaretleri, üstteki küçük elif ve uzatma çizgisi (tatvil).
const DIACRITICS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

const LETTER_MAP: Record<string, string> = {
  'أ': 'ا',
  'إ': 'ا',
  'آ': 'ا',
  'ٱ': 'ا',
  'ى': 'ي',
  'ئ': 'ي',
  'ی': 'ي', // Farsça ye
  'ؤ': 'و',
  'ة': 'ه',
  'ک': 'ك', // Farsça kef
  'ء': '',
};

// Normalleştirmeden sonra kalması gereken tek karakterler: Arapça harfler ve boşluk.
const NON_LETTERS = /[^\u0621-\u064A ]/g;

export function normalizeArabic(text: string): string {
  let out = text.replace(DIACRITICS, '');
  out = out.replace(/[أإآٱىئیؤةکء]/g, (ch) => LETTER_MAP[ch] ?? ch);
  out = out.replace(/\s+/g, ' ').replace(NON_LETTERS, '');
  return out.replace(/ +/g, ' ').trim();
}

/**
 * Boşlukları da atar: ses tanıma kelimeleri bazen yanlış böler veya birleştirir.
 * Art arda gelen aynı harfleri teke indirir: uzatılarak (med ile) okunan yerlerde
 * ses tanıma "الرحماااان" gibi tekrarlı harfler yazabiliyor.
 */
export function compactArabic(text: string): string {
  return normalizeArabic(text).replace(/ /g, '').replace(/(.)\1+/g, '$1');
}
