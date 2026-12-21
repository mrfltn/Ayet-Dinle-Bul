"""Kuran metnini, Turkce meali ve sure adlarini tek bir JSON dosyasinda birlestirir.

Kaynak: https://github.com/fawazahmed0/quran-api (ara-quransimple, tur-diyanetisleri, info)
Kullanim: python3 scripts/build-data.py <indirilen-klasor> src/data/quran.json
"""
import json
import sys

TR_NAMES = [
    "Fâtiha", "Bakara", "Âl-i İmrân", "Nisâ", "Mâide", "En'âm", "A'râf", "Enfâl", "Tevbe", "Yûnus",
    "Hûd", "Yûsuf", "Ra'd", "İbrâhîm", "Hicr", "Nahl", "İsrâ", "Kehf", "Meryem", "Tâhâ",
    "Enbiyâ", "Hac", "Mü'minûn", "Nûr", "Furkân", "Şuarâ", "Neml", "Kasas", "Ankebût", "Rûm",
    "Lokmân", "Secde", "Ahzâb", "Sebe'", "Fâtır", "Yâsîn", "Sâffât", "Sâd", "Zümer", "Mü'min",
    "Fussilet", "Şûrâ", "Zuhruf", "Duhân", "Câsiye", "Ahkâf", "Muhammed", "Fetih", "Hucurât", "Kâf",
    "Zâriyât", "Tûr", "Necm", "Kamer", "Rahmân", "Vâkıa", "Hadîd", "Mücâdele", "Haşr", "Mümtehine",
    "Saff", "Cuma", "Münâfikûn", "Teğâbün", "Talâk", "Tahrîm", "Mülk", "Kalem", "Hâkka", "Meâric",
    "Nûh", "Cin", "Müzzemmil", "Müddessir", "Kıyâme", "İnsân", "Mürselât", "Nebe'", "Nâziât", "Abese",
    "Tekvîr", "İnfitâr", "Mutaffifîn", "İnşikâk", "Bürûc", "Târık", "A'lâ", "Gâşiye", "Fecr", "Beled",
    "Şems", "Leyl", "Duhâ", "İnşirâh", "Tîn", "Alak", "Kadr", "Beyyine", "Zilzâl", "Âdiyât",
    "Kâria", "Tekâsür", "Asr", "Hümeze", "Fîl", "Kureyş", "Mâûn", "Kevser", "Kâfirûn", "Nasr",
    "Tebbet", "İhlâs", "Felak", "Nâs",
]
assert len(TR_NAMES) == 114

BESMELE = ["بسم", "الله", "الرحمن", "الرحيم"]


def strip(word):
    """Harekeleri atip sadece harfleri birakir."""
    return "".join(ch for ch in word if "\u0621" <= ch <= "\u064A")

src, out = sys.argv[1], sys.argv[2]
ar = json.load(open(f"{src}/quran-simple-clean.json", encoding="utf-8"))["quran"]
tr = json.load(open(f"{src}/tur.json", encoding="utf-8"))["quran"]
info = json.load(open(f"{src}/info.json", encoding="utf-8"))["chapters"]
assert len(ar) == len(tr) == 6236

surahs = [{"tr": TR_NAMES[i], "ar": c["arabicname"], "ayahCount": len(c["verses"])} for i, c in enumerate(info)]
ayahs = []
for a, t in zip(ar, tr):
    assert (a["chapter"], a["verse"]) == (t["chapter"], t["verse"])
    text = a["text"]
    # Bu kaynak, Fatiha disindaki surelerin ilk ayetinin basina besmeleyi eklemis.
    # Besmele o surenin ayeti sayilmadigi icin ayiriyoruz.
    # Harekelerin sirasi kaynakta farkli olabildigi icin ilk dort kelimeyi harfleriyle karsilastiriyoruz.
    words = text.split(" ")
    if a["chapter"] != 1 and a["verse"] == 1 and [strip(w) for w in words[:4]] == BESMELE:
        text = " ".join(words[4:])
    ayahs.append([a["chapter"], a["verse"], text, t["text"]])

json.dump({"source": "github.com/fawazahmed0/quran-api (ara-quransimple, tur-diyanetisleri)",
           "surahs": surahs, "ayahs": ayahs},
          open(out, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("ok", len(ayahs))
