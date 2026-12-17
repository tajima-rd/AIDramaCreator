# tests/gui/test_console_location_import.py
"""
Web GUI: LocationsタブのImport from Another Dramaturgy...。他の作品の場所と、選んだ場所どうしの移動を複製し、元の場所は変えないこと。
すでにこの作品にある場所は選べないこと。
"""

import pytest

from tests.conftest import parse_yaml
from tests.gui.test_console_async import (  # noqa: F401  (ui・server_urlはfixture)
    CHROME,
    server_url,
    ui,
)

pytestmark = pytest.mark.skipif(CHROME is None, reason="Chromeが無い(Web GUIはChromeが前提。docs/architecture.md 8節)")

AREA = "POLYGON ((134.5 35.4, 134.6 35.4, 134.6 35.5, 134.5 35.4))"
WORLD = f"""
locations:
  - {{key: t_station, name: 駅, geometry: "{AREA}", address: 一番地, instruction: 案内, description: 事実}}
  - {{key: t_lift, name: リフト}}
  - {{key: t_summit, name: 山頂}}
  - {{key: t_shared, name: 共有の宿}}
  - {{key: t_summit2, name: 山頂, address: 別の山}}
  - {{key: t_summit3, name: 山頂, geometry: "{AREA}"}}
site_flows:
  - {{key: t_up, name: 上る, direction: forward, origin: {{ref: t_station}}, destination: {{ref: t_lift}}}}
  - {{key: t_top, name: 登頂, origin: {{ref: t_lift}}, destination: {{ref: t_summit}}}}
dramaturgies:
  - key: t_source
    title: 取り込み元
    locations: [{{ref: t_station}}, {{ref: t_lift}}, {{ref: t_summit}}, {{ref: t_shared}}]
    site_flows: [{{ref: t_up}}, {{ref: t_top}}]
  - key: t_target
    title: 取り込み先
    locations: [{{ref: t_shared}}, {{ref: t_summit3}}]
"""


def _content(client, base):
    return parse_yaml(client.get(f"{base}/content"))


def test_copies_chosen_locations_and_flows(ui, client, project):  # noqa: F811
    page = ui.page
    drafts = f"/projects/{project.project_id}/drama-drafts"
    draft = parse_yaml(client.get(f"{drafts}?status=open"))["drafts"]
    draft_id = draft[0]["draft_id"] if draft else parse_yaml(client.post(drafts, content="title: Dramaturgy Editor\n"))["draft_id"]
    base = f"{drafts}/{draft_id}"
    assert client.post(f"{base}/import", content=WORLD).status_code == 200
    before = _content(client, base)
    target = next(d for d in before["dramaturgies"] if d["title"] == "取り込み先")
    page.evaluate("(id) => { state.selectedDramaturgyId = id; }", target["id"])
    ui.menu("menu.edit.title", "menu.edit.dramaturgyEditor")
    page.locator("#de-tabs .panel-tab[data-tab=locations], #de-tabs .panel-tab", has_text="場所").first.click()
    ui.settle()

    page.locator("#dl_import_work").click()
    page.locator("#li_source").select_option(label="取り込み元")
    row = lambda name: page.locator("#li_list label", has_text=name).locator("input")  # noqa: E731
    assert row("駅").is_checked() and row("リフト").is_checked()
    assert row("共有の宿").is_disabled()  # 同じ場所を参照している
    assert row("山頂").is_enabled() and not row("山頂").is_checked()  # 名前だけが同じ
    assert "場所2件・移動1件" in page.locator("#li_count").inner_text()
    page.locator("[data-li-all='']").click()
    assert page.locator("#modal-box [data-btn-index='1']").is_disabled()
    page.locator("[data-li-all='1']").click()
    assert "場所3件・移動2件" in page.locator("#li_count").inner_text()
    row("山頂").uncheck()
    ui.shot("location_import")
    page.locator("#modal-box [data-btn-index='1']").click()
    ui.settle()
    assert not page.locator("#modal-backdrop").is_visible()
    assert "場所2件・移動1件を取り込みました" in ui.toasts()[-1][1]

    after = _content(client, base)
    work = next(d for d in after["dramaturgies"] if d["id"] == target["id"])
    by_key = {x["key"]: x for x in after["locations"]}
    own = [by_key[r["ref"]] for r in work["locations"]]
    assert [x["name"] for x in own] == ["共有の宿", "山頂", "駅", "リフト"]
    originals = {x["id"]: x for x in before["locations"]}
    station = own[2]
    assert station["id"] not in originals
    original = next(x for x in before["locations"] if x["name"] == "駅")
    assert {k: v for k, v in station.items() if k not in ("id", "key")} == {
        k: v for k, v in original.items() if k not in ("id", "key")
    }
    without_key = lambda xs: {x["id"]: {k: v for k, v in x.items() if k != "key"} for x in xs}  # noqa: E731
    assert without_key(originals.values()).items() <= without_key(after["locations"]).items()  # 元の場所は変わらない
    flows = {f["key"]: f for f in after["site_flows"]}
    (ref,) = work["site_flows"]
    flow = flows[ref["ref"]]
    assert (flow["name"], flow["direction"]) == ("上る", "forward")
    assert (flow["origin"]["ref"], flow["destination"]["ref"]) == (station["key"], own[3]["key"])
    assert len(after["site_flows"]) == len(before["site_flows"]) + 1

    # もう一度開くと、取り込んだ場所は選べない
    page.locator("#dl_import_work").click()
    page.locator("#li_source").select_option(label="取り込み元")
    assert row("駅").is_disabled() and row("リフト").is_disabled()
