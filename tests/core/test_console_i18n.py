# tests/core/test_console_i18n.py
"""
Web GUIの翻訳ファイル(apps/AIDC-Console/static/i18n/。docs/architecture.md 8節「画面の言語」)の抜けを調べる。

- 画面のJSが使うキー(t("…")。キーはリテラルで書く決まり)が、すべての言語の翻訳ファイルにある
- 言語どうしで、キーの集まりと、各文の変数({{name}})がそろっている
- 翻訳ファイルに、どこからも使われていないキーが無い
- 言語の一覧(index.json)の言語ごとに翻訳ファイルがある
"""

import json
import re
from pathlib import Path

import pytest

STATIC_DIR = Path(__file__).resolve().parents[2] / "apps" / "AIDC-Console" / "static"
I18N_DIR = STATIC_DIR / "i18n"
KEY_CALL = re.compile(r"""\bt\(\s*["']([A-Za-z0-9_.]+)["']""")
VARIABLE = re.compile(r"\{\{\s*(\w+)\s*\}\}")
PLURAL_SUFFIXES = ("_zero", "_one", "_two", "_few", "_many", "_other")


def _flatten(node: dict, prefix: str = "") -> dict[str, str]:
    result: dict[str, str] = {}
    for key, value in node.items():
        path = f"{prefix}.{key}" if prefix else key
        if isinstance(value, dict):
            result.update(_flatten(value, path))
        else:
            assert isinstance(value, str), f"{path}: 文は文字列でなければならない"
            result[path] = value
    return result


def _catalogs() -> dict[str, dict[str, str]]:
    index = json.loads((I18N_DIR / "index.json").read_text(encoding="utf-8"))
    return {
        entry["code"]: _flatten(json.loads((I18N_DIR / f"{entry['code']}.json").read_text(encoding="utf-8")))
        for entry in index["languages"]
    }


def _used_keys() -> dict[str, list[str]]:
    used: dict[str, list[str]] = {}
    for path in sorted(STATIC_DIR.glob("*.js")):
        for key in KEY_CALL.findall(path.read_text(encoding="utf-8")):
            used.setdefault(key, []).append(path.name)
    return used


def _base_key(key: str) -> str:
    for suffix in PLURAL_SUFFIXES:
        if key.endswith(suffix):
            return key[: -len(suffix)]
    return key


def test_every_language_in_index_has_a_catalog_including_the_fallback():
    index = json.loads((I18N_DIR / "index.json").read_text(encoding="utf-8"))
    codes = [entry["code"] for entry in index["languages"]]
    assert index["fallback"] in codes
    for code in codes:
        assert (I18N_DIR / f"{code}.json").is_file(), code


def test_used_keys_exist_in_every_language():
    catalogs = _catalogs()
    missing = {
        code: sorted(key for key in _used_keys() if key not in {_base_key(k) for k in catalog})
        for code, catalog in catalogs.items()
    }
    assert all(not keys for keys in missing.values()), missing


@pytest.mark.parametrize("code", [c for c in _catalogs() if c != "en"])
def test_languages_have_the_same_keys_and_variables_as_english(code):
    catalogs = _catalogs()
    english, other = catalogs["en"], catalogs[code]
    assert sorted(set(english) - set(other)) == [], f"{code}に無いキー"
    assert sorted(set(other) - set(english)) == [], f"{code}にだけあるキー"
    wrong = [key for key in english if set(VARIABLE.findall(english[key])) != set(VARIABLE.findall(other[key]))]
    assert wrong == [], f"{code}で変数が違う文"


def test_no_unused_keys():
    used = set(_used_keys())
    unused = sorted(key for key in _catalogs()["en"] if _base_key(key) not in used)
    assert unused == [], "どこからも使われていないキー(消すか、使う所を直す)"
