# core/service/process/edit/script_pdf_exporter.py
"""
作品のすべてのシーンの台本を、PDFにする(docs/architecture.md 8節)。対象は編集用の下書きの内容。

載せるもの: 作品の題名と全体の文字数・分の目安、シーンごとに見出し(Act・Scene・題)・場所・文字数と分の目安・あらすじ、
話者(配役の人物の名前)と台詞を話す順に。文字数はConsoleのScriptタブと同じ数え方(空白・改行を数えない。350字=1分)。
"""

import re

from core.infra.io.script_pdf_writer import ScriptPdfScene, write_script_pdf
from core.service.process.edit.script_csv_editor import cast_names, load_scenes

CHARS_PER_MINUTE = 350  # apps/AIDC-Console/static/dramaturgy_editor_panel.jsのSCRIPT_CHARS_PER_MINUTEと同じ


def script_length(text: str) -> int:
    """空白・改行を除いた文字数(コードポイントで数える。絵文字も1文字)。"""
    return len(re.sub(r"\s", "", text))


def length_label(count: int) -> str:
    return f"{count}字 · 約{count / CHARS_PER_MINUTE:.1f}分"


def export_script_pdf(db_path: str, draft_id: str, dramaturgy_id: str) -> bytes:
    content, dramaturgy, entries = load_scenes(db_path, draft_id, dramaturgy_id)
    casts = cast_names(content, dramaturgy)
    locations = {loc["key"]: loc.get("name") for loc in content.get("locations", [])}
    scenes: list[ScriptPdfScene] = []
    total = 0
    for entry in entries:
        lines = [(casts.get(line["cast"]["ref"], ""), line["text"]) for line in entry.lines()]
        count = sum(script_length(text) for _, text in lines)
        total += count
        scenes.append(
            ScriptPdfScene(
                heading=entry.label,
                lines=lines,
                synopsis=entry.scene.get("synopsis") or None,
                location=locations.get((entry.scene.get("location") or {}).get("ref")) or None,
                length=length_label(count) if lines else None,
            )
        )
    summary = f"{len(entries)}シーン · 全体 {length_label(total)}({CHARS_PER_MINUTE}字=1分で換算)"
    return write_script_pdf(dramaturgy.get("title") or "台本", scenes, summary)
