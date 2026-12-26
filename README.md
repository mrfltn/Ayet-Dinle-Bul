# Kuran Takip

Okunan Kuran-ı Kerim ayetini dinleyip hangi sure ve kaçıncı ayet olduğunu bulan iPhone uygulaması.

## Nasıl çalışır?

1. "Dinle" butonuna basılınca telefon Arapça konuşma tanıma ile duyduğunu yazıya çevirir.
2. Bu yazı Kuran'daki 6.236 ayetin içinde harf harf aranır (`src/quran/matcher.ts`).
3. En çok benzeyen ayet; sure adı, ayet numarası, Arapça metin ve Diyanet meali ile gösterilir.

## Klasörler

- `App.tsx`: ekran tasarımı (Dinle butonu ve sonuç kartı)
- `src/useAyahListener.ts`: mikrofonu açıp kapatan, duyulanı eşleştiriciye veren kısım
- `src/quran/`: Arapça metni sadeleştirme ve ayet bulma
- `src/data/quran.json`: Kuran metni ve Türkçe meal ([fawazahmed0/quran-api](https://github.com/fawazahmed0/quran-api), `ara-quransimple` + `tur-diyanetisleri`)
- `scripts/build-data.py`: `quran.json` dosyasını üreten betik
- `scripts/test-matcher.ts`: ayet bulmayı bozulmuş örneklerle deneyen test (`npm test`)

## Geliştirme

```bash
npm install
npm test                 # ayet bulma testi
npx expo start --web     # tarayıcıda dene
```

iPhone sürümü Expo EAS ile bulutta derlenir (`npx eas-cli@latest build -p ios`); bunun için Apple Developer üyeliği gerekir.
