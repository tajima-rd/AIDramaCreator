# core/service/process/edit/term_reading_finder.py
"""
本文の中で、用語辞書の読みが当たる所を探し、音声合成に渡す文では読みに置き換える(docs/architecture.md 13節)。
台本の本文は変えない(置き換えは音声合成の直前に毎回組み立てる。2026-12-15ユーザー決定)。

二重の付与と、短い表記が長い表記を割る誤り
(「但馬牛」→「但馬（たじま）牛」)を、探し方の側で起こさないようにする:

- **左から1回だけ走査し、各位置で一番長い表記を取る**(leftmost-longest)。取った範囲の中で短い表記は探さない。
  語ごとに順に置き換える方式は、置き換えた後の文をまた探すので、二重の付与と順番による結果の違いが起きる
- **既にある読みの注記は保護する**。注記(括弧と読みの文字)を除いた文で探し、一致した範囲の中・直後に注記があれば付け足さない
  (「七釜（しちかま）温泉」は、辞書の「七釜」にも「七釜温泉」にも付け足さない)。注記の読みが辞書と違えば知らせる(人が書いた方を優先)
- 注記の括弧は全角の`（）`と半角の`()`(開きと閉じが混ざってもよい)。中身は読みの書き方の文字に限る(「（笑）」を注記と取り違えない)。
  感情タグの`[...]`は括弧に含めず、語の境(またいで探さない)にする
- 同じ表記で読みが違う見出し(同形異義語)は決めずに知らせる。読みの無い表記も範囲は押さえる(より短い表記で割らない)
- 音声合成に渡す文(spoken): 表記を、括弧で添えずに読みに置き換える(括弧の中を読み方の指定と受け取るかは音声合成しだいで、
  表記と読みを両方読むおそれがあるため)。人が書いた注記があれば、その読みを使う。決まらない語(同形異義語・読みの無い表記)は表記のまま。
  置き換えるのは、本文の中でそのまま読める書き方(かな・ハングル・発音の綴り)の言語だけ(ピンイン・粤拼は、漢字の代わりに置くと
  ローマ字として読まれる)。辞書に無い語の注記(「国宝（こくほう）」)は、どこまでが表記か分からないので、そのまま渡す
"""

import re
from dataclasses import dataclass, field
from enum import StrEnum
from typing import Optional

from core.model.drama.term import ReadingScheme, Term
from core.service.process.edit import term_editor

# 読みの書き方ごとの、注記の中身に使える文字
_READING_CHARS = {
    ReadingScheme.KANA: r"[ぁ-ゖゝゞァ-ヺーヽヾ・ 　]",
    ReadingScheme.HANGUL: r"[가-힣ᄀ-ᇿㄱ-ㆎ \-]",
    ReadingScheme.IPA: r"[^()（）\[\]\n]",
}
_LATIN_CHARS = r"[A-Za-zÀ-ɏḀ-ỿ̀-ͯ0-9' \-·.]"  # ローマ字・ピンイン・粤拼・発音の綴り(声調の記号・数字を含む)

# 本文の中に読みを置いても、音声合成がそのまま読める書き方(置き換えはこの書き方の言語だけ)
SPOKEN_SCHEMES = {ReadingScheme.KANA, ReadingScheme.HANGUL, ReadingScheme.RESPELLING}

OPEN_BRACKETS = "（("
CLOSE_BRACKETS = "）)"
TAG = re.compile(r"\[[^\]]*\]")  # 感情タグ(core/prompt/ai_build/direction.pyと同じ形)
_BARRIER = "\x00"  # 感情タグの代わりに置く、語の境


def reading_scheme(language: str) -> ReadingScheme:
    """言語の読みの書き方。"""
    if language == "ja":
        return ReadingScheme.KANA
    if language in ("zh-HK", "yue") or language.startswith("yue-"):
        return ReadingScheme.JYUTPING
    if language == "zh" or language.startswith("zh-"):
        return ReadingScheme.PINYIN
    if language == "ko" or language.startswith("ko-"):
        return ReadingScheme.HANGUL
    return ReadingScheme.RESPELLING


def annotation_pattern(scheme: ReadingScheme) -> re.Pattern[str]:
    """読みの注記(例: （しちかま）・(しちかま)・（しちかま))の正規表現。readingの組が読み。"""
    chars = _READING_CHARS.get(scheme, _LATIN_CHARS)
    return re.compile(rf"[{OPEN_BRACKETS}][ 　]*(?P<reading>{chars}+?)[ 　]*[{CLOSE_BRACKETS}]")


class HitStatus(StrEnum):
    ADD = "add"  # 読みを付けられる(注記が無い)
    ANNOTATED = "annotated"  # 直後に辞書と同じ読みの注記がある
    ANNOTATED_OTHER = "annotated_other"  # 注記があるが、読みが辞書と違う・表記の途中にある(人が書いた方を優先する)
    AMBIGUOUS = "ambiguous"  # 同じ表記で読みが違う見出しがある(決めない)
    NO_READING = "no_reading"  # 辞書に表記はあるが読みが無い(範囲だけ押さえる)


@dataclass
class ReadingEntry:
    """辞書の表記1つ(ある言語)と、その読みの候補(見出しごとの既定の読み。重ねない)。"""

    text: str
    readings: list[str] = field(default_factory=list)
    term_ids: list[str] = field(default_factory=list)


@dataclass
class ReadingHit:
    """本文の中で辞書の表記に当たった所。start・endは元の本文の位置(注記が中にあれば、それを含む)。"""

    start: int
    end: int
    text: str  # 辞書の表記
    status: HitStatus
    reading: Optional[str]  # 付ける読み(ADD・ANNOTATEDのとき。AMBIGUOUSなら無し)
    candidates: list[str]  # 辞書の読みの候補(AMBIGUOUSのときに2つ以上)
    existing: list[str]  # 範囲の中・直後にある注記の読み
    term_ids: list[str]
    spoken: Optional[str] = None  # 音声合成に渡す文で範囲の代わりに置く読み(Noneなら表記のまま)


def reading_entries(terms: list[Term], language: str, scheme: Optional[ReadingScheme] = None) -> dict[str, ReadingEntry]:
    """その言語の表記 → 表記と読み。読みは表記ごとの既定の読み(無ければ最初の読み)。同じ表記の見出しの読みは集める。
    schemeを渡せば、その書き方の読みだけを使う(ほかの書き方の読みしか無い表記は、読みの無い表記になる)。"""
    entries: dict[str, ReadingEntry] = {}
    for term in terms:
        for form in term.forms:
            text = form.text.strip()
            if form.language != language or not text:
                continue
            entry = entries.setdefault(text, ReadingEntry(text))
            entry.term_ids.append(term.id)
            readings = [r for r in form.readings if scheme is None or r.scheme == scheme]
            reading = next((r for r in readings if r.is_default), readings[0] if readings else None)
            if reading and reading.text.strip() and reading.text.strip() not in entry.readings:
                entry.readings.append(reading.text.strip())
    return entries


def _same_reading(a: str, b: str) -> bool:
    """注記の読みと辞書の読みが同じか(空白の有無・ひらがなとカタカナの違いは同じとみなす)。"""

    def norm(s: str) -> str:
        s = re.sub(r"[ 　]", "", s)
        return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in s)

    return norm(a) == norm(b)


class ReadingFinder:
    """辞書の表記(長い順の1つの正規表現)と注記の正規表現を、一度作って使い回す。"""

    def __init__(self, entries: dict[str, ReadingEntry], scheme: ReadingScheme):
        self.entries = entries
        self.annotation = annotation_pattern(scheme)
        texts = sorted(entries, key=len, reverse=True)  # 選択肢は左から試すので、長い順に並べると各位置で一番長いものが当たる
        self.pattern = re.compile("|".join(map(re.escape, texts))) if texts else None

    def _view(self, text: str) -> tuple[str, list[int], dict[int, str]]:
        """注記を除き、感情タグを語の境に替えた文と、その文字ごとの元の位置と、注記の位置(除いた文での、注記の直前の位置)→読み。"""
        view: list[str] = []
        origin: list[int] = []
        notes: dict[int, str] = {}
        protected = sorted(
            [(m.start(), m.end(), "tag", "") for m in TAG.finditer(text)]
            + [(m.start(), m.end(), "note", m.group("reading").strip()) for m in self.annotation.finditer(text)]
        )
        i = 0
        for start, end, kind, reading in protected:
            if start < i:
                continue  # 感情タグの中の括弧等、重なったものは先のほうを使う
            view += text[i:start]
            origin += range(i, start)
            if kind == "tag":
                view.append(_BARRIER)
                origin.append(start)
            else:
                notes[len(view)] = reading
            i = end
        view += text[i:]
        origin += range(i, len(text))
        origin.append(len(text))  # 終わりの位置
        return "".join(view), origin, notes

    def find(self, text: str) -> list[ReadingHit]:
        if not self.pattern or not text:
            return []
        view, origin, notes = self._view(text)
        hits = []
        for m in self.pattern.finditer(view):
            vs, ve = m.start(), m.end()
            entry = self.entries[m.group()]
            # 範囲の途中(vs<p<ve)と直後(p==ve)の注記がこの語のもの。直前(p==vs)の注記は前の語のもの
            existing = [notes[p] for p in sorted(notes) if vs < p <= ve]
            inner = any(vs < p < ve for p in notes)
            # 除いた文の次の文字の元の位置。直後に注記があれば、注記の後ろ(注記も範囲に含める)
            end = origin[ve]
            reading = entry.readings[0] if len(entry.readings) == 1 else None
            spoken = reading
            if existing:
                # 人が書いた注記を優先する。表記の途中にも注記があれば、注記ごとにその前の部分の読みとし、全体が注記で
                # 覆われていれば読みをつなぐ(「但馬（たじま）牛（うし）」→たじまうし)。注記の無い残りがあれば辞書の読み
                if not inner:
                    spoken = existing[0]
                elif ve in notes:
                    spoken = "".join(existing)
            if not entry.readings:
                status = HitStatus.NO_READING
            elif existing:
                same = not inner and reading is not None and _same_reading(existing[0], reading)
                status = HitStatus.ANNOTATED if same else HitStatus.ANNOTATED_OTHER
            elif reading is None:
                status = HitStatus.AMBIGUOUS
            else:
                status = HitStatus.ADD
            hits.append(
                ReadingHit(
                    origin[vs], end, entry.text, status, reading, list(entry.readings), existing, list(entry.term_ids), spoken
                )
            )
        return hits

    def spoken(self, text: str) -> str:
        """音声合成に渡す文: 辞書の表記(と、それに付いた注記)を読みに置き換える。決まらない語は表記のまま。"""
        parts: list[str] = []
        i = 0
        for hit in self.find(text):
            if hit.spoken is None:
                continue
            parts += [text[i : hit.start], hit.spoken]
            i = hit.end
        parts.append(text[i:])
        return "".join(parts)


def spoken_reading_finder(db_path: str, language: str) -> Optional[ReadingFinder]:
    """音声合成に渡す文を作る探し方(プロジェクトの用語辞書の、その言語の表記と、言語の書き方の読み)。置き換えない言語
    (読みを本文の中に置けない書き方)・辞書にその言語の表記が無ければNone。"""
    scheme = reading_scheme(language)
    if scheme not in SPOKEN_SCHEMES:
        return None
    entries = reading_entries(term_editor.list_terms(db_path), language, scheme)
    return ReadingFinder(entries, scheme) if entries else None
