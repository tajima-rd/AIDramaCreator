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
        <button type="button" class="btn" data-folder-browse="${id}">${iconLabel("folder_search", "Browse...")}</button>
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
      : `<li class="recent-empty">(フォルダはありません)</li>`;
    picker.innerHTML = `
      <div class="folder-picker-bar">
        <select data-fp-shortcut title="起点"><option value="">Go to...</option>${shortcuts}</select>
        <button type="button" class="btn" data-fp-up ${listing.parent ? "" : "disabled"} title="1つ上のフォルダ">↑</button>
        <span class="folder-picker-path" title="${escapeAttr(listing.path)}"><bdi>${escapeHtml(listing.path)}</bdi></span>
      </div>
      <ul class="folder-picker-list recent-list">${entries}</ul>
      <div class="field-hint">${
        mode === "project"
          ? "◆はプロジェクト(project.yamlがあるフォルダ)。クリックで選び、ほかのフォルダはクリックで中に入ります。"
          : "クリックで中に入ります。今いるフォルダが入力欄に入ります。"
      }サーバーのPCのフォルダです。</div>`;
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
      <div class="field-hint">同じプロジェクトを2か所に置いて、どちらも一覧に出すことはできません(同じ識別子のため)。</div>`,
    buttons: [{ label: "Cancel", onClick: closeModal }, ...choices],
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
      showToast(`基準フォルダを ${info.base_dir} にしました`, "ok");
    } catch (e) {
      showApiError(e);
    }
  };
  openModal({
    title: "Base Folder",
    bodyHtml: folderFieldHtml(
      "f_base",
      "Base Folder",
      workspace.base_dir,
      `新しいプロジェクトを作る場所・取り込んだプロジェクトを置く場所の既定です。無ければ作ります。既定: ${escapeHtml(workspace.default_base_dir)}`
    ),
    onMount: (box) => wireFolderField(box, "f_base", { workspace }),
    buttons: [
      { label: "Cancel", onClick: closeModal },
      { label: "Use Default", icon: "reset", onClick: () => save(null) },
      {
        label: "Save", icon: "save",
        primary: true,
        onClick: () => {
          const box = document.getElementById("modal-box");
          const value = box.querySelector("#f_base").value.trim();
          if (!value) {
            fieldError(box, "f_base", "入力してください");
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
    throw new ApiError(0, "サーバーに接続していません。Connection > Connect to Server... を先に実行してください。");
  }
  let res;
  try {
    res = await fetch(state.serverBaseUrl.replace(/\/$/, "") + path, init);
  } catch (e) {
    throw new ApiError(0, `サーバーに接続できません: ${e.message}`);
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
    if (busy) return;
    busy = true;
    showToast(`「${file.name}」を取り込んでいます...`, "info");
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
        ? "(別のプロジェクトとして取り込みました)"
        : result.replaced_path
          ? `(登録をこちらに付け替えました。元のフォルダ ${result.replaced_path} は消していません)`
          : "";
      showToast(`プロジェクト「${result.project.name}」を ${result.project.path} に取り込んで開きました${note}`, "ok");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        openConflictModal("Import Project", e.detail, [
          { label: "Import as Separate Project", icon: "import", onClick: () => send(file, "copy") },
          { label: "Replace Registration", icon: "replace_one", primary: true, onClick: () => send(file, "replace") },
        ]);
      } else {
        showApiError(e);
      }
    } finally {
      busy = false;
    }
  };
  openModal({
    title: "Import Project",
    bodyHtml: `
      <div class="field">
        <label for="f_zip">Project Archive (.zip)</label>
        <input type="file" id="f_zip" accept=".zip,application/zip">
        <div class="field-hint">Export Projectで書き出したzip(またはプロジェクトのフォルダをまるごとzipにしたもの)。USBメモリ等から選べます。
          基準フォルダ(${escapeHtml(workspace.base_dir)})の下に展開して開きます(Base Folder...で変更)。</div>
        <div class="field-error" id="err_f_zip"></div>
      </div>`,
    buttons: [
      { label: "Cancel", onClick: closeModal },
      {
        label: "Import", icon: "import",
        primary: true,
        onClick: () => {
          const box = document.getElementById("modal-box");
          const file = box.querySelector("#f_zip").files[0];
          if (!file) {
            fieldError(box, "f_zip", "zipファイルを選んでください");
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
    showToast("開いているプロジェクトがありません", "error");
    return;
  }
  const project = state.project;
  showToast(`プロジェクト「${project.name}」を書き出しています...`, "info");
  try {
    const res = await rawApiFetch(`/projects/${project.project_id}/export`);
    const folder = project.path.split(/[\\/]/).filter(Boolean).pop() || "project";
    await saveBlobToFile(
      await res.blob(),
      `${folder}.zip`,
      { description: "Project archive", accept: { "application/zip": [".zip"] } },
      "別のPCではProject > Import Project...で取り込めます"
    );
  } catch (e) {
    showApiError(e);
  }
}
