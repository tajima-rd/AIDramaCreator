"use strict";
/*
 * <data-viewer-panel> — Tree上のDatasetノードをクリックした際にmain-areaへ
 * mountする読み取り専用のビューア。他のパネルと同じ
 * 規約(light DOM、apiFetch/showApiError/escapeHtml/csvToRowsをグローバル
 * 利用)。CSVは表として、PDF(論文等)はサーバーが返すファイルそのもの
 * (GET .../datasets/{file_id}/file)をブラウザのPDF表示で見せる。
 * テキスト・Markdown・JSON・XMLは文のまま、HTMLはスクリプトも外部の読み込みも止めた枠の中に表示する。Word・Excel(DOCX・XLSX)は
 * ブラウザで表示できないためダウンロードさせる。
 */

// 中身の文字列を取って表示する形式(CSVは表)
const DATA_VIEWER_TEXT_FORMATS = ["txt", "md", "html", "json", "xml"];

customElements.define(
  "data-viewer-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.fileId = null;
      this.filename = null;
      this.fileFormat = null; // datasetFileFormatの値
      this.content = null; // CSVは{columns, rows}、ほかの文字のファイルは{text, truncated}
      this.loadFailed = false;
    }

    connectedCallback() {
      this.innerHTML = `
        <div class="panel-header" id="dv-header">${escapeHtml(t("dataViewer.title"))}</div>
        <div class="panel-body" id="dv-body"></div>
      `;
    }

    async run(projectId, fileId, filename, fileFormat) {
      this.projectId = projectId;
      this.fileId = fileId;
      this.filename = filename;
      // 呼び出し側が形式を知らない場合は拡張子から決める(サーバーのcore.project.dataset.file_formatと同じ規則)
      this.fileFormat = fileFormat || datasetFileFormat(filename);
      this.content = null;
      this.loadFailed = false;
      this.render();
      const isText = DATA_VIEWER_TEXT_FORMATS.includes(this.fileFormat);
      if (this.fileFormat !== "csv" && !isText) return; // PDFはrenderでファイルそのものを表示する
      try {
        const data = await apiFetch(`/projects/${projectId}/datasets/${encodeURIComponent(fileId)}`);
        this.content = isText ? { text: data.text || "", truncated: !!data.truncated } : csvToRows(data.csv);
      } catch (e) {
        this.loadFailed = true;
        showApiError(e);
      }
      this.render();
    }

    render() {
      const header = this.querySelector("#dv-header");
      const body = this.querySelector("#dv-body");
      header.textContent = this.filename ? t("dataViewer.titleWithFile", { file: this.filename }) : t("dataViewer.title");

      const fileUrl = `${state.serverBaseUrl.replace(/\/$/, "")}/projects/${this.projectId}/datasets/${encodeURIComponent(this.fileId)}/file`;
      if (this.fileFormat === "pdf") {
        body.innerHTML = `<iframe class="pdf-viewer" src="${escapeAttr(fileUrl)}" title="${escapeAttr(this.filename)}"></iframe>`;
        return;
      }
      const isText = DATA_VIEWER_TEXT_FORMATS.includes(this.fileFormat);
      if (this.fileFormat !== "csv" && !isText) {
        // Word・Excel等はブラウザの中で表示できないため、ダウンロードして開いてもらう
        body.innerHTML = `
          <p class="placeholder">${escapeHtml(t("dataViewer.cannotShow", { format: this.fileFormat.toUpperCase() }))}</p>
          <div class="panel-actions"><a class="btn" href="${escapeAttr(fileUrl)}" download="${escapeAttr(this.filename)}">${escapeHtml(t("common.button.download"))}</a></div>`;
        return;
      }

      if (this.loadFailed) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dataViewer.loadFailed"))}</p>`;
        return;
      }
      if (!this.content) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("common.loading"))}</p>`;
        return;
      }
      if (isText) {
        this.renderText(body, fileUrl);
        return;
      }
      const { columns, rows } = this.content;
      if (columns.length === 0) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dataViewer.empty"))}</p>`;
        return;
      }
      const headerRow = `<tr>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>`;
      const bodyRows = rows
        .map((r) => `<tr>${columns.map((c) => `<td>${escapeHtml(r[c])}</td>`).join("")}</tr>`)
        .join("");
      body.innerHTML = `
        <div class="panel-section-title">${escapeHtml(this.filename)} (${rows.length} rows × ${columns.length} columns)</div>
        <div class="data-table-wrap data-table-wrap--fill">
          <table class="data-table">${headerRow}${bodyRows}</table>
        </div>
      `;
    }

    renderText(body, fileUrl) {
      const { text, truncated } = this.content;
      body.innerHTML = `
        <div class="panel-actions"><a class="btn" href="${escapeAttr(fileUrl)}" download="${escapeAttr(this.filename)}">${escapeHtml(t("common.button.download"))}</a></div>
        ${truncated ? `<p class="field-hint">${escapeHtml(t("dataViewer.truncated"))}</p>` : ""}
      `;
      if (this.fileFormat !== "html") {
        const pre = document.createElement("pre");
        pre.className = "text-viewer";
        pre.textContent = text;
        body.appendChild(pre);
        return;
      }
      // 取り込んだHTMLは信用しない: sandboxでスクリプト・フォーム等を、CSPで外部の読み込みを止める
      const frame = document.createElement("iframe");
      frame.className = "pdf-viewer";
      frame.title = this.filename;
      frame.setAttribute("sandbox", "");
      frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">${text}`;
      body.appendChild(frame);
    }
  }
);
