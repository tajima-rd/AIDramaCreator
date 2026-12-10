# tests/api/test_project_archive.py
"""
プロジェクトの持ち運び(zipの書き出し・取り込み)と、基準フォルダ・フォルダの一覧の結合テスト。
同じプロジェクトの取り込み・開き直し(409と、置き換え・別のプロジェクトにする選び方)、危ないzipの断り方。
"""

import io
import os
import shutil
import sqlite3
import zipfile

import yaml

from core.infra.store import project_registry_store, workspace_store
from tests.conftest import parse_yaml


def _export(client, project):
    resp = client.get(f"/projects/{project.project_id}/export")
    assert resp.status_code == 200, resp.text
    assert resp.headers["content-type"] == "application/zip"
    assert 'filename="TEST_PROJECT_00.zip"' in resp.headers["content-disposition"]
    return resp.content


def _import(client, data, mode=None):
    return client.post("/projects/import", content=data, params={"mode": mode} if mode else {})


def _zip(entries):
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as archive:
        for name, body in entries.items():
            archive.writestr(name, body)
    return out.getvalue()


def test_export_contains_project_under_its_folder(client, project, tmp_path):
    with zipfile.ZipFile(io.BytesIO(_export(client, project))) as archive:
        names = archive.namelist()
        assert "TEST_PROJECT_00/project.yaml" in names
        assert "TEST_PROJECT_00/project.db" in names
        db = tmp_path / "copy.db"
        db.write_bytes(archive.read("TEST_PROJECT_00/project.db"))
    tables = {r[0] for r in sqlite3.connect(db).execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert tables  # 写しが壊れていない


def test_import_on_another_machine_keeps_id_and_folder_name(client, project):
    data = _export(client, project)
    project_registry_store.save_registry({})  # 別のPC(登録が無い)
    resp = _import(client, data)
    assert resp.status_code == 200, resp.text
    result = parse_yaml(resp)
    assert result["project"]["project_id"] == project.project_id
    assert result["project"]["path"] == os.path.join(workspace_store.DEFAULT_BASE_DIR, "TEST_PROJECT_00")
    assert not result["copied"] and result["replaced_path"] is None
    assert not [n for n in os.listdir(workspace_store.DEFAULT_BASE_DIR) if n.startswith(".")]  # 一時フォルダを残さない


def test_import_same_project_asks_then_copy_or_replace(client, project):
    data = _export(client, project)
    original = project_registry_store.resolve_layout(project.project_id).root_dir
    resp = _import(client, data)
    assert resp.status_code == 409
    assert original in resp.json()["detail"]
    assert not os.path.exists(os.path.join(workspace_store.DEFAULT_BASE_DIR, "TEST_PROJECT_00"))

    copied = parse_yaml(_import(client, data, "copy"))
    assert copied["copied"] and copied["project"]["project_id"] != project.project_id
    assert project_registry_store.resolve_layout(project.project_id).root_dir == original  # 元はそのまま

    replaced = parse_yaml(_import(client, data, "replace"))
    assert replaced["project"]["project_id"] == project.project_id
    assert replaced["replaced_path"] == original
    assert replaced["project"]["path"].endswith("TEST_PROJECT_00 (2)")  # 名前が重なれば番号を付ける
    assert os.path.isfile(os.path.join(original, "project.yaml"))  # 元のフォルダは消さない


def test_import_zip_with_project_at_top_level(client, project):
    root = project_registry_store.resolve_layout(project.project_id).root_dir
    project_registry_store.save_registry({})
    with open(os.path.join(root, "project.yaml"), encoding="utf-8") as f:
        text = f.read()
    result = parse_yaml(_import(client, _zip({"project.yaml": text, "datasets/a.csv": "x"})))
    assert os.path.basename(result["project"]["path"]) == "TEST_PROJECT_00"  # プロジェクトの名前から
    assert os.path.isfile(os.path.join(result["project"]["path"], "datasets", "a.csv"))


def test_import_rejects_bad_archives(client, project):
    assert _import(client, b"not a zip").status_code == 400
    assert _import(client, _zip({"a/readme.txt": "x"})).status_code == 400  # project.yamlが無い
    bad = _import(client, _zip({"../evil/project.yaml": "x"}))
    assert bad.status_code == 400 and "親のフォルダ" in bad.json()["detail"]
    assert _import(client, b"").status_code == 400


def test_open_same_project_elsewhere_asks_before_moving_registration(client, project, tmp_path):
    original = project_registry_store.resolve_layout(project.project_id).root_dir
    usb = tmp_path / "usb" / "TEST_PROJECT_00"
    shutil.copytree(original, usb)
    assert client.post("/projects/open", json={"path": str(usb)}).status_code == 409
    assert project_registry_store.resolve_layout(project.project_id).root_dir == original
    resp = client.post("/projects/open", json={"path": str(usb), "replace": True})
    assert resp.status_code == 200
    assert project_registry_store.resolve_layout(project.project_id).root_dir == str(usb)
    # 登録されている場所をそのまま開き直すのは、確かめない
    assert client.post("/projects/open", json={"path": str(usb)}).status_code == 200


def test_workspace_base_dir_and_folder_listing(client, project, tmp_path):
    info = parse_yaml(client.get("/workspace"))
    assert info["base_dir"] == info["default_base_dir"] == workspace_store.DEFAULT_BASE_DIR
    assert info["shortcuts"][0] == {"label": "基準フォルダ", "path": workspace_store.DEFAULT_BASE_DIR}

    new_base = tmp_path / "mine" / "projects"
    resp = client.put("/workspace", content=yaml.safe_dump({"base_dir": str(new_base)}))
    assert parse_yaml(resp)["base_dir"] == str(new_base) and new_base.is_dir()  # 無ければ作る
    assert parse_yaml(client.get("/workspace/folders"))["path"] == str(new_base)  # 空なら基準フォルダ

    listing = parse_yaml(client.get("/workspace/folders", params={"path": str(tmp_path)}))
    entries = {e["name"]: e for e in listing["entries"]}
    assert entries["TEST_PROJECT_00"]["is_project"] and not entries["mine"]["is_project"]
    assert "registry" in entries and listing["parent"] == str(tmp_path.parent)
    assert client.get("/workspace/folders", params={"path": str(tmp_path / "none")}).status_code == 400

    a_file = tmp_path / "file.txt"
    a_file.write_text("x")
    assert client.put("/workspace", content=yaml.safe_dump({"base_dir": str(a_file)})).status_code == 400
    assert parse_yaml(client.put("/workspace", content=yaml.safe_dump({"base_dir": ""})))["base_dir"] == workspace_store.DEFAULT_BASE_DIR
