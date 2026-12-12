"use strict";
/*
 * Import > Model Definition YAML...(docs/architecture.md 7節「モデル定義YAMLの取り込み」)。
 * モデル定義YAMLのファイル(1つ、または分割したファイルをまとめて)を、編集用の下書き(Dramaturgy Editor等と共通)に重ねる。
 * 確定はSave Version。取り込む前にサーバーでkeyの衝突を調べ(import-definitionのapply: false)、衝突があれば要素ごとに
 * YAML優先(YAMLの要素で既存の要素を上書き。既存のidを保つ)かDB優先(既存を残し、YAMLの要素は別の要素として足す)を選んでもらう。
 * apiFetch/openModal/closeModal/fieldError/showToast/showApiError/escapeHtml/EditorDraft/reloadOpenedEditorsをグローバル利用する。
 */

// 衝突した要素の種類(要素を持つ一覧の名前)の表示名
const MODEL_IMPORT_KIND_LABELS = {
  dramaturgies: "Dramaturgy",
  acts: "Act",
  scenes: "Scene",
  characters: "Character",
  character_groups: "Character Group",
  relationships: "Relationship",
  biographies: "Biography",
  casts: "Cast",
  lines: "Line",
  elements: "Script Element",
  temporal_nodes: "Temporal Node",
  temporal_edges: "Temporal Edge",
  locations: "Location",
  site_flows: "Site Flow",
  agents: "Agent",
};

function actionImportModelDefinition() {
  if (!state.project) {
    showToast("先にプロジェクトを開いてください", "error");
    return;
  }
  openModal({
    title: "Import Model Definition YAML",
    bodyHtml: `
      <div class="field">
        <label for="mi_files">Files</label>
        <input type="file" id="mi_files" accept=".yaml,.yml" multiple>
        <div class="field-hint">モデル定義YAML(1ファイル、または分割したファイルをまとめて選ぶ)。編集用の下書きに重ね、Save Versionで確定します。
          keyが既存の要素と重なれば、取り込む前に要素ごとにどちらを優先するかを選びます。</div>
        <div class="field-error" id="err_mi_files"></div>
      </div>`,
    buttons: [
      { label: "Cancel", onClick: closeModal },
      { label: "Import...", icon: "import", primary: true, onClick: () => modelImportCheck() },
    ],
  });
}

async function modelImportCheck() {
  const box = document.getElementById("modal-box");
  const files = [...box.querySelector("#mi_files").files];
  fieldError(box, "mi_files", "");
  if (!files.length) {
    fieldError(box, "mi_files", "ファイルを選んでください");
    return;
  }
  const projectId = state.project.project_id;
  try {
    const texts = await Promise.all(files.map((f) => f.text()));
    const draft = new EditorDraft(projectId);
    if (!(await draft.ensure())) return;
    const url = `${draft.base()}/import-definition`;
    const checked = await apiFetch(url, { method: "POST", bodyObj: { texts, apply: false } });
    if (!checked.conflicts.length) {
      await modelImportApply(projectId, url, texts, [], files.length);
      return;
    }
    modelImportChooseConflicts(projectId, url, texts, checked.conflicts, files.length);
  } catch (e) {
    showApiError(e);
  }
}

// keyの衝突の一覧で、要素ごとにYAML優先・DB優先を選んでもらう(すべて選ぶまでImportを押せない)
function modelImportChooseConflicts(projectId, url, texts, conflicts, fileCount) {
  const rows = conflicts
    .map(
      (c, i) => `<tr>
        <td>${escapeHtml(MODEL_IMPORT_KIND_LABELS[c.kind] || c.kind)}</td>
        <td><code>${escapeHtml(c.key)}</code></td>
        <td>${escapeHtml(c.existing_label || "(No Name)")}</td>
        <td>${escapeHtml(c.imported_label || "(No Name)")}</td>
        <td class="mi-prefer">
          <label><input type="radio" name="mi_prefer_${i}" value="yaml"> YAML</label>
          <label><input type="radio" name="mi_prefer_${i}" value="db"> DB</label>
        </td></tr>`
    )
    .join("");
  openModal({
    title: "Resolve Key Conflicts",
    bodyHtml: `
      <p class="field-hint">取り込むYAMLの${conflicts.length}件の要素が、下書きの既存の要素と同じkeyを持っています。要素ごとにどちらを優先するかを選んでください。<br>
        YAML=YAMLの要素で既存の要素を上書きします(既存のidを保つ)。DB=既存の要素はそのまま残し、YAMLの要素はkeyを付け替えて別の要素として足します。</p>
      <div class="mi-bulk">
        <button type="button" class="btn" data-mi-all="yaml">Prefer YAML for All</button>
        <button type="button" class="btn" data-mi-all="db">Prefer DB for All</button>
      </div>
      <div class="mi-table-wrap"><table class="attr-table mi-table">
        <thead><tr><th>Kind</th><th>Key</th><th>DB (Existing)</th><th>YAML (Imported)</th><th>Prefer</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`,
    onMount: (box) => {
      const importButton = box.querySelector(".modal-footer .btn-primary");
      const refresh = () => {
        importButton.disabled = conflicts.some((_, i) => !box.querySelector(`input[name="mi_prefer_${i}"]:checked`));
      };
      box.querySelectorAll(".mi-table input[type=radio]").forEach((r) => r.addEventListener("change", refresh));
      box.querySelectorAll("[data-mi-all]").forEach((b) =>
        b.addEventListener("click", () => {
          box.querySelectorAll(`.mi-table input[value="${b.dataset.miAll}"]`).forEach((r) => (r.checked = true));
          refresh();
        })
      );
      refresh();
    },
    buttons: [
      { label: "Cancel", onClick: closeModal },
      {
        label: "Import",
        icon: "import",
        primary: true,
        onClick: async () => {
          const box = document.getElementById("modal-box");
          const choices = conflicts.map((c, i) => ({
            kind: c.kind,
            key: c.key,
            prefer: box.querySelector(`input[name="mi_prefer_${i}"]:checked`).value,
          }));
          try {
            await modelImportApply(projectId, url, texts, choices, fileCount);
          } catch (e) {
            showApiError(e);
          }
        },
      },
    ],
  });
}

async function modelImportApply(projectId, url, texts, choices, fileCount) {
  await apiFetch(url, { method: "POST", bodyObj: { texts, apply: true, choices } });
  closeModal();
  showToast(`モデル定義YAML(${fileCount}ファイル)を下書きに取り込みました。Save Versionで確定してください`, "ok");
  await reloadOpenedEditors(projectId);
}
