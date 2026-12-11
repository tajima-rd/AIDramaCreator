"use strict";
/*
 * <location-map-panel> — Edit > Location Editor が開く、作品の場所(Location)と移動(SiteFlow)を地図の上で編集するパネル
 * (2026-10-02ユーザー決定。docs/architecture.md 8節)。Leaflet(static/vendor/leaflet)とLeaflet-Geoman(static/vendor/leaflet-geoman)を使う。
 * apiFetch/state/showToast/showApiError/escapeHtml/escapeAttr/EditorDraftをグローバル利用する。
 *
 * - 面を描くとLocation、線を描くとSiteFlow(頂点をクリックして描く)。形の編集・移動・削除はGeomanの道具で行う。
 *   選んだ地物の属性は右の欄で書き換える。
 * - Saveで、地図の状態(形のある場所・移動のすべて)を編集用の下書き(Dramaturgy Editorと共有するEditorDraft)に入れる
 *   (POST .../map。地図の取り込みと同じ規則)。移動のorigin・destinationは、線の始点・終点を含む場所の面からサーバーが決め、
 *   どの面にも入らない端点があれば保存全体を断る。Save Versionで確定する(地図に保存していない変更があれば、先にSaveする)。
 * - 地図から消した場所・移動は、作品の参照から外れる(プロジェクトの実体は消えない)。形の無い場所は地図に出ないが、
 *   一覧のDraw Shapeで形を描ける。
 * - 画面は「左の一覧(選ぶ)| 地図 | 右の詳細(選んだものの属性と操作)」の3列(2026-12-11ユーザー決定)。左右の幅は境目のドラッグで変え、
 *   開いている間はアプリのTreeを隠す(ヘッダーのShow Treeで出せる)。
 * - ヘッダーの下のツールバー(3列の上。アイコンだけのボタン): Import KML / GeoPackage...(Dramaturgy EditorのLocationsタブと同じ取り込み。
 *   app.jsのimportMapFile)と、Fit All(すべての地物が見えるように地図を合わせる)、背景地図の不透明度のスライダー(すべての背景地図に当て、
 *   ブラウザに覚える。ダブルクリックで100%)。
 * - 左の列の一番上のプルダウンで、LocationsとSite Flowsの一覧を切り替える(地図の地物をクリックすると、その種類に切り替わる)。
 * - 「シーンの順」の行を選ぶと、右にScene(題・あらすじの編集と、場所の割り当て・変更・外す)を出し、地図でその場所を強調する。
 *   場所の属性は、地図の面かEdit LocationでLocationに移って直す(LocationからはEdit SceneでSceneに戻る)。
 * - 「シーンの順」の一覧の直下(シーンの無い場所との境目の手前)にMove Up・Move Down(選んだシーンを幕の中で1つずつ)。
 *   Move To(幕をまたげる)はSceneの詳細のOrder。
 * - 左の列の一覧は、それぞれの一覧の中でスクロールする。「シーンの順」と「シーンの無い場所」の高さは、間の境目のドラッグで分ける。
 * - Locationsの一覧は「シーンの順」(すべてのシーン。場所の無いシーンも「(No Location)」としてその位置に出す。1つの場所を複数のシーンが
 *   使えば、それぞれの行に出る)と「シーンの無い場所」(取り込んだ順)に分ける(2026-12-11ユーザー決定)。シーンの無い場所は地図で灰色の点線。
 * - 場所をシーンに付ける: 一括(シーンの無い場所すべてを、移動を辿った順に選んだ幕の末尾へ新しいシーンとして足す。場所の無いシーンは埋めない)と、
 *   個別(新しいシーンとして幕・位置を選んで挿入するか、場所の無いシーンに割り当てる)。場所の無いシーンの行からも場所を割り当てられる。
 *   場所の詳細では、その場所を使うシーンから外せる(外すとシーンの場所は空になる)。シーンの編集は下書きへの直接編集で、
 *   地図に保存していない変更があれば先にSaveする(新しい場所は、Saveしないとシーンに付けられないため)。
 * - 補助情報(作品に割り当てたGeoPackageのDataset)は表示だけ(Geomanの編集の対象にしない)。
 * - 形はGeoJSONでやり取りする(座標は経度・緯度の順。Leafletの緯度・経度との変換はL.geoJSON・toGeoJSONに任せる)。
 */

const MAP_BASE_LAYERS = [
  {
    label: "GSI Tiles (Standard)",
    url: "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png",
    options: { maxNativeZoom: 18 },
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
  },
  {
    label: "GSI Tiles (Pale)",
    url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
    options: { maxNativeZoom: 18 },
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
  },
  {
    label: "GSI Tiles (Photo)",
    url: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
    options: { maxNativeZoom: 18 },
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
  },
  {
    label: "OpenStreetMap",
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    options: { maxNativeZoom: 19 },
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a> contributors',
  },
];

const MAP_STYLES = {
  location: { color: "#2f5fa8", weight: 2, fillOpacity: 0.15, dashArray: null },
  locationNoScene: { color: "#868e96", weight: 2, fillOpacity: 0.08, dashArray: "6 4" }, // シーンの無い場所
  locationSelected: { color: "#d9480f", weight: 3, fillOpacity: 0.3, dashArray: null },
  siteFlow: { color: "#e8590c", weight: 3, opacity: 0.9 },
  siteFlowSelected: { color: "#c92a2a", weight: 5, opacity: 1 },
  // 補助情報は黒(2026-12-12ユーザー指示。ピンクは選んだもの・移動の赤と見分けにくかった)。灰色の点線はシーンの無い場所なので実線にする
  auxiliary: { color: "#000000", weight: 2, fillColor: "#000000", fillOpacity: 0.2, dashArray: null },
};

// 補助情報の面からLocationを作るとき(Convert to Location)、値を入れるLocationの属性。idとkeyは作られるときに決まる
const LM_CONVERT_FIELDS = [
  ["name", "Name"],
  ["address", "Address"],
  ["instruction", "Instruction"],
  ["description", "Description"],
];

// 地図の画面を開いている間、アプリのTree(.sidebar)を隠すbodyのクラス
const LM_TREE_HIDDEN = "lm-tree-hidden";
// 背景地図の不透明度(0〜100%)を覚えるブラウザの記憶の名前(ツールバーのスライダー)
const LM_BASE_OPACITY_KEY = "aidc.lm.baseOpacity";

const AREAL_GEOMETRY_TYPES = ["Polygon", "MultiPolygon"]; // Locationにできる形(面)

const MAP_INITIAL_VIEW = { center: [36.0, 138.0], zoom: 5 }; // 地物が無いとき(日本全体)

customElements.define(
  "location-map-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
      this.dramaturgyTitle = "";
      this.draft = null; // 編集用の下書き(EditorDraft)
      this.map = null;
      this.items = []; // {uid, kind: "location"|"site_flow", data, layer(形が無ければnull), shapeChanged}
      this.nextUid = 1;
      this.selectedUid = null;
      this.selectedSceneId = null; // 「シーンの順」の一覧で選んだシーン(場所の無いシーンなら、詳細の欄に割り当ての欄を出す)
      this.listMode = "location"; // 右の欄の一覧(location・site_flow)
      this.content = null; // 下書きの中身(シーンと、場所のidとkeyの対応を引くため)
      this.workActs = []; // 作品の幕(orderの順。下書きの対応表)
      this.sceneRows = []; // すべてのシーン({act, scene, actNumber, sceneNumber, locationId})。幕・シーンの順
      this.dirty = false; // 地図に、下書きへ保存していない変更がある
      this.pendingShapeUid = null; // Draw Shapeで形を描いている、形の無い場所
      this.resizeObserver = null;
      this.tableMode = false; // 属性テーブルを出している(3列を隠している)
      this.tableKind = "scene"; // 属性テーブルの種類(scene・site_flow・location)
      this.sceneEdits = new Map(); // 属性テーブルで直した、まだ保存していないシーン(sceneId→{title, synopsis, locationId})
    }

    connectedCallback() {
      this.innerHTML = `
        <div class="panel-header" id="lm-header"></div>
        <div class="lm-toolbar">
          <input type="file" id="lm_map_file" accept=".kml,.kmz,.gpkg,.xml" hidden>
          <button type="button" class="btn btn-icon" id="lm_import" ${iconOnlyAttrs(
            "Import KML / GeoPackage...: 地図のファイルを取り込み、この作品の場所・移動をファイルの内容で置き換えます(LocationとSiteFlow以外の層は補助情報としてDatasetに保存します)"
          )}>${iconSvg("import")}</button>
          <button type="button" class="btn btn-icon" id="lm_table" aria-pressed="false" ${iconOnlyAttrs(
            "Attribute Table: 一覧・地図・編集の3列の代わりに、シーン・移動・場所の属性テーブルを出します(もう一度押すと地図に戻ります)"
          )}>${iconSvg("table")}</button>
          <button type="button" class="btn btn-icon" id="lm_fit" ${iconOnlyAttrs("Fit All: すべての場所・移動が見えるように地図を合わせます")}>${iconSvg("fit_all")}</button>
          <label class="lm-opacity" ${iconOnlyAttrs("Background Opacity: 背景地図の不透明度(0%で背景を消す。ダブルクリックで100%に戻す)")}>
            ${iconSvg("map")}
            <input type="range" id="lm_base_opacity" min="0" max="100" step="5">
            <span id="lm_base_opacity_value"></span>
          </label>
        </div>
        <div class="lm-body">
          <aside class="lm-left">
            <div class="lm-mode">
              <select id="lm_mode">
                <option value="location">Locations</option>
                <option value="site_flow">Site Flows</option>
              </select>
            </div>
            <div id="lm-lists" class="lm-lists"></div>
          </aside>
          <div class="splitter" id="lm-left-splitter"></div>
          <div class="lm-map" id="lm-map"></div>
          <div class="splitter" id="lm-right-splitter"></div>
          <aside class="lm-right"><div id="lm-detail"></div></aside>
        </div>
        <div class="lm-table-view" id="lm-table-view" hidden>
          <div class="panel-tabs" id="lm-table-tabs"></div>
          <div class="lm-table-wrap" id="lm-table-wrap"></div>
        </div>
      `;
      this.querySelector("#lm_table").addEventListener("click", () => this.toggleTable());
      const fileInput = this.querySelector("#lm_map_file");
      this.querySelector("#lm_import").addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        const file = fileInput.files[0];
        fileInput.value = ""; // 同じファイルを選び直しても読めるように
        if (file) this.importMap(file);
      });
      this.querySelector("#lm_fit").addEventListener("click", () => {
        if (this.map) this.fitAll();
      });
      // 背景地図の不透明度: ブラウザに覚えた値から始め、動かすたびにすべての背景地図に当てて覚える
      const opacity = this.querySelector("#lm_base_opacity");
      const saved = Number(localStorage.getItem(LM_BASE_OPACITY_KEY));
      this.baseOpacity = localStorage.getItem(LM_BASE_OPACITY_KEY) !== null && saved >= 0 && saved <= 100 ? saved : 100;
      opacity.value = String(this.baseOpacity);
      const setOpacity = (value) => {
        this.baseOpacity = value;
        opacity.value = String(value);
        localStorage.setItem(LM_BASE_OPACITY_KEY, String(value));
        this.applyBaseOpacity();
      };
      opacity.addEventListener("input", () => setOpacity(Number(opacity.value)));
      opacity.addEventListener("dblclick", () => setOpacity(100));
      this.applyBaseOpacity();
      this.querySelector("#lm_mode").addEventListener("change", (ev) => {
        this.listMode = ev.target.value;
        this.renderSide();
      });
      // 左の一覧・右の詳細の幅は、境目のドラッグで変える(app.jsのattachSplitter。ブラウザに覚える)
      const clamp = (width, min, max) => `${Math.round(Math.min(Math.max(width, min), max))}px`;
      attachSplitter(this.querySelector("#lm-left-splitter"), "--lm-left-width", (left) => clamp(left, 180, 600));
      attachSplitter(this.querySelector("#lm-right-splitter"), "--lm-right-width", (left, width) => clamp(width - left - 7, 240, 720));
      // 地図の画面を開いている間は、アプリのTreeを隠す(ヘッダーのTreeで出せる。画面を離れたら戻す)
      document.body.classList.add(LM_TREE_HIDDEN);
    }

    disconnectedCallback() {
      document.body.classList.remove(LM_TREE_HIDDEN);
      if (this.resizeObserver) this.resizeObserver.disconnect();
      if (this.map) this.map.remove();
      this.map = null;
    }

    async load(projectId, dramaturgyId) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = new EditorDraft(projectId);
      try {
        if (!(await this.draft.ensure())) {
          this.dispatchEvent(new CustomEvent("location-map-closed", { bubbles: true }));
          return;
        }
        await this.reloadMap(true);
      } catch (e) {
        showApiError(e);
      }
    }

    // 下書きの作品の地図とシーンを読み直す(fitならすべての地物が見えるように表示を合わせる)。
    // keepは読み直した後に戻す選択({sceneId}か{locationId}。sceneIdがあればシーンを選ぶ)
    async reloadMap(fit, keep = null) {
      const [result, content] = await Promise.all([
        apiFetch(
          `/projects/${this.projectId}/drama-drafts/${this.draft.draftId}/map?dramaturgy_id=${encodeURIComponent(this.dramaturgyId)}`
        ),
        this.draft.content(),
      ]);
      this.setContent(content);
      this.dramaturgyTitle = result.dramaturgy_title || "";
      this.ensureMap();
      this.clearFeatures();
      for (const location of result.locations || []) this.addItem("location", location, location.geometry);
      for (const flow of result.site_flows || []) this.addItem("site_flow", flow, flow.geometry);
      this.renderAuxiliary(result.auxiliary_layers || []);
      this.dirty = false;
      this.selectedUid = null;
      this.selectedSceneId = null;
      this.pendingShapeUid = null;
      if (keep && keep.sceneId && this.sceneRows.some((r) => r.scene.id === keep.sceneId)) {
        this.selectedSceneId = keep.sceneId;
      } else if (keep && keep.locationId) {
        const item = this.locationItem(keep.locationId);
        if (item) this.selectedUid = item.uid;
      }
      for (const item of this.items) this.applyStyle(item);
      this.refreshArrows();
      this.renderHeader();
      this.renderSide();
      if (this.tableMode) this.renderTable();
      if (fit) this.fitAll();
      for (const warning of result.warnings || []) showToast(warning, "warn");
    }

    // ---------------------------------------------------------------- シーン

    // 下書きの中身から、作品の幕・シーンと、場所のid・keyの対応を作る
    setContent(content) {
      this.content = content;
      const dramaturgy = (content.dramaturgies || []).find((d) => d.id === this.dramaturgyId) || {};
      this.dramaturgyContent = dramaturgy;
      this.locationById = new Map((content.locations || []).map((l) => [l.id, l]));
      const idByKey = new Map((content.locations || []).map((l) => [l.key, l.id]));
      this.workActs = [...(dramaturgy.acts || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      this.sceneRows = this.workActs.flatMap((act, a) =>
        orderedScenes(act).map((scene, i) => ({
          act,
          scene,
          actNumber: a + 1,
          sceneNumber: i + 1,
          locationId: scene.location ? idByKey.get(scene.location.ref) || null : null,
        }))
      );
    }

    // 場所(id)を使うシーン
    scenesOf(locationId) {
      return locationId ? this.sceneRows.filter((r) => r.locationId === locationId) : [];
    }

    hasScene(item) {
      return item.kind === "location" && this.scenesOf(item.data.id).length > 0;
    }

    locationItem(locationId) {
      return this.items.find((i) => i.kind === "location" && i.data.id === locationId) || null;
    }

    sceneLabel(row) {
      return `Act ${row.actNumber} · Scene ${row.sceneNumber}${row.scene.title ? ` ${row.scene.title}` : ""}`;
    }

    // 地図に保存していない変更があれば、先にSaveする。続けてよければtrue
    async saveIfDirty() {
      if (!this.dirty) return true;
      showToast("地図に保存していない変更があるので、先に下書きへ保存します", "info");
      return this.saveMap();
    }

    // 場所(item)のid。地図に保存していない変更があれば先にSaveする(新しい場所はSaveでidが付く)。失敗ならnull
    async ensureLocationId(item) {
      const name = (item.data.name || "").trim();
      const had = item.data.id || null;
      const known = new Set(this.items.filter((i) => i.kind === "location" && i.data.id).map((i) => i.data.id));
      if (!(await this.saveIfDirty())) return null;
      if (had) return had;
      const found = this.items.find(
        (i) => i.kind === "location" && i.data.id && !known.has(i.data.id) && (i.data.name || "").trim() === name
      );
      if (!found) showToast("保存した場所が見つかりません。一覧から選び直してください", "error");
      return found ? found.data.id : null;
    }

    // 作品のシーンを直接編集する。build()は{acts(幕の部分YAMLの一覧), message}を返す(nullならやめる)。
    // 終わったら地図を読み直し、keepの選択を戻す。地図に保存していない変更は、呼ぶ前にSaveしておくこと
    async editScenes(build, keep) {
      try {
        this.setContent(await this.draft.content());
        const plan = build();
        if (!plan) return;
        await this.draft.edit({ dramaturgies: [{ id: this.dramaturgyId, acts: plan.acts }] });
        await this.reloadMap(false, keep);
        showToast(`${plan.message}(Save Versionで確定)`, "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    locationKey(locationId) {
      const location = this.locationById.get(locationId);
      return location ? location.key : null;
    }

    // 場所を、幕actIdの並びの位置indexに新しいシーンとして挿入する(後ろのシーンをずらす)
    async insertSceneFor(item, actId, index, title) {
      const locationId = await this.ensureLocationId(item);
      if (!locationId) return;
      await this.editScenes(() => {
        const act = this.workActs.find((a) => a.id === actId);
        const key = this.locationKey(locationId);
        if (!act || !key) {
          showToast("幕か場所が見つかりません。開き直してください", "error");
          return null;
        }
        const { patch, order } = sceneInsertPatch(act, index, { title, location: { ref: key } });
        const shifted = orderedScenes(act).length - order;
        return {
          acts: [patch],
          message:
            `${sceneActLabel(act)}のScene ${order + 1}にシーンを挿入しました` +
            (shifted > 0 ? `(後ろの${shifted}シーンの番号を1つずつずらしました)` : ""),
        };
      }, { locationId });
    }

    // シーン(sceneId)に、場所を割り当てる(場所があれば付け替える)。keepは終わった後の選択(既定はその場所)
    async assignScene(item, sceneId, keep = null) {
      const locationId = await this.ensureLocationId(item);
      if (!locationId) return;
      await this.editScenes(() => {
        const row = this.sceneRows.find((r) => r.scene.id === sceneId);
        const key = this.locationKey(locationId);
        if (!row || !key) {
          showToast("シーンか場所が見つかりません。開き直してください", "error");
          return null;
        }
        return {
          acts: [{ id: row.act.id, scenes: [{ id: row.scene.id, location: { ref: key } }] }],
          message: `${this.sceneLabel(row)}に「${item.data.name}」を割り当てました`,
        };
      }, keep || { locationId });
    }

    // シーン(sceneId)から場所を外す(シーンの場所が空になる)。終わった後は、locationIdがあればその場所、無ければそのシーンを選ぶ
    async unassignScene(sceneId, locationId) {
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const row = this.sceneRows.find((r) => r.scene.id === sceneId);
        if (!row) return null;
        return {
          acts: [{ id: row.act.id, scenes: [{ id: row.scene.id, location: null }] }],
          message: `${this.sceneLabel(row)}から場所を外しました`,
        };
      }, locationId ? { locationId } : { sceneId });
    }

    // シーン(sceneId)を消す(台詞・演出付きの原稿も消える。同じ幕の残りのシーンの番号を詰める)。終わったら、そのシーンの場所を選ぶ
    async deleteScene(sceneId) {
      const row = this.sceneRows.find((r) => r.scene.id === sceneId);
      if (!row) return;
      if (!confirm(`${this.sceneLabel(row)}を削除します。台詞・原稿も削除されます。よろしいですか?`)) return;
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const current = this.sceneRows.find((r) => r.scene.id === sceneId);
        if (!current) return null;
        return { acts: [sceneDeletePatch(current.act, sceneId)], message: `${this.sceneLabel(current)}を削除しました` };
      }, row.locationId ? { locationId: row.locationId } : null);
    }

    // シーンを、幕actIdの並びの位置index(そのシーンを除いた並びでの添字)へ動かす(sceneMovePatch)。動かしたシーンを選んだままにする
    async moveScene(sceneId, actId, index) {
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const plan = sceneMovePatch(this.workActs, sceneId, actId, index);
        if (!plan) {
          showToast("位置は変わりません", "info");
          return null;
        }
        const target = this.workActs.find((a) => a.id === actId);
        return { acts: plan.acts, message: `${sceneActLabel(target)}のScene ${plan.order + 1}へ動かしました` };
      }, { sceneId });
    }

    // シーン(sceneId)の題・あらすじを書き換える(空の欄はその属性を消す)
    async saveSceneText(sceneId, title, synopsis) {
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const row = this.sceneRows.find((r) => r.scene.id === sceneId);
        if (!row) return null;
        return {
          acts: [{ id: row.act.id, scenes: [{ id: row.scene.id, title, synopsis }] }],
          message: `Act ${row.actNumber} · Scene ${row.sceneNumber}の題・あらすじを下書きに保存しました`,
        };
      }, { sceneId });
    }

    // シーンの無い場所すべてを、移動を辿った順に、幕actIdの末尾へ新しいシーンとして足す(題=場所の名前。場所の無いシーンは埋めない)
    async addAllAsScenes(actId) {
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const act = this.workActs.find((a) => a.id === actId);
        if (!act) return null;
        const byKey = new Map((this.content.locations || []).map((l) => [l.key, l]));
        const flowByKey = new Map((this.content.site_flows || []).map((f) => [f.key, f]));
        const locations = (this.dramaturgyContent.locations || []).map((r) => byKey.get(r.ref)).filter(Boolean);
        const flows = (this.dramaturgyContent.site_flows || []).map((r) => flowByKey.get(r.ref)).filter(Boolean);
        const targets = siteFlowOrderedLocations(locations, flows).filter((l) => !this.scenesOf(l.id).length);
        if (targets.length === 0) {
          showToast("シーンの無い場所はありません", "info");
          return null;
        }
        if (!confirm(`${sceneActLabel(act)}の末尾に、シーンの無い場所${targets.length}件からシーンを作ります(移動を辿った順)。よろしいですか?`)) {
          return null;
        }
        const scenes = orderedScenes(act);
        const start = scenes.length === 0 ? 0 : (scenes[scenes.length - 1].order ?? 0) + 1;
        return {
          acts: [{ id: act.id, scenes: targets.map((l, i) => ({ order: start + i, title: l.name, location: { ref: l.key } })) }],
          message: `${sceneActLabel(act)}にシーンを${targets.length}件作りました`,
        };
      });
    }

    // ---------------------------------------------------------------- 地図の用意

    ensureMap() {
      if (this.map) return;
      const container = this.querySelector("#lm-map");
      const map = L.map(container, { center: MAP_INITIAL_VIEW.center, zoom: MAP_INITIAL_VIEW.zoom });
      const baseLayers = {};
      MAP_BASE_LAYERS.forEach((base, i) => {
        const layer = L.tileLayer(base.url, { maxZoom: 20, attribution: base.attribution, ...base.options });
        baseLayers[base.label] = layer;
        if (i === 0) layer.addTo(map);
      });
      // 背景地図はどれも同じ不透明度にする(地図の右上で切り替えても、ツールバーのスライダーの値を保つ)
      this.baseLayers = Object.values(baseLayers);
      this.applyBaseOpacity();
      this.locationGroup = L.featureGroup().addTo(map);
      this.flowGroup = L.featureGroup().addTo(map);
      this.arrowGroup = L.layerGroup().addTo(map);
      this.auxiliaryGroups = [];
      this.auxiliaryMappings = {}; // 補助情報の層の名前→{Locationの属性: 地物の属性の名前}(層の中で何度も変換するときに選び直さない)
      this.layerControl = L.control
        .layers(baseLayers, { Locations: this.locationGroup, "Site Flows": this.flowGroup, "Flow Arrows": this.arrowGroup }, { collapsed: true })
        .addTo(map);
      L.control.scale({ imperial: false }).addTo(map);

      map.pm.setLang("ja");
      map.pm.addControls({
        position: "topleft",
        drawMarker: false,
        drawCircleMarker: false,
        drawPolyline: true,
        drawRectangle: false,
        drawPolygon: true,
        drawCircle: false,
        drawText: false,
        editMode: true,
        dragMode: true,
        cutPolygon: false,
        removalMode: true,
        rotateMode: false,
      });
      map.pm.setGlobalOptions({ snappable: true, snapDistance: 15, allowSelfIntersection: false });
      map.on("pm:create", (e) => this.onCreate(e));
      map.on("pm:remove", (e) => this.onRemove(e.layer));
      map.on("pm:drawend", () => {
        this.pendingShapeUid = null;
      });
      map.on("zoomend", () => this.refreshArrows());
      this.map = map;

      // パネルの大きさが変わったら(初回の表示を含む)、地図の大きさを測り直す
      this.resizeObserver = new ResizeObserver(() => map.invalidateSize());
      this.resizeObserver.observe(container);
    }

    clearFeatures() {
      this.locationGroup.clearLayers();
      this.flowGroup.clearLayers();
      this.arrowGroup.clearLayers();
      for (const group of this.auxiliaryGroups) {
        this.layerControl.removeLayer(group);
        this.map.removeLayer(group);
      }
      this.auxiliaryGroups = [];
      this.items = [];
    }

    // GeoJSONの形から、編集できる1つの層を作る
    makeLayer(kind, geometry) {
      const style = kind === "location" ? MAP_STYLES.location : MAP_STYLES.siteFlow;
      const group = L.geoJSON(geometry, { style, pointToLayer: (_f, latlng) => L.marker(latlng) });
      return group.getLayers()[0] || null;
    }

    addItem(kind, data, geometry) {
      const item = { uid: this.nextUid++, kind, data: { ...data }, layer: null, shapeChanged: false };
      delete item.data.geometry;
      this.items.push(item);
      if (geometry) this.attachLayer(item, this.makeLayer(kind, geometry));
      return item;
    }

    attachLayer(item, layer) {
      if (!layer) return;
      item.layer = layer;
      layer._lmUid = item.uid;
      (item.kind === "location" ? this.locationGroup : this.flowGroup).addLayer(layer);
      layer.on("click", () => this.select(item.uid));
      const changed = () => {
        item.shapeChanged = true;
        this.markDirty();
        this.refreshArrows();
      };
      layer.on("pm:edit", changed);
      layer.on("pm:dragend", changed);
      this.applyStyle(item);
    }

    renderAuxiliary(layers) {
      for (const layer of layers) {
        const group = L.geoJSON(
          {
            type: "FeatureCollection",
            features: layer.features
              .filter((f) => f.geometry)
              .map((f) => ({ type: "Feature", geometry: f.geometry, properties: f.properties || {} })),
          },
          {
            pmIgnore: true, // 補助情報は表示だけ(Geomanの編集の対象にしない)
            style: MAP_STYLES.auxiliary,
            pointToLayer: (_f, latlng) =>
              L.circleMarker(latlng, { ...MAP_STYLES.auxiliary, radius: 4, fillOpacity: 0.6, pmIgnore: true }),
            onEachFeature: (feature, l) => {
              if (!AREAL_GEOMETRY_TYPES.includes(feature.geometry.type)) {
                l.bindPopup(this.propertiesHtml(layer.layer, feature.properties));
                return;
              }
              // 面はLocationにできる(Convert to Location)。対応の選択は開くたびに組み立て直す
              l.bindPopup(() => this.auxiliaryPolygonPopupHtml(layer.layer, feature), { maxWidth: 380 });
              l.on("popupopen", (e) => this.wireAuxiliaryPolygonPopup(e.popup.getElement(), layer.layer, feature));
            },
          }
        ).addTo(this.map);
        group.bringToBack();
        this.auxiliaryGroups.push(group);
        this.layerControl.addOverlay(group, `補助情報: ${escapeHtml(layer.layer)}`);
      }
    }

    // 補助情報の面のバルーン: 属性の表と、Locationの属性への対応(プルダウン)と、Convert to Location
    auxiliaryPolygonPopupHtml(layerName, feature) {
      const keys = Object.keys(feature.properties || {});
      const mapping = this.auxiliaryMapping(layerName, keys);
      const rows = LM_CONVERT_FIELDS.map(([field, label]) => {
        const options = keys
          .map((k) => `<option value="${escapeAttr(k)}" ${mapping[field] === k ? "selected" : ""}>${escapeHtml(k)}</option>`)
          .join("");
        return `<tr><th><label for="lm_conv_${field}">${label}</label></th>
          <td><select id="lm_conv_${field}" data-conv-field="${field}"><option value="">(None)</option>${options}</select></td></tr>`;
      }).join("");
      return `${this.propertiesHtml(layerName, feature.properties)}
        <div class="lm-popup-convert">
          <div class="lm-popup-subtitle">Locationの属性に入れる値</div>
          <table>${rows}</table>
          <button type="button" class="btn btn-primary" data-conv-run>${iconLabel("map", "Convert to Location")}</button>
        </div>`;
    }

    // 層ごとに覚えた対応。まだ選んでいない属性は、同じ名前(大文字・小文字は区別しない)の地物の属性を選んでおく
    auxiliaryMapping(layerName, keys) {
      const saved = this.auxiliaryMappings[layerName] || {};
      const mapping = {};
      for (const [field] of LM_CONVERT_FIELDS) {
        if (field in saved) mapping[field] = keys.includes(saved[field]) ? saved[field] : "";
        else mapping[field] = keys.find((k) => k.toLowerCase() === field) || "";
      }
      return mapping;
    }

    wireAuxiliaryPolygonPopup(element, layerName, feature) {
      if (!element) return;
      element.querySelectorAll("[data-conv-field]").forEach((select) =>
        select.addEventListener("change", () => {
          this.auxiliaryMappings[layerName] = { ...(this.auxiliaryMappings[layerName] || {}), [select.dataset.convField]: select.value };
        })
      );
      const run = element.querySelector("[data-conv-run]");
      if (run) run.addEventListener("click", () => this.convertToLocation(layerName, feature, element));
    }

    // 補助情報の面を、同じ形の新しいLocationにする(下書きへはSaveで入る。補助情報の地物はそのまま残る)
    convertToLocation(layerName, feature, element) {
      const properties = feature.properties || {};
      const mapping = {};
      element.querySelectorAll("[data-conv-field]").forEach((select) => (mapping[select.dataset.convField] = select.value));
      this.auxiliaryMappings[layerName] = { ...mapping };
      const data = {};
      for (const [field] of LM_CONVERT_FIELDS) {
        const value = mapping[field] ? properties[mapping[field]] : null;
        if (value !== null && value !== undefined && String(value).trim() !== "") data[field] = String(value);
      }
      if (!data.name) data.name = `新しい場所 ${this.items.filter((i) => i.kind === "location").length + 1}`;
      this.map.closePopup();
      const item = this.addItem("location", data, feature.geometry);
      item.shapeChanged = true;
      this.select(item.uid);
      this.markDirty();
      this.refreshArrows();
      this.renderSide();
      showToast(`「${data.name}」をLocationにしました(Saveで下書きに入ります)`, "ok");
    }

    propertiesHtml(title, properties) {
      const rows = Object.entries(properties || {})
        .filter(([, v]) => v !== null && v !== "")
        .map(([k, v]) => `<tr><th>${escapeHtml(k)}</th><td>${escapeHtml(String(v))}</td></tr>`)
        .join("");
      return `<div class="lm-popup"><div class="lm-popup-title">${escapeHtml(title)}</div><table>${rows}</table></div>`;
    }

    // 背景地図の不透明度(ツールバーのスライダー)を、すべての背景地図と値の表示に当てる。地図がまだ無ければ表示だけ
    applyBaseOpacity() {
      const label = this.querySelector("#lm_base_opacity_value");
      if (label) label.textContent = `${this.baseOpacity}%`;
      for (const layer of this.baseLayers || []) layer.setOpacity(this.baseOpacity / 100);
    }

    fitAll() {
      const bounds = L.latLngBounds([]);
      for (const group of [this.locationGroup, this.flowGroup]) {
        if (group.getLayers().length) bounds.extend(group.getBounds());
      }
      if (!bounds.isValid()) {
        for (const group of this.auxiliaryGroups) if (group.getLayers().length) bounds.extend(group.getBounds());
      }
      if (bounds.isValid()) this.map.fitBounds(bounds, { padding: [24, 24], maxZoom: 18 });
    }

    // ---------------------------------------------------------------- Geomanの操作

    onCreate(e) {
      const layer = e.layer;
      this.map.removeLayer(layer); // 描いた層は地図に直接入るので、Location・SiteFlowの層に入れ直す
      if (e.shape === "Polygon") {
        const pending = this.items.find((i) => i.uid === this.pendingShapeUid && !i.layer);
        this.pendingShapeUid = null;
        let item = pending;
        if (!item) {
          const count = this.items.filter((i) => i.kind === "location").length + 1;
          item = this.addItem("location", { name: `新しい場所 ${count}` }, null);
        }
        item.shapeChanged = true;
        this.attachLayer(item, layer);
        this.select(item.uid);
      } else if (e.shape === "Line") {
        const item = this.addItem("site_flow", { name: null, direction: null }, null);
        item.shapeChanged = true;
        this.attachLayer(item, layer);
        this.select(item.uid);
      } else {
        return;
      }
      this.markDirty();
      this.refreshArrows();
      this.renderSide();
    }

    onRemove(layer) {
      const item = this.items.find((i) => i.uid === layer._lmUid);
      if (!item) return;
      const group = item.kind === "location" ? this.locationGroup : this.flowGroup;
      group.removeLayer(layer); // Geomanの削除は地図から外すだけのことがあるので、層のまとまりからも外す
      if (
        item.kind === "location" &&
        this.hasScene(item) &&
        !confirm(`「${item.data.name}」はこの作品のシーンが使っています。地図から消しますか?(作品の場所の一覧から外れます)`)
      ) {
        group.addLayer(layer);
        return;
      }
      this.items = this.items.filter((i) => i !== item);
      if (this.selectedUid === item.uid) this.selectedUid = null;
      this.markDirty();
      this.refreshArrows();
      this.renderSide();
    }

    removeItem(item) {
      if (item.layer) this.onRemove(item.layer);
    }

    // 形の無い場所に、面を描く
    drawShapeFor(item) {
      this.pendingShapeUid = item.uid;
      this.map.pm.enableDraw("Polygon");
      showToast(`「${item.data.name}」の面を、頂点をクリックして描いてください(最初の頂点をクリックで閉じます)`, "info");
    }

    markDirty() {
      if (!this.dirty) {
        this.dirty = true;
        this.renderHeader();
      }
    }

    // ---------------------------------------------------------------- 表示

    applyStyle(item) {
      if (!item.layer || typeof item.layer.setStyle !== "function") return;
      const sceneRow = this.selectedSceneId ? this.sceneRows.find((r) => r.scene.id === this.selectedSceneId) : null;
      const selected =
        item.uid === this.selectedUid || (!!sceneRow && item.kind === "location" && !!item.data.id && item.data.id === sceneRow.locationId);
      if (item.kind === "location") {
        item.layer.setStyle(
          selected ? MAP_STYLES.locationSelected : this.hasScene(item) ? MAP_STYLES.location : MAP_STYLES.locationNoScene
        );
      }
      else item.layer.setStyle(selected ? MAP_STYLES.siteFlowSelected : MAP_STYLES.siteFlow);
    }

    // 地物を選ぶ(一覧はその種類に切り替える)
    select(uid) {
      this.selectedUid = uid;
      this.selectedSceneId = null;
      const item = this.items.find((i) => i.uid === uid);
      if (item) this.listMode = item.kind;
      for (const i of this.items) this.applyStyle(i);
      this.renderSide();
    }

    // シーンを選ぶ(右にSceneを出し、地図でその場所を強調して表示する)
    selectScene(sceneId) {
      this.selectedUid = null;
      this.selectedSceneId = sceneId;
      this.listMode = "location";
      for (const i of this.items) this.applyStyle(i);
      this.renderSide();
      const row = this.sceneRows.find((r) => r.scene.id === sceneId);
      const item = row && row.locationId ? this.locationItem(row.locationId) : null;
      if (item) this.focus(item);
    }

    focus(item) {
      if (!item.layer) return;
      if (typeof item.layer.getBounds === "function") this.map.fitBounds(item.layer.getBounds(), { padding: [40, 40], maxZoom: 18 });
      else this.map.setView(item.layer.getLatLng(), Math.max(this.map.getZoom(), 16));
    }

    // 移動の向きの矢印(線の途中に置く。画面の座標で向きを計るので、拡大・縮小のたびに置き直す)
    refreshArrows() {
      if (!this.arrowGroup) return;
      this.arrowGroup.clearLayers();
      for (const item of this.items) {
        if (item.kind !== "site_flow" || !item.layer || !item.data.direction) continue;
        const latlngs = item.layer.getLatLngs().flat(Infinity);
        if (latlngs.length < 2) continue;
        const marks =
          item.data.direction === "both"
            ? [[1 / 3, 0], [2 / 3, 180]]
            : [[0.5, item.data.direction === "backward" ? 180 : 0]];
        for (const [fraction, turn] of marks) {
          const at = this.pointAlong(latlngs, fraction);
          if (!at) continue;
          L.marker(at.latlng, {
            pmIgnore: true,
            interactive: false,
            keyboard: false,
            icon: L.divIcon({
              className: "lm-arrow",
              html: `<div style="transform: rotate(${at.angle + turn}deg)">➤</div>`,
              iconSize: [22, 22],
              iconAnchor: [11, 11],
            }),
          }).addTo(this.arrowGroup);
        }
      }
    }

    // 線の長さのfractionの位置と、そこでの向き(画面の座標で、東を0度とする時計回りの角度)
    pointAlong(latlngs, fraction) {
      const points = latlngs.map((ll) => this.map.latLngToLayerPoint(ll));
      const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]));
      const total = lengths.reduce((a, b) => a + b, 0);
      if (total === 0) return null;
      let rest = total * fraction;
      for (let i = 0; i < lengths.length; i++) {
        if (rest <= lengths[i] || i === lengths.length - 1) {
          const a = points[i];
          const b = points[i + 1];
          const t = lengths[i] === 0 ? 0 : Math.min(1, rest / lengths[i]);
          const p = L.point(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
          return { latlng: this.map.layerPointToLatLng(p), angle: (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI };
        }
        rest -= lengths[i];
      }
      return null;
    }

    renderHeader() {
      const header = this.querySelector("#lm-header");
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">Location Editor — ${escapeHtml(this.dramaturgyTitle)}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft.versionLabel())}${this.hasUnsaved() ? " · 未保存の変更あり" : ""}</span>
            <button type="button" class="btn btn-icon" id="lm_tree"></button>
            <button type="button" class="btn ${this.hasUnsaved() ? "btn-primary" : ""}" id="lm_save" ${this.hasUnsaved() ? "" : "disabled"}>${iconLabel("save", "Save")}</button>
            <button type="button" class="${this.draft.versionButtonClass()}" id="lm_save_version">${iconLabel("version", "Save Version")}</button>
          </div>
        </div>
      `;
      // アプリのTreeを出す・隠すボタン(アイコンだけ)。押すたびにアイコンと説明を今の状態に合わせて描き直す
      const treeButton = header.querySelector("#lm_tree");
      const drawTreeButton = () => {
        const hidden = document.body.classList.contains(LM_TREE_HIDDEN);
        treeButton.innerHTML = iconSvg(hidden ? "show" : "hide");
        const hint = hidden ? "Show Tree: アプリのTree(作品の選択等)を出します" : "Hide Tree: アプリのTreeを隠して、地図を広くします";
        treeButton.title = hint;
        treeButton.setAttribute("aria-label", hint);
      };
      drawTreeButton();
      treeButton.addEventListener("click", () => {
        document.body.classList.toggle(LM_TREE_HIDDEN);
        drawTreeButton();
      });
      header.querySelector("#lm_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, "Saving...", () => this.saveAll())
      );
      header.querySelector("#lm_save_version").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, "Saving...", () => this.saveVersion())
      );
    }

    renderSide() {
      this.querySelector("#lm_mode").value = this.listMode;
      this.renderDetail();
      const box = this.querySelector("#lm-lists");
      // 一覧を描き直すとスクロールの位置が戻るので、一覧ごとに覚えて戻す
      const scrolls = new Map([...box.querySelectorAll(".lm-list[data-list]")].map((l) => [l.dataset.list, l.scrollTop]));
      box.innerHTML = "";
      if (this.listMode === "site_flow") this.renderFlowList(box);
      else this.renderLocationLists(box);
      for (const list of box.querySelectorAll(".lm-list[data-list]")) {
        if (scrolls.has(list.dataset.list)) list.scrollTop = scrolls.get(list.dataset.list);
        // 地図で選んだもの等が一覧の見えない所にあれば、見える所まで送る
        const selected = list.querySelector(".panel-master-item.selected");
        if (selected) selected.scrollIntoView({ block: "nearest" });
      }
    }

    // 一覧の1行
    listRow(alias, sub, selected, onClick, subClass = "") {
      const row = document.createElement("div");
      row.className = "panel-master-item" + (selected ? " selected" : "");
      row.innerHTML =
        `<div class="item-alias">${escapeHtml(alias)}</div>` +
        (sub ? `<div class="item-name ${subClass}">${escapeHtml(sub)}</div>` : "");
      row.addEventListener("click", onClick);
      return row;
    }

    // 見出しと、それだけでスクロールする一覧の区画(pane)。一覧(.lm-list)を返す。nameはスクロールの位置を覚える名前
    listPane(box, className, title, name) {
      const pane = document.createElement("div");
      pane.className = `lm-pane ${className}`;
      pane.innerHTML = `<div class="panel-section-title">${escapeHtml(title)}</div>`;
      box.appendChild(pane);
      const list = document.createElement("div");
      list.className = "lm-list";
      list.dataset.list = name;
      pane.appendChild(list);
      return list;
    }

    // Locations: 「シーンの順」(すべてのシーン)と「シーンの無い場所」。それぞれスクロールし、間の境目のドラッグで高さを分ける
    renderLocationLists(box) {
      const scenes = this.listPane(box, "lm-pane-top", "Scenes(シーンの順)", "scenes");
      if (this.sceneRows.length === 0) scenes.innerHTML = `<div class="panel-master-empty">(No Scenes)</div>`;
      for (const row of this.sceneRows) {
        const item = row.locationId ? this.locationItem(row.locationId) : null;
        let place = "(No Location)";
        if (item) place = item.data.name || "(No Name)";
        else if (row.locationId) place = `${(this.locationById.get(row.locationId) || {}).name || "?"} (not in this work)`;
        // 選んだシーンと、選んだ場所を使うシーンの行を強調する
        const selected = row.scene.id === this.selectedSceneId || (!!item && item.uid === this.selectedUid);
        const sceneRow = this.listRow(
          `Act ${row.actNumber} · Scene ${row.sceneNumber}${row.scene.title ? ` ${row.scene.title}` : ""}`,
          place,
          selected,
          () => this.selectScene(row.scene.id),
          row.locationId ? "" : "lm-no-place"
        );
        // あらすじ(Synopsis)がまだ無いシーンは薄いピンクにする(Dramaturgy EditorのScenesタブと同じ。Make Scenesで作った直後のシーン等)
        if (!(row.scene.synopsis || "").trim()) {
          sceneRow.classList.add("item-incomplete");
          sceneRow.title = "Synopsis(あらすじ)がまだありません";
        }
        scenes.appendChild(sceneRow);
      }

      // シーンの一覧の直下(シーンの無い場所との境目の手前)に、Move Up・Move Down
      const selectedRow = this.sceneRows.find((r) => r.scene.id === this.selectedSceneId) || null;
      const bar = document.createElement("div");
      bar.className = "lm-scene-bar";
      bar.innerHTML = sceneMoveButtonsHtml("lm", selectedRow ? selectedRow.act : null, selectedRow ? selectedRow.scene : null);
      scenes.after(bar);
      if (selectedRow) {
        wireSceneMoveButtons(bar, "lm", selectedRow.act, selectedRow.scene, (actId, index) =>
          this.moveScene(selectedRow.scene.id, actId, index)
        );
      }

      const splitter = document.createElement("div");
      splitter.className = "splitter-h";
      box.appendChild(splitter);
      // 上の区画の高さ(一覧の欄全体に対する割合)。app.jsのattachSplitter(上下の向き)。ブラウザに覚える
      attachSplitter(splitter, "--lm-scenes-height", (top, height) => `${Math.round(Math.min(Math.max((top / height) * 100, 10), 90))}%`, "y");

      const unused = this.items.filter((i) => i.kind === "location" && !this.hasScene(i));
      const list = this.listPane(box, "lm-pane-bottom", "シーンの無い場所", "unused");
      const bulk = document.createElement("div");
      if (this.workActs.length) {
        bulk.className = "panel-master-add-row lm-bulk";
        bulk.innerHTML = `
          <select id="lm_bulk_act" title="シーンを足す幕">${this.workActs
            .map((a) => `<option value="${escapeAttr(a.id)}">${escapeHtml(sceneActLabel(a))}</option>`)
            .join("")}</select>
          <button type="button" class="btn" id="lm_bulk" ${unused.length ? "" : "disabled"}
            title="シーンの無い場所すべてを、移動を辿った順に、選んだ幕の末尾へ新しいシーンとして足します(題=場所の名前)">${iconLabel("add", "Make Scenes")}</button>`;
        bulk.querySelector("#lm_bulk").addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, "Adding...", () => this.addAllAsScenes(bulk.querySelector("#lm_bulk_act").value))
        );
      } else {
        bulk.className = "field-hint";
        bulk.textContent = "幕がありません(Dramaturgy EditorのActsタブで作ると、場所をシーンに足せます)。";
      }
      list.before(bulk);
      if (unused.length === 0) list.innerHTML = `<div class="panel-master-empty">(すべての場所にシーンがあります)</div>`;
      for (const item of unused) {
        const sub = !item.layer ? "形なし(地図に出ません)" : item.data.id ? "" : "新しい場所(Saveで作られます)";
        list.appendChild(
          this.listRow(item.data.name || "(No Name)", sub, item.uid === this.selectedUid, () => {
            this.select(item.uid);
            this.focus(item);
          })
        );
      }
    }

    renderFlowList(box) {
      const list = this.listPane(box, "lm-pane-fill", "Site Flows", "flows");
      const names = new Map(this.items.filter((i) => i.kind === "location").map((i) => [i.data.id, i.data.name]));
      const flows = this.items.filter((i) => i.kind === "site_flow");
      if (flows.length === 0) list.innerHTML = `<div class="panel-master-empty">(No Site Flows)</div>`;
      for (const item of flows) {
        const sub =
          item.shapeChanged || !item.data.origin_id
            ? "Saveで、端点を含む場所から決まります"
            : `${names.get(item.data.origin_id) || "?"} → ${names.get(item.data.destination_id) || "?"}`;
        list.appendChild(
          this.listRow(item.data.name || "(No Name)", sub, item.uid === this.selectedUid, () => {
            this.select(item.uid);
            this.focus(item);
          })
        );
      }
    }

    renderDetail() {
      const detail = this.querySelector("#lm-detail");
      const item = this.items.find((i) => i.uid === this.selectedUid);
      if (!item && this.selectedSceneId) {
        this.renderSceneDetail(detail);
        return;
      }
      if (!item) {
        detail.innerHTML = `
          <div class="field-hint lm-help">
            左上の道具で、<b>面を描くとLocation</b>、<b>線を描くとSiteFlow</b>になります(頂点をクリックして描き、面は最初の頂点、線は最後の頂点をもう一度クリックで終わります)。
            地物をクリックすると、ここで属性を書き換えられます。SiteFlowの線は、始点と終点をそれぞれLocationの面の中に置いてください。
            変更は<b>Save</b>で下書きに入り、<b>Save Version</b>で確定します。<b>黒</b>の地物は補助情報で、表示だけです(右上の層の切り替えで隠せます)。補助情報の面をクリックすると、バルーンのConvert to Locationで同じ形のLocationを作れます。
            <b>灰色の点線</b>の面は、シーンの無い場所です。場所を選ぶと、シーンに足したり、シーンから外したりできます。
          </div>`;
        return;
      }
      const value = (key) => escapeAttr(item.data[key] || "");
      if (item.kind === "location") {
        detail.innerHTML = `
          <div class="panel-section-title">Location</div>
          <div class="panel-form">
            ${item.data.id ? `<div class="panel-readonly-id">ID: ${escapeHtml(item.data.id)}</div>` : `<div class="field-hint">新しい場所(Saveで作られます)</div>`}
            <div class="field"><label for="lm_name">Name</label><input type="text" id="lm_name" data-key="name" value="${value("name")}"></div>
            <div class="field"><label for="lm_address">Address</label><input type="text" id="lm_address" data-key="address" value="${value("address")}"></div>
            <div class="field"><label for="lm_instruction">Instruction</label><textarea id="lm_instruction" class="prose" data-key="instruction">${escapeHtml(item.data.instruction || "")}</textarea><div class="field-hint">この場所で案内すること</div></div>
            <div class="field"><label for="lm_description">Description</label><textarea id="lm_description" class="prose" data-key="description">${escapeHtml(item.data.description || "")}</textarea><div class="field-hint">この場所の事実</div></div>
            <div class="field-hint">場所はプロジェクト全体で共有されます(この場所を使う他の作品にも及びます)。</div>
            <div class="panel-actions">
              ${item.layer ? `<button type="button" class="btn" id="lm_remove">${iconLabel("delete", "Delete")}</button>` : `<button type="button" class="btn btn-primary" id="lm_draw_shape">${iconLabel("edit_pen", "Draw Shape")}</button>`}
            </div>
          </div>
          ${this.sceneSectionHtml(item)}`;
      } else {
        const names = new Map(this.items.filter((i) => i.kind === "location").map((i) => [i.data.id, i.data.name]));
        const ends =
          item.shapeChanged || !item.data.origin_id
            ? "Saveで、線の始点・終点を含む場所から決まります"
            : `${names.get(item.data.origin_id) || "?"} → ${names.get(item.data.destination_id) || "?"}`;
        detail.innerHTML = `
          <div class="panel-section-title">Site Flow</div>
          <div class="panel-form">
            ${item.data.id ? `<div class="panel-readonly-id">ID: ${escapeHtml(item.data.id)}</div>` : `<div class="field-hint">新しい移動(Saveで作られます)</div>`}
            <div class="field"><label>Origin → Destination</label><div>${escapeHtml(ends)}</div></div>
            <div class="field"><label for="lm_name">Name</label><input type="text" id="lm_name" data-key="name" value="${value("name")}"></div>
            <div class="field">
              <label for="lm_direction">Flow</label>
              <select id="lm_direction" data-key="direction">${SITE_FLOW_DIRECTIONS.map(
                ([v, label]) => `<option value="${v}" ${(item.data.direction || "") === v ? "selected" : ""}>${escapeHtml(label)}</option>`
              ).join("")}</select>
              <div class="field-hint">線を引いた向き(始点→終点)に対する移動の向き。地図に矢印で出ます。</div>
            </div>
            <div class="panel-actions"><button type="button" class="btn" id="lm_remove">${iconLabel("delete", "Delete")}</button></div>
          </div>`;
      }
      for (const input of detail.querySelectorAll("[data-key]")) {
        const update = () => {
          item.data[input.dataset.key] = input.value.trim() === "" ? null : input.value;
          item.attrEdited = true;
          this.markDirty();
          if (input.dataset.key === "direction") this.refreshArrows();
        };
        input.addEventListener("input", update);
        input.addEventListener("change", () => {
          update();
          this.renderSide(); // 一覧の名前を直す(入力中に描き直すと入力欄が置き換わるので、確定時だけ)
        });
      }
      const remove = detail.querySelector("#lm_remove");
      if (remove) remove.addEventListener("click", () => this.removeItem(item));
      const draw = detail.querySelector("#lm_draw_shape");
      if (draw) draw.addEventListener("click", () => this.drawShapeFor(item));
      if (item.kind === "location") this.wireSceneSection(detail, item);
    }

    // 場所の詳細の、シーンの欄(この場所を使うシーンと、シーンへの追加)
    sceneSectionHtml(item) {
      const uses = this.scenesOf(item.data.id);
      const empty = this.sceneRows.filter((r) => !r.locationId);
      const useRows = uses.length
        ? uses
            .map(
              (row) => `
          <div class="lm-scene-use">
            <span class="lm-scene-use-label">${escapeHtml(this.sceneLabel(row))}</span>
            <span class="lm-scene-use-actions">
              <button type="button" class="btn" data-open-scene="${escapeAttr(row.scene.id)}">${iconLabel("edit", "Edit Scene")}</button>
              <button type="button" class="btn" data-unassign="${escapeAttr(row.scene.id)}">${iconLabel("link_off", "Unassign")}</button>
            </span>
          </div>`
            )
            .join("")
        : `<div class="field-hint">この場所を使うシーンはありません(地図では灰色の点線で示します)。</div>`;
      const add = this.workActs.length
        ? `
          <div class="field lm-add-mode">
            <label><input type="radio" name="lm_add_mode" value="insert" checked> Insert as New Scene</label>
            <label><input type="radio" name="lm_add_mode" value="assign" ${empty.length ? "" : "disabled"}> Assign to Scene without Location${
              empty.length ? "" : "(場所の無いシーンはありません)"
            }</label>
          </div>
          <div id="lm_add_insert">
            <div class="field"><label for="lm_ins_act">Act</label><select id="lm_ins_act"></select></div>
            <div class="field"><label for="lm_ins_position">Position</label><select id="lm_ins_position"></select>
              <div class="field-hint">後ろのシーンの番号を1つずつずらします(台詞・演出はそれぞれのシーンに付いたまま動きます)。</div></div>
            <div class="field"><label for="lm_ins_title">Title</label><input type="text" id="lm_ins_title" value="${escapeAttr(item.data.name || "")}"></div>
            <div class="panel-actions"><button type="button" class="btn btn-primary" id="lm_insert">${iconLabel("add", "Insert Scene")}</button></div>
          </div>
          <div id="lm_add_assign" hidden>
            <div class="field"><label for="lm_assign_scene">Scene</label><select id="lm_assign_scene">${empty
              .map((r) => `<option value="${escapeAttr(r.scene.id)}">${escapeHtml(this.sceneLabel(r))}</option>`)
              .join("")}</select></div>
            <div class="panel-actions"><button type="button" class="btn btn-primary" id="lm_assign">${iconLabel("link_on", "Assign")}</button></div>
          </div>`
        : `<div class="field-hint">幕がありません(Dramaturgy EditorのActsタブで作ると、シーンに足せます)。</div>`;
      // シーンで使っている場所には、シーンへの追加(Add to Scene)を出さない。場所を見ながら作業しているときに、
      // 同じ場所でシーンを二重に作る誤操作を防ぐため(2026-12-11ユーザー決定)
      return `
        <div class="panel-section-title">Scenes</div>
        <div class="panel-form">${useRows}</div>
        ${uses.length ? "" : `<div class="panel-section-title">Add to Scene</div>
        <div class="panel-form">${add}</div>`}`;
    }

    wireSceneSection(detail, item) {
      detail.querySelectorAll("[data-open-scene]").forEach((btn) =>
        btn.addEventListener("click", () => this.selectScene(btn.dataset.openScene))
      );
      detail.querySelectorAll("[data-unassign]").forEach((btn) =>
        btn.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, "Removing...", () => this.unassignScene(btn.dataset.unassign, item.data.id))
        )
      );
      // Add to Sceneを出していない(幕が無い・シーンで使っている場所)
      if (!detail.querySelector("#lm_add_insert")) return;
      const insertBox = detail.querySelector("#lm_add_insert");
      const assignBox = detail.querySelector("#lm_add_assign");
      detail.querySelectorAll("input[name=lm_add_mode]").forEach((radio) =>
        radio.addEventListener("change", () => {
          insertBox.hidden = radio.value !== "insert";
          assignBox.hidden = radio.value !== "assign";
        })
      );
      // 既定の位置: この場所を最後に使うシーンの後(無ければ最後の幕の末尾)
      const uses = this.scenesOf(item.data.id);
      const lastUse = uses[uses.length - 1];
      const act = lastUse ? lastUse.act : this.workActs[this.workActs.length - 1];
      const index = lastUse ? lastUse.sceneNumber : orderedScenes(act).length;
      const position = wireSceneInsertFields(detail, "lm_ins", this.workActs, act, index);
      detail.querySelector("#lm_insert").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, "Inserting...", () => {
          const { act: target, index: at } = position();
          const title = detail.querySelector("#lm_ins_title").value.trim() || null;
          return this.insertSceneFor(item, target.id, at, title);
        })
      );
      const assign = detail.querySelector("#lm_assign");
      if (assign) {
        assign.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, "Assigning...", () =>
            this.assignScene(item, detail.querySelector("#lm_assign_scene").value)
          )
        );
      }
    }

    // 「シーンの順」で選んだシーンの詳細(題・あらすじの編集と、場所の割り当て・変更・外す)
    renderSceneDetail(detail) {
      const row = this.sceneRows.find((r) => r.scene.id === this.selectedSceneId);
      if (!row) {
        this.selectedSceneId = null;
        this.renderDetail();
        return;
      }
      const placeItem = row.locationId ? this.locationItem(row.locationId) : null;
      const locations = this.items.filter((i) => i.kind === "location" && i !== placeItem);
      const free = locations.filter((i) => !this.hasScene(i));
      const used = locations.filter((i) => this.hasScene(i));
      const options = (items) =>
        items.map((i) => `<option value="${i.uid}">${escapeHtml(i.data.name || "(No Name)")}</option>`).join("");
      let current;
      if (placeItem) {
        current = `<div class="lm-scene-place"><b>${escapeHtml(placeItem.data.name || "(No Name)")}</b>
          <button type="button" class="btn" id="lm_scene_open_location">${iconLabel("map", "Edit Location")}</button></div>`;
      } else if (row.locationId) {
        current = `<div class="field-hint">このシーンの場所「${escapeHtml((this.locationById.get(row.locationId) || {}).name || "?")}」は、この作品の場所の一覧に無いので地図に出ません。</div>`;
      } else {
        current = `<div class="field-hint">このシーンには場所がありません。</div>`;
      }
      detail.innerHTML = `
        <div class="panel-section-title">Scene</div>
        <div class="panel-form">
          <div class="panel-readonly-id">Act ${row.actNumber} · Scene ${row.sceneNumber}</div>
          <div class="field"><label for="lm_scene_title">Title</label><input type="text" id="lm_scene_title" value="${escapeAttr(row.scene.title || "")}"></div>
          <div class="field">
            <label for="lm_scene_synopsis">Synopsis</label>
            <textarea id="lm_scene_synopsis" class="prose">${escapeHtml(row.scene.synopsis || "")}</textarea>
            <div class="field-hint">このシーンのあらすじ(プロット)。</div>
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="lm_scene_save">${iconLabel("save", "Save")}</button>
            <button type="button" class="btn btn-danger" id="lm_scene_delete">${iconLabel("delete", "Delete")}</button>
          </div>
        </div>
        ${sceneOrderSectionHtml("lm")}
        <div class="panel-section-title">Location</div>
        <div class="panel-form">
          ${current}
          ${
            locations.length
              ? `<div class="field">
                  <label for="lm_scene_location">${row.locationId ? "別の場所に変える" : "場所を割り当てる"}</label>
                  <select id="lm_scene_location">
                    ${free.length ? `<optgroup label="シーンの無い場所">${options(free)}</optgroup>` : ""}
                    ${used.length ? `<optgroup label="ほかのシーンも使っている場所">${options(used)}</optgroup>` : ""}
                  </select>
                </div>`
              : `<div class="field-hint">${placeItem ? "ほかの場所はありません。" : "この作品には場所がありません(地図に面を描くと作れます)。"}</div>`
          }
          <div class="panel-actions">
            ${locations.length ? `<button type="button" class="btn btn-primary" id="lm_scene_assign">${iconLabel("link_on", row.locationId ? "Change" : "Assign")}</button>` : ""}
            ${row.locationId ? `<button type="button" class="btn" id="lm_scene_unassign">${iconLabel("link_off", "Unassign")}</button>` : ""}
          </div>
        </div>`;
      detail.querySelector("#lm_scene_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, "Saving...", () => {
          const value = (id) => detail.querySelector(`#${id}`).value.trim() || null; // nullはその属性を消す
          return this.saveSceneText(row.scene.id, value("lm_scene_title"), value("lm_scene_synopsis"));
        })
      );
      wireSceneOrderSection(detail, "lm", this.workActs, row.act, row.scene, (actId, index) => this.moveScene(row.scene.id, actId, index));
      detail.querySelector("#lm_scene_delete").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, "Deleting...", () => this.deleteScene(row.scene.id))
      );
      const open = detail.querySelector("#lm_scene_open_location");
      if (open) {
        open.addEventListener("click", () => {
          this.select(placeItem.uid);
          this.focus(placeItem);
        });
      }
      const assign = detail.querySelector("#lm_scene_assign");
      if (assign) {
        assign.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, "Assigning...", () => {
            const uid = Number(detail.querySelector("#lm_scene_location").value);
            const item = this.items.find((i) => i.uid === uid);
            return item ? this.assignScene(item, row.scene.id, { sceneId: row.scene.id }) : null;
          })
        );
      }
      const unassign = detail.querySelector("#lm_scene_unassign");
      if (unassign) {
        unassign.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, "Removing...", () => this.unassignScene(row.scene.id, null))
        );
      }
    }

    // ---------------------------------------------------------------- 保存

    async withButtonBusy(button, label, fn) {
      const original = buttonLabel(button);
      button.disabled = true;
      setButtonLabel(button, label);
      try {
        await fn();
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          setButtonLabel(button, original);
        }
      }
    }

    // 地図(KML・KMZ・GeoPackage)を取り込む(ツールバーのImport)。作品の場所・移動はファイルの内容で置き換わるので、
    // 地図に保存していない変更があれば、捨ててよいかを確かめる。ボタンはアイコンだけなので、取り込み中は押せなくするだけにする
    async importMap(file) {
      if (this.hasUnsaved() && !confirm("保存していない変更(地図・属性テーブル)があります。取り込むと、その変更は消えます。よろしいですか?")) return;
      this.sceneEdits.clear();
      const button = this.querySelector("#lm_import");
      button.disabled = true;
      try {
        const result = await importMapFile(this.projectId, this.draft.draftId, this.dramaturgyId, file);
        this.draft.noteChange();
        await this.reloadMap(true);
        this.dispatchEvent(new CustomEvent("location-map-saved", { bubbles: true }));
        if (result.auxiliary_file_id) this.dispatchEvent(new CustomEvent("location-map-datasets-changed", { bubbles: true }));
      } catch (e) {
        showApiError(e);
      } finally {
        button.disabled = false;
      }
    }

    // 地図か属性テーブルに、下書きへ保存していない変更がある
    hasUnsaved() {
      return this.dirty || this.sceneEdits.size > 0;
    }

    // ヘッダーのSave: 地図(場所・移動)と、属性テーブルで直したシーンを、まとめて下書きに入れる。成功すればtrue
    async saveAll() {
      if (this.dirty && !(await this.saveMap())) return false;
      if (!this.sceneEdits.size) return true;
      try {
        // 場所のkeyは書き出すたびに振り直されるので、保存の直前の中身から引く
        this.setContent(await this.draft.content());
        const acts = new Map();
        let missing = 0;
        for (const [sceneId, edit] of this.sceneEdits) {
          const row = this.sceneRows.find((r) => r.scene.id === sceneId);
          if (!row) {
            missing += 1;
            continue;
          }
          const key = edit.locationId ? this.locationKey(edit.locationId) : null;
          if (edit.locationId && !key) {
            missing += 1;
            continue;
          }
          if (!acts.has(row.act.id)) acts.set(row.act.id, { id: row.act.id, scenes: [] });
          acts.get(row.act.id).scenes.push({
            id: sceneId,
            title: (edit.title || "").trim() || null,
            synopsis: (edit.synopsis || "").trim() || null,
            location: key ? { ref: key } : null,
          });
        }
        if (acts.size) await this.draft.edit({ dramaturgies: [{ id: this.dramaturgyId, acts: [...acts.values()] }] });
        const count = this.sceneEdits.size - missing;
        this.sceneEdits.clear();
        await this.reloadMap(false);
        showToast(`シーン${count}件を下書きに保存しました(Save Versionで確定)`, "ok");
        if (missing) showToast(`シーンか場所が見つからず、${missing}件は保存できませんでした`, "warn");
        return true;
      } catch (e) {
        showApiError(e);
        return false;
      }
    }

    // ---------------------------------------------------------------- 属性テーブル

    // 属性テーブルと、3列(一覧・地図・編集)を切り替える。シーンの変更を残したまま地図に戻ると、右の欄のSceneと食い違うので、先に保存する
    async toggleTable() {
      if (this.tableMode && this.sceneEdits.size) {
        if (!confirm("属性テーブルに保存していないシーンの変更があります。下書きに保存してから地図に戻ります。よろしいですか?")) return;
        if (!(await this.saveAll())) return;
      }
      this.tableMode = !this.tableMode;
      const button = this.querySelector("#lm_table");
      button.classList.toggle("active", this.tableMode);
      button.setAttribute("aria-pressed", String(this.tableMode));
      // 地図の見えない間は、地図だけに効く道具を押せなくする
      this.querySelector("#lm_fit").disabled = this.tableMode;
      this.querySelector("#lm_base_opacity").disabled = this.tableMode;
      this.querySelector(".lm-body").hidden = this.tableMode;
      this.querySelector("#lm-table-view").hidden = !this.tableMode;
      if (this.tableMode) {
        if (this.map) this.map.pm.disableDraw();
        this.pendingShapeUid = null;
        this.renderTable();
      } else {
        this.renderSide();
        if (this.map) this.map.invalidateSize();
      }
    }

    // 属性テーブルを描く(上のタブで種類を選ぶ)。描き直してもスクロールの位置を保つ
    renderTable() {
      const tabs = this.querySelector("#lm-table-tabs");
      const kinds = [
        ["scene", "Scenes"],
        ["site_flow", "Site Flows"],
        ["location", "Locations"],
      ];
      tabs.innerHTML = kinds
        .map(([key, label]) => `<button type="button" class="panel-tab${this.tableKind === key ? " active" : ""}" data-table-kind="${key}">${label}</button>`)
        .join("");
      tabs.querySelectorAll("[data-table-kind]").forEach((btn) =>
        btn.addEventListener("click", () => {
          this.tableKind = btn.dataset.tableKind;
          this.querySelector("#lm-table-wrap").scrollTop = 0;
          this.renderTable();
        })
      );
      const wrap = this.querySelector("#lm-table-wrap");
      const scroll = wrap.scrollTop;
      if (this.tableKind === "site_flow") this.renderFlowTable(wrap);
      else if (this.tableKind === "location") this.renderLocationTable(wrap);
      else this.renderSceneTable(wrap);
      wrap.scrollTop = scroll;
    }

    // 表の枠を作る。columnsは[見出し, 幅(CSS)]、rowsは行のHTML
    attrTableHtml(columns, rows, empty) {
      if (!rows.length) return `<p class="placeholder">${escapeHtml(empty)}</p>`;
      return `<table class="attr-table">
        <colgroup>${columns.map(([, width]) => `<col style="width: ${width}">`).join("")}</colgroup>
        <thead><tr>${columns.map(([label]) => `<th>${escapeHtml(label)}</th>`).join("")}</tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>`;
    }

    // 直せるセル(文字は折り返し、内容に合わせて高さが伸びる)
    attrTextCell(attr, value) {
      return `<td><textarea rows="1" data-attr="${attr}">${escapeHtml(value || "")}</textarea></td>`;
    }

    renderSceneTable(wrap) {
      const locations = this.items.filter((i) => i.kind === "location" && i.data.id);
      const names = new Map(locations.map((i) => [i.data.id, i.data.name || ""]));
      const rows = this.sceneRows.map((row) => {
        const edit = this.sceneEdits.get(row.scene.id);
        const title = edit ? edit.title : row.scene.title;
        const synopsis = edit ? edit.synopsis : row.scene.synopsis;
        const locationId = edit ? edit.locationId : row.locationId;
        const options = [`<option value="">(None)</option>`]
          .concat(
            locations.map(
              (i) => `<option value="${escapeAttr(i.data.id)}" ${i.data.id === locationId ? "selected" : ""}>${escapeHtml(i.data.name || "")}</option>`
            )
          )
          .concat(
            locationId && !names.has(locationId)
              ? [`<option value="${escapeAttr(locationId)}" selected>${escapeHtml((this.locationById.get(locationId) || {}).name || locationId)}(作品で使っていない場所)</option>`]
              : []
          )
          .join("");
        return `<tr data-scene="${escapeAttr(row.scene.id)}"${edit ? ` class="attr-row-edited"` : ""}>
          <td class="attr-readonly">Act ${row.actNumber} · Scene ${row.sceneNumber}</td>
          ${this.attrTextCell("title", title)}
          ${this.attrTextCell("synopsis", synopsis)}
          <td><select data-attr="location">${options}</select></td>
        </tr>`;
      });
      wrap.innerHTML =
        this.attrTableHtml([["Scene", "9em"], ["Title", "20%"], ["Synopsis", "auto"], ["Location", "16em"]], rows, "シーンがありません。") +
        `<p class="field-hint">直した内容は、ヘッダーのSaveで下書きに入ります。Locationに出るのは保存済みの場所です(地図で描いたばかりの場所は、Saveの後に選べます)。</p>`;
      wrap.querySelectorAll("tr[data-scene]").forEach((tr) => {
        const sceneId = tr.dataset.scene;
        const read = () => {
          this.sceneEdits.set(sceneId, {
            title: tr.querySelector('[data-attr="title"]').value,
            synopsis: tr.querySelector('[data-attr="synopsis"]').value,
            locationId: tr.querySelector('[data-attr="location"]').value || null,
          });
          tr.classList.add("attr-row-edited");
          if (this.sceneEdits.size === 1) this.renderHeader();
        };
        tr.querySelectorAll("[data-attr]").forEach((el) => el.addEventListener(el.tagName === "SELECT" ? "change" : "input", read));
      });
    }

    renderFlowTable(wrap) {
      const names = new Map(this.items.filter((i) => i.kind === "location").map((i) => [i.data.id, i.data.name]));
      const rows = this.items
        .filter((i) => i.kind === "site_flow")
        .map((item) => {
          const ends =
            item.shapeChanged || !item.data.origin_id
              ? "(Saveで、線の始点・終点を含む場所から決まります)"
              : `${names.get(item.data.origin_id) || "?"} → ${names.get(item.data.destination_id) || "?"}`;
          const options = SITE_FLOW_DIRECTIONS.map(
            ([v, label]) => `<option value="${v}" ${(item.data.direction || "") === v ? "selected" : ""}>${escapeHtml(label)}</option>`
          ).join("");
          return `<tr data-uid="${item.uid}"${item.attrEdited ? ` class="attr-row-edited"` : ""}>
            ${this.attrTextCell("name", item.data.name)}
            <td class="attr-readonly">${escapeHtml(ends)}</td>
            <td><select data-attr="direction">${options}</select></td>
          </tr>`;
        });
      wrap.innerHTML = this.attrTableHtml([["Name", "30%"], ["Origin → Destination", "auto"], ["Flow", "16em"]], rows, "移動がありません。");
      this.wireItemTable(wrap);
    }

    renderLocationTable(wrap) {
      const rows = this.items
        .filter((i) => i.kind === "location")
        .map((item) => {
          const scenes = this.scenesOf(item.data.id).map((r) => `Act ${r.actNumber} · Scene ${r.sceneNumber}`);
          const note = !item.data.id ? "(Unsaved)" : scenes.length ? scenes.join(", ") : "(No Scenes)";
          return `<tr data-uid="${item.uid}"${item.attrEdited ? ` class="attr-row-edited"` : ""}>
            ${this.attrTextCell("name", item.data.name)}
            ${this.attrTextCell("address", item.data.address)}
            ${this.attrTextCell("instruction", item.data.instruction)}
            ${this.attrTextCell("description", item.data.description)}
            <td class="attr-readonly">${escapeHtml(note)}${item.layer ? "" : `<div class="field-hint">形なし</div>`}</td>
          </tr>`;
        });
      wrap.innerHTML = this.attrTableHtml(
        [["Name", "14%"], ["Address", "14%"], ["Instruction", "auto"], ["Description", "auto"], ["Scenes", "10em"]],
        rows,
        "場所がありません。"
      );
      this.wireItemTable(wrap);
    }

    // 場所・移動の表: 入力をその地物の属性に入れる(地図の右の欄で直すのと同じ。ヘッダーのSaveで下書きに入る)
    wireItemTable(wrap) {
      wrap.querySelectorAll("tr[data-uid]").forEach((tr) => {
        const item = this.items.find((i) => i.uid === Number(tr.dataset.uid));
        if (!item) return;
        tr.querySelectorAll("[data-attr]").forEach((el) =>
          el.addEventListener(el.tagName === "SELECT" ? "change" : "input", () => {
            item.data[el.dataset.attr] = el.value.trim() === "" ? null : el.value;
            item.attrEdited = true;
            tr.classList.add("attr-row-edited");
            this.markDirty();
            if (el.dataset.attr === "direction") this.refreshArrows();
          })
        );
      });
    }

    // 地図の状態を下書きに入れる。成功すればtrue
    async saveMap() {
      const shaped = this.items.filter((i) => i.layer);
      const unnamed = shaped.find((i) => i.kind === "location" && !(i.data.name || "").trim());
      if (unnamed) {
        this.select(unnamed.uid);
        this.focus(unnamed);
        showToast("名前の無い場所があります。Nameを入力してください", "error");
        return false;
      }
      // 形の無い場所・移動は地図の保存の対象にならない(サーバーは作品の参照をそのまま残す)ので、直した属性は部分の直接編集で入れる
      const shapeless = this.items.filter((i) => !i.layer && i.attrEdited && i.data.id);
      const unnamedShapeless = shapeless.find((i) => i.kind === "location" && !(i.data.name || "").trim());
      if (unnamedShapeless) {
        showToast("名前の無い場所があります。Nameを入力してください", "error");
        return false;
      }
      const geometry = (item) => item.layer.toGeoJSON().geometry;
      const body = {
        dramaturgy_id: this.dramaturgyId,
        locations: shaped
          .filter((i) => i.kind === "location")
          .map((i) => ({
            id: i.data.id || null,
            name: i.data.name.trim(),
            address: i.data.address || null,
            instruction: i.data.instruction || null,
            description: i.data.description || null,
            geometry: geometry(i),
          })),
        site_flows: shaped
          .filter((i) => i.kind === "site_flow")
          .map((i) => ({
            id: i.data.id || null,
            name: i.data.name || null,
            direction: i.data.direction || null,
            geometry: geometry(i),
          })),
      };
      try {
        const result = await apiFetch(`/projects/${this.projectId}/drama-drafts/${this.draft.draftId}/map`, {
          method: "POST",
          bodyObj: body,
        });
        this.draft.noteChange();
        if (shapeless.length) {
          const text = (v) => (v || "").trim() || null;
          await this.draft.edit({
            locations: shapeless
              .filter((i) => i.kind === "location")
              .map((i) => ({ id: i.data.id, name: i.data.name.trim(), address: text(i.data.address), instruction: text(i.data.instruction), description: text(i.data.description) })),
            site_flows: shapeless
              .filter((i) => i.kind === "site_flow")
              .map((i) => ({ id: i.data.id, name: text(i.data.name), direction: i.data.direction || null })),
          });
        }
        const selected = this.items.find((i) => i.uid === this.selectedUid);
        await this.reloadMap(false, selected && selected.data.id ? { locationId: selected.data.id } : null);
        showToast(
          `下書きに保存しました(Location 新規${result.locations_created}・更新${result.locations_updated}、` +
            `SiteFlow 新規${result.site_flows_created}・更新${result.site_flows_updated})。Save Versionで確定してください`,
          "ok"
        );
        return true;
      } catch (e) {
        showApiError(e);
        return false;
      }
    }

    async saveVersion() {
      if (this.hasUnsaved() && !(await this.saveAll())) return;
      try {
        const version = await this.draft.confirm();
        if (version === null) {
          showToast(`確定する変更はありません(${this.draft.versionLabel()}のまま)`, "info");
          return;
        }
        showToast(`版 v${version} として確定しました`, "ok");
        this.dispatchEvent(new CustomEvent("location-map-saved", { bubbles: true }));
        await this.reloadMap(false);
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
