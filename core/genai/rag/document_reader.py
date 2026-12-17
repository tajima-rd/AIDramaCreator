# core/genai/rag/document_reader.py
"""
資料(PDF・DOCX・XLSX・CSVと、テキスト・Markdown・HTML・JSON・XML)から、生成AIに渡すテキストを場所付きのBlockの列として取り出す。

生成AIがPDFを直接読めない場合(手元のLLM等)や、DOCX・XLSXのように直接読める提供元が無い形式で使い、
検索(rag)の入力にもなる。生成AIが根拠の場所を示せるよう、PDFはページごと、DOCXは段落と表を文書の
順に並べ、表はMarkdownの表にする(資料の数値は表にあることが多いため、表の構造を崩さない)。XLSXは
シートごとの表、CSVは1つの表。

- document_blocks: 場所付きのBlockの列(検索の分割に使う)
- document_text: 資料全体を1つのテキストにしたもの(資料を丸ごと渡す場合)。PDFは「[page N]」、
  XLSXは「[sheet 名前]」を付ける

文字のファイル(TEXT_FORMATS)は、文字コードを判別して読む(decode_text。UTF-8・UTF-16・Shift_JIS・EUC-JP・JIS)。Markdownと
HTMLは見出しごとのBlockにし、HTMLはスクリプト・スタイルを除いた本文(見出し・段落・表)だけにする。JSONは字下げをそろえて、
符号で書かれた文字(Unicodeエスケープ)を文字に戻し、XMLは要素・属性に意味があるのでそのままの文にする。

形式(file_format)は拡張子に対応する"pdf"・"docx"・"xlsx"・"csv"・"txt"・"md"・"html"・"json"・"xml"。PDFにはpypdfが必要。
"""

import csv
import io
import json
import re
import zipfile
from html.parser import HTMLParser
from typing import Optional
from xml.etree import ElementTree

from .chunk import Block

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
S_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R_NS = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"

# 表の直前の段落を表の題とみなす長さの上限(これより長い段落は本文とみなす)
CAPTION_MAX_CHARS = 300


def markdown_table(rows: list[list[str]]) -> str:
    rows = [r for r in rows if any(c.strip() for c in r)]
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    rows = [[c.replace("|", "\\|").replace("\n", " ").strip() for c in r] + [""] * (width - len(r)) for r in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "| " + " | ".join(["---"] * width) + " |"]
    lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join(lines)


def pdf_blocks(data: bytes) -> list[Block]:
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(data))
    return [
        Block((page.extract_text() or "").strip(), "text", f"page {number}")
        for number, page in enumerate(reader.pages, start=1)
    ]


def _docx_paragraph_text(paragraph: ElementTree.Element) -> str:
    return "".join(t.text or "" for t in paragraph.iter(f"{W_NS}t"))


def docx_blocks(data: bytes) -> list[Block]:
    """段落と表を文書の順に並べる(表はMarkdownの表。セル内の複数段落は空白でつなぐ)。"""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        root = ElementTree.fromstring(archive.read("word/document.xml"))
    body = root.find(f"{W_NS}body")
    blocks: list[Block] = []
    paragraphs = tables = 0
    for element in body if body is not None else []:
        if element.tag == f"{W_NS}p":
            text = _docx_paragraph_text(element).strip()
            if text:
                paragraphs += 1
                blocks.append(Block(text, "text", f"paragraph {paragraphs}"))
        elif element.tag == f"{W_NS}tbl":
            rows = []
            for row in element.iter(f"{W_NS}tr"):
                cells = []
                for cell in row.findall(f"{W_NS}tc"):
                    cells.append(" ".join(_docx_paragraph_text(p).strip() for p in cell.findall(f"{W_NS}p")).strip())
                rows.append(cells)
            table = markdown_table(rows)
            if table:
                tables += 1
                previous = blocks[-1] if blocks else None
                caption = (
                    previous.text
                    if previous is not None and previous.kind == "text" and len(previous.text) <= CAPTION_MAX_CHARS
                    else ""
                )
                blocks.append(Block(table, "table", f"table {tables}", caption))
    return blocks


def _column_index(cell_ref: str) -> int:
    letters = re.match(r"[A-Z]+", cell_ref or "A")
    index = 0
    for ch in letters.group(0) if letters else "A":
        index = index * 26 + (ord(ch) - ord("A") + 1)
    return index - 1


def xlsx_blocks(data: bytes) -> list[Block]:
    """シートごとにMarkdownの表にする(式は計算済みの値、共有文字列は文字列に戻す)。"""
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        names = set(archive.namelist())
        shared: list[str] = []
        if "xl/sharedStrings.xml" in names:
            for item in ElementTree.fromstring(archive.read("xl/sharedStrings.xml")).iter(f"{S_NS}si"):
                shared.append("".join(t.text or "" for t in item.iter(f"{S_NS}t")))
        workbook = ElementTree.fromstring(archive.read("xl/workbook.xml"))
        rels = {}
        if "xl/_rels/workbook.xml.rels" in names:
            for rel in ElementTree.fromstring(archive.read("xl/_rels/workbook.xml.rels")):
                rels[rel.get("Id")] = rel.get("Target")
        blocks = []
        for sheet in workbook.iter(f"{S_NS}sheet"):
            target = rels.get(sheet.get(f"{R_NS}id"), "")
            path = "xl/" + target.lstrip("/").removeprefix("xl/") if target else ""
            if path not in names:
                continue
            rows = []
            for row in ElementTree.fromstring(archive.read(path)).iter(f"{S_NS}row"):
                cells: dict[int, str] = {}
                for cell in row.findall(f"{S_NS}c"):
                    value = cell.find(f"{S_NS}v")
                    text = value.text if value is not None and value.text is not None else ""
                    if cell.get("t") == "s" and text:
                        text = shared[int(text)]
                    elif cell.get("t") == "inlineStr":
                        text = "".join(t.text or "" for t in cell.iter(f"{S_NS}t"))
                    cells[_column_index(cell.get("r"))] = text
                if cells:
                    rows.append([cells.get(i, "") for i in range(max(cells) + 1)])
            blocks.append(Block(markdown_table(rows), "table", f"sheet {sheet.get('name')}"))
    return blocks


# XML宣言・HTMLのmetaに書かれた文字コード
_DECLARED_CHARSET = re.compile(rb"""(?:encoding|charset)\s*=\s*["']?\s*([A-Za-z0-9_\-]+)""", re.IGNORECASE)


def decode_text(data: bytes, strict: bool = False) -> str:
    """文字のファイルの中身を文字列にする。文字コードは、BOM・JISのエスケープ・UTF-8・ファイルの中の宣言・Shift_JIS・EUC-JPの順に
    確かめる。どれでもなければ、strictならValueError、そうでなければ読めない文字を置き換えて返す。"""
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        candidates = ["utf-16"]
    elif b"\x1b$" in data:
        candidates = ["iso2022_jp"]
    else:
        declared = _DECLARED_CHARSET.search(data[:2048])
        candidates = ["utf-8-sig", *([declared.group(1).decode("ascii")] if declared else []), "cp932", "euc_jp"]
    for encoding in candidates:
        try:
            text = data.decode(encoding)
        except (UnicodeError, LookupError):  # LookupErrorは、知らない文字コードの名前の宣言
            continue
        if "\x00" not in text:  # 文字のファイルでない(画像等)
            return text
    if strict:
        raise ValueError("文字のファイルとして読めません(文字コードが分からないか、文字のファイルではありません)。")
    return data.decode("utf-8-sig", errors="replace")


def text_blocks(data: bytes) -> list[Block]:
    return [Block(decode_text(data).strip(), "text", "text")]


_HEADING = re.compile(r"#{1,6}\s+(.+?)\s*#*\s*$")


def _sections(text: str) -> list[Block]:
    """Markdownの文を見出しごとに分ける(場所は見出しの文。コードの囲みの中の#は見出しとみなさない)。"""
    blocks: list[Block] = []
    lines: list[str] = []
    locator = "beginning"
    fence = ""

    def flush() -> None:
        body = "\n".join(lines).strip()
        if body:
            blocks.append(Block(body, "text", locator))

    for line in text.splitlines():
        mark = line.strip()[:3]
        if mark in ("```", "~~~") and fence in ("", mark):
            fence = "" if fence else mark
        heading = None if fence else _HEADING.match(line)
        if heading:
            flush()
            lines = []
            locator = f"section {heading.group(1)}"
        lines.append(line)
    flush()
    return blocks


def markdown_blocks(data: bytes) -> list[Block]:
    return _sections(decode_text(data))


class _HtmlTextParser(HTMLParser):
    """HTMLの本文をMarkdown風の文にする(見出しは#、一番外側の表はMarkdownの表)。スクリプト・スタイルは除く。"""

    SKIPPED = ("script", "style", "template")
    BLOCKS = (
        "address article aside blockquote body br caption dd details div dl dt fieldset figcaption figure footer form header hr li main "
        "nav ol p pre section summary table title tr ul"
    ).split()
    HEADINGS = ("h1", "h2", "h3", "h4", "h5", "h6")

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skipping: int = 0
        self.preformatted: int = 0
        self.tables: int = 0  # 表の入れ子の深さ。中の表は、外側の表のセルの文として読む
        self.rows: list[list[str]] = []
        self.cell: Optional[list[str]] = None

    def _write(self, text: str) -> None:
        (self.cell if self.cell is not None else self.parts).append(text)

    def _end_cell(self) -> None:
        if self.cell is not None:
            if not self.rows:
                self.rows.append([])
            self.rows[-1].append(" ".join("".join(self.cell).split()))
            self.cell = None

    def _end_table(self) -> None:
        self._end_cell()
        self.parts.append(f"\n\n{markdown_table(self.rows)}\n\n")
        self.rows = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        if tag in self.SKIPPED:
            self.skipping += 1
        if self.skipping:
            return
        if tag == "table":
            self.tables += 1
        elif self.tables == 1 and tag == "tr":
            self._end_cell()
            self.rows.append([])
        elif self.tables == 1 and tag in ("td", "th"):
            self._end_cell()
            self.cell = []
        if tag in self.HEADINGS:
            self._write(f"\n\n{'#' * int(tag[1])} ")
        elif tag == "li":
            self._write("\n- ")
        elif tag in self.BLOCKS or tag in ("td", "th"):
            self._write("\n")
        if tag == "pre":
            self.preformatted += 1
        if tag == "img":
            alt = (dict(attrs).get("alt") or "").strip()
            if alt:
                self._write(f" {alt} ")

    def handle_endtag(self, tag: str) -> None:
        if tag in self.SKIPPED:
            self.skipping = max(0, self.skipping - 1)
            return
        if self.skipping:
            return
        if tag == "table" and self.tables:
            self.tables -= 1
            if not self.tables:
                self._end_table()
        elif self.tables == 1 and tag in ("td", "th"):
            self._end_cell()
        if tag == "pre":
            self.preformatted = max(0, self.preformatted - 1)
        if tag in self.HEADINGS or tag in ("p", "title"):
            self._write("\n\n")
        elif tag in self.BLOCKS:
            self._write("\n")

    def handle_data(self, data: str) -> None:
        if not self.skipping:
            self._write(data if self.preformatted else re.sub(r"\s+", " ", data))

    def text(self) -> str:
        if self.tables:  # 閉じていない表
            self.tables = 0
            self._end_table()
        lines = [line.rstrip() if line.strip() else "" for line in "".join(self.parts).split("\n")]
        return re.sub(r"\n{3,}", "\n\n", "\n".join(re.sub(r"^ (?=\S)", "", line) for line in lines)).strip()


def html_blocks(data: bytes) -> list[Block]:
    parser = _HtmlTextParser()
    parser.feed(decode_text(data))
    parser.close()
    return _sections(parser.text())


def json_blocks(data: bytes) -> list[Block]:
    """JSONとして読めなければValueError。"""
    return [Block(json.dumps(json.loads(decode_text(data)), ensure_ascii=False, indent=1), "text", "json")]


def xml_blocks(data: bytes) -> list[Block]:
    return [Block(decode_text(data).strip(), "text", "xml")]


def csv_blocks(data: bytes) -> list[Block]:
    text = decode_text(data)
    return [Block(markdown_table(list(csv.reader(io.StringIO(text)))), "table", "table")]


READERS = {
    "pdf": pdf_blocks,
    "docx": docx_blocks,
    "xlsx": xlsx_blocks,
    "csv": csv_blocks,
    "txt": text_blocks,
    "md": markdown_blocks,
    "html": html_blocks,
    "json": json_blocks,
    "xml": xml_blocks,
}
# 中身が文字のファイルの形式(文字コードを判別して文字列にできる。decode_text)
TEXT_FORMATS = ("csv", "txt", "md", "html", "json", "xml")
# 資料全体のテキストで、Blockの前に場所(「[page N]」等)を付ける形式
LABELED_FORMATS = ("pdf", "xlsx")


def document_blocks(data: bytes, file_format: str) -> list[Block]:
    """file_formatに応じてBlockの列を取り出す。未対応の形式はValueError。"""
    reader = READERS.get(file_format)
    if reader is None:
        raise ValueError(f"この形式からはテキストを取り出せません: {file_format}")
    return reader(data)


def document_text(data: bytes, file_format: str) -> str:
    """資料全体を1つのテキストにする。未対応の形式はValueError。"""
    blocks = document_blocks(data, file_format)
    if file_format in LABELED_FORMATS:
        return "\n\n".join(f"[{b.locator}]\n{b.text}" for b in blocks)
    return "\n\n".join(b.text for b in blocks)
