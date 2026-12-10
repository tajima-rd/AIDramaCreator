# core/infra/io/script_pdf_writer.py
"""
台本(シーンの見出し・あらすじと、話者・台詞)のPDF(読んだり印刷したりするための書き出し。取り込みはしない)。
作品から何を載せるか(ScriptPdfScene)はcore.service.process.edit.script_pdf_exporterが決める。

A4縦。日本語の書体はPDFの標準の日本語書体(CIDフォント: 本文=HeiseiMin-W3、見出し・話者=HeiseiKakuGo-W5)を使うので、
書体のファイルは埋め込まない(読む側のPDFビューアが持つ書体で表示される)。この書体に無い文字(絵文字など)は表示されない。
"""

from io import BytesIO
from typing import Optional
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

MINCHO = "HeiseiMin-W3"
GOTHIC = "HeiseiKakuGo-W5"
SPEAKER_WIDTH = 32 * mm


class ScriptPdfScene:
    """台本の1シーン。headingは「Act 1 · Scene 2 題」、lengthは文字数・分の目安の表示、linesは(話者, 台詞)の話す順。"""

    def __init__(
        self,
        heading: str,
        lines: list[tuple[str, str]],
        synopsis: Optional[str] = None,
        location: Optional[str] = None,
        length: Optional[str] = None,
    ):
        self.heading: str = heading
        self.lines: list[tuple[str, str]] = lines
        self.synopsis: Optional[str] = synopsis
        self.location: Optional[str] = location
        self.length: Optional[str] = length


def write_script_pdf(title: str, scenes: list[ScriptPdfScene], summary: Optional[str] = None) -> bytes:
    """題名・全体の要約(summary)と、シーンごとの台本のPDF。"""
    for font in (MINCHO, GOTHIC):
        if font not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(UnicodeCIDFont(font))
    styles = _styles()
    story: list = [Paragraph(_text(title), styles["title"])]
    if summary:
        story.append(Paragraph(_text(summary), styles["meta"]))
    story.append(Spacer(1, 6 * mm))
    for scene in scenes:
        head = [Paragraph(_text(scene.heading), styles["heading"])]
        meta = " · ".join(x for x in (scene.location and f"場所: {scene.location}", scene.length) if x)
        if meta:
            head.append(Paragraph(_text(meta), styles["meta"]))
        if scene.synopsis:
            head.append(Paragraph(_text(scene.synopsis), styles["synopsis"]))
        if not scene.lines:
            head.append(Paragraph("(台詞はまだありません)", styles["meta"]))
            story += [KeepTogether(head), Spacer(1, 5 * mm)]
            continue
        rows = [[Paragraph(_text(speaker), styles["speaker"]), Paragraph(_text(text), styles["line"])] for speaker, text in scene.lines]
        # 見出しだけがページの下に残らないよう、見出しと最初の台詞をまとめる(残りの台詞は続けて流し、ページをまたいでよい)
        story.append(KeepTogether([*head, Spacer(1, 2 * mm), _lines_table(rows[:1])]))
        if len(rows) > 1:
            story.append(_lines_table(rows[1:]))
        story.append(Spacer(1, 6 * mm))
    out = BytesIO()
    doc = SimpleDocTemplate(
        out, pagesize=A4, title=title, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm, bottomMargin=18 * mm
    )
    doc.build(story, onFirstPage=_page_number, onLaterPages=_page_number)
    return out.getvalue()


def _lines_table(rows: list[list[Paragraph]]) -> Table:
    """話者と台詞の2列の表。"""
    table = Table(rows, colWidths=[SPEAKER_WIDTH, None])
    table.setStyle(
        TableStyle(
            [
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("LEFTPADDING", (0, 0), (-1, -1), 0),
                ("RIGHTPADDING", (0, 0), (0, -1), 3 * mm),
                ("TOPPADDING", (0, 0), (-1, -1), 1.5 * mm),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 1.5 * mm),
            ]
        )
    )
    return table


def _styles() -> dict[str, ParagraphStyle]:
    base = {"fontName": MINCHO, "wordWrap": "CJK", "fontSize": 10.5, "leading": 16}
    return {
        "title": ParagraphStyle("title", **{**base, "fontName": GOTHIC, "fontSize": 18, "leading": 24}),
        "heading": ParagraphStyle(
            "heading", **{**base, "fontName": GOTHIC, "fontSize": 13, "leading": 18, "spaceAfter": 1 * mm}
        ),
        "meta": ParagraphStyle("meta", **{**base, "fontSize": 9, "leading": 13, "textColor": colors.HexColor("#555555")}),
        "synopsis": ParagraphStyle(
            "synopsis",
            **{**base, "fontSize": 9.5, "leading": 14, "textColor": colors.HexColor("#444444"), "leftIndent": 3 * mm},
            spaceBefore=1 * mm,
        ),
        "speaker": ParagraphStyle("speaker", **{**base, "fontName": GOTHIC}),
        "line": ParagraphStyle("line", **base),
    }


def _text(value: str) -> str:
    """Paragraphの書式(XML風)として読まれないようにし、改行を保つ。"""
    return escape(value).replace("\n", "<br/>")


def _page_number(canvas, doc) -> None:
    canvas.saveState()
    canvas.setFont(MINCHO, 8.5)
    canvas.drawCentredString(A4[0] / 2, 10 * mm, f"- {doc.page} -")
    canvas.restoreState()
