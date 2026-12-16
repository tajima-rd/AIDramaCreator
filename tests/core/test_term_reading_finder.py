"""
本文の中で用語辞書の読みが当たる所を探す処理(core/service/process/edit/term_reading_finder.py)のテスト。
二重の付与を起こさない(既にある注記を保護する)ことと、短い表記が長い表記を割らない(一番長い表記を取る)こと、注記の括弧の見分け方。
音声合成に渡す文(spoken)では表記を読みに置き換え、人が書いた注記の読みを優先し、決まらない語は表記のまま残すこと。
"""

import pytest

from core.model.drama.term import ReadingScheme, Term, TermForm, TermKind, TermReading
from core.service.process.edit.term_reading_finder import (
    HitStatus,
    ReadingFinder,
    annotation_pattern,
    reading_entries,
    reading_scheme,
    spoken_reading_finder,
)


def _term(text, reading=None, language="ja"):
    readings = [TermReading(ReadingScheme.KANA, reading, True)] if reading else []
    return Term(TermKind.PLACE, [TermForm(language, text, True, readings)])


DICTIONARY = [
    _term("七釜", "しちかま"),
    _term("七釜温泉", "しちかまおんせん"),
    _term("但馬", "たじま"),
    _term("但馬牛", "たじまぎゅう"),
    _term("北但馬", "きたたじま"),
    _term("ハチ北", "はちきた"),
    _term("ハチ北高原", "はちきたこうげん"),
    _term("上手", "じょうず"),
    _term("上手", "かみて"),
    _term("神鍋高原"),  # 読みなし
    _term("神鍋", "かんなべ"),
    _term("Tajima", "TAH-jee-mah", language="en"),
]


@pytest.fixture(scope="module")
def finder():
    return ReadingFinder(reading_entries(DICTIONARY, "ja"), ReadingScheme.KANA)


def _hits(finder, text):
    return [(text[h.start : h.end], h.status.value, h.reading, h.existing) for h in finder.find(text)]


@pytest.mark.parametrize(
    "text, expected",
    [
        # 注記の無い語に付けられる。一番長い表記を取る
        ("七釜温泉", [("七釜温泉", "add", "しちかまおんせん", [])]),
        ("七釜に行く", [("七釜", "add", "しちかま", [])]),
        ("但馬牛を食べる", [("但馬牛", "add", "たじまぎゅう", [])]),
        ("但馬の牛", [("但馬", "add", "たじま", [])]),
        ("北但馬牛", [("北但馬", "add", "きたたじま", [])]),  # 左から: 北但馬が先に取られ、残りの「牛」は語でない
        ("ハチ北高原とハチ北", [("ハチ北高原", "add", "はちきたこうげん", []), ("ハチ北", "add", "はちきた", [])]),
        # 既にある注記は保護する(全角・半角・混在。直後と、表記の途中)
        ("七釜（しちかま）に行く", [("七釜（しちかま）", "annotated", "しちかま", ["しちかま"])]),
        ("七釜(しちかま)に行く", [("七釜(しちかま)", "annotated", "しちかま", ["しちかま"])]),
        ("七釜（しちかま)に行く", [("七釜（しちかま)", "annotated", "しちかま", ["しちかま"])]),
        ("七釜( シチカマ )に", [("七釜( シチカマ )", "annotated", "しちかま", ["シチカマ"])]),
        ("七釜（しちかま）温泉", [("七釜（しちかま）温泉", "annotated_other", "しちかまおんせん", ["しちかま"])]),
        ("七釜（ななかま）に", [("七釜（ななかま）", "annotated_other", "しちかま", ["ななかま"])]),
        # 読みの文字でない括弧書きは注記ではない
        ("七釜（笑）", [("七釜", "add", "しちかま", [])]),
        ("七釜(2026年)", [("七釜", "add", "しちかま", [])]),
        # 感情タグは語の境。タグの中は探さない
        ("[excited] 但馬へ", [("但馬", "add", "たじま", [])]),
        ("但[sigh]馬", []),
        ("[但馬]", []),
        # 同じ表記で読みが違う見出しは決めない。読みの無い表記も範囲を押さえる
        ("上手に話す", [("上手", "ambiguous", None, [])]),
        ("神鍋高原へ", [("神鍋高原", "no_reading", None, [])]),
        # 直前の注記は前の語のもの
        ("但馬（たじま）ハチ北", [("但馬（たじま）", "annotated", "たじま", ["たじま"]), ("ハチ北", "add", "はちきた", [])]),
        # 他の言語の表記は使わない
        ("Tajima", []),
    ],
)
def test_find(finder, text, expected):
    assert _hits(finder, text) == expected


def test_finding_is_stable_after_annotation(finder):
    """ADDの所に注記を付けた文をもう一度探すと、付けた所はすべてANNOTATEDになる(何度かけても二重にならない)。"""
    text = "七釜温泉と但馬牛、但馬の七釜。[excited] ハチ北高原"
    hits = finder.find(text)
    annotated = text
    for hit in reversed([h for h in hits if h.status is HitStatus.ADD]):
        annotated = annotated[: hit.end] + f"（{hit.reading}）" + annotated[hit.end :]
    again = finder.find(annotated)
    assert [h.text for h in again] == [h.text for h in hits]
    assert {h.status for h in again} == {HitStatus.ANNOTATED}


@pytest.mark.parametrize(
    "scheme, text, reading",
    [
        (ReadingScheme.KANA, "（たじま）", "たじま"),
        (ReadingScheme.KANA, "(タジマ)", "タジマ"),
        (ReadingScheme.PINYIN, "(Dàn mǎ)", "Dàn mǎ"),
        (ReadingScheme.HANGUL, "（다지마）", "다지마"),
        (ReadingScheme.RESPELLING, "(TAH-jee-mah)", "TAH-jee-mah"),
    ],
)
def test_annotation_pattern(scheme, text, reading):
    m = annotation_pattern(scheme).fullmatch(text)
    assert m and m.group("reading") == reading


@pytest.mark.parametrize("text", ["（笑）", "(注)", "[たじま]", "【たじま】", "（）"])
def test_annotation_pattern_rejects(text):
    assert annotation_pattern(ReadingScheme.KANA).fullmatch(text) is None


@pytest.mark.parametrize(
    "text, spoken",
    [
        ("七釜温泉と但馬牛", "しちかまおんせんとたじまぎゅう"),
        ("[excited] 但馬の牛", "[excited] たじまの牛"),  # 感情タグは残す
        # 人が書いた注記を優先する(注記ごと置き換える。二重にならない)
        ("七釜（しちかま）温泉", "しちかまおんせん"),  # 表記の途中の注記・残りあり → 辞書の読み
        ("七釜（ななかま）に", "ななかまに"),  # 辞書と違っても、人が書いた読み
        ("上手（かみて）へ", "かみてへ"),  # 同形異義語も、注記があれば決まる
        ("但馬（たじま）牛（うし）", "たじまうし"),  # 表記の全体が注記で覆われていれば、注記の読みをつなぐ
        # 決まらない語・読みの無い語は表記のまま
        ("上手に話す", "上手に話す"),
        ("神鍋高原へ", "神鍋高原へ"),
        # 辞書に無い語の注記は、そのまま
        ("国宝（こくほう）の但馬", "国宝（こくほう）のたじま"),
    ],
)
def test_spoken(finder, text, spoken):
    assert finder.spoken(text) == spoken


def test_reading_entries_by_scheme():
    """書き方を指定すると、その書き方の読みだけを使う(ローマ字の読みしか無い表記は読み無し)。"""
    terms = [
        Term(TermKind.PLACE, [TermForm("ja", "但馬", True, [TermReading(ReadingScheme.ROMAJI, "Tajima", True),
                                                             TermReading(ReadingScheme.KANA, "たじま")])]),
        Term(TermKind.PLACE, [TermForm("ja", "神鍋", True, [TermReading(ReadingScheme.ROMAJI, "Kannabe", True)])]),
    ]
    entries = reading_entries(terms, "ja", ReadingScheme.KANA)
    assert entries["但馬"].readings == ["たじま"]
    assert entries["神鍋"].readings == []
    assert reading_entries(terms, "ja")["但馬"].readings == ["Tajima"]


def test_spoken_finder_only_for_inline_schemes(monkeypatch):
    """置き換えるのは、本文の中に読みを置ける書き方の言語だけ(ピンイン・粤拼の言語は置き換えない)。"""
    from core.service.process.edit import term_reading_finder

    terms = [
        Term(TermKind.PLACE, [TermForm("ja", "但馬", True, [TermReading(ReadingScheme.KANA, "たじま", True)]),
                              TermForm("zh-CN", "但马", True, [TermReading(ReadingScheme.PINYIN, "Dànmǎ", True)])]),
    ]
    monkeypatch.setattr(term_reading_finder.term_editor, "list_terms", lambda db_path: terms)
    assert reading_scheme("zh-CN") is ReadingScheme.PINYIN
    assert spoken_reading_finder("project.db", "zh-CN") is None
    assert spoken_reading_finder("project.db", "en") is None  # 英語の表記が無い
    assert spoken_reading_finder("project.db", "ja").spoken("但馬へ") == "たじまへ"
