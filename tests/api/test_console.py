# tests/api/test_console.py
"""Web GUI(apps/AIDC-Console)の静的ファイルの配信(api/main.pyの/appのmount)。"""


def test_console_index_is_served(client):
    resp = client.get("/app/")
    assert resp.status_code == 200
    assert "<title>AIDC Console</title>" in resp.text


def test_console_scripts_are_served(client):
    for path in (
        "/app/static/app.js",
        "/app/static/app.css",
        "/app/static/vendor/js-yaml.min.js",
        "/app/static/project_overview_panel.js",
        "/app/static/project_genai_tab.js",
        "/app/static/data_viewer_panel.js",
        "/app/static/dramaturgy_editor_panel.js",
        "/app/static/proposal_form.js",
        "/app/static/scene_edits.js",
        "/app/static/script_csv.js",
        "/app/static/ai_build_panel.js",
    ):
        assert client.get(path).status_code == 200, path


def test_console_files_are_revalidated(client):
    """更新後に、ブラウザが古いGUIを使い続けない(毎回確かめ、変わっていなければ304)。"""
    for path in ("/app/", "/app/static/ai_build_panel.js"):
        resp = client.get(path)
        assert resp.headers["cache-control"] == "no-cache", path
        again = client.get(path, headers={"If-None-Match": resp.headers["etag"]})
        assert again.status_code == 304, path
        assert again.headers["cache-control"] == "no-cache", path
