# core/infra/io/production_report_writer.py
"""
制作報告書(core.schema.formats.production_report)の出力。報告書を、見出し・段落・箇条書き・表の並び(ブロック)にしてから、
MarkdownとPDFに書き出す(同じ中身を2つの形にするため)。

章: 1.基本情報/2.案件概要/3.業務進捗状況(最終報告は制作工程の実施実績)/4.企画書との整合性/5.前回の報告書からの差分/
6.行政側への確認・協議事項(無ければ章ごと省略)。各章は、利用者か生成AIが書いた文章のあとに、集めた事実の表・一覧を置く。
PDFの書体は台本のPDFと同じPDFの標準の日本語書体(script_pdf_writer)。下書きは各ページに「下書き」と入れる。
"""

from io import BytesIO
from typing import Any, Optional, Union
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from core.infra.io.script_pdf_writer import GOTHIC, MINCHO
from core.schema.formats.production_report import STAGES, ProductionReport, ReportProfile

BILLING_LABELS = {"lead": "主役", "supporting": "脇役", "minor": "端役"}
PROFILE_LABELS = [
    ("business_name", "業務名"),
    ("client", "発注者"),
    ("contractor", "受注者"),
    ("contract_period", "契約期間"),
    ("person_in_charge", "担当者"),
]
SECTION_TITLES = {
    "overview": "案件概要",
    "progress": "業務進捗状況",
    "results": "制作工程の実施実績",
    "consistency": "企画書との整合性",
    "diff": "前回の報告書からの差分",
    "consultation": "行政側への確認・協議事項",
}

Block = tuple  # ("title", text) / ("h2", text) / ("p", text) / ("ul", [text]) / ("table", [見出し], [[セル]]) / ("note", text)


def report_title(report: ProductionReport) -> str:
    return f"制作報告書(第{report.number}報)"


def section_title(key: str, report: ProductionReport) -> str:
    return SECTION_TITLES["results" if key == "progress" and report.final else key]


def _done(item: dict[str, Any]) -> str:
    if item.get("total") is None:
        return str(item["done"])
    return f"{item['done']} / {item['total']}"


def _rate(item: dict[str, Any]) -> str:
    total = item.get("total")
    return f"{round(item['done'] * 100 / total)}%" if total else "-"


def fact_blocks(key: str, report: ProductionReport) -> list[Block]:
    """章の事実の部分(文章を除く)。生成AIへの材料にも使う。"""
    facts = report.facts
    if key == "overview":
        o = facts.get("overview", {})
        rows = [[label, o.get(k) or ""] for k, label in
                (("title", "作品名"), ("catchphrase", "キャッチコピー"), ("logline", "ログライン"), ("intent", "企画意図"), ("target_area", "対象地域"))]  # fmt: skip
        blocks: list[Block] = [("table", ["項目", "内容"], [r for r in rows if r[1]])]
        if o.get("synopsis"):
            blocks += [("note", "作品のあらすじ"), ("p", o["synopsis"])]
        blocks.append(("ul", [f"構成: {o.get('acts', 0)}幕・{o.get('scenes', 0)}シーン",
                              f"台本: {o.get('chars', 0)}字(約{o.get('minutes', 0)}分。350字を1分として換算)"]))  # fmt: skip
        casts = o.get("casts", [])
        if casts:
            blocks += [("note", "登場人物と配役"),
                       ("table", ["人物", "役の重さ", "声"],
                        [[c["name"], BILLING_LABELS.get(c.get("billing") or "", "-"), c.get("voice") or "-"] for c in casts])]  # fmt: skip
        return blocks
    if key == "progress":
        items = facts.get("progress", {}).get("items", [])
        blocks = [("table", ["工程", "状況", "割合"], [[i["label"], _done(i), _rate(i)] for i in items])]
        versions = facts.get("versions", [])
        if report.final:
            if versions:
                blocks += [("note", "版の確定の履歴"), ("table", ["版", "確定日", "メモ"], [[f"v{v['version']}", v["date"], v["note"]] for v in versions])]
            log = facts.get("change_log", [])
            if log:
                blocks += [("note", "変更の記録"),
                           ("table", ["日付", "見出し", "内容"], [[e["date"], e["title"], "、".join(e.get("changes") or []) or e.get("intent", "")] for e in log])]  # fmt: skip
        elif versions:
            last = versions[-1]
            blocks.append(("ul", [f"集計の対象: 確定した版 v{last['version']}({last['date']}確定)。未確定の変更は含まない。"]))
        return blocks
    if key == "consistency":
        c = facts.get("consistency", {})
        if c.get("baseline_version") is None:
            blocks = [("ul", ["基準となる企画書(企画書の入った確定版)がありません。"])]
        else:
            blocks = [("ul", [f"基準: 確定版 v{c['baseline_version']}({(c.get('baseline_date') or '')[:10]})の企画書"])]
            changed = [f for f in c.get("fields", []) if f["changed"]]
            blocks.append(("table", ["項目", "基準の企画書", "今の企画書"], [[f["label"], f["baseline"], f["current"]] for f in changed])
                          if changed else ("ul", ["企画書の項目に、基準からの変更はありません。"]))  # fmt: skip
            chars = c.get("characters", {})
            notes = []
            if chars.get("added"):
                notes.append(f"企画書の登場人物に追加: {'、'.join(chars['added'])}")
            if chars.get("removed"):
                notes.append(f"企画書の登場人物から削除: {'、'.join(chars['removed'])}")
            if notes:
                blocks.append(("ul", notes))
        missing = c.get("proposal_characters_not_in_work") or []
        if missing:
            blocks.append(("ul", [f"企画書にあり、作品の登場人物にいない人物: {'、'.join(missing)}"]))
        changes = c.get("changes", [])
        if changes:
            blocks += [("note", "変更の理由(変更の記録)"),
                       ("table", ["日付", "見出し", "理由", "企画書との違い"],
                        [[e["date"], e["title"], e.get("intent", ""), "、".join(e.get("proposal_points") or [])] for e in changes])]  # fmt: skip
        return blocks
    if key == "diff":
        d = facts.get("diff", {})
        if not d.get("previous_number"):
            return [("ul", ["前回の報告書はありません(初回の報告)。"])]
        blocks = [("ul", [f"比較元: 第{d['previous_number']}報({d.get('previous_date', '')})"])]
        progress = d.get("progress", [])
        if progress:
            blocks.append(("table", ["工程", "前回", "今回"],
                           [[p["label"], "-" if p["before"] is None else str(p["before"]), _done({"done": p["after"], "total": p["total"]})] for p in progress]))  # fmt: skip
        notes = [f"{s['label']}: {s['before']} → {s['after']}" for s in d.get("structure", [])]
        for key, label in (("casts_added", "配役の追加"), ("casts_removed", "配役の削除"), ("proposal_changed", "企画書の変更")):
            if d.get(key):
                notes.append(f"{label}: {'、'.join(d[key])}")
        if notes:
            blocks.append(("ul", notes))
        elif not progress:
            blocks.append(("ul", ["前回から、工程の進み具合・構成・配役・企画書に変更はありません。"]))
        if d.get("new_changes"):
            blocks += [("note", "前回の後の変更の記録"), ("ul", d["new_changes"])]
        return blocks
    return []


def basic_rows(report: ProductionReport, profile: ReportProfile) -> list[list[str]]:
    """1.基本情報の表の行([項目, 内容])。画面の表示にも使う。"""
    facts = report.facts
    rows = [["報告書", f"第{report.number}報"], ["報告日", report.report_date], ["段階", STAGES.get(report.stage, report.stage)]]
    rows += [[label, getattr(profile, key)] for key, label in PROFILE_LABELS if getattr(profile, key)]
    rows += [["作品名", facts.get("overview", {}).get("title", "")], ["プロジェクト", facts.get("project_name", "")]]
    if facts.get("model_version"):
        rows.append(["集計の対象", f"確定した版 v{facts['model_version']}(集計: {(facts.get('collected_at') or '')[:16].replace('T', ' ')})"])
    return rows


def report_blocks(report: ProductionReport, profile: ReportProfile) -> list[Block]:
    title = report_title(report) + ("(下書き)" if report.status == "draft" else "")
    blocks: list[Block] = [("title", title)]
    number = 1
    blocks += [("h2", f"{number}. 基本情報"), ("table", ["項目", "内容"], basic_rows(report, profile))]
    texts = {s.key: s.text.strip() for s in report.sections}
    for key in ("overview", "progress", "consistency", "diff"):
        number += 1
        blocks.append(("h2", f"{number}. {section_title(key, report)}"))
        for paragraph in [p for p in texts.get(key, "").split("\n\n") if p.strip()]:
            blocks.append(("p", paragraph.strip()))
        blocks += fact_blocks(key, report)
    if report.consultation:
        number += 1
        blocks += [("h2", f"{number}. {SECTION_TITLES['consultation']}"), ("ul", report.consultation)]
    return blocks


# ---------------------------------------------------------------------------
# Markdown
# ---------------------------------------------------------------------------


def _md_cell(value: Any) -> str:
    return str(value if value is not None else "").replace("|", "\\|").replace("\n", "<br>")


def to_markdown(blocks: list[Block]) -> str:
    out: list[str] = []
    for block in blocks:
        kind = block[0]
        if kind == "title":
            out += [f"# {block[1]}", ""]
        elif kind == "h2":
            out += [f"## {block[1]}", ""]
        elif kind == "note":
            out += [f"**{block[1]}**", ""]
        elif kind == "p":
            out += [block[1], ""]
        elif kind == "ul":
            out += [f"- {_md_cell(item)}" for item in block[1]] + [""]
        elif kind == "table":
            headers, rows = block[1], block[2]
            out.append("| " + " | ".join(_md_cell(h) for h in headers) + " |")
            out.append("|" + "|".join(" --- " for _ in headers) + "|")
            out += ["| " + " | ".join(_md_cell(c) for c in row) + " |" for row in rows]
            out.append("")
    return "\n".join(out).rstrip() + "\n"


# ---------------------------------------------------------------------------
# PDF
# ---------------------------------------------------------------------------


def _styles() -> dict[str, ParagraphStyle]:
    base = {"fontName": MINCHO, "wordWrap": "CJK", "fontSize": 10, "leading": 15}
    return {
        "title": ParagraphStyle("title", **{**base, "fontName": GOTHIC, "fontSize": 17, "leading": 24, "spaceAfter": 3 * mm}),
        "h2": ParagraphStyle("h2", **{**base, "fontName": GOTHIC, "fontSize": 12.5, "leading": 18, "spaceBefore": 4 * mm, "spaceAfter": 2 * mm}),
        "note": ParagraphStyle("note", **{**base, "fontName": GOTHIC, "fontSize": 10, "spaceBefore": 2 * mm, "spaceAfter": 1 * mm}),
        "p": ParagraphStyle("p", **{**base, "spaceAfter": 2 * mm}),
        "li": ParagraphStyle("li", **{**base, "leftIndent": 4 * mm, "bulletIndent": 0}),
        "cell": ParagraphStyle("cell", **{**base, "fontSize": 9, "leading": 13}),
        "head": ParagraphStyle("head", **{**base, "fontName": GOTHIC, "fontSize": 9, "leading": 13}),
    }


def _text(value: Any) -> str:
    return escape(str(value if value is not None else "")).replace("\n", "<br/>")


def to_pdf(blocks: list[Block], title: str, draft: bool) -> bytes:
    for font in (MINCHO, GOTHIC):
        if font not in pdfmetrics.getRegisteredFontNames():
            pdfmetrics.registerFont(UnicodeCIDFont(font))
    styles = _styles()
    width = A4[0] - 40 * mm
    story: list[Union[Paragraph, Spacer, Table]] = []
    for block in blocks:
        kind = block[0]
        if kind in ("title", "h2", "note", "p"):
            story.append(Paragraph(_text(block[1]), styles[kind]))
        elif kind == "ul":
            story += [Paragraph(_text(item), styles["li"], bulletText="・") for item in block[1]]
            story.append(Spacer(1, 1.5 * mm))
        elif kind == "table":
            headers, rows = block[1], block[2]
            data = [[Paragraph(_text(h), styles["head"]) for h in headers]]
            data += [[Paragraph(_text(c), styles["cell"]) for c in row] for row in rows]
            first = 30 * mm if len(headers) > 1 else width
            widths: Optional[list[float]] = [first] + [(width - first) / (len(headers) - 1)] * (len(headers) - 1) if len(headers) > 1 else None
            table = Table(data, colWidths=widths, repeatRows=1)
            table.setStyle(
                TableStyle(
                    [
                        ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#999999")),
                        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#eeeeee")),
                        ("VALIGN", (0, 0), (-1, -1), "TOP"),
                        ("TOPPADDING", (0, 0), (-1, -1), 1.2 * mm),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 1.2 * mm),
                    ]
                )
            )
            story += [table, Spacer(1, 2 * mm)]

    def decorate(canvas, doc) -> None:
        canvas.saveState()
        canvas.setFont(MINCHO, 8.5)
        canvas.drawCentredString(A4[0] / 2, 10 * mm, f"- {doc.page} -")
        if draft:
            canvas.setFont(GOTHIC, 9)
            canvas.setFillColor(colors.HexColor("#c0392b"))
            canvas.drawRightString(A4[0] - 20 * mm, A4[1] - 12 * mm, "下書き(未発行)")
        canvas.restoreState()

    out = BytesIO()
    doc = SimpleDocTemplate(out, pagesize=A4, title=title, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm, bottomMargin=18 * mm)
    doc.build(story, onFirstPage=decorate, onLaterPages=decorate)
    return out.getvalue()
