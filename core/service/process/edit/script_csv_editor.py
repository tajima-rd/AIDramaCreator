# core/service/process/edit/script_csv_editor.py
"""
作品のシーン(題・あらすじ)と台詞を、CSVで書き出し、直したCSVを下書きに取り込む(docs/architecture.md 8節)。

取り込みの規則:
- CSVにあるシーンだけを変える(行の無いシーンはそのまま)。シーンは増やしも減らしもしない
- シーンは、scene_id、無ければact・sceneの番号、それも無ければ上の行のシーン。scene_idと番号が食い違えば断る(行を複製して番号だけ
  直した誤りを、別のシーンに入れないため)
- シーンの行: 題・あらすじを書き換える(空なら消す)。行が無ければ題・あらすじはそのまま
- 台詞の行: そのシーンの台詞の全体で、行の並びが話す順。line_idが同じ台詞は識別子を保って書き換え、line_idの無い行・複製した行は追加、
  CSVに無い台詞は削除(台詞が空の行も削除と同じ)。話者は配役の人物の名前
- 演出付きの原稿(Dialogue): 台詞を消したら原稿も消し、話者を変えたら原稿の配役も変える。文言を変えた台詞の原稿は残し、注意を返す
  (ScenesタブのScriptと同じ。Directionで作り直す)
- 誤りが1つでもあれば、行の番号を添えて全体を断る(途中まで取り込まない)
"""

from typing import Any, Optional

import yaml

from core.infra.io.model_definition_reader import load_documents
from core.infra.io.script_csv_converter import (
    LINE,
    SCENE,
    ScriptCsvRow,
    normalize,
    read_script_csv,
    write_script_csv,
)
from core.service.process.edit import drama_draft_editor

MAX_SHOWN_ERRORS = 20


class ScriptCsvOutcome:
    """changesは変わる内容(シーンごとに1つ)、warningsは注意。revisionは取り込んだときの下書きの履歴の番号(確かめただけならNone)。"""

    def __init__(self, changes: list[str], warnings: list[str], revision: Optional[int] = None):
        self.changes: list[str] = changes
        self.warnings: list[str] = warnings
        self.revision: Optional[int] = revision


class SceneEntry:
    """作品のシーン(act・sceneは下書きの対応表、act_number・scene_numberは1からの番号)。"""

    def __init__(self, act: dict[str, Any], scene: dict[str, Any], act_number: int, scene_number: int):
        self.act: dict[str, Any] = act
        self.scene: dict[str, Any] = scene
        self.act_number: int = act_number
        self.scene_number: int = scene_number

    @property
    def label(self) -> str:
        title = self.scene.get("title")
        return f"Act {self.act_number} · Scene {self.scene_number}" + (f" {title}" if title else "")

    def lines(self) -> list[dict[str, Any]]:
        return _ordered((self.scene.get("script") or {}).get("lines"))


def _ordered(items: Optional[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    return sorted(items or [], key=lambda item: item.get("order", 0))


def load_scenes(db_path: str, draft_id: str, dramaturgy_id: str) -> tuple[dict[str, Any], dict[str, Any], list[SceneEntry]]:
    documents = load_documents(drama_draft_editor.draft_yaml(db_path, draft_id))
    content = documents[0] if documents else {}
    dramaturgy = next((d for d in content.get("dramaturgies", []) if d.get("id") == dramaturgy_id), None)
    if dramaturgy is None:
        raise ValueError(f"作品が見つかりません: {dramaturgy_id}")
    entries = [
        SceneEntry(act, scene, act_number, scene_number)
        for act_number, act in enumerate(_ordered(dramaturgy.get("acts")), start=1)
        for scene_number, scene in enumerate(_ordered(act.get("scenes")), start=1)
    ]
    return content, dramaturgy, entries


def cast_names(content: dict[str, Any], dramaturgy: dict[str, Any]) -> dict[str, str]:
    """配役のkey→人物の名前。"""
    names = {c["key"]: normalize(c.get("name")) for c in content.get("characters", [])}
    return {c["key"]: names.get(c["character"]["ref"], "") for c in dramaturgy.get("casts", []) if c.get("character")}


def export_script_csv(db_path: str, draft_id: str, dramaturgy_id: str) -> bytes:
    """作品のすべてのシーンと台詞のCSV。"""
    content, dramaturgy, entries = load_scenes(db_path, draft_id, dramaturgy_id)
    casts = cast_names(content, dramaturgy)
    locations = {loc["key"]: loc.get("name") for loc in content.get("locations", [])}
    rows: list[dict[str, object]] = []
    for entry in entries:
        scene = entry.scene
        common = {"act": entry.act_number, "scene": entry.scene_number, "scene_id": scene["id"]}
        rows.append(
            {
                **common,
                "type": SCENE,
                "title": scene.get("title") or "",
                "synopsis": scene.get("synopsis") or "",
                "location": locations.get((scene.get("location") or {}).get("ref")) or "",
            }
        )
        rows += [
            {**common, "type": LINE, "speaker": casts.get(line["cast"]["ref"], ""), "text": line["text"], "line_id": line["id"]}
            for line in entry.lines()
        ]
    return write_script_csv(rows)


def import_script_csv(db_path: str, draft_id: str, dramaturgy_id: str, data: bytes, apply: bool) -> ScriptCsvOutcome:
    """直したCSVで変わる内容を返し、applyなら下書きに取り込む。誤りがあればValueError。"""
    content, dramaturgy, entries = load_scenes(db_path, draft_id, dramaturgy_id)
    rows = read_script_csv(data)
    if not rows:
        raise ValueError("CSVに行がありません。")
    reader = _Reader(entries, cast_names(content, dramaturgy))
    acts: dict[str, dict[str, Any]] = {}
    for entry, scene_row, line_rows in reader.group(rows):
        patch = reader.scene_patch(entry, scene_row, line_rows)
        if patch:
            act = acts.setdefault(entry.act["id"], {"id": entry.act["id"], "scenes": []})
            act["scenes"].append({"id": entry.scene["id"], **patch})
    if reader.errors:
        shown = reader.errors[:MAX_SHOWN_ERRORS]
        rest = len(reader.errors) - len(shown)
        raise ValueError(
            "CSVに誤りがあるので、取り込みませんでした:\n"
            + "\n".join(f"* {e}" for e in shown)
            + (f"\n* ほか{rest}件" if rest else "")
        )
    if not (apply and acts):
        return ScriptCsvOutcome(reader.changes, reader.warnings)
    patch_yaml = yaml.safe_dump(
        {"dramaturgies": [{"id": dramaturgy_id, "acts": list(acts.values())}]}, allow_unicode=True, sort_keys=False
    )
    revision = drama_draft_editor.import_yaml(db_path, draft_id, patch_yaml)
    return ScriptCsvOutcome(reader.changes, reader.warnings, revision)


class _Reader:
    """CSVの行をシーンに対応付け、変わる内容の部分YAMLにする。誤りはerrorsにためる。"""

    def __init__(self, entries: list[SceneEntry], casts: dict[str, str]):
        self.by_id: dict[str, SceneEntry] = {e.scene["id"]: e for e in entries}
        self.by_number: dict[tuple[str, str], SceneEntry] = {
            (str(e.act_number), str(e.scene_number)): e for e in entries
        }
        self.line_ids: set[str] = {line["id"] for e in entries for line in e.lines()}
        self.casts: dict[str, str] = casts
        self.errors: list[str] = []
        self.warnings: list[str] = []
        self.changes: list[str] = []

    def group(
        self, rows: list[ScriptCsvRow]
    ) -> list[tuple[SceneEntry, Optional[ScriptCsvRow], list[ScriptCsvRow]]]:
        """シーンごとの、シーンの行(無ければNone)と台詞の行。"""
        groups: dict[str, tuple[SceneEntry, list[ScriptCsvRow], list[ScriptCsvRow]]] = {}
        previous: Optional[SceneEntry] = None
        for row in rows:
            entry = self._entry(row, previous)
            previous = entry
            if entry is None:
                continue
            kind = row["type"].lower() or (LINE if row["speaker"] or row["text"] else "")
            _, scene_rows, line_rows = groups.setdefault(entry.scene["id"], (entry, [], []))
            if kind == SCENE:
                if row["speaker"] or row["text"]:
                    self.errors.append(f"{row.number}行目: シーンの行(scene)に話者・台詞があります。台詞はtypeをlineにしてください。")
                if scene_rows:
                    self.errors.append(f"{row.number}行目: {entry.label}のシーンの行(scene)が2つあります。")
                scene_rows.append(row)
            elif kind == LINE:
                if row["title"] or row["synopsis"]:
                    self.errors.append(f"{row.number}行目: 台詞の行(line)に題・あらすじがあります。シーンの行(scene)に書いてください。")
                line_rows.append(row)
            else:
                self.errors.append(f"{row.number}行目: typeはsceneかlineにしてください(今は「{row['type']}」)。")
        return [(entry, scene_rows[0] if scene_rows else None, lines) for entry, scene_rows, lines in groups.values()]

    def _entry(self, row: ScriptCsvRow, previous: Optional[SceneEntry]) -> Optional[SceneEntry]:
        number = (csv_number(row["act"]), csv_number(row["scene"]))
        if row["scene_id"]:
            entry = self.by_id.get(row["scene_id"])
            if entry is None:
                self.errors.append(f"{row.number}行目: scene_idのシーンが、この作品にありません。")
                return None
            actual = (str(entry.act_number), str(entry.scene_number))
            if any(written and written != now for written, now in zip(number, actual, strict=True)):
                self.errors.append(
                    f"{row.number}行目: act・sceneの番号とscene_idが食い違います(scene_idは{entry.label})。"
                    "行を足すときはscene_idを空にし、シーンを並べ替えた後ならCSVを書き出し直してください。"
                )
                return None
            return entry
        if any(number):
            entry = self.by_number.get(number)
            if entry is None:
                self.errors.append(f"{row.number}行目: act「{row['act']}」・scene「{row['scene']}」のシーンがありません。")
            return entry
        if previous is None:
            self.errors.append(f"{row.number}行目: どのシーンの行か分かりません(act・sceneの番号を書いてください)。")
        return previous

    def scene_patch(
        self, entry: SceneEntry, scene_row: Optional[ScriptCsvRow], line_rows: list[ScriptCsvRow]
    ) -> dict[str, Any]:
        patch: dict[str, Any] = {}
        notes: list[str] = []
        if scene_row is not None:
            for field, label in (("title", "題"), ("synopsis", "あらすじ")):
                before, after = normalize(entry.scene.get(field)), scene_row[field]
                if before != after:
                    patch[field] = after or None  # nullはその属性を消す
                    notes.append(f"{label}を{'変更' if before and after else '追加' if after else '削除'}")
        self._lines_patch(entry, line_rows, patch, notes)
        if notes:
            self.changes.append(f"{entry.label}: {'、'.join(notes)}")
        return patch

    def _lines_patch(
        self, entry: SceneEntry, rows: list[ScriptCsvRow], patch: dict[str, Any], notes: list[str]
    ) -> None:
        current = entry.lines()
        by_id = {line["id"]: line for line in current}
        dialogues = {
            e["line"]["ref"]: e
            for e in entry.scene.get("elements") or []
            if e.get("type") == "dialogue" and e.get("line")
        }
        kept: list[str] = []
        items: list[dict[str, Any]] = []
        elements: list[dict[str, Any]] = []
        added = changed = stale = 0
        for row in rows:
            if not row["text"]:
                continue
            before = by_id.get(row["line_id"]) if row["line_id"] not in kept else None
            if row["line_id"] and row["line_id"] not in self.line_ids:
                self.warnings.append(f"{row.number}行目: line_idの台詞が今の作品に無いので、新しい台詞として足します。")
            cast = self._cast(row, before)
            if cast is None:
                continue
            item = {"order": len(items), "cast": {"ref": cast}, "text": row["text"]}
            if before is None:
                added += 1
                items.append(item)
                continue
            kept.append(before["id"])
            items.append({"id": before["id"], **item})
            text_changed = normalize(before["text"]) != row["text"]
            cast_changed = before["cast"]["ref"] != cast
            changed += text_changed or cast_changed
            dialogue = dialogues.get(before["key"])
            if dialogue is not None:
                stale += text_changed
                if cast_changed:
                    elements.append({"id": dialogue["id"], "cast": {"ref": cast}})
        removed = [line for line in current if line["id"] not in kept]
        moved = kept != [line["id"] for line in current if line["id"] in kept]
        if not (added or changed or removed or moved):
            return
        lost = [dialogues[line["key"]] for line in removed if line["key"] in dialogues]
        patch["script"] = {"lines": [*items, *({"id": line["id"], "delete": True} for line in removed)]}
        elements += [{"id": e["id"], "delete": True} for e in lost]
        if elements:
            patch["elements"] = elements
        counts = [(added, "追加"), (changed, "変更"), (len(removed), "削除")]
        parts = [f"{label}{count}行" for count, label in counts if count] + (["並べ替え"] if moved else [])
        notes.append(f"台詞を{'・'.join(parts)}")
        if lost:
            self.warnings.append(f"{entry.label}: 消す台詞{len(lost)}行の、演出付きの原稿(演出・訳文)も消えます。")
        if stale:
            self.warnings.append(
                f"{entry.label}: 文言を変える台詞{stale}行は、演出付きの原稿(演出・訳文)と食い違います(Directionで作り直してください)。"
            )
        if dialogues and added:
            self.warnings.append(f"{entry.label}: 足す台詞{added}行には、演出付きの原稿がありません(Directionで作ってください)。")

    def _cast(self, row: ScriptCsvRow, before: Optional[dict[str, Any]]) -> Optional[str]:
        """話者の配役のkey(今の話者と同じ名前なら今の配役)。無ければ誤りに入れてNone。"""
        speaker = row["speaker"]
        if before is not None and speaker and self.casts.get(before["cast"]["ref"]) == speaker:
            return before["cast"]["ref"]
        cast = next((key for key, name in self.casts.items() if speaker and name == speaker), None)
        if cast is None:
            names = "・".join(n for n in self.casts.values() if n) or "配役がありません"
            self.errors.append(
                f"{row.number}行目: 話者「{speaker}」は配役にいません({names})。"
                if speaker
                else f"{row.number}行目: 話者(speaker)がありません。"
            )
        return cast


def csv_number(text: str) -> str:
    """番号の書き方をそろえる(表計算ソフトが付けることのある「1.0」を「1」にする)。"""
    return text[:-2] if text.endswith(".0") else text
