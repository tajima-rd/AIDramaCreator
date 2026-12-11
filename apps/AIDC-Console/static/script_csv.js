"use strict";
/*
 * CSVの書き出し・取り込み(AI EditorのScenes・Script・Direction、Dramaturgy EditorのScenesタブで共通)。種類(kind)は2つ:
 * - script: シーン(題・あらすじ)と台詞(規則はcore/service/process/edit/script_csv_editor.py)
 * - direction: 演出付きの原稿(台詞ごとの音声にする文・ト書き・演出。規則はdirection_csv_editor.py)
 * 表計算ソフトでまとめて直すためのもの。台本のPDF(読む・印刷する用。書き出しのみ)のボタンもここに置く。対象は編集用の下書きにある作品のすべてのシーン。
 * 取り込みは、変わる内容を見せて確かめてから下書きに入れる。
 * apiFetch/state/ApiError/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/SceneEditsをグローバル利用する。
 */

const SCRIPT_CSV_KINDS = {
  script: { label: "", what: "すべてのシーンの題・あらすじと台詞", suffix: "script", lost: "CSVに無い台詞は消えます。" },
  direction: { label: " Direction", what: "すべての台詞の演出付きの原稿(音声にする文・ト書き・演出)", suffix: "direction", lost: "CSVに無い台詞の原稿はそのままです。" },
};

const ScriptCsv = {
  buttonsHtml(disabled = false, kind = "script") {
    const attr = disabled ? "disabled" : "";
    const { label, what } = SCRIPT_CSV_KINDS[kind];
    return `
      <button type="button" class="btn" data-script-csv="download:${kind}" ${attr} title="${what}を、CSVで保存します">${iconLabel("export", `Export${label} CSV`)}</button>
      <button type="button" class="btn" data-script-csv="upload:${kind}" ${attr} title="直したCSVを読み込みます(変わる内容を確かめてから反映します)">${iconLabel("import", `Import${label} CSV...`)}</button>`;
  },

  // rootの中の、その種類のボタンをつなぐ。onAppliedは、下書きに入れた後に呼ぶ(読み直すため)
  wire(root, { projectId, draft, dramaturgy, onApplied, kind = "script" }) {
    root.querySelector(`[data-script-csv="download:${kind}"]`).addEventListener("click", () => {
      if (this.ready(dramaturgy)) this.download(projectId, draft, dramaturgy, kind);
    });
    root.querySelector(`[data-script-csv="upload:${kind}"]`).addEventListener("click", () => {
      if (!this.ready(dramaturgy)) return;
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".csv,text/csv";
      input.addEventListener("change", () => {
        if (input.files[0]) this.upload(input.files[0], projectId, draft, dramaturgy, onApplied, kind);
      });
      input.click();
    });
  },

  // 台本のPDF(すべてのシーンの話者と台詞。読む・印刷するためのもので、取り込みはしない)
  pdfButtonHtml(disabled = false) {
    return `<button type="button" class="btn" data-script-pdf ${disabled ? "disabled" : ""} title="すべてのシーンの台本(見出し・あらすじ・話者・台詞と文字数の目安)を、PDFで保存します">${iconLabel("download", "Download PDF")}</button>`;
  },

  wirePdf(root, { draft, dramaturgy }) {
    const button = root.querySelector("[data-script-pdf]");
    button.addEventListener("click", async () => {
      if (!this.ready(dramaturgy) || button.disabled) return;
      button.disabled = true;
      try {
        const params = new URLSearchParams({ dramaturgy_id: dramaturgy.id });
        const res = await fetch(`${state.serverBaseUrl.replace(/\/$/, "")}${draft.base()}/script-pdf?${params}`);
        if (!res.ok) throw new ApiError(res.status, await res.text());
        const name = (dramaturgy.title || "script").replace(/[\\/:*?"<>|]/g, "_");
        await saveBlobToFile(await res.blob(), `${name}_script.pdf`, { description: "PDF", accept: { "application/pdf": [".pdf"] } });
      } catch (e) {
        showApiError(e);
      } finally {
        button.disabled = false;
      }
    });
  },

  // CSV・PDFは下書きの内容とやり取りするので、Saveしていない入力があれば先に保存してもらう
  ready(dramaturgy) {
    const count = SceneEdits.count(dramaturgy.id);
    if (count) showToast(`Saveしていない入力が${count}シーンにあります。先にSave Allで保存してください`, "error");
    return !count;
  },

  async download(projectId, draft, dramaturgy, kind) {
    try {
      const params = new URLSearchParams({ dramaturgy_id: dramaturgy.id, kind });
      const res = await fetch(`${state.serverBaseUrl.replace(/\/$/, "")}${draft.base()}/script-csv?${params}`);
      if (!res.ok) throw new ApiError(res.status, await res.text());
      const name = (dramaturgy.title || "script").replace(/[\\/:*?"<>|]/g, "_");
      await saveBlobToFile(await res.blob(), `${name}_${SCRIPT_CSV_KINDS[kind].suffix}.csv`, { description: "CSV", accept: { "text/csv": [".csv"] } });
    } catch (e) {
      showApiError(e);
    }
  },

  async upload(file, projectId, draft, dramaturgy, onApplied, kind) {
    const list = (items) => `<ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`;
    const send = (content, apply) =>
      apiFetch(`${draft.base()}/script-csv`, {
        method: "POST",
        bodyObj: { dramaturgy_id: dramaturgy.id, kind, content_base64: content, apply },
      });
    try {
      const content = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const preview = await send(content, false);
      if (!preview.changes.length) {
        showToast(`${file.name}: 今の内容から変わる所はありません`, "info");
        return;
      }
      let applying = false;
      openModal({
        title: `Import${SCRIPT_CSV_KINDS[kind].label} CSV`,
        bodyHtml: `
          <div>「${escapeHtml(file.name)}」で、次の${preview.changes.length}シーンが変わります。</div>
          <div class="script-csv-result">${list(preview.changes)}
            ${preview.warnings.length ? `<div class="field-error">注意</div>${list(preview.warnings)}` : ""}</div>
          <div class="field-hint">Applyすると下書きに入ります(Save Versionで確定)。${SCRIPT_CSV_KINDS[kind].lost}</div>`,
        buttons: [
          { label: "Cancel", onClick: closeModal },
          {
            label: "Apply", icon: "check",
            primary: true,
            onClick: async () => {
              if (applying) return;
              applying = true;
              try {
                const result = await send(content, true);
                closeModal();
                if (result.revision != null) draft.noteChange();
                showToast(`${result.changes.length}シーンを下書きに反映しました(Save Versionで確定)`, "ok");
                await onApplied();
              } catch (e) {
                showApiError(e);
              } finally {
                applying = false;
              }
            },
          },
        ],
      });
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 400) {
        showApiError(e);
        return;
      }
      // CSVの誤りは行ごとに並ぶので、トーストではなくダイアログに出す
      openModal({
        title: `Import${SCRIPT_CSV_KINDS[kind].label} CSV`,
        bodyHtml: `<div class="script-csv-result script-csv-error">${escapeHtml(e.detail)}</div>`,
        buttons: [{ label: "Close", primary: true, onClick: closeModal }],
      });
    }
  },
};
