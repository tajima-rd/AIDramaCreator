# core/infra/io/script_csv_converter.py
"""
シーンと台詞のCSV(表計算ソフトで直すために一時的に書き出し、直して取り込む)と、行の並びとの変換。
作品への対応付け(どのシーン・どの台詞か)はcore.service.process.edit.script_csv_editorが行う。

行の種類(type)は2つ。シーンの行の下に、そのシーンの台詞の行が話す順に並ぶ:
- scene: 題(title)・あらすじ(synopsis)。場所(location)は参考(取り込まない)
- line: 話者(speaker。配役の人物の名前)・台詞(text)

演出付きの原稿のCSV(DIRECTION_COLUMNS)は、台詞1行に1行。音声にする文(text)・ト書き(action)・演出(style等)を直す。
話者(speaker)・台詞(line)は参考(取り込まない)。

書き出しはBOM付きUTF-8(Excelがそのまま開ける)。読み込みはUTF-8(BOMの有無は問わない)と、ExcelのCSV保存のShift_JIS(CP932)。
"""

import csv
import io

COLUMNS = ["type", "act", "scene", "title", "synopsis", "location", "speaker", "text", "scene_id", "line_id"]
REQUIRED_COLUMNS = [c for c in COLUMNS if c != "location"]

DIRECTION_FIELDS = ["style", "emotion", "pace", "dynamics", "pause_after"]
DIRECTION_COLUMNS = ["act", "scene", "number", "speaker", "line", "text", "action", *DIRECTION_FIELDS, "scene_id", "line_id"]
DIRECTION_REQUIRED_COLUMNS = ["text", "action", *DIRECTION_FIELDS, "line_id"]

SCENE = "scene"
LINE = "line"


class ScriptCsvRow:
    """numberは表計算ソフトでの行の番号(見出しが1行目)。valuesは列名→値(前後の空白を除き、改行は\\nに揃えたもの。空は空文字)。"""

    def __init__(self, number: int, values: dict[str, str]):
        self.number: int = number
        self.values: dict[str, str] = values

    def __getitem__(self, column: str) -> str:
        return self.values.get(column, "")


def normalize(text: object) -> str:
    return str(text if text is not None else "").replace("\r\n", "\n").replace("\r", "\n").strip()


def write_script_csv(rows: list[dict[str, object]], columns: list[str] = COLUMNS) -> bytes:
    out = io.StringIO(newline="")
    writer = csv.DictWriter(out, fieldnames=columns, restval="")
    writer.writeheader()
    writer.writerows(rows)
    return out.getvalue().encode("utf-8-sig")


def read_script_csv(data: bytes, required: list[str] = REQUIRED_COLUMNS) -> list[ScriptCsvRow]:
    """CSVの行(空の行は除く)。文字コード・列が読めなければValueError。"""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = data.decode("cp932")
        except UnicodeDecodeError as exc:
            raise ValueError("CSVの文字コードを読めません(UTF-8かShift_JISで保存してください)。") from exc
    try:
        records = list(csv.reader(io.StringIO(text, newline=""), strict=True))
    except csv.Error as exc:
        raise ValueError(f"CSVとして読めません: {exc}") from exc
    header = [normalize(name).lower() for name in records[0]] if records else []
    missing = [c for c in required if c not in header]
    if missing:
        raise ValueError(f"CSVに列がありません: {', '.join(missing)}(Download CSVで書き出したファイルを直してください)。")
    rows = []
    for number, record in enumerate(records[1:], start=2):
        values = {name: normalize(value) for name, value in zip(header, record, strict=False) if name}
        if any(values.values()):
            rows.append(ScriptCsvRow(number, values))
    return rows
