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
    label: () => t("location.base.gsiStandard"),
    url: "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png",
    options: { maxNativeZoom: 18 },
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
  },
  {
    label: () => t("location.base.gsiPale"),
    url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png",
    options: { maxNativeZoom: 18 },
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
  },
  {
    label: () => t("location.base.gsiPhoto"),
    url: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg",
    options: { maxNativeZoom: 18 },
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank">地理院タイル</a>',
  },
  {
    label: () => "OpenStreetMap",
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
const LM_CONVERT_FIELDS = ["name", "address", "instruction", "description"];
// 場所の属性の表示名
function locationFieldLabel(field) {
  const labels = {
    name: t("location.field.name"),
    address: t("location.field.address"),
    instruction: t("location.field.instruction"),
    description: t("location.field.description"),
  };
  return labels[field] || field;
}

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
      this.sceneEdits = new Map(); // 属性テーブルで直した、まだ保存していないシーン(sceneId→{title, synopsis, minutes, locationId}。minutesは想定再生時間で、正しくない入力はundefined)
    }

    connectedCallback() {
      // 生成AIの処理が下書きを変えたら読み直す(処理の間は編集できないので、未保存の変更は無い)
      this.onJobFinished = async ({ detail }) => {
        if (!detail.changed || detail.job.projectId !== this.projectId || !this.map) return;
        try {
          await this.draft.refresh();
          await this.reloadMap(false, { sceneId: this.selectedSceneId });
        } catch (e) {
          showApiError(e);
        }
      };
      document.addEventListener("ai-job-finished", this.onJobFinished);
      this.innerHTML = `
        <div class="panel-header" id="lm-header"></div>
        <div class="lm-toolbar">
          <input type="file" id="lm_map_file" accept=".kml,.kmz,.gpkg,.xml" hidden>
          <button type="button" class="btn btn-icon" id="lm_import" ${iconOnlyAttrs(
            t("location.toolbar.import")
          )}>${iconSvg("import")}</button>
          <button type="button" class="btn btn-icon" id="lm_table" aria-pressed="false" ${iconOnlyAttrs(
            t("location.toolbar.table")
          )}>${iconSvg("table")}</button>
          <button type="button" class="btn btn-icon" id="lm_fit" ${iconOnlyAttrs(t("location.toolbar.fit"))}>${iconSvg("fit_all")}</button>
          <label class="lm-opacity" ${iconOnlyAttrs(t("location.toolbar.opacity"))}>
            ${iconSvg("map")}
            <input type="range" id="lm_base_opacity" min="0" max="100" step="5">
            <span id="lm_base_opacity_value"></span>
          </label>
        </div>
        <div class="lm-body">
          <aside class="lm-left">
            <div class="lm-mode">
              <select id="lm_mode">
                <option value="location">${escapeHtml(t("location.mode.scenesAndLocations"))}</option>
                <option value="site_flow">${escapeHtml(t("location.siteFlows"))}</option>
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
      document.removeEventListener("ai-job-finished", this.onJobFinished);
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
      UnsavedInput.clear();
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
      return `${t("common.actScene", { act: row.actNumber, scene: row.sceneNumber })}${row.scene.title ? ` ${row.scene.title}` : ""}`;
    }

    // 地図に保存していない変更があれば、先にSaveする。続けてよければtrue
    async saveIfDirty() {
      if (!this.dirty) return true;
      showToast(t("location.saveFirst"), "info");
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
      if (!found) showToast(t("location.savedNotFound"), "error");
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
        showToast(`${plan.message} ${t("location.confirmHint")}`, "ok");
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
          showToast(t("location.actOrLocationMissing"), "error");
          return null;
        }
        const { patch, order } = sceneInsertPatch(act, index, { title, location: { ref: key } });
        const shifted = orderedScenes(act).length - order;
        return {
          acts: [patch],
          message:
            t("location.inserted", { act: sceneActLabel(act), scene: order + 1 }) +
            (shifted > 0 ? t("common.sentenceSeparator") + t("location.shifted", { count: shifted }) : ""),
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
          showToast(t("location.sceneOrLocationMissing"), "error");
          return null;
        }
        return {
          acts: [{ id: row.act.id, scenes: [{ id: row.scene.id, location: { ref: key } }] }],
          message: t("location.assigned", { scene: this.sceneLabel(row), name: item.data.name }),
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
          message: t("location.unassigned", { scene: this.sceneLabel(row) }),
        };
      }, locationId ? { locationId } : { sceneId });
    }

    // シーン(sceneId)を消す(台詞・演出付きの原稿も消える。同じ幕の残りのシーンの番号を詰める)。終わったら、そのシーンの場所を選ぶ
    async deleteScene(sceneId) {
      const row = this.sceneRows.find((r) => r.scene.id === sceneId);
      if (!row) return;
      if (!confirm(t("location.confirmDeleteScene", { scene: this.sceneLabel(row) }))) return;
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const current = this.sceneRows.find((r) => r.scene.id === sceneId);
        if (!current) return null;
        return { acts: [sceneDeletePatch(current.act, sceneId)], message: t("location.sceneDeleted", { scene: this.sceneLabel(current) }) };
      }, row.locationId ? { locationId: row.locationId } : null);
    }

    // シーンを、幕actIdの並びの位置index(そのシーンを除いた並びでの添字)へ動かす(sceneMovePatch)。動かしたシーンを選んだままにする
    async moveScene(sceneId, actId, index) {
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const plan = sceneMovePatch(this.workActs, sceneId, actId, index);
        if (!plan) {
          showToast(t("location.positionUnchanged"), "info");
          return null;
        }
        const target = this.workActs.find((a) => a.id === actId);
        return { acts: plan.acts, message: t("location.moved", { act: sceneActLabel(target), scene: plan.order + 1 }) };
      }, { sceneId });
    }

    // シーン(sceneId)の題・あらすじ・想定再生時間を書き換える(空の欄はその属性を消す)
    async saveSceneText(sceneId, title, synopsis, minutes) {
      if (!(await this.saveIfDirty())) return;
      await this.editScenes(() => {
        const row = this.sceneRows.find((r) => r.scene.id === sceneId);
        if (!row) return null;
        return {
          acts: [{ id: row.act.id, scenes: [{ id: row.scene.id, title, synopsis, expected_minutes: minutes }] }],
          message: t("location.sceneTextSaved", { scene: t("common.actScene", { act: row.actNumber, scene: row.sceneNumber }) }),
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
          showToast(t("location.noUnusedLocations"), "info");
          return null;
        }
        if (!confirm(t("location.confirmMakeScenes", { act: sceneActLabel(act), count: targets.length }))) {
          return null;
        }
        const scenes = orderedScenes(act);
        const start = scenes.length === 0 ? 0 : (scenes[scenes.length - 1].order ?? 0) + 1;
        return {
          acts: [{ id: act.id, scenes: targets.map((l, i) => ({ order: start + i, title: l.name, location: { ref: l.key } })) }],
          message: t("location.scenesMade", { act: sceneActLabel(act), count: targets.length }),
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
        baseLayers[base.label()] = layer;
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
        .layers(
          baseLayers,
          { [t("location.locations")]: this.locationGroup, [t("location.siteFlows")]: this.flowGroup, [t("location.flowArrows")]: this.arrowGroup },
          { collapsed: true }
        )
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
        this.layerControl.addOverlay(group, escapeHtml(t("location.auxiliaryLayer", { name: layer.layer })));
      }
    }

    // 補助情報の面のバルーン: 属性の表と、Locationの属性への対応(プルダウン)と、Convert to Location
    auxiliaryPolygonPopupHtml(layerName, feature) {
      const keys = Object.keys(feature.properties || {});
      const mapping = this.auxiliaryMapping(layerName, keys);
      const rows = LM_CONVERT_FIELDS.map((field) => {
        const label = escapeHtml(locationFieldLabel(field));
        const options = keys
          .map((k) => `<option value="${escapeAttr(k)}" ${mapping[field] === k ? "selected" : ""}>${escapeHtml(k)}</option>`)
          .join("");
        return `<tr><th><label for="lm_conv_${field}">${label}</label></th>
          <td><select id="lm_conv_${field}" data-conv-field="${field}"><option value="">${escapeHtml(t("common.none"))}</option>${options}</select></td></tr>`;
      }).join("");
      return `${this.propertiesHtml(layerName, feature.properties)}
        <div class="lm-popup-convert">
          <div class="lm-popup-subtitle">${escapeHtml(t("location.convert.subtitle"))}</div>
          <table>${rows}</table>
          <button type="button" class="btn btn-primary" data-conv-run>${iconLabel("map", escapeHtml(t("location.convert.button")))}</button>
        </div>`;
    }

    // 層ごとに覚えた対応。まだ選んでいない属性は、同じ名前(大文字・小文字は区別しない)の地物の属性を選んでおく
    auxiliaryMapping(layerName, keys) {
      const saved = this.auxiliaryMappings[layerName] || {};
      const mapping = {};
      for (const field of LM_CONVERT_FIELDS) {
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
      for (const field of LM_CONVERT_FIELDS) {
        const value = mapping[field] ? properties[mapping[field]] : null;
        if (value !== null && value !== undefined && String(value).trim() !== "") data[field] = String(value);
      }
      if (!data.name) data.name = t("location.newLocationName", { number: this.items.filter((i) => i.kind === "location").length + 1 });
      this.map.closePopup();
      const item = this.addItem("location", data, feature.geometry);
      item.shapeChanged = true;
      this.select(item.uid);
      this.markDirty();
      this.refreshArrows();
      this.renderSide();
      showToast(t("location.converted", { name: data.name }), "ok");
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
          item = this.addItem("location", { name: t("location.newLocationName", { number: count }) }, null);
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
        !confirm(t("location.confirmRemoveUsed", { name: item.data.name }))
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
      showToast(t("location.drawShapeHint", { name: item.data.name }), "info");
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
      if (!UnsavedInput.confirmLeave("item")) return; // シーンの詳細の、保存していない入力
      this.selectedUid = uid;
      this.selectedSceneId = null;
      const item = this.items.find((i) => i.uid === uid);
      if (item) this.listMode = item.kind;
      for (const i of this.items) this.applyStyle(i);
      this.renderSide();
    }

    // シーンを選ぶ(右にSceneを出し、地図でその場所を強調して表示する)
    selectScene(sceneId) {
      if (!UnsavedInput.confirmLeave("item")) return;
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
          <span class="panel-header-title">${escapeHtml(t("location.title", { title: this.dramaturgyTitle }))}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft.versionLabel())}${this.hasUnsaved() ? ` · ${escapeHtml(t("location.hasUnsaved"))}` : ""}</span>
            <button type="button" class="btn btn-icon" id="lm_tree"></button>
            <button type="button" class="btn ${this.hasUnsaved() ? "btn-primary" : ""}" id="lm_save" ${this.hasUnsaved() ? "" : "disabled"}>${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="${this.draft.versionButtonClass()}" id="lm_save_version">${iconLabel("version", escapeHtml(t("common.button.saveVersion")))}</button>
          </div>
        </div>
      `;
      // アプリのTreeを出す・隠すボタン(アイコンだけ)。押すたびにアイコンと説明を今の状態に合わせて描き直す
      const treeButton = header.querySelector("#lm_tree");
      const drawTreeButton = () => {
        const hidden = document.body.classList.contains(LM_TREE_HIDDEN);
        treeButton.innerHTML = iconSvg(hidden ? "show" : "hide");
        const hint = hidden ? t("location.showTree") : t("location.hideTree");
        treeButton.title = hint;
        treeButton.setAttribute("aria-label", hint);
      };
      drawTreeButton();
      treeButton.addEventListener("click", () => {
        document.body.classList.toggle(LM_TREE_HIDDEN);
        drawTreeButton();
      });
      header.querySelector("#lm_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveAll())
      );
      header.querySelector("#lm_save_version").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveVersion())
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
      const scenes = this.listPane(box, "lm-pane-top", t("location.sceneOrder"), "scenes");
      if (this.sceneRows.length === 0) scenes.innerHTML = `<div class="panel-master-empty">${escapeHtml(t("location.noScenes"))}</div>`;
      for (const row of this.sceneRows) {
        const item = row.locationId ? this.locationItem(row.locationId) : null;
        let place = t("location.noLocation");
        if (item) place = item.data.name || t("common.noName");
        else if (row.locationId) place = `${(this.locationById.get(row.locationId) || {}).name || "?"} ${t("location.notInWork")}`;
        // 選んだシーンと、選んだ場所を使うシーンの行を強調する
        const selected = row.scene.id === this.selectedSceneId || (!!item && item.uid === this.selectedUid);
        const sceneRow = this.listRow(
          `${t("common.actScene", { act: row.actNumber, scene: row.sceneNumber })}${row.scene.title ? ` ${row.scene.title}` : ""}`,
          place,
          selected,
          () => this.selectScene(row.scene.id),
          row.locationId ? "" : "lm-no-place"
        );
        // あらすじ(Synopsis)がまだ無いシーンは薄いピンクにする(Dramaturgy EditorのScenesタブと同じ。Make Scenesで作った直後のシーン等)
        if (!(row.scene.synopsis || "").trim()) {
          sceneRow.classList.add("item-incomplete");
          sceneRow.title = t("location.noSynopsis");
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
      const list = this.listPane(box, "lm-pane-bottom", t("location.unusedLocations"), "unused");
      const bulk = document.createElement("div");
      if (this.workActs.length) {
        bulk.className = "panel-master-add-row lm-bulk";
        bulk.innerHTML = `
          <select id="lm_bulk_act" title="${escapeAttr(t("location.bulkActTitle"))}">${this.workActs
            .map((a) => `<option value="${escapeAttr(a.id)}">${escapeHtml(sceneActLabel(a))}</option>`)
            .join("")}</select>
          <button type="button" class="btn" id="lm_bulk" ${unused.length ? "" : "disabled"}
            title="${escapeAttr(t("location.makeScenesTitle"))}">${iconLabel("add", escapeHtml(t("location.makeScenes")))}</button>`;
        bulk.querySelector("#lm_bulk").addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("location.adding"), () => this.addAllAsScenes(bulk.querySelector("#lm_bulk_act").value))
        );
      } else {
        bulk.className = "field-hint";
        bulk.textContent = t("location.noActsBulk");
      }
      list.before(bulk);
      if (unused.length === 0) list.innerHTML = `<div class="panel-master-empty">${escapeHtml(t("location.allLocationsUsed"))}</div>`;
      for (const item of unused) {
        const sub = !item.layer ? t("location.noShapeLong") : item.data.id ? "" : t("location.newLocationHint");
        list.appendChild(
          this.listRow(item.data.name || t("common.noName"), sub, item.uid === this.selectedUid, () => {
            this.select(item.uid);
            this.focus(item);
          })
        );
      }
    }

    renderFlowList(box) {
      const list = this.listPane(box, "lm-pane-fill", t("location.siteFlows"), "flows");
      const names = new Map(this.items.filter((i) => i.kind === "location").map((i) => [i.data.id, i.data.name]));
      const flows = this.items.filter((i) => i.kind === "site_flow");
      if (flows.length === 0) list.innerHTML = `<div class="panel-master-empty">${escapeHtml(t("location.noSiteFlows"))}</div>`;
      for (const item of flows) {
        const sub =
          item.shapeChanged || !item.data.origin_id
            ? t("location.endsOnSave")
            : `${names.get(item.data.origin_id) || "?"} → ${names.get(item.data.destination_id) || "?"}`;
        list.appendChild(
          this.listRow(item.data.name || t("common.noName"), sub, item.uid === this.selectedUid, () => {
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
            <p>${escapeHtml(t("location.help.draw"))}</p>
            <p>${escapeHtml(t("location.help.edit"))}</p>
            <p>${escapeHtml(t("location.help.save"))}</p>
            <p>${escapeHtml(t("location.help.unused"))}</p>
          </div>`;
        return;
      }
      const value = (key) => escapeAttr(item.data[key] || "");
      if (item.kind === "location") {
        detail.innerHTML = `
          <div class="panel-section-title">${escapeHtml(t("location.location"))}</div>
          <div class="panel-form">
            ${item.data.id ? `<div class="panel-readonly-id">ID: ${escapeHtml(item.data.id)}</div>` : `<div class="field-hint">${escapeHtml(t("location.newLocationHint"))}</div>`}
            <div class="field"><label for="lm_name">${escapeHtml(t("location.field.name"))}</label><input type="text" id="lm_name" data-key="name" value="${value("name")}"></div>
            <div class="field"><label for="lm_address">${escapeHtml(t("location.field.address"))}</label><input type="text" id="lm_address" data-key="address" value="${value("address")}"></div>
            <div class="field"><label for="lm_instruction">${escapeHtml(t("location.field.instruction"))}</label><textarea id="lm_instruction" class="prose" data-key="instruction">${escapeHtml(item.data.instruction || "")}</textarea><div class="field-hint">${escapeHtml(t("location.field.instructionHint"))}</div></div>
            <div class="field"><label for="lm_description">${escapeHtml(t("location.field.description"))}</label><textarea id="lm_description" class="prose" data-key="description">${escapeHtml(item.data.description || "")}</textarea><div class="field-hint">${escapeHtml(t("location.field.descriptionHint"))}</div></div>
            <div class="field-hint">${escapeHtml(t("location.sharedHint"))}</div>
            <div class="panel-actions">
              ${item.layer ? `<button type="button" class="btn" id="lm_remove">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>` : `<button type="button" class="btn btn-primary" id="lm_draw_shape">${iconLabel("edit_pen", escapeHtml(t("location.drawShape")))}</button>`}
            </div>
          </div>
          ${this.sceneSectionHtml(item)}`;
      } else {
        const names = new Map(this.items.filter((i) => i.kind === "location").map((i) => [i.data.id, i.data.name]));
        const ends =
          item.shapeChanged || !item.data.origin_id
            ? t("location.flowEndsOnSave")
            : `${names.get(item.data.origin_id) || "?"} → ${names.get(item.data.destination_id) || "?"}`;
        detail.innerHTML = `
          <div class="panel-section-title">${escapeHtml(t("location.siteFlow"))}</div>
          <div class="panel-form">
            ${item.data.id ? `<div class="panel-readonly-id">ID: ${escapeHtml(item.data.id)}</div>` : `<div class="field-hint">${escapeHtml(t("location.newFlowHint"))}</div>`}
            <div class="field"><label>${escapeHtml(t("location.originDestination"))}</label><div>${escapeHtml(ends)}</div></div>
            <div class="field"><label for="lm_name">${escapeHtml(t("location.field.name"))}</label><input type="text" id="lm_name" data-key="name" value="${value("name")}"></div>
            <div class="field">
              <label for="lm_direction">${escapeHtml(t("location.flow"))}</label>
              <select id="lm_direction" data-key="direction">${siteFlowDirections().map(
                ([v, label]) => `<option value="${v}" ${(item.data.direction || "") === v ? "selected" : ""}>${escapeHtml(label)}</option>`
              ).join("")}</select>
              <div class="field-hint">${escapeHtml(t("location.flowHint"))}</div>
            </div>
            <div class="panel-actions"><button type="button" class="btn" id="lm_remove">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button></div>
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
              <button type="button" class="btn" data-open-scene="${escapeAttr(row.scene.id)}">${iconLabel("edit", escapeHtml(t("location.editScene")))}</button>
              <button type="button" class="btn" data-unassign="${escapeAttr(row.scene.id)}">${iconLabel("link_off", escapeHtml(t("location.unassign")))}</button>
            </span>
          </div>`
            )
            .join("")
        : `<div class="field-hint">${escapeHtml(t("location.noScenesForLocation"))}</div>`;
      const add = this.workActs.length
        ? `
          <div class="field lm-add-mode">
            <label><input type="radio" name="lm_add_mode" value="insert" checked> ${escapeHtml(t("location.insertAsNew"))}</label>
            <label><input type="radio" name="lm_add_mode" value="assign" ${empty.length ? "" : "disabled"}> ${escapeHtml(t("location.assignToEmpty"))}${
              empty.length ? "" : ` ${escapeHtml(t("location.noEmptyScenes"))}`
            }</label>
          </div>
          <div id="lm_add_insert">
            <div class="field"><label for="lm_ins_act">${escapeHtml(t("scene.act"))}</label><select id="lm_ins_act"></select></div>
            <div class="field"><label for="lm_ins_position">${escapeHtml(t("scene.position"))}</label><select id="lm_ins_position"></select>
              <div class="field-hint">${escapeHtml(t("scene.insertHint"))}</div></div>
            <div class="field"><label for="lm_ins_title">${escapeHtml(t("common.field.title"))}</label><input type="text" id="lm_ins_title" value="${escapeAttr(item.data.name || "")}"></div>
            <div class="panel-actions"><button type="button" class="btn btn-primary" id="lm_insert">${iconLabel("add", escapeHtml(t("scene.insertScene")))}</button></div>
          </div>
          <div id="lm_add_assign" hidden>
            <div class="field"><label for="lm_assign_scene">${escapeHtml(t("aiBuild.scene"))}</label><select id="lm_assign_scene">${empty
              .map((r) => `<option value="${escapeAttr(r.scene.id)}">${escapeHtml(this.sceneLabel(r))}</option>`)
              .join("")}</select></div>
            <div class="panel-actions"><button type="button" class="btn btn-primary" id="lm_assign">${iconLabel("link_on", escapeHtml(t("location.assign")))}</button></div>
          </div>`
        : `<div class="field-hint">${escapeHtml(t("location.noActs"))}</div>`;
      // シーンで使っている場所には、シーンへの追加(Add to Scene)を出さない。場所を見ながら作業しているときに、
      // 同じ場所でシーンを二重に作る誤操作を防ぐため(2026-12-11ユーザー決定)
      return `
        <div class="panel-section-title">${escapeHtml(t("location.scenes"))}</div>
        <div class="panel-form">${useRows}</div>
        ${uses.length ? "" : `<div class="panel-section-title">${escapeHtml(t("location.addToScene"))}</div>
        <div class="panel-form">${add}</div>`}`;
    }

    wireSceneSection(detail, item) {
      detail.querySelectorAll("[data-open-scene]").forEach((btn) =>
        btn.addEventListener("click", () => this.selectScene(btn.dataset.openScene))
      );
      detail.querySelectorAll("[data-unassign]").forEach((btn) =>
        btn.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("location.removing"), () => this.unassignScene(btn.dataset.unassign, item.data.id))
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
        this.withButtonBusy(ev.currentTarget, t("location.inserting"), () => {
          const { act: target, index: at } = position();
          const title = detail.querySelector("#lm_ins_title").value.trim() || null;
          return this.insertSceneFor(item, target.id, at, title);
        })
      );
      const assign = detail.querySelector("#lm_assign");
      if (assign) {
        assign.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("location.assigning"), () =>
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
        items.map((i) => `<option value="${i.uid}">${escapeHtml(i.data.name || t("common.noName"))}</option>`).join("");
      let current;
      if (placeItem) {
        current = `<div class="lm-scene-place"><b>${escapeHtml(placeItem.data.name || t("common.noName"))}</b>
          <button type="button" class="btn" id="lm_scene_open_location">${iconLabel("map", escapeHtml(t("location.editLocation")))}</button></div>`;
      } else if (row.locationId) {
        current = `<div class="field-hint">${escapeHtml(t("location.sceneLocationNotInWork", { name: (this.locationById.get(row.locationId) || {}).name || "?" }))}</div>`;
      } else {
        current = `<div class="field-hint">${escapeHtml(t("location.sceneHasNoLocation"))}</div>`;
      }
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(t("aiBuild.scene"))}</div>
        <div class="panel-form">
          <div class="panel-readonly-id">${t("common.actScene", { act: row.actNumber, scene: row.sceneNumber })}</div>
          <div class="field"><label for="lm_scene_title">${escapeHtml(t("common.field.title"))}</label><input type="text" id="lm_scene_title" value="${escapeAttr(row.scene.title || "")}"></div>
          <div class="field">
            <label for="lm_scene_synopsis">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="lm_scene_synopsis" class="prose">${escapeHtml(row.scene.synopsis || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("location.sceneSynopsisHint"))}</div>
          </div>
          ${SceneDuration.fieldHtml("lm_scene_duration", row.scene.expected_minutes)}
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="lm_scene_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn btn-danger" id="lm_scene_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>
          </div>
        </div>
        ${sceneOrderSectionHtml("lm")}
        <div class="panel-section-title">${escapeHtml(t("location.location"))}</div>
        <div class="panel-form">
          ${current}
          ${
            locations.length
              ? `<div class="field">
                  <label for="lm_scene_location">${escapeHtml(row.locationId ? t("location.changeLocation") : t("location.assignLocation"))}</label>
                  <select id="lm_scene_location">
                    ${free.length ? `<optgroup label="${escapeAttr(t("location.unusedLocations"))}">${options(free)}</optgroup>` : ""}
                    ${used.length ? `<optgroup label="${escapeAttr(t("location.usedLocations"))}">${options(used)}</optgroup>` : ""}
                  </select>
                </div>`
              : `<div class="field-hint">${escapeHtml(placeItem ? t("location.noOtherLocations") : t("location.noLocationsInWork"))}</div>`
          }
          <div class="panel-actions">
            ${locations.length ? `<button type="button" class="btn btn-primary" id="lm_scene_assign">${iconLabel("link_on", escapeHtml(row.locationId ? t("location.change") : t("location.assign")))}</button>` : ""}
            ${row.locationId ? `<button type="button" class="btn" id="lm_scene_unassign">${iconLabel("link_off", escapeHtml(t("location.unassign")))}</button>` : ""}
          </div>
        </div>`;
      SceneDuration.wire(detail);
      detail.querySelector("#lm_scene_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => {
          const value = (id) => detail.querySelector(`#${id}`).value.trim() || null; // nullはその属性を消す
          const minutes = SceneDuration.read(detail, "lm_scene_duration");
          if (minutes === undefined) return null;
          return this.saveSceneText(row.scene.id, value("lm_scene_title"), value("lm_scene_synopsis"), minutes);
        })
      );
      wireSceneOrderSection(detail, "lm", this.workActs, row.act, row.scene, (actId, index) => this.moveScene(row.scene.id, actId, index));
      detail.querySelector("#lm_scene_delete").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("location.deleting"), () => this.deleteScene(row.scene.id))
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
          this.withButtonBusy(ev.currentTarget, t("location.assigning"), () => {
            const uid = Number(detail.querySelector("#lm_scene_location").value);
            const item = this.items.find((i) => i.uid === uid);
            return item ? this.assignScene(item, row.scene.id, { sceneId: row.scene.id }) : null;
          })
        );
      }
      const unassign = detail.querySelector("#lm_scene_unassign");
      if (unassign) {
        unassign.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("location.removing"), () => this.unassignScene(row.scene.id, null))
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
      if (this.hasUnsaved() && !confirm(t("location.confirmImportDiscard"))) return;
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
    // 地図・属性テーブルの未保存の変更は、パネルを離れると消える(パネルの中の切り替えでは残る)
    losesInput(how) {
      return how === "leave" && this.hasUnsaved();
    }

    hasUnsaved() {
      return this.dirty || this.sceneEdits.size > 0;
    }

    // ヘッダーのSave: 地図(場所・移動)と、属性テーブルで直したシーンを、まとめて下書きに入れる。成功すればtrue
    async saveAll() {
      if (this.dirty && !(await this.saveMap())) return false;
      if (!this.sceneEdits.size) return true;
      if ([...this.sceneEdits.values()].some((edit) => edit.minutes === undefined)) {
        showToast(t("sceneDuration.invalid", { max: SCENE_MAX_MINUTES }), "error");
        return false;
      }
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
            expected_minutes: edit.minutes,
            location: key ? { ref: key } : null,
          });
        }
        if (acts.size) await this.draft.edit({ dramaturgies: [{ id: this.dramaturgyId, acts: [...acts.values()] }] });
        const count = this.sceneEdits.size - missing;
        this.sceneEdits.clear();
        await this.reloadMap(false);
        showToast(t("location.scenesSaved", { count }), "ok");
        if (missing) showToast(t("location.scenesMissing", { count: missing }), "warn");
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
        if (!confirm(t("location.confirmSaveTable"))) return;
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
        ["scene", t("location.scenes")],
        ["site_flow", t("location.siteFlows")],
        ["location", t("location.locations")],
      ];
      tabs.innerHTML = kinds
        .map(([key, label]) => `<button type="button" class="panel-tab${this.tableKind === key ? " active" : ""}" data-table-kind="${key}">${escapeHtml(label)}</button>`)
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
        // 描き直すと正しくない入力は欄に残らないので、保存済みの値に戻す
        if (edit && edit.minutes === undefined) edit.minutes = row.scene.expected_minutes ?? null;
        const minutes = edit ? edit.minutes : row.scene.expected_minutes;
        const locationId = edit ? edit.locationId : row.locationId;
        const options = [`<option value="">${escapeHtml(t("common.none"))}</option>`]
          .concat(
            locations.map(
              (i) => `<option value="${escapeAttr(i.data.id)}" ${i.data.id === locationId ? "selected" : ""}>${escapeHtml(i.data.name || "")}</option>`
            )
          )
          .concat(
            locationId && !names.has(locationId)
              ? [`<option value="${escapeAttr(locationId)}" selected>${escapeHtml((this.locationById.get(locationId) || {}).name || locationId)} ${escapeHtml(t("location.notUsedInWork"))}</option>`]
              : []
          )
          .join("");
        return `<tr data-scene="${escapeAttr(row.scene.id)}"${edit ? ` class="attr-row-edited"` : ""}>
          <td class="attr-readonly">${t("common.actScene", { act: row.actNumber, scene: row.sceneNumber })}</td>
          ${this.attrTextCell("title", title)}
          ${this.attrTextCell("synopsis", synopsis)}
          <td><input type="number" data-attr="minutes" min="0" max="${SCENE_MAX_MINUTES}" step="any" value="${escapeAttr(String(minutes ?? ""))}"
            aria-label="${escapeAttr(t("sceneDuration.label"))}" title="${escapeAttr(t("sceneDuration.defaultHint", { count: SCENE_DEFAULT_CHARS }))}"></td>
          <td><select data-attr="location">${options}</select></td>
        </tr>`;
      });
      wrap.innerHTML =
        this.attrTableHtml(
          [[t("aiBuild.scene"), "9em"], [t("common.field.title"), "20%"], [t("common.field.synopsis"), "auto"], [`${t("sceneDuration.label")} (${t("sceneDuration.unit")})`, "9em"], [t("location.location"), "16em"]],
          rows,
          t("reconcile.noScenes")
        ) + `<p class="field-hint">${escapeHtml(t("location.tableHint"))}</p>`;
      wrap.querySelectorAll("tr[data-scene]").forEach((tr) => {
        const sceneId = tr.dataset.scene;
        const read = () => {
          this.sceneEdits.set(sceneId, {
            title: tr.querySelector('[data-attr="title"]').value,
            synopsis: tr.querySelector('[data-attr="synopsis"]').value,
            minutes: SceneDuration.parse(tr.querySelector('[data-attr="minutes"]')),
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
              ? `(${t("location.flowEndsOnSave")})`
              : `${names.get(item.data.origin_id) || "?"} → ${names.get(item.data.destination_id) || "?"}`;
          const options = siteFlowDirections().map(
            ([v, label]) => `<option value="${v}" ${(item.data.direction || "") === v ? "selected" : ""}>${escapeHtml(label)}</option>`
          ).join("");
          return `<tr data-uid="${item.uid}"${item.attrEdited ? ` class="attr-row-edited"` : ""}>
            ${this.attrTextCell("name", item.data.name)}
            <td class="attr-readonly">${escapeHtml(ends)}</td>
            <td><select data-attr="direction">${options}</select></td>
          </tr>`;
        });
      wrap.innerHTML = this.attrTableHtml(
        [[t("location.field.name"), "30%"], [t("location.originDestination"), "auto"], [t("location.flow"), "16em"]],
        rows,
        t("location.noFlows")
      );
      this.wireItemTable(wrap);
    }

    renderLocationTable(wrap) {
      const rows = this.items
        .filter((i) => i.kind === "location")
        .map((item) => {
          const scenes = this.scenesOf(item.data.id).map((r) => t("common.actScene", { act: r.actNumber, scene: r.sceneNumber }));
          const note = !item.data.id ? t("location.unsaved") : scenes.length ? scenes.join(t("common.listSeparator")) : t("location.noScenes");
          return `<tr data-uid="${item.uid}"${item.attrEdited ? ` class="attr-row-edited"` : ""}>
            ${this.attrTextCell("name", item.data.name)}
            ${this.attrTextCell("address", item.data.address)}
            ${this.attrTextCell("instruction", item.data.instruction)}
            ${this.attrTextCell("description", item.data.description)}
            <td class="attr-readonly">${escapeHtml(note)}${item.layer ? "" : `<div class="field-hint">${escapeHtml(t("location.noShape"))}</div>`}</td>
          </tr>`;
        });
      wrap.innerHTML = this.attrTableHtml(
        [
          [t("location.field.name"), "14%"],
          [t("location.field.address"), "14%"],
          [t("location.field.instruction"), "auto"],
          [t("location.field.description"), "auto"],
          [t("location.scenes"), "10em"],
        ],
        rows,
        t("location.noLocations")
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
        showToast(t("location.unnamed"), "error");
        return false;
      }
      // 形の無い場所・移動は地図の保存の対象にならない(サーバーは作品の参照をそのまま残す)ので、直した属性は部分の直接編集で入れる
      const shapeless = this.items.filter((i) => !i.layer && i.attrEdited && i.data.id);
      const unnamedShapeless = shapeless.find((i) => i.kind === "location" && !(i.data.name || "").trim());
      if (unnamedShapeless) {
        showToast(t("location.unnamed"), "error");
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
          t("location.mapSaved", {
            locationsCreated: result.locations_created,
            locationsUpdated: result.locations_updated,
            flowsCreated: result.site_flows_created,
            flowsUpdated: result.site_flows_updated,
          }),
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
          showToast(t("draft.nothingToConfirm", { version: this.draft.versionLabel() }), "info");
          return;
        }
        showToast(t("draft.confirmed", { version }), "ok");
        this.dispatchEvent(new CustomEvent("location-map-saved", { bubbles: true }));
        await this.reloadMap(false);
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
