# tests/gui/test_console_data_viewer.py
"""
Data Viewerが、形式ごとに合った見せ方をすることを、本物のブラウザで確かめる(動かし方はtest_console_smoke.pyと同じ)。

- DOCXは見出し・表・画像、XLSXはシートのタブ・結合したセル・書式どおりの日付、CSVは引用符の中の改行、Markdownは整形、
  JSONは値を変えない字下げ、GeoPackageは地図と属性の表(互いに選べる)
- 取り込んだ文書の中のスクリプトは動かず、危ないリンクは開けない
- 読めないファイルは、ダウンロードの案内になる
"""

import base64
import io
import zipfile

import pytest

from core.gis.io.geopackage import write_feature_layers
from tests.conftest import parse_yaml
from tests.gui.test_console_smoke import CHROME, WATCH_SCRIPT, Console, server_url  # noqa: F401

playwright_api = pytest.importorskip("playwright.sync_api")
pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い")

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
OFFICE = "http://schemas.openxmlformats.org"
REL = f"{OFFICE}/officeDocument/2006/relationships"


def _zip(members: dict) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, data in members.items():
            archive.writestr(name, data)
    return buffer.getvalue()


def _content_types(overrides: dict[str, str]) -> str:
    items = "".join(
        f'<Override PartName="{part}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>'
        for part, kind in overrides.items()
    )
    return (
        f'<Types xmlns="{OFFICE}/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        f'<Default Extension="png" ContentType="image/png"/>{items}</Types>'
    )


def _rels(items: list[tuple[str, str, str, str]]) -> str:
    body = "".join(f'<Relationship Id="{i}" Type="{REL}/{kind}" Target="{target}"{extra}/>' for i, kind, target, extra in items)
    return f'<Relationships xmlns="{OFFICE}/package/2006/relationships">{body}</Relationships>'


def _docx() -> bytes:
    external = ' TargetMode="External"'
    picture = (
        '<w:p><w:r><w:drawing><wp:inline><wp:extent cx="952500" cy="952500"/><a:graphic><a:graphicData><pic:pic>'
        '<pic:blipFill><a:blip r:embed="r1"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="952500"/>'
        "</a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
    )
    links = "".join(
        f'<w:p><w:hyperlink {target}><w:r><w:t>{text}</w:t></w:r></w:hyperlink></w:p>'
        for target, text in (('r:id="r2"', "Web"), ('r:id="r3"', "危険"), ('w:anchor="end"', "末尾へ"))
    )
    filler = "".join(f"<w:p><w:r><w:t>本文{i}</w:t></w:r></w:p>" for i in range(80))
    document = (
        f'<w:document xmlns:w="{OFFICE}/wordprocessingml/2006/main" xmlns:r="{REL}" xmlns:a="{OFFICE}/drawingml/2006/main" '
        f'xmlns:wp="{OFFICE}/drawingml/2006/wordprocessingDrawing" xmlns:pic="{OFFICE}/drawingml/2006/picture"><w:body>'
        "<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>総合調査報告書</w:t></w:r></w:p>"
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>山頂</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>1221</w:t></w:r></w:p></w:tc></w:tr></w:tbl>"
        f'{picture}{links}{filler}<w:p><w:bookmarkStart w:id="1" w:name="end"/><w:r><w:t>末尾</w:t></w:r></w:p></w:body></w:document>'
    )
    return _zip(
        {
            "[Content_Types].xml": _content_types({"/word/document.xml": "wordprocessingml.document.main"}),
            "_rels/.rels": _rels([("r1", "officeDocument", "word/document.xml", "")]),
            "word/document.xml": document,
            "word/_rels/document.xml.rels": _rels(
                [
                    ("r1", "image", "media/a.png", ""),
                    ("r2", "hyperlink", "https://example.com/", external),
                    ("r3", "hyperlink", "javascript:parent.hacked=1", external),
                ]
            ),
            "word/media/a.png": PNG,
        }
    )


def _xlsx() -> bytes:
    main = f'xmlns="{OFFICE}/spreadsheetml/2006/main"'
    first = (
        f'<worksheet {main}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>結合</t></is></c></row>'
        '<row r="3"><c r="B3" s="1"><v>46000</v></c><c r="C3" t="inlineStr"><is><t>&lt;b&gt;文字&lt;/b&gt;</t></is></c></row></sheetData>'
        '<mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells></worksheet>'
    )
    second = f'<worksheet {main}><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>'
    styles = (
        f'<styleSheet {main}><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders>'
        '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>'
    )
    return _zip(
        {
            "[Content_Types].xml": _content_types(
                {
                    "/xl/workbook.xml": "spreadsheetml.sheet.main",
                    "/xl/styles.xml": "spreadsheetml.styles",
                    "/xl/worksheets/sheet1.xml": "spreadsheetml.worksheet",
                    "/xl/worksheets/sheet2.xml": "spreadsheetml.worksheet",
                }
            ),
            "_rels/.rels": _rels([("r1", "officeDocument", "xl/workbook.xml", "")]),
            "xl/workbook.xml": f'<workbook {main} xmlns:r="{REL}"><sheets><sheet name="予定" sheetId="1" r:id="r1"/>'
            '<sheet name="集計" sheetId="2" r:id="r2"/></sheets></workbook>',
            "xl/_rels/workbook.xml.rels": _rels(
                [("r1", "worksheet", "worksheets/sheet1.xml", ""), ("r2", "worksheet", "worksheets/sheet2.xml", ""), ("r3", "styles", "styles.xml", "")]
            ),
            "xl/styles.xml": styles,
            "xl/worksheets/sheet1.xml": first,
            "xl/worksheets/sheet2.xml": second,
        }
    )


def test_data_viewer_shows_each_format(server_url, client, project):  # noqa: F811
    datasets_dir = project.layout.datasets_dir
    markdown = "# 案内\n\n- **太字**\n\n|a|b|\n|-|-|\n|1|2|\n\n[危険](javascript:parent.hacked=1) <img src=x onerror='parent.hacked=1'><script>parent.hacked=1</script>"
    files = {
        "report.docx": _docx(),
        "plan.xlsx": _xlsx(),
        "table.csv": '場所,説明\n山頂,"1行目\n2行目, ""引用"""\n'.encode(),
        "guide.md": markdown.encode(),
        "data.json": b'{"id":12345678901234567890,"list":[1.0,{}],"text":"a,{b"}',
        "broken.docx": _zip({"word/document.xml": "<x"}),
    }
    for name, data in files.items():
        with open(f"{datasets_dir}/{name}", "wb") as f:
            f.write(data)
    write_feature_layers(
        f"{datasets_dir}/map.gpkg",
        {
            "リフト": [("LINESTRING (134.50 35.40, 134.51 35.41)", {"名前": "第1"}), (None, {"名前": "計画中"})],
            "施設": [("POINT (134.505 35.40)", {"名前": "食堂"})],
        },
    )
    pid = project.project_id
    datasets = {d["filename"]: d for d in parse_yaml(client.get(f"/projects/{pid}/datasets"))["datasets"]}

    with playwright_api.sync_playwright() as p:
        browser = p.chromium.launch(executable_path=CHROME, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.route("**/*", lambda route: route.continue_() if route.request.url.startswith((server_url, "about:", "data:", "blob:")) else route.abort())
        page.add_init_script(
            f"if (window === top) {{ localStorage.setItem('aidc_server_base_url', '{server_url}'); localStorage.setItem('aidc.uiLanguage', 'ja'); }}"
        )
        page.goto(f"{server_url}/app/")
        page.wait_for_function("() => document.querySelectorAll('.menu-top-btn').length > 0")
        page.evaluate(WATCH_SCRIPT)
        ui = Console(page, "ja")
        page.evaluate(
            "async (path) => setCurrentProject(await apiFetch('/projects/open', { method: 'POST', bodyObj: { path } }))",
            str(project.layout.root_dir),
        )
        ui.settle()
        body = page.locator("#dv-body")
        frame = page.frame_locator("#dv-body iframe")

        def show(name, selector):
            page.evaluate("(d) => { mountDataViewerPanel(state.project.project_id, d.file_id, d.filename, d.file_format); }", datasets[name])
            page.wait_for_selector(f"#dv-body {selector}")
            ui.settle()
            ui.shot(f"data_viewer_{name}")

        show("report.docx", "iframe")
        frame.get_by_text("総合調査報告書").wait_for()
        assert frame.locator("table td").all_inner_texts() == ["山頂", "1221"]
        assert frame.locator("img").evaluate("(img) => img.naturalWidth") == 1
        assert frame.get_by_text("Web", exact=True).locator("xpath=ancestor::a").get_attribute("target") == "_blank"
        assert frame.locator("a", has_text="危険").get_attribute("href") is None
        frame.locator("a", has_text="末尾へ").click()
        page.wait_for_timeout(300)
        assert frame.get_by_text("末尾", exact=True).evaluate("(e) => e.getBoundingClientRect().top < innerHeight")

        show("plan.xlsx", "table")
        assert body.locator(".panel-tab").all_inner_texts() == ["予定", "集計"]
        assert body.locator("td[colspan='3']").inner_text() == "結合"
        assert body.locator("tr").nth(3).locator("td").all_inner_texts() == ["", "2025/12/09", "<b>文字</b>"]
        body.locator(".panel-tab", has_text="集計").click()
        assert body.locator("td").all_inner_texts() == ["42"]

        show("table.csv", "table")
        assert body.locator("td").all_inner_texts() == ["山頂", '1行目\n2行目, "引用"']

        show("guide.md", "iframe")
        assert frame.locator("h1").inner_text() == "案内" and frame.locator("li strong").inner_text() == "太字"
        assert frame.locator("td").all_inner_texts() == ["1", "2"]
        assert frame.locator("a").get_attribute("href") is None

        show("data.json", ".text-viewer")
        text = body.locator(".text-viewer").inner_text()
        assert text.splitlines()[1] == '  "id": 12345678901234567890,'
        assert "1.0," in text and "{}" in text and '"a,{b"' in text

        show("map.gpkg", ".leaflet-container path")
        assert body.locator(".leaflet-overlay-pane path").count() == 2
        assert body.locator("tr[data-feature]").count() == 2
        body.locator(".panel-tab", has_text="施設").click()
        body.locator("tr[data-feature]", has_text="食堂").click()
        assert body.locator("tr.selected").count() == 1 and body.locator("path[stroke='#d9480f']").count() == 1
        page.wait_for_timeout(500)
        ui.shot("data_viewer_map_selected")
        body.locator(".panel-tab", has_text="リフト").click()
        body.locator("path[stroke='#000000']").first.dispatch_event("click")
        assert "第1" in body.locator("tr.selected").inner_text()

        assert page.evaluate("() => window.hacked") is None
        errors = page.evaluate("() => window.__aidcErrors")
        show("broken.docx", ".placeholder + .panel-actions a[download]")
        browser.close()

    assert page_errors == [], page_errors
    assert errors == [], errors
