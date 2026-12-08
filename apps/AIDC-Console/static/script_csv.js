"use strict";
/*
 * シーン(題・あらすじ)と台詞のCSVの書き出し・取り込み(Build with AIのScenes・Script、Dramaturgy EditorのScenesタブで共通)。
 * 表計算ソフトでまとめて直すためのもの。対象は編集用の下書きにある作品のすべてのシーン。
 * 取り込みは、変わる内容を見せて確かめてから下書きに入れる(規則はcore/service/process/edit/script_csv_editor.py)。
 * apiFetch/state/ApiError/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/SceneEditsをグローバル利用する。
 */

const ScriptCsv = {
  buttonsHtml(disabled = false) {
    const attr = disabled ? "disabled" : "";
    return `
      <button type="button" class="btn" data-script-csv="download" ${attr} title="すべてのシーンの題・あらすじと台詞を、CSVで保存します">Download CSV</button>
      <button type="button" class="btn" data-script-csv="upload" ${attr} title="直したCSVを読み込みます(変わる内容を確かめてから反映します)">Upload CSV...</button>`;
  },

  // rootの中のボタンをつなぐ。onAppliedは、下書きに入れた後に呼ぶ(読み直すため)
  wire(root, { projectId, draft, dramaturgy, onApplied }) {
    root.querySelector('[data-script-csv="download"]').addEventListener("click", () => {
      if (this.ready(dramaturgy)) this.download(projectId, draft, dramaturgy);
    });
    root.querySelector('[data-script-csv="upload"]').addEventListener("click", () => {
      if (!this.ready(dramaturgy)) return;
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".csv,text/csv";
      input.addEventListener("change", () => {
        if (input.files[0]) this.upload(input.files[0], projectId, draft, dramaturgy, onApplied);
      });
      input.click();
    });
  },

  // CSVは下書きの内容とやり取りするので、Saveしていない入力があれば先に保存してもらう
  ready(dramaturgy) {
    const count = SceneEdits.count(dramaturgy.id);
    if (count) showToast(`Saveしていない入力が${count}シーンにあります。先にSave Allで保存してください`, "error");
    return !count;
  },

  async download(projectId, draft, dramaturgy) {
    try {
      const params = new URLSearchParams({ dramaturgy_id: dramaturgy.id });
      const res = await fetch(`${state.serverBaseUrl.replace(/\/$/, "")}${draft.base()}/script-csv?${params}`);
      if (!res.ok) throw new ApiError(res.status, await res.text());
      const name = (dramaturgy.title || "script").replace(/[\\/:*?"<>|]/g, "_");
      await saveBlobToFile(await res.blob(), `${name}_script.csv`, { description: "CSV", accept: { "text/csv": [".csv"] } });
    } catch (e) {
      showApiError(e);
    }
  },

  async upload(file, projectId, draft, dramaturgy, onApplied) {
    const list = (items) => `<ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`;
    const send = (content, apply) =>
      apiFetch(`${draft.base()}/script-csv`, {
        method: "POST",
        bodyObj: { dramaturgy_id: dramaturgy.id, content_base64: content, apply },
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
        title: "Upload CSV",
        bodyHtml: `
          <div>「${escapeHtml(file.name)}」で、次の${preview.changes.length}シーンが変わります。</div>
          <div class="script-csv-result">${list(preview.changes)}
            ${preview.warnings.length ? `<div class="field-error">注意</div>${list(preview.warnings)}` : ""}</div>
          <div class="field-hint">Applyすると下書きに入ります(Save Versionで確定)。CSVに無い台詞は消えます。</div>`,
        buttons: [
          { label: "Cancel", onClick: closeModal },
          {
            label: "Apply",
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
        title: "Upload CSV",
        bodyHtml: `<div class="script-csv-result script-csv-error">${escapeHtml(e.detail)}</div>`,
        buttons: [{ label: "Close", primary: true, onClick: closeModal }],
      });
    }
  },
};
