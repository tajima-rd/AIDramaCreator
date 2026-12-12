"use strict";
/*
 * CSVの書き出し・取り込み(AI EditorのScenes・Script・Direction、Dramaturgy EditorのScenesタブで共通)。種類(kind)は2つ:
 * - script: シーン(題・あらすじ)と台詞(規則はcore/service/process/edit/script_csv_editor.py)
 * - direction: 演出付きの原稿(台詞ごとの音声にする文・ト書き・演出。規則はdirection_csv_editor.py)
 * 表計算ソフトでまとめて直すためのもの。台本のPDF(読む・印刷する用。書き出しのみ)のボタンもここに置く。対象は編集用の下書きにある作品のすべてのシーン。
 * 取り込みは、変わる内容を見せて確かめてから下書きに入れる。
 * t/apiFetch/state/ApiError/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/SceneEditsをグローバル利用する。
 */

// 種類ごとの表示(画面の言語で変わるので、使うときに作る)
function scriptCsvKind(kind) {
  return kind === "direction"
    ? {
        exportLabel: t("scriptCsv.direction.export"),
        importLabel: t("scriptCsv.direction.import"),
        exportTitle: t("scriptCsv.direction.exportTitle"),
        suffix: "direction",
        lost: t("scriptCsv.direction.lost"),
      }
    : {
        exportLabel: t("scriptCsv.script.export"),
        importLabel: t("scriptCsv.script.import"),
        exportTitle: t("scriptCsv.script.exportTitle"),
        suffix: "script",
        lost: t("scriptCsv.script.lost"),
      };
}

const ScriptCsv = {
  buttonsHtml(disabled = false, kind = "script") {
    const attr = disabled ? "disabled" : "";
    const k = scriptCsvKind(kind);
    return `
      <button type="button" class="btn" data-script-csv="download:${kind}" ${attr} title="${escapeAttr(k.exportTitle)}">${iconLabel("export", escapeHtml(k.exportLabel))}</button>
      <button type="button" class="btn" data-script-csv="upload:${kind}" ${attr} title="${escapeAttr(t("scriptCsv.importTitle"))}">${iconLabel("import", escapeHtml(`${k.importLabel}...`))}</button>`;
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
    return `<button type="button" class="btn" data-script-pdf ${disabled ? "disabled" : ""} title="${escapeAttr(t("scriptCsv.pdfTitle"))}">${iconLabel("download", escapeHtml(t("scriptCsv.downloadPdf")))}</button>`;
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
    if (count) showToast(t("scriptCsv.unsavedFirst", { count }), "error");
    return !count;
  },

  async download(projectId, draft, dramaturgy, kind) {
    try {
      const params = new URLSearchParams({ dramaturgy_id: dramaturgy.id, kind });
      const res = await fetch(`${state.serverBaseUrl.replace(/\/$/, "")}${draft.base()}/script-csv?${params}`);
      if (!res.ok) throw new ApiError(res.status, await res.text());
      const name = (dramaturgy.title || "script").replace(/[\\/:*?"<>|]/g, "_");
      await saveBlobToFile(await res.blob(), `${name}_${scriptCsvKind(kind).suffix}.csv`, { description: "CSV", accept: { "text/csv": [".csv"] } });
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
        showToast(t("scriptCsv.noChanges", { file: file.name }), "info");
        return;
      }
      let applying = false;
      openModal({
        title: escapeHtml(scriptCsvKind(kind).importLabel),
        bodyHtml: `
          <div>${escapeHtml(t("scriptCsv.previewHead", { file: file.name, count: preview.changes.length }))}</div>
          <div class="script-csv-result">${list(preview.changes)}
            ${preview.warnings.length ? `<div class="field-error">${escapeHtml(t("scriptCsv.warnings"))}</div>${list(preview.warnings)}` : ""}</div>
          <div class="field-hint">${escapeHtml(t("scriptCsv.applyHint") + t("common.sentenceSeparator") + scriptCsvKind(kind).lost)}</div>`,
        buttons: [
          { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
          {
            label: escapeHtml(t("common.button.apply")), icon: "check",
            primary: true,
            onClick: async () => {
              if (applying) return;
              applying = true;
              try {
                const result = await send(content, true);
                closeModal();
                if (result.revision != null) draft.noteChange();
                showToast(t("scriptCsv.applied", { count: result.changes.length }), "ok");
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
        title: escapeHtml(scriptCsvKind(kind).importLabel),
        bodyHtml: `<div class="script-csv-result script-csv-error">${escapeHtml(e.detail)}</div>`,
        buttons: [{ label: escapeHtml(t("common.button.close")), primary: true, onClick: closeModal }],
      });
    }
  },
};
