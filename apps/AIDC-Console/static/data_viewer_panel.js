"use strict";
/*
 * <data-viewer-panel> — Tree上のDatasetノードをクリックした際にmain-areaへ
 * mountする読み取り専用のビューア。他のパネルと同じ
 * 規約(light DOM、apiFetch/showApiError/escapeHtml/csvToRowsをグローバル
 * 利用)。形式ごとに、合った見せ方をする(DATA_VIEWERSの対応表。形式を足すときはここに1行足す):
 * - PDF: ブラウザのPDF表示
 * - Word(DOCX): 体裁・画像・表をそのまま(docx-preview)
 * - Excel(XLSX): シートのタブと表(SheetJS。日付・数値はセルの書式のとおり)。CSV: 表
 * - Markdown: 整形した文(marked)。HTML: ページの表示。JSON: 字下げした文。テキスト・XML: 文のまま
 * - GeoPackage: 地図(Leaflet。背景地図はLocation Editorと同じ)と、層ごとの属性の表
 * 取り込んだファイルは信用しない: DOCX・Markdown・HTMLは、スクリプトも外部の読み込みも止めた枠(showInFrame)の中に出す。
 * 表示できない形式・表示に失敗したファイルは、ダウンロードして開いてもらう。
 */

// 画面に出す表の大きさの上限(大きな表で画面が止まらないように)
const DV_MAX_ROWS = 5000;
const DV_MAX_COLUMNS = 200;

// 形式→表示するメソッドの名前
const DATA_VIEWERS = {
  pdf: "showPdf",
  docx: "showDocx",
  xlsx: "showXlsx",
  csv: "showCsv",
  txt: "showText",
  xml: "showText",
  json: "showJson",
  md: "showMarkdown",
  html: "showHtml",
  gpkg: "showGeoPackage",
};

const DV_MARKDOWN_STYLE = `
  body { font: 15px/1.75 sans-serif; color: #1a1a1a; max-width: 860px; margin: 0 auto; padding: 20px; overflow-wrap: anywhere; }
  h1, h2 { border-bottom: 1px solid #c9c9c9; padding-bottom: 4px; }
  h1, h2, h3, h4 { line-height: 1.35; margin: 1.4em 0 0.6em; }
  table { border-collapse: collapse; } th, td { border: 1px solid #c9c9c9; padding: 4px 10px; } th { background: #eee; }
  pre, code { background: #f2f2f2; border-radius: 4px; } code { padding: 1px 4px; } pre { padding: 10px; overflow-x: auto; } pre code { padding: 0; }
  blockquote { margin-left: 0; padding-left: 14px; border-left: 4px solid #c9c9c9; color: #6b6b6b; }
  img { max-width: 100%; }`;

// JSONの文を字下げする。数値の桁・キーの並びを変えないように、値には直さず、区切りの所だけ改行を入れる
function dvIndentJson(text) {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g) || [];
  const parts = [];
  let depth = 0;
  const newLine = () => `\n${"  ".repeat(depth)}`;
  tokens.forEach((token, i) => {
    if (token === "{" || token === "[") {
      depth += 1;
      parts.push(token);
      if (!["}", "]"].includes(tokens[i + 1])) parts.push(newLine());
    } else if (token === "}" || token === "]") {
      depth = Math.max(0, depth - 1);
      if (!["{", "["].includes(tokens[i - 1])) parts.push(newLine());
      parts.push(token);
    } else if (token === ",") parts.push(token, newLine());
    else if (token === ":") parts.push(": ");
    else parts.push(token);
  });
  return parts.join("");
}

// 枠の中のリンク: Webのページは新しいタブで開き、文書の中(#)はそのまま、それ以外(ファイル・スクリプト等)は開けなくする
function dvPrepareLinks(root) {
  for (const link of root.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href").trim();
    if (href.startsWith("#")) continue;
    if (/^(https?|mailto):/i.test(href)) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else link.removeAttribute("href");
  }
}

customElements.define(
  "data-viewer-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.fileId = null;
      this.filename = null;
      this.fileFormat = null; // datasetFileFormatの値
      this.map = null; // GeoPackageの地図(Leaflet)
      this.resizeObserver = null;
      this.runs = 0; // 読み込みの番号(読み込みの間に別のファイルを開いたら、前の結果を捨てる)
    }

    connectedCallback() {
      this.innerHTML = `
        <div class="panel-header" id="dv-header">${escapeHtml(t("dataViewer.title"))}</div>
        <div class="panel-body" id="dv-body"></div>
      `;
    }

    disconnectedCallback() {
      this.runs += 1;
      this.removeMap();
    }

    removeMap() {
      if (this.resizeObserver) this.resizeObserver.disconnect();
      if (this.map) this.map.remove();
      this.resizeObserver = null;
      this.map = null;
    }

    async run(projectId, fileId, filename, fileFormat) {
      const run = ++this.runs;
      this.removeMap();
      this.projectId = projectId;
      this.fileId = fileId;
      this.filename = filename;
      // 呼び出し側が形式を知らない場合は拡張子から決める(サーバーのcore.project.dataset.file_formatと同じ規則)
      this.fileFormat = fileFormat || datasetFileFormat(filename);
      this.querySelector("#dv-header").textContent = filename
        ? t("dataViewer.titleWithFile", { file: filename })
        : t("dataViewer.title");
      const body = this.querySelector("#dv-body");
      const viewer = DATA_VIEWERS[this.fileFormat];
      if (!viewer) {
        this.showMessage(body, t("dataViewer.cannotShow", { format: this.fileFormat.toUpperCase() }));
        return;
      }
      body.innerHTML = `<p class="placeholder">${escapeHtml(t("common.loading"))}</p>`;
      try {
        // 読み込みと描画を分け、読み込みの間に閉じた・別のファイルを開いたときは描かない
        const draw = await this[viewer]();
        if (run !== this.runs) return;
        body.innerHTML = this.downloadHtml();
        draw(body);
      } catch (e) {
        if (run !== this.runs) return;
        this.removeMap();
        if (e instanceof ApiError) {
          this.showMessage(body, t("dataViewer.loadFailed"));
          showApiError(e);
        } else {
          console.error(e);
          this.showMessage(body, t("dataViewer.renderFailed", { error: e.message || String(e) }));
        }
      }
    }

    // ---------------------------------------------------------------- 共通の部品

    datasetPath() {
      return `/projects/${this.projectId}/datasets/${encodeURIComponent(this.fileId)}`;
    }

    fileUrl() {
      return `${state.serverBaseUrl.replace(/\/$/, "")}${this.datasetPath()}/file`;
    }

    // ファイルそのものの中身(ArrayBuffer)
    async fetchFile() {
      let res;
      try {
        res = await fetch(this.fileUrl());
      } catch (e) {
        throw new ApiError(0, t("api.cannotConnect", { error: e.message }));
      }
      if (!res.ok) throw new ApiError(res.status, res.statusText);
      return res.arrayBuffer();
    }

    downloadHtml() {
      return `<div class="panel-actions"><a class="btn" href="${escapeAttr(this.fileUrl())}" download="${escapeAttr(this.filename)}">${escapeHtml(t("common.button.download"))}</a></div>`;
    }

    showMessage(body, message) {
      body.innerHTML = `<p class="placeholder">${escapeHtml(message)}</p>${this.downloadHtml()}`;
    }

    addHint(body, message) {
      body.insertAdjacentHTML("beforeend", `<p class="field-hint">${escapeHtml(message)}</p>`);
    }

    // 取り込んだ文書を、sandboxでスクリプト・フォーム等を、CSPで外部の読み込みを止めた枠の中に出す。
    // linksなら、リンク(dvPrepareLinksを通したもの)を新しいタブで開けるようにする。baseは、文書の中のリンク(#)で枠がこの画面の
    // URLへ移らないようにするため
    showInFrame(body, html, { links = false } = {}) {
      const frame = document.createElement("iframe");
      frame.className = "pdf-viewer";
      frame.title = this.filename;
      frame.setAttribute("sandbox", links ? "allow-popups allow-popups-to-escape-sandbox" : "");
      // langは、漢字・句読点の字形を画面の言語に合わせるため
      frame.srcdoc = `<!DOCTYPE html><html lang="${escapeAttr(I18N.language)}"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:"><base href="about:srcdoc">${html}`;
      body.appendChild(frame);
    }

    // 表(rowsはセルの文字列の配列の配列)。mergesは結合したセル({s: {r, c}, e: {r, c}}。rowsの添字)、
    // rowNumbersなら行の番号を付ける
    tableHtml(columns, rows, { merges = [], rowNumbers = false } = {}) {
      const spans = new Map();
      const covered = new Set();
      for (const { s, e } of merges) {
        const lastRow = Math.min(e.r, rows.length - 1);
        const lastColumn = Math.min(e.c, columns.length - 1);
        if (s.r > lastRow || s.c > lastColumn) continue;
        spans.set(`${s.r},${s.c}`, ` rowspan="${lastRow - s.r + 1}" colspan="${lastColumn - s.c + 1}"`);
        for (let r = s.r; r <= lastRow; r++) {
          for (let c = s.c; c <= lastColumn; c++) if (r !== s.r || c !== s.c) covered.add(`${r},${c}`);
        }
      }
      const head = `<tr>${rowNumbers ? "<th></th>" : ""}${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>`;
      const lines = rows.map((row, r) => {
        const cells = columns.map((_, c) =>
          covered.has(`${r},${c}`) ? "" : `<td${spans.get(`${r},${c}`) || ""}>${escapeHtml(row[c] ?? "")}</td>`
        );
        return `<tr>${rowNumbers ? `<th class="dv-row-number">${r + 1}</th>` : ""}${cells.join("")}</tr>`;
      });
      return `<div class="data-table-wrap data-table-wrap--fill"><table class="data-table dv-table">${head}${lines.join("")}</table></div>`;
    }

    // ---------------------------------------------------------------- 形式ごとの表示(読み込んで、描く関数を返す)

    async showPdf() {
      return (body) => {
        body.innerHTML = `<iframe class="pdf-viewer" src="${escapeAttr(this.fileUrl())}" title="${escapeAttr(this.filename)}"></iframe>`;
      };
    }

    async showDocx() {
      const data = await this.fetchFile();
      const root = document.createElement("div"); // 画面には付けず、できたHTMLだけを枠に入れる
      await docx.renderAsync(data, root, root, { useBase64URL: true, renderAltChunks: false });
      dvPrepareLinks(root);
      return (body) => this.showInFrame(body, `<style>body { margin: 0; }</style>${root.innerHTML}`, { links: true });
    }

    async showXlsx() {
      const data = await this.fetchFile();
      const book = XLSX.read(data, { type: "array", sheetRows: DV_MAX_ROWS, dateNF: "yyyy/mm/dd" });
      return (body) => {
        const tabs = document.createElement("div");
        tabs.className = "panel-tabs dv-sheet-tabs";
        const view = document.createElement("div");
        view.className = "panel-fill-section";
        const select = (name) => {
          for (const tab of tabs.children) tab.classList.toggle("active", tab.textContent === name);
          this.renderSheet(view, book.Sheets[name]);
        };
        for (const name of book.SheetNames) {
          const tab = document.createElement("button");
          tab.type = "button";
          tab.className = "panel-tab";
          tab.textContent = name;
          tab.addEventListener("click", () => select(name));
          tabs.appendChild(tab);
        }
        body.append(tabs, view);
        select(book.SheetNames[0]);
      };
    }

    renderSheet(view, sheet) {
      view.innerHTML = "";
      if (!sheet || !sheet["!ref"]) {
        view.innerHTML = `<p class="placeholder">${escapeHtml(t("dataViewer.empty"))}</p>`;
        return;
      }
      const end = XLSX.utils.decode_range(sheet["!ref"]).e;
      const full = XLSX.utils.decode_range(sheet["!fullref"] || sheet["!ref"]).e;
      const range = { s: { r: 0, c: 0 }, e: { r: end.r, c: Math.min(end.c, DV_MAX_COLUMNS - 1) } };
      const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "", blankrows: true, range });
      const columns = Array.from({ length: range.e.c + 1 }, (_, c) => XLSX.utils.encode_col(c));
      if (full.r > end.r || full.c > range.e.c) {
        this.addHint(view, t("dataViewer.tableTruncated", { rows: DV_MAX_ROWS, columns: DV_MAX_COLUMNS }));
      }
      view.insertAdjacentHTML("beforeend", this.tableHtml(columns, rows, { merges: sheet["!merges"], rowNumbers: true }));
    }

    async showCsv() {
      const content = await apiFetch(this.datasetPath());
      const [columns, ...rows] = csvToRows(content.csv || "");
      return (body) => {
        if (!columns) {
          body.insertAdjacentHTML("beforeend", `<p class="placeholder">${escapeHtml(t("dataViewer.empty"))}</p>`);
          return;
        }
        const size = t("dataViewer.tableSize", { rows: rows.length, columns: columns.length });
        body.insertAdjacentHTML("beforeend", `<div class="panel-section-title">${escapeHtml(size)}</div>`);
        if (rows.length > DV_MAX_ROWS || columns.length > DV_MAX_COLUMNS) {
          this.addHint(body, t("dataViewer.tableTruncated", { rows: DV_MAX_ROWS, columns: DV_MAX_COLUMNS }));
        }
        body.insertAdjacentHTML("beforeend", this.tableHtml(columns.slice(0, DV_MAX_COLUMNS), rows.slice(0, DV_MAX_ROWS)));
      };
    }

    // 文字のファイルを読み、途中で切れていれば知らせてから、draw(body, 文)で描く
    async textViewer(draw) {
      const content = await apiFetch(this.datasetPath());
      return (body) => {
        if (content.truncated) this.addHint(body, t("dataViewer.truncated"));
        draw(body, content.text || "");
      };
    }

    addText(body, text) {
      const pre = document.createElement("pre");
      pre.className = "text-viewer";
      pre.textContent = text;
      body.appendChild(pre);
    }

    showText() {
      return this.textViewer((body, text) => this.addText(body, text));
    }

    showJson() {
      return this.textViewer((body, text) => this.addText(body, dvIndentJson(text)));
    }

    showHtml() {
      return this.textViewer((body, text) => this.showInFrame(body, text));
    }

    showMarkdown() {
      return this.textViewer((body, text) => {
        // DOMParserの文書の中では、スクリプトも画像の読み込みも動かない
        const page = new DOMParser().parseFromString(marked.parse(text), "text/html");
        for (const element of page.querySelectorAll("meta, base, link, script, style, iframe, object, embed")) element.remove();
        dvPrepareLinks(page);
        this.showInFrame(body, `<style>${DV_MARKDOWN_STYLE}</style>${page.body.innerHTML}`, { links: true });
      });
    }

    // ---------------------------------------------------------------- GeoPackage

    async showGeoPackage() {
      const { layers } = await apiFetch(`${this.datasetPath()}/map`);
      return (body) => {
        if (!layers.length) {
          body.insertAdjacentHTML("beforeend", `<p class="placeholder">${escapeHtml(t("dataViewer.empty"))}</p>`);
          return;
        }
        body.insertAdjacentHTML(
          "beforeend",
          `<div class="dv-map"></div>
           <div class="dv-geo-table"><div class="panel-tabs dv-sheet-tabs"></div><div class="panel-fill-section"></div></div>`
        );
        this.renderMap(body, layers);
      };
    }

    renderMap(body, layers) {
      const container = body.querySelector(".dv-map");
      const tabs = body.querySelector(".dv-geo-table .panel-tabs");
      const view = body.querySelector(".dv-geo-table .panel-fill-section");
      const map = (this.map = L.map(container, { ...MAP_INITIAL_VIEW }));
      const baseLayers = {};
      for (const base of MAP_BASE_LAYERS) {
        baseLayers[base.label()] = L.tileLayer(base.url, { maxZoom: 20, attribution: base.attribution, ...base.options });
      }
      Object.values(baseLayers)[0].addTo(map);
      const control = L.control.layers(baseLayers).addTo(map);

      let activeLayer = -1;
      let selected = null; // 選んでいる地物の形
      const shapes = layers.map(() => new Map()); // 層ごとの、地物の番号→地図の形
      const normal = MAP_STYLES.auxiliary;
      const { color, weight } = MAP_STYLES.locationSelected;

      const showTable = (index) => {
        if (index === activeLayer) return;
        activeLayer = index;
        [...tabs.children].forEach((tab, i) => tab.classList.toggle("active", i === index));
        view.innerHTML = this.featureTableHtml(layers[index]);
        view.querySelectorAll("tr[data-feature]").forEach((row) =>
          row.addEventListener("click", () => select(index, Number(row.dataset.feature), true))
        );
      };
      // 地物を選ぶ(地図の形と表の行を強調する)。moveなら地図をその形へ動かし、そうでなければ表をその行へ動かす
      const select = (index, feature, move) => {
        showTable(index);
        if (selected) selected.setStyle({ color: normal.color, weight: normal.weight, fillColor: normal.fillColor });
        selected = shapes[index].get(feature) || null;
        if (selected) {
          selected.setStyle({ color, weight, fillColor: color });
          selected.bringToFront();
          if (move) {
            if (!map.hasLayer(selected)) groups[index].addTo(map);
            map.fitBounds(selected.getBounds ? selected.getBounds() : L.latLngBounds([selected.getLatLng()]), { maxZoom: 17, padding: [30, 30] });
          }
        }
        for (const row of view.querySelectorAll("tr[data-feature]")) {
          const current = Number(row.dataset.feature) === feature;
          row.classList.toggle("selected", current);
          if (current && !move) row.scrollIntoView({ block: "nearest" });
        }
      };

      const groups = layers.map((layer, index) => {
        const features = layer.features
          .map((f, i) => ({ type: "Feature", geometry: f.geometry, properties: { index: i } }))
          .filter((f) => f.geometry);
        const group = L.geoJSON(
          { type: "FeatureCollection", features },
          {
            pmIgnore: true,
            style: normal,
            pointToLayer: (_f, latlng) => L.circleMarker(latlng, { ...normal, radius: 5, fillOpacity: 0.6, pmIgnore: true }),
            onEachFeature: (f, shape) => {
              shapes[index].set(f.properties.index, shape);
              shape.on("click", () => select(index, f.properties.index, false));
            },
          }
        ).addTo(map);
        control.addOverlay(group, escapeHtml(layer.layer));
        const tab = document.createElement("button");
        tab.type = "button";
        tab.className = "panel-tab";
        tab.textContent = layer.layer;
        tab.addEventListener("click", () => showTable(index));
        tabs.appendChild(tab);
        return group;
      });
      showTable(0);

      const bounds = L.latLngBounds([]);
      for (const group of groups) if (group.getLayers().length) bounds.extend(group.getBounds());
      if (bounds.isValid()) map.fitBounds(bounds, { maxZoom: 17, padding: [20, 20] });
      this.resizeObserver = new ResizeObserver(() => map.invalidateSize());
      this.resizeObserver.observe(container);
    }

    // 層の属性の表。形の無い地物は、地図に出ないと分かるように印を付ける
    featureTableHtml(layer) {
      const columns = [...new Set(layer.features.flatMap((f) => Object.keys(f.properties || {})))];
      const someWithoutShape = layer.features.some((f) => !f.geometry);
      const rows = layer.features.slice(0, DV_MAX_ROWS).map((f, i) => {
        const cells = columns.map((c) => `<td>${escapeHtml(f.properties[c] ?? "")}</td>`).join("");
        return `<tr data-feature="${i}"><th class="dv-row-number">${i + 1}</th>${cells}${
          someWithoutShape ? `<td>${f.geometry ? "" : escapeHtml(t("dataViewer.noShape"))}</td>` : ""
        }</tr>`;
      });
      const head = `<tr><th></th>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}${someWithoutShape ? "<th></th>" : ""}</tr>`;
      const hint =
        layer.features.length > DV_MAX_ROWS
          ? t("dataViewer.tableTruncated", { rows: DV_MAX_ROWS, columns: DV_MAX_COLUMNS })
          : t("dataViewer.featureCount", { total: layer.features.length });
      return `<p class="field-hint">${escapeHtml(hint)}</p>
        <div class="data-table-wrap data-table-wrap--fill"><table class="data-table dv-table">${head}${rows.join("")}</table></div>`;
    }
  }
);
