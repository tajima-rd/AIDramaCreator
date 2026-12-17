"use strict";
/*
 * Import > Model Definition YAML...(docs/architecture.md 7節「モデル定義YAMLの取り込み」)。
 * モデル定義YAMLのファイル(1つ、または分割したファイルをまとめて)を、編集用の下書き(Dramaturgy Editor等と共通)に重ねる。
 * 確定はSave Version。取り込む前にサーバーでkeyの衝突を調べ(import-definitionのapply: false)、衝突があれば要素ごとに
 * YAML優先(YAMLの要素で既存の要素を上書き。既存のidを保つ)かDB優先(既存を残し、YAMLの要素は別の要素として足す)を選んでもらう。
 * t/apiFetch/openModal/closeModal/fieldError/showToast/showApiError/escapeHtml/EditorDraft/reloadOpenedEditorsをグローバル利用する。
 */

// 衝突した要素の種類(要素を持つ一覧の名前)の表示名
function modelImportKindLabel(kind) {
  const labels = {
    dramaturgies: t("modelImport.kind.dramaturgies"),
    acts: t("modelImport.kind.acts"),
    scenes: t("modelImport.kind.scenes"),
    characters: t("modelImport.kind.characters"),
    character_groups: t("modelImport.kind.character_groups"),
    relationships: t("modelImport.kind.relationships"),
    biographies: t("modelImport.kind.biographies"),
    casts: t("modelImport.kind.casts"),
    lines: t("modelImport.kind.lines"),
    elements: t("modelImport.kind.elements"),
    temporal_nodes: t("modelImport.kind.temporal_nodes"),
    temporal_edges: t("modelImport.kind.temporal_edges"),
    locations: t("modelImport.kind.locations"),
    site_flows: t("modelImport.kind.site_flows"),
    agents: t("modelImport.kind.agents"),
  };
  return labels[kind] || kind;
}

function actionImportModelDefinition() {
  if (!state.project) {
    showToast(t("common.toast.openProjectFirst"), "error");
    return;
  }
  if (AiJob.blocked(state.project.project_id)) return;
  openModal({
    title: escapeHtml(t("modelImport.title")),
    bodyHtml: `
      <div class="field">
        <label for="mi_files">${escapeHtml(t("modelImport.files"))}</label>
        <input type="file" id="mi_files" accept=".yaml,.yml" multiple>
        <div class="field-hint">${escapeHtml(t("modelImport.filesHint"))}</div>
        <div class="field-error" id="err_mi_files"></div>
      </div>`,
    buttons: [
      { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
      { label: escapeHtml(`${t("common.button.import")}...`), icon: "import", primary: true, onClick: () => modelImportCheck() },
    ],
  });
}

async function modelImportCheck() {
  const box = document.getElementById("modal-box");
  const files = [...box.querySelector("#mi_files").files];
  fieldError(box, "mi_files", "");
  if (!files.length) {
    fieldError(box, "mi_files", t("modelImport.chooseFiles"));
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
        <td>${escapeHtml(modelImportKindLabel(c.kind))}</td>
        <td><code>${escapeHtml(c.key)}</code></td>
        <td>${escapeHtml(c.existing_label || t("common.noName"))}</td>
        <td>${escapeHtml(c.imported_label || t("common.noName"))}</td>
        <td class="mi-prefer">
          <label><input type="radio" name="mi_prefer_${i}" value="yaml"> YAML</label>
          <label><input type="radio" name="mi_prefer_${i}" value="db"> DB</label>
        </td></tr>`
    )
    .join("");
  openModal({
    title: escapeHtml(t("modelImport.conflictsTitle")),
    bodyHtml: `
      <p class="field-hint">${escapeHtml(t("modelImport.conflictsHint", { count: conflicts.length }))}<br>${escapeHtml(t("modelImport.preferHint"))}</p>
      <div class="mi-bulk">
        <button type="button" class="btn" data-mi-all="yaml">${escapeHtml(t("modelImport.preferYamlAll"))}</button>
        <button type="button" class="btn" data-mi-all="db">${escapeHtml(t("modelImport.preferDbAll"))}</button>
      </div>
      <div class="mi-table-wrap"><table class="attr-table mi-table">
        <thead><tr><th>${escapeHtml(t("modelImport.column.kind"))}</th><th>${escapeHtml(t("modelImport.column.key"))}</th><th>${escapeHtml(t("modelImport.column.existing"))}</th><th>${escapeHtml(t("modelImport.column.imported"))}</th><th>${escapeHtml(t("modelImport.column.prefer"))}</th></tr></thead>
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
      { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
      {
        label: escapeHtml(t("common.button.import")),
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
  if (!UnsavedInput.confirmLeave()) return; // 取り込んだ後に、開いている画面を読み直す
  await apiFetch(url, { method: "POST", bodyObj: { texts, apply: true, choices } });
  closeModal();
  showToast(t("modelImport.imported", { count: fileCount }), "ok");
  await reloadOpenedEditors(projectId);
}
