# core/infra/io/term_csv_converter.py
"""
用語辞書(core.model.drama.term)のCSV。表計算ソフトで直す・別の道具と受け渡すために書き出し、取り込む(docs/architecture.md 13節)。

1行は1つの読み(読みの無い表記は、読みの列を空にして1行)。見出しの列(kind・description・note)は見出しの最初の行に書く。
- term_idが同じ行は1つの見出し(並んでいなくてもよい)
- term_idが空でkindがある行は、新しい見出しの始まり。term_idもkindも空の行は、すぐ上の見出しの続き
- 見出しの中で言語と表記(form)が同じ行は、1つの表記の読み
- 真偽の列(is_preferred・is_default)は1/0(true/false・yes/noも読む)

書き出しはBOM付きUTF-8、読み込みはUTF-8とShift_JIS(CP932)(core.infra.io.script_csv_converterと同じ)。
検査(言語のコード・代表の表記が1つ等)は読み込んだ側(core.service.process.edit.term_editor)が行う。
"""

from typing import Optional

from core.infra.io.script_csv_converter import read_script_csv, write_script_csv
from core.model.drama.term import ReadingScheme, Term, TermForm, TermKind, TermReading

COLUMNS = [
    "term_id",
    "kind",
    "description",
    "note",
    "language",
    "form",
    "is_preferred",
    "scheme",
    "reading",
    "is_default",
    "context",
    "accent",
]
REQUIRED_COLUMNS = ["term_id", "kind", "language", "form", "scheme", "reading"]

_TRUE = {"1", "true", "yes", "y", "○", "◯"}
_FALSE = {"", "0", "false", "no", "n", "×"}


def write_term_csv(terms: list[Term]) -> bytes:
    rows: list[dict[str, object]] = []
    for term in terms:
        # 見出しの列は見出しの最初の行にだけ書く
        head: dict[str, object] = {"kind": term.kind.value, "description": term.description or "", "note": term.note or ""}
        if not term.forms:
            rows.append({"term_id": term.id, **head})
            continue
        for form in term.forms:
            form_cols = {"language": form.language, "form": form.text, "is_preferred": int(form.is_preferred)}
            for reading in form.readings or [None]:
                row: dict[str, object] = {"term_id": term.id, **head, **form_cols}
                head = {}
                if reading is not None:
                    row.update(
                        {
                            "scheme": reading.scheme.value,
                            "reading": reading.text,
                            "is_default": int(reading.is_default),
                            "context": reading.context or "",
                            "accent": reading.accent or "",
                        }
                    )
                rows.append(row)
    return write_script_csv(rows, COLUMNS)


def _bool(value: str, column: str, number: int) -> bool:
    text = value.strip().lower()
    if text in _TRUE:
        return True
    if text in _FALSE:
        return False
    raise ValueError(f"{number}行目: {column}は1か0で書いてください(「{value}」)。")


def _enum(enum_type, value: str, column: str, number: int):
    try:
        return enum_type(value.strip().lower())
    except ValueError as exc:
        choices = ", ".join(e.value for e in enum_type)
        raise ValueError(f"{number}行目: {column}「{value}」はありません({choices})。") from exc


def _merge_text(current: Optional[str], value: str, column: str, number: int) -> Optional[str]:
    """見出しの列は最初に書いた値。別の値が後の行にあれば断る(どちらを取るか決められないため)。"""
    if not value:
        return current
    if current and current != value:
        raise ValueError(f"{number}行目: 同じ見出しの{column}が、上の行と違います。")
    return value


def read_term_csv(data: bytes) -> list[tuple[str, Term]]:
    """CSVの見出し(読んだ順)。対はキー(term_idがあればそれ、無ければ"row:<始まりの行の番号>")と見出し。
    term_idがある見出しはそのidを持つ。形・値の誤りはValueError(行の番号つき)。"""
    rows = read_script_csv(data, REQUIRED_COLUMNS)
    order: list[str] = []
    terms: dict[str, Term] = {}
    kinds_seen: dict[str, bool] = {}
    current: Optional[str] = None
    for row in rows:
        n = row.number
        term_id = row["term_id"]
        if term_id:
            key = term_id
        elif row["kind"]:
            key = f"row:{n}"
        elif current is not None:
            key = current
        else:
            raise ValueError(f"{n}行目: どの見出しの行か分かりません(term_idかkindを書いてください)。")
        term = terms.get(key)
        if term is None:
            term = Term(TermKind.OTHER)
            if term_id:
                term.id = term_id
            terms[key] = term
            order.append(key)
            kinds_seen[key] = False
        if row["kind"]:
            kind = _enum(TermKind, row["kind"], "kind", n)
            if kinds_seen[key] and kind != term.kind:
                raise ValueError(f"{n}行目: 同じ見出しのkindが、上の行と違います。")
            term.kind = kind
            kinds_seen[key] = True
        term.description = _merge_text(term.description, row["description"], "description", n)
        term.note = _merge_text(term.note, row["note"], "note", n)
        current = key

        language, text = row["language"], row["form"]
        if not text:
            if row["reading"]:
                raise ValueError(f"{n}行目: 読みに対する表記(form)がありません。")
            continue
        if not language:
            raise ValueError(f"{n}行目: 表記「{text}」の言語(language)がありません。")
        form = next((f for f in term.forms if f.language == language and f.text == text), None)
        if form is None:
            form = TermForm(language, text)
            term.forms.append(form)
        if _bool(row["is_preferred"], "is_preferred", n):
            form.is_preferred = True
        if row["reading"]:
            if not row["scheme"]:
                raise ValueError(f"{n}行目: 読み「{row['reading']}」の書き方(scheme)がありません。")
            form.readings.append(
                TermReading(
                    _enum(ReadingScheme, row["scheme"], "scheme", n),
                    row["reading"],
                    _bool(row["is_default"], "is_default", n),
                    row["context"] or None,
                    row["accent"] or None,
                )
            )
    for key in order:
        if not kinds_seen[key]:
            raise ValueError(f"見出し{key}にkindがありません。")
    return [(key, terms[key]) for key in order]
