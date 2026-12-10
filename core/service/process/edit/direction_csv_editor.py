# core/service/process/edit/direction_csv_editor.py
"""
作品の演出付きの原稿(台詞ごとのDialogue: 音声にする文・ト書き・演出)を、CSVで書き出し、直したCSVを下書きに取り込む
(Build with AIのDirection、Dramaturgy EditorのScenesタブ。docs/architecture.md 8節)。台詞の文言はシーンと台詞のCSV
(script_csv_editor)で直す。

取り込みの規則:
- 行はline_id(台詞の識別子)で台詞に対応付ける。CSVに無い台詞の原稿はそのまま。台詞は増やしも減らしもしない
- 原稿のある台詞は書き換える(空の欄はその属性を消す。音声にする文が空なら台詞の文言)。原稿の無い台詞は、何か書いたときだけ作る
  (画面のDirectionのSaveと同じ)。原稿を消すのはDirectionのClear Direction
- 話者(speaker)・台詞(line)の列は参考。直しても取り込まない(違えば注意を返す)
- 音声にする文が台詞の文言と(感情タグと空白を除いて)違えば、取り込んだうえで注意を返す
- 誤りが1つでもあれば、行の番号を添えて全体を断る(途中まで取り込まない)
"""

from typing import Any

import yaml

from core.infra.io.script_csv_converter import (
    DIRECTION_COLUMNS,
    DIRECTION_FIELDS,
    DIRECTION_REQUIRED_COLUMNS,
    normalize,
    read_script_csv,
    write_script_csv,
)
from core.prompt.ai_build.direction import bare_text
from core.service.process.edit import drama_draft_editor
from core.service.process.edit.script_csv_editor import (
    MAX_SHOWN_ERRORS,
    SceneEntry,
    ScriptCsvOutcome,
    cast_names,
    load_scenes,
)


def _dialogues(entry: SceneEntry) -> dict[str, dict[str, Any]]:
    """台詞のkey→演出付きの台詞(Dialogue)。"""
    return {
        e["line"]["ref"]: e
        for e in entry.scene.get("elements") or []
        if e.get("type") == "dialogue" and e.get("line")
    }


def _values(dialogue: dict[str, Any]) -> dict[str, str]:
    """原稿の欄の値(CSVの列名→値。無い属性は空)。"""
    direction = dialogue.get("direction") or {}
    return {
        "text": normalize(dialogue.get("text")),
        "action": normalize(dialogue.get("action")),
        **{f: normalize(direction.get(f)) for f in DIRECTION_FIELDS},
    }


def export_direction_csv(db_path: str, draft_id: str, dramaturgy_id: str) -> bytes:
    """作品のすべての台詞の、演出付きの原稿のCSV(原稿の無い台詞は欄が空)。"""
    content, dramaturgy, entries = load_scenes(db_path, draft_id, dramaturgy_id)
    casts = cast_names(content, dramaturgy)
    rows: list[dict[str, object]] = []
    for entry in entries:
        dialogues = _dialogues(entry)
        for number, line in enumerate(entry.lines(), start=1):
            dialogue = dialogues.get(line["key"])
            rows.append(
                {
                    "act": entry.act_number,
                    "scene": entry.scene_number,
                    "number": number,
                    "speaker": casts.get(line["cast"]["ref"], ""),
                    "line": line["text"],
                    **(_values(dialogue) if dialogue else {}),
                    "scene_id": entry.scene["id"],
                    "line_id": line["id"],
                }
            )
    return write_script_csv(rows, DIRECTION_COLUMNS)


def import_direction_csv(
    db_path: str, draft_id: str, dramaturgy_id: str, data: bytes, apply: bool
) -> ScriptCsvOutcome:
    """直したCSVで変わる内容を返し、applyなら下書きに取り込む。誤りがあればValueError。"""
    content, dramaturgy, entries = load_scenes(db_path, draft_id, dramaturgy_id)
    rows = read_script_csv(data, DIRECTION_REQUIRED_COLUMNS)
    if not rows:
        raise ValueError("CSVに行がありません。")
    casts = cast_names(content, dramaturgy)
    where = {
        line["id"]: (entry, number, line)
        for entry in entries
        for number, line in enumerate(entry.lines(), start=1)
    }
    errors: list[str] = []
    warnings: list[str] = []
    seen: set[str] = set()
    patches: dict[
        str, tuple[SceneEntry, list[dict[str, Any]], int]
    ] = {}  # シーンのid→(シーン, 原稿, 新しく作る数)
    for row in rows:
        found = where.get(row["line_id"])
        if found is None:
            errors.append(
                f"{row.number}行目: line_idの台詞がありません"
                + (
                    "(台詞を足すときは、ScriptのCSVで足してください)。"
                    if not row["line_id"]
                    else "。"
                )
            )
            continue
        if row["line_id"] in seen:
            errors.append(f"{row.number}行目: 同じ台詞(line_id)の行が2つあります。")
            continue
        seen.add(row["line_id"])
        entry, number, line = found
        if row["scene_id"] and row["scene_id"] != entry.scene["id"]:
            errors.append(
                f"{row.number}行目: scene_idが、line_idの台詞のシーン({entry.label})と食い違います。"
            )
            continue
        label = f"{entry.label}の台詞{number}"
        if ("line" in row.values and row["line"] != normalize(line["text"])) or (
            "speaker" in row.values and row["speaker"] != casts.get(line["cast"]["ref"], "")
        ):
            warnings.append(
                f"{row.number}行目: 話者・台詞の列は取り込みません(台詞はScriptで直してください)。"
            )
        dialogue = _dialogues(entry).get(line["key"])
        values = {column: row[column] for column in ("text", "action", *DIRECTION_FIELDS)}
        if values == (_values(dialogue) if dialogue else {k: "" for k in values}):
            continue
        if dialogue is None and not any(values.values()):
            continue
        if values["text"] and bare_text(values["text"]) != bare_text(line["text"]):
            warnings.append(
                f"{label}: 音声にする文が台詞の文言と違います(音声はこの文で作ります)。"
            )
        own = {"text": values["text"] or line["text"], "action": values["action"] or None}
        direction = {f: values[f] or None for f in DIRECTION_FIELDS}  # nullはその属性を消す
        _, elements, created = patches.setdefault(entry.scene["id"], (entry, [], 0))
        if dialogue is not None:
            elements.append({"id": dialogue["id"], **own, "direction": direction})
            continue
        elements.append(
            {
                "type": "dialogue",
                "order": line.get("order", number - 1),
                "line": {"ref": line["key"]},
                "cast": {"ref": line["cast"]["ref"]},
                **{k: v for k, v in own.items() if v is not None},
                "direction": {k: v for k, v in direction.items() if v is not None},
            }
        )
        patches[entry.scene["id"]] = (entry, elements, created + 1)
    if errors:
        shown = errors[:MAX_SHOWN_ERRORS]
        rest = len(errors) - len(shown)
        raise ValueError(
            "CSVに誤りがあるので、取り込みませんでした:\n"
            + "\n".join(f"* {e}" for e in shown)
            + (f"\n* ほか{rest}件" if rest else "")
        )
    changes = [
        f"{entry.label}: 演出を{len(elements)}行変更" + (f"(新しく{created}行)" if created else "")
        for entry, elements, created in patches.values()
    ]
    if not (apply and patches):
        return ScriptCsvOutcome(changes, warnings)
    acts: dict[str, dict[str, Any]] = {}
    for entry, elements, _ in patches.values():
        act = acts.setdefault(entry.act["id"], {"id": entry.act["id"], "scenes": []})
        act["scenes"].append({"id": entry.scene["id"], "elements": elements})
    patch_yaml = yaml.safe_dump(
        {"dramaturgies": [{"id": dramaturgy_id, "acts": list(acts.values())}]},
        allow_unicode=True,
        sort_keys=False,
    )
    revision = drama_draft_editor.import_yaml(db_path, draft_id, patch_yaml)
    return ScriptCsvOutcome(changes, warnings, revision)
