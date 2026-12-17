"""
資料からのテキストの取り出し(core.genai.rag.document_reader)。

- PDFはページごとに「[page N]」を付ける(生成AIが根拠のページを示せるように)
- DOCXは段落と表を文書の順に並べ、表はMarkdownの表にする(補足資料の数値の表を崩さない)
- XLSXはシートごとの表(共有文字列を文字列に戻す)、CSVは表
- 文字のファイルは文字コードを判別する。Markdown・HTMLは見出しごと、HTMLは本文だけ、JSONは文字に戻す
- 未対応の形式はValueError
"""

import io
import os
import zipfile

import pytest

from core.genai.rag.document_reader import decode_text, document_blocks, document_text
from tests.conftest import REFERENCE_SAMPLE_DIR, requires_reference_samples

THESIS = REFERENCE_SAMPLE_DIR


def _read(name):
    with open(os.path.join(THESIS, name), "rb") as f:  # ゴールデン入力は読むだけ
        return f.read()


@requires_reference_samples
def test_pdf_pages():
    text = document_text(_read("CE_analysis_Nefecon+BSC_vs_BSC.pdf"), "pdf")
    assert text.startswith("[page 1]") and "[page 2]" in text
    assert "semi-Markov" in text


@requires_reference_samples
def test_docx_tables_in_order():
    text = document_text(_read("389456.docx"), "docx")
    caption = text.index("Supplementary Table 3.")
    table = text.index("| CKD stage | Patients at diagnosis (%) |", caption)
    assert caption < table < text.index("Supplementary Table 4.")
    assert "| CKD 1* | 3% |" in text


def test_xlsx_and_csv():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        z.writestr(
            "xl/workbook.xml",
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<sheets><sheet name="Inputs" r:id="rId1"/></sheets></workbook>',
        )
        z.writestr(
            "xl/_rels/workbook.xml.rels",
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        )
        z.writestr(
            "xl/sharedStrings.xml",
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
            "<si><t>State</t></si><si><t>Share</t></si><si><t>A</t></si></sst>",
        )
        z.writestr(
            "xl/worksheets/sheet1.xml",
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>'
            '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
            '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>0.25</v></c></row></sheetData></worksheet>',
        )
    assert (
        document_text(buffer.getvalue(), "xlsx")
        == "[sheet Inputs]\n| State | Share |\n| --- | --- |\n| A | 0.25 |"
    )
    assert document_text(b"a,b\n1,2\n", "csv") == "| a | b |\n| --- | --- |\n| 1 | 2 |"
    with pytest.raises(ValueError):
        document_text(b"x", "other")


def test_decode_text_detects_japanese_encodings():
    text = "ハチ北スキー場の山頂へ行く"
    for encoding in ("utf-8", "utf-8-sig", "utf-16", "cp932", "iso2022_jp"):
        assert decode_text(text.encode(encoding)) == text, encoding
    declared = f'<meta charset="euc-jp"><p>{text}</p>'
    assert decode_text(declared.encode("euc_jp")) == declared
    with pytest.raises(ValueError):
        decode_text(b"\x89PNG\x00\x00", strict=True)


def test_markdown_is_split_by_headings():
    data = "前書き\n# 場所\n山頂\n```\n# コード\n```\n## 料金\n千円\n".encode()
    blocks = document_blocks(data, "md")
    assert [b.locator for b in blocks] == ["beginning", "section 場所", "section 料金"]
    assert "# コード" in blocks[1].text


def test_html_body_only():
    data = """<html><head><title>案内</title><style>p{color:red}</style><script>var x = "秘密";</script></head>
    <body><h1>リフト</h1><p>朝は
      <b>9時</b>から。</p><ul><li>一日券<li>半日券</ul>
      <table><tr><th>券<th>料金<tr><td>一日券<td>5000</table>
      <h2>山頂</h2><p>景色 &amp; 風</p><img src="x.png" alt="山頂の写真"></body></html>""".encode()
    text = document_text(data, "html")
    assert "秘密" not in text and "color" not in text
    assert "# リフト\n\n朝は 9時から。" in text and "- 一日券\n- 半日券" in text
    assert "| 券 | 料金 |\n| --- | --- |\n| 一日券 | 5000 |" in text
    assert "景色 & 風" in text and "山頂の写真" in text
    assert [b.locator for b in document_blocks(data, "html")] == ["beginning", "section リフト", "section 山頂"]


def test_json_and_xml():
    assert '"名前": "リフト"' in document_text(b'{"\\u540d\\u524d":"\\u30ea\\u30d5\\u30c8"}', "json")
    with pytest.raises(ValueError):
        document_text(b"{broken", "json")
    assert document_text('<a name="山頂">1221</a>'.encode(), "xml") == '<a name="山頂">1221</a>'
