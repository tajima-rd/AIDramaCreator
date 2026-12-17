"use strict";
/*
 * プロジェクトの場所(Projectメニュー。docs/architecture.md 8節):
 * - フォルダの選択(Browse...): ブラウザは選んだフォルダのパスを教えないので、サーバーのPCのフォルダをサーバーに一覧にしてもらって選ぶ
 *   (GET /workspace/folders)。起点は基準フォルダ・ホーム・実験用のProject/・USB等(GET /workspace)
 * - Base Folder...: プロジェクトを置く基準フォルダ(作成・取り込みの既定の場所)
 * - Import Project... / Export Project...: プロジェクトの一式をzipで持ち運ぶ(USB等。ブラウザ経由なので、どのPCのファイルでも使える)
 * 同じプロジェクト(同じproject_id)が別の場所で登録済みなら、サーバーが409を返すので、どうするかを選んでもらう。
 * apiFetch/state/ApiError/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/escapeAttr/fieldError/setCurrentProjectをグローバル利用する。
 */

async function loadWorkspace() {
  return apiFetch("/workspace");
}

function joinServerPath(workspace, dir, name) {
  const sep = workspace.separator;
  return dir.endsWith(sep) ? dir + name : dir + sep + name;
}

// フォルダ名に使えない文字を置き換える
function safeFolderName(name) {
  return name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "");
}

// 入力欄とBrowse...ボタン、その下に開くフォルダの一覧
function folderFieldHtml(id, label, value = "", hint = "") {
  return `
    <div class="field">
      <label for="${id}">${label}</label>
      <div class="field-row">
        <input type="text" id="${id}" value="${escapeAttr(value)}">
        <button type="button" class="btn" data-folder-browse="${id}">${iconLabel("folder_search", escapeHtml(t("folderPicker.browse")))}</button>
      </div>
      ${hint ? `<div class="field-hint">${hint}</div>` : ""}
      <div class="field-error" id="err_${id}"></div>
      <div class="folder-picker" data-folder-picker="${id}" hidden></div>
    </div>`;
}

// mode: folder=開いているフォルダを入力欄に入れる(作る場所・基準フォルダ)、project=プロジェクトのフォルダをクリックで選ぶ(開く)
function wireFolderField(box, id, { mode = "folder", workspace, onChange = () => {} }) {
  const input = box.querySelector(`#${id}`);
  const picker = box.querySelector(`[data-folder-picker="${id}"]`);
  const set = (path) => {
    input.value = path;
    onChange(path);
  };
  const show = async (path, fallback = true) => {
    let listing;
    try {
      listing = await apiFetch(`/workspace/folders?${new URLSearchParams(path ? { path } : {})}`);
    } catch (e) {
      if (fallback && path) return show("", false); // 入力欄のパスが無ければ基準フォルダから
      picker.innerHTML = `<div class="field-error">${escapeHtml(e.detail || String(e))}</div>`;
      return;
    }
    if (mode === "folder" || listing.is_project) set(listing.path);
    const shortcuts = workspace.shortcuts
      .map((s) => `<option value="${escapeAttr(s.path)}">${escapeHtml(s.label)}</option>`)
      .join("");
    const entries = listing.entries.length
      ? listing.entries
          .map(
            (e) => `<li data-path="${escapeAttr(e.path)}" class="${e.is_project ? "is-project" : ""} ${e.path === input.value ? "selected" : ""}"
              title="${escapeAttr(e.path)}">${e.is_project ? "◆" : "📁"} ${escapeHtml(e.name)}${e.is_project ? ` <span class="folder-picker-badge">project</span>` : ""}</li>`
          )
          .join("")
      : `<li class="recent-empty">${escapeHtml(t("folderPicker.noFolders"))}</li>`;
    picker.innerHTML = `
      <div class="folder-picker-bar">
        <select data-fp-shortcut title="${escapeAttr(t("folderPicker.shortcutTitle"))}"><option value="">${escapeHtml(t("folderPicker.goTo"))}</option>${shortcuts}</select>
        <button type="button" class="btn" data-fp-up ${listing.parent ? "" : "disabled"} title="${escapeAttr(t("folderPicker.up"))}">↑</button>
        <span class="folder-picker-path" title="${escapeAttr(listing.path)}"><bdi>${escapeHtml(listing.path)}</bdi></span>
      </div>
      <ul class="folder-picker-list recent-list">${entries}</ul>
      <div class="field-hint">${escapeHtml(
        (mode === "project" ? t("folderPicker.projectHint") : t("folderPicker.folderHint")) + t("common.sentenceSeparator") + t("folderPicker.serverHint")
      )}</div>`;
    picker.querySelector("[data-fp-shortcut]").addEventListener("change", (ev) => ev.target.value && show(ev.target.value, false));
    picker.querySelector("[data-fp-up]").addEventListener("click", () => listing.parent && show(listing.parent, false));
    picker.querySelectorAll("li[data-path]").forEach((li) => {
      li.addEventListener("click", () => {
        if (mode === "project" && li.classList.contains("is-project")) {
          set(li.dataset.path);
          picker.querySelectorAll("li.selected").forEach((x) => x.classList.remove("selected"));
          li.classList.add("selected");
        } else {
          show(li.dataset.path, false);
        }
      });
    });
  };
  box.querySelector(`[data-folder-browse="${id}"]`).addEventListener("click", () => {
    picker.hidden = !picker.hidden;
    if (!picker.hidden) show(input.value.trim());
  });
}

// 開く・取り込むプロジェクトが、別の場所で登録済みのとき(409)に選んでもらう。choicesは[{label, onClick}]
function openConflictModal(title, detail, choices) {
  openModal({
    title,
    bodyHtml: `<div>${escapeHtml(detail)}</div>
      <div class="field-hint">${escapeHtml(t("project.conflict.hint"))}</div>`,
    buttons: [{ label: escapeHtml(t("common.button.cancel")), onClick: closeModal }, ...choices],
  });
}

// ---------------------------------------------------------------------------
// Base Folder
// ---------------------------------------------------------------------------

async function actionBaseFolder() {
  let workspace;
  try {
    workspace = await loadWorkspace();
  } catch (e) {
    showApiError(e);
    return;
  }
  const save = async (baseDir) => {
    try {
      const info = await apiFetch("/workspace", { method: "PUT", bodyObj: { base_dir: baseDir } });
      closeModal();
      showToast(t("project.baseFolder.saved", { path: info.base_dir }), "ok");
    } catch (e) {
      showApiError(e);
    }
  };
  openModal({
    title: escapeHtml(t("project.baseFolder.title")),
    bodyHtml: folderFieldHtml(
      "f_base",
      escapeHtml(t("project.baseFolder.title")),
      workspace.base_dir,
      escapeHtml(t("project.baseFolder.hint", { path: workspace.default_base_dir }))
    ),
    onMount: (box) => wireFolderField(box, "f_base", { workspace }),
    buttons: [
      { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
      { label: escapeHtml(t("project.baseFolder.useDefault")), icon: "reset", onClick: () => save(null) },
      {
        label: escapeHtml(t("common.button.save")), icon: "save",
        primary: true,
        onClick: () => {
          const box = document.getElementById("modal-box");
          const value = box.querySelector("#f_base").value.trim();
          if (!value) {
            fieldError(box, "f_base", t("common.validation.required"));
            return;
          }
          save(value);
        },
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Import / Export
// ---------------------------------------------------------------------------

// 本文がYAMLでない要求(zipの送受信)。失敗はApiError
async function rawApiFetch(path, init = {}) {
  if (!state.serverBaseUrl) {
    throw new ApiError(0, t("api.notConnected"));
  }
  let res;
  try {
    res = await fetch(state.serverBaseUrl.replace(/\/$/, "") + path, init);
  } catch (e) {
    throw new ApiError(0, t("api.cannotConnect", { error: e.message }));
  }
  if (!res.ok) {
    const text = await res.text();
    let detail = text || res.statusText;
    try {
      detail = JSON.parse(text).detail || detail;
    } catch (e) {
      // JSONでなければ本文のまま
    }
    throw new ApiError(res.status, detail);
  }
  return res;
}

async function actionImportProject() {
  let workspace;
  try {
    workspace = await loadWorkspace();
  } catch (e) {
    showApiError(e);
    return;
  }
  let busy = false;
  const send = async (file, mode) => {
    if (busy || !UnsavedInput.confirmLeave()) return;
    busy = true;
    showToast(t("project.import.importing", { file: file.name }), "info");
    try {
      const res = await rawApiFetch(`/projects/import${mode ? `?mode=${mode}` : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: file,
      });
      const result = jsyaml.load(await res.text());
      closeModal();
      setCurrentProject(result.project);
      const note = result.copied
        ? t("project.import.copiedNote")
        : result.replaced_path
          ? t("project.import.replacedNote", { path: result.replaced_path })
          : "";
      showToast(t("project.import.imported", { name: result.project.name, path: result.project.path }) + (note ? t("common.sentenceSeparator") + note : ""), "ok");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        openConflictModal(escapeHtml(t("project.import.title")), e.detail, [
          { label: escapeHtml(t("project.import.asSeparate")), icon: "import", onClick: () => send(file, "copy") },
          { label: escapeHtml(t("project.import.replaceRegistration")), icon: "replace_one", primary: true, onClick: () => send(file, "replace") },
        ]);
      } else {
        showApiError(e);
      }
    } finally {
      busy = false;
    }
  };
  openModal({
    title: escapeHtml(t("project.import.title")),
    bodyHtml: `
      <div class="field">
        <label for="f_zip">${escapeHtml(t("project.import.archive"))}</label>
        <input type="file" id="f_zip" accept=".zip,application/zip">
        <div class="field-hint">${escapeHtml(t("project.import.hint", { path: workspace.base_dir }))}</div>
        <div class="field-error" id="err_f_zip"></div>
      </div>`,
    buttons: [
      { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
      {
        label: escapeHtml(t("common.button.import")), icon: "import",
        primary: true,
        onClick: () => {
          const box = document.getElementById("modal-box");
          const file = box.querySelector("#f_zip").files[0];
          if (!file) {
            fieldError(box, "f_zip", t("project.import.chooseZip"));
            return;
          }
          send(file, null);
        },
      },
    ],
  });
}

async function actionExportProject() {
  if (!state.project) {
    showToast(t("common.toast.noOpenProject"), "error");
    return;
  }
  const project = state.project;
  showToast(t("project.export.exporting", { name: project.name }), "info");
  try {
    const res = await rawApiFetch(`/projects/${project.project_id}/export`);
    const folder = project.path.split(/[\\/]/).filter(Boolean).pop() || "project";
    await saveBlobToFile(
      await res.blob(),
      `${folder}.zip`,
      { description: t("project.export.archiveType"), accept: { "application/zip": [".zip"] } },
      t("project.export.note")
    );
  } catch (e) {
    showApiError(e);
  }
}
