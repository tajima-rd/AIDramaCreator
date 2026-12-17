"use strict";
/*
 * <term-editor-panel> — Edit > Term Editor(TreeのProject > Term Dictionary)が開く、用語辞書のパネル(docs/architecture.md 13節)。
 * プロジェクトの見出し(架空の地名・物等)と、言語ごとの表記・表記の読みを編集する。全作品に一律で効く。
 * 作品モデルの版の外にあり、Saveですぐに保存する(Save Versionは無い)。
 *
 * - 左: 見出しの一覧(種類・文字で絞り込む)とAdd
 * - 右: 見出しの種類・説明(生成AIに渡す)・メモ(渡さない)、表記(言語・表記・代表)と表記ごとの読み(書き方・読み・既定・文脈)
 *   表記が同じほかの見出し(同形異義語)があれば知らせる
 * - 本文の上の行(Dramaturgy EditorのScenesタブと同じ形): Collect from Script...・Export CSV・Import CSV...・Import from Project...
 *   - Collect from Script: 作品の台本から生成AIが固有名詞と思われる言葉を拾い、候補の一覧を見せる。行ごとに種類・読み・説明を直して
 *     Apply、残りをまとめてApply All(辞書に載っている言葉・台本に無い言葉はサーバーが外す)
 *   - 取り込みは、見出しごとの状態を見せて確かめてから反映する。表記が同じ見出しは、取り込む側で上書き・今のまま・両方残すから選ぶ
 * t/apiFetch/rawApiFetch/state/ApiError/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/escapeAttr/
 * iconLabel/iconSvg/iconOnlyAttrs/masterWithBar/languageOptionLabel/setButtonLabel/buttonLabel/findEditorDraftをグローバル利用する。
 */

const TE_NEW = "__new__";

// 見出しの種類・読みの書き方の表示名(キーはリテラルで書く。i18n.js)
function teKindLabel(kind) {
  const labels = {
    place: t("term.kind.place"),
    person: t("term.kind.person"),
    organization: t("term.kind.organization"),
    item: t("term.kind.item"),
    creature: t("term.kind.creature"),
    event: t("term.kind.event"),
    concept: t("term.kind.concept"),
    other: t("term.kind.other"),
  };
  return labels[kind] || kind;
}
function teSchemeLabel(scheme) {
  const labels = {
    kana: t("term.scheme.kana"),
    romaji: t("term.scheme.romaji"),
    ipa: t("term.scheme.ipa"),
    pinyin: t("term.scheme.pinyin"),
    jyutping: t("term.scheme.jyutping"),
    hangul: t("term.scheme.hangul"),
    respelling: t("term.scheme.respelling"),
  };
  return labels[scheme] || scheme;
}
function teStatusLabel(status) {
  const labels = {
    add: t("term.import.status.add"),
    update: t("term.import.status.update"),
    unchanged: t("term.import.status.unchanged"),
    conflict: t("term.import.status.conflict"),
  };
  return labels[status] || status;
}

// 言語ごとの既定の読みの書き方(新しい読みの初期値)
const TE_DEFAULT_SCHEME = { ja: "kana", "zh-CN": "pinyin", "zh-TW": "pinyin", ko: "hangul" };

// 見出しの代表の表記(画面の一覧・取り込みの表で使う)。言語の並びは作品の言語の一覧の順
function teHeadline(term) {
  const preferred = (term.forms || []).filter((f) => f.is_preferred);
  const first = preferred[0] || (term.forms || [])[0];
  return first ? first.text : t("term.noName");
}
function teSubline(term) {
  const forms = term.forms || [];
  const head = forms.find((f) => f.is_preferred) || forms[0];
  const reading = head && (head.readings || []).find((r) => r.is_default);
  const others = forms.filter((f) => f.is_preferred && f !== head).map((f) => f.text);
  return [teKindLabel(term.kind), reading ? reading.text : "", ...others].filter(Boolean).join(" · ");
}

// 台本から集めた、用語の候補(projectId → {language, rows, registered, warnings, title, note})。ページを閉じるまで残す
const termCandidates = new Map();

customElements.define(
  "term-editor-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.terms = [];
      this.kinds = [];
      this.schemes = [];
      this.languages = []; // [{code, name, label}]
      this.selectedId = null; // TE_NEWなら新しい見出し
      this.form = null; // 編集中の見出し(TermInfoの写し)
      this.filterKind = "";
      this.filterText = "";
      this.collectDramaturgyId = null; // Collect from Scriptで前に選んだ作品
    }

    connectedCallback() {
      this.innerHTML = `
        <div class="panel-header" id="te-header"></div>
        <div class="panel-body" id="te-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
      `;
    }

    async load(projectId) {
      this.projectId = projectId;
      try {
        if (!this.languages.length) this.languages = (await apiFetch("/languages")).languages || [];
        await this.reload();
      } catch (e) {
        showApiError(e);
      }
    }

    async reload() {
      const result = await apiFetch(`/projects/${this.projectId}/terms`);
      this.terms = result.terms || [];
      this.kinds = result.kinds || [];
      this.schemes = result.schemes || [];
      if (this.selectedId && this.selectedId !== TE_NEW && !this.termById(this.selectedId)) this.selectedId = null;
      // 収集・取り込みの後に読み直しても、編集中の見出しの入力は残す
      const detail = this.querySelector("#te-detail");
      if (this.form && detail && detail.querySelector("#te_kind") && UnsavedInput.dirty()) {
        this.collect(detail);
        UnsavedInput.mark();
      }
      this.render();
    }

    termById(id) {
      return this.terms.find((x) => x.id === id) || null;
    }

    base() {
      return `/projects/${this.projectId}/terms`;
    }

    // ---------------------------------------------------------------
    // 枠
    // ---------------------------------------------------------------

    render() {
      this.renderHeader();
      this.renderBody();
    }

    // ヘッダーは題だけ。操作のボタンは、Dramaturgy EditorのScenesタブと同じく本文の上の行に並べる
    renderHeader() {
      const header = this.querySelector("#te-header");
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">${escapeHtml(t("term.title"))}</span>
        </div>
      `;
    }

    renderBody() {
      const body = this.querySelector("#te-body");
      body.innerHTML = `
        <div class="script-csv-bar">
          <button type="button" class="btn btn-primary" id="te_collect" title="${escapeAttr(t("term.collect.buttonTitle"))}">${iconLabel("ai_all", escapeHtml(`${t("term.collect.button")}...`))}</button>
          <span id="te-candidates-button"></span>
          <button type="button" class="btn" id="te_export">${iconLabel("export", escapeHtml(t("term.exportCsv")))}</button>
          <button type="button" class="btn" id="te_import_csv">${iconLabel("import", escapeHtml(`${t("term.importCsv")}...`))}</button>
          <button type="button" class="btn" id="te_import_project">${iconLabel("import", escapeHtml(`${t("term.importFromProject")}...`))}</button>
          <span class="field-hint">${escapeHtml(t("term.barHint"))}</span>
        </div>
        <div class="panel-master-detail panel-master-detail--fill">
          <div class="panel-master" id="te-master"></div>
          <div class="panel-detail" id="te-detail"></div>
        </div>
      `;
      body.querySelector("#te_collect").addEventListener("click", () => this.chooseScript());
      this.drawCandidatesButton();
      body.querySelector("#te_export").addEventListener("click", () => this.exportCsv());
      body.querySelector("#te_import_csv").addEventListener("click", () => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".csv,text/csv";
        input.addEventListener("change", () => {
          if (input.files[0]) this.importCsv(input.files[0]);
        });
        input.click();
      });
      body.querySelector("#te_import_project").addEventListener("click", () => this.chooseProject());
      this.renderMaster(body.querySelector("#te-master"));
      this.renderDetail(body.querySelector("#te-detail"));
    }

    // 見出しが一覧の絞り込みに合うか(文字は表記・読みのどれかに含まれれば合う)
    matches(term) {
      if (this.filterKind && term.kind !== this.filterKind) return false;
      const q = this.filterText.trim().toLowerCase();
      if (!q) return true;
      return (term.forms || []).some(
        (f) => f.text.toLowerCase().includes(q) || (f.readings || []).some((r) => r.text.toLowerCase().includes(q))
      );
    }

    renderMaster(master) {
      const { list, bar } = masterWithBar(master, "te-master");
      const filter = document.createElement("div");
      filter.className = "te-filter";
      const kindOptions = [
        `<option value="">${escapeHtml(t("term.allKinds"))}</option>`,
        ...this.kinds.map((k) => `<option value="${escapeAttr(k)}" ${k === this.filterKind ? "selected" : ""}>${escapeHtml(teKindLabel(k))}</option>`),
      ].join("");
      filter.innerHTML = `
        <select id="te_filter_kind">${kindOptions}</select>
        <input type="search" id="te_filter_text" placeholder="${escapeAttr(t("term.searchPlaceholder"))}" value="${escapeAttr(this.filterText)}">`;
      master.insertBefore(filter, list);
      filter.querySelector("#te_filter_kind").addEventListener("change", (ev) => {
        this.filterKind = ev.target.value;
        this.renderMasterList(list);
      });
      filter.querySelector("#te_filter_text").addEventListener("input", (ev) => {
        this.filterText = ev.target.value;
        this.renderMasterList(list);
      });
      this.renderMasterList(list);
      const add = document.createElement("button");
      add.type = "button";
      add.className = "btn";
      add.innerHTML = iconLabel("add", escapeHtml(t("term.addTerm")));
      add.addEventListener("click", () => this.select(TE_NEW));
      bar.appendChild(add);
    }

    renderMasterList(list) {
      list.innerHTML = "";
      const items = this.terms.filter((x) => this.matches(x));
      if (!items.length) {
        list.innerHTML = `<div class="panel-master-empty">${escapeHtml(this.terms.length ? t("term.noMatch") : t("term.noTerms"))}</div>`;
        return;
      }
      for (const term of items) {
        const item = document.createElement("div");
        item.className = "panel-master-item" + (term.id === this.selectedId ? " selected" : "");
        item.innerHTML = `<div class="item-alias">${escapeHtml(teHeadline(term))}</div><div class="item-name">${escapeHtml(teSubline(term) || " ")}</div>`;
        item.addEventListener("click", () => this.select(term.id));
        list.appendChild(item);
      }
    }

    select(id) {
      UnsavedInput.clear();
      this.selectedId = id;
      const term = id === TE_NEW ? null : this.termById(id);
      this.form = term
        ? JSON.parse(JSON.stringify(term))
        : { kind: this.filterKind || "item", description: "", note: "", forms: [this.newForm(this.defaultLanguage())] };
      this.renderBody();
    }

    defaultLanguage() {
      return (this.languages[0] && this.languages[0].code) || "ja";
    }

    newForm(language) {
      return { language, text: "", is_preferred: false, readings: [] };
    }

    newReading(language) {
      const scheme = TE_DEFAULT_SCHEME[language] || "respelling";
      return { scheme: this.schemes.includes(scheme) ? scheme : this.schemes[0], text: "", is_default: false, context: "", accent: null };
    }

    // ---------------------------------------------------------------
    // 詳細
    // ---------------------------------------------------------------

    renderDetail(detail) {
      if (!this.selectedId || !this.form) {
        detail.innerHTML = `<p class="placeholder">${escapeHtml(t("term.selectHint"))}</p>`;
        return;
      }
      const isNew = this.selectedId === TE_NEW;
      const f = this.form;
      const kindOptions = this.kinds
        .map((k) => `<option value="${escapeAttr(k)}" ${k === f.kind ? "selected" : ""}>${escapeHtml(teKindLabel(k))}</option>`)
        .join("");
      const languageOptions = (current) =>
        this.languages
          .map((l) => `<option value="${escapeAttr(l.code)}" ${l.code === current ? "selected" : ""}>${escapeHtml(languageOptionLabel(l.code, l.name))}</option>`)
          .join("");
      const schemeOptions = (current) =>
        this.schemes.map((s) => `<option value="${escapeAttr(s)}" ${s === current ? "selected" : ""}>${escapeHtml(teSchemeLabel(s))}</option>`).join("");
      const formsHtml = f.forms
        .map((form, i) => {
          const readings = (form.readings || [])
            .map(
              (r, j) => `
            <tr class="te-reading" data-form="${i}" data-reading="${j}">
              <td><select class="te-r-scheme">${schemeOptions(r.scheme)}</select></td>
              <td><input type="text" class="te-r-text" value="${escapeAttr(r.text || "")}"></td>
              <td class="te-center"><input type="radio" class="te-r-default" name="te_default_${i}" ${r.is_default ? "checked" : ""} ${iconOnlyAttrs(t("term.reading.default"))}></td>
              <td><input type="text" class="te-r-context" value="${escapeAttr(r.context || "")}" placeholder="${escapeAttr(t("term.reading.contextPlaceholder"))}"></td>
              <td class="te-center"><button type="button" class="btn btn-icon" data-action="remove-reading" data-form="${i}" data-reading="${j}" ${iconOnlyAttrs(t("term.reading.remove"))}>${iconSvg("delete")}</button></td>
            </tr>`
            )
            .join("");
          return `
          <div class="agent-task te-form" data-form="${i}">
            <div class="panel-form-row te-form-row">
              <div class="field" style="flex: 0 0 220px"><label>${escapeHtml(t("term.form.language"))}</label><select class="te-f-language">${languageOptions(form.language)}</select></div>
              <div class="field"><label>${escapeHtml(t("term.form.text"))}</label><input type="text" class="te-f-text" value="${escapeAttr(form.text || "")}"></div>
              <label class="te-preferred"><input type="checkbox" class="te-f-preferred" ${form.is_preferred ? "checked" : ""}> ${escapeHtml(t("term.form.preferred"))}</label>
              <button type="button" class="btn btn-icon" data-action="remove-form" data-form="${i}" ${iconOnlyAttrs(t("term.form.remove"))}>${iconSvg("delete")}</button>
            </div>
            ${this.homographHint(form)}
            ${
              readings
                ? `<table class="attr-table te-readings"><thead><tr>
                    <th style="width: 160px">${escapeHtml(t("term.reading.scheme"))}</th><th>${escapeHtml(t("term.reading.text"))}</th>
                    <th style="width: 56px">${escapeHtml(t("term.reading.default"))}</th><th>${escapeHtml(t("term.reading.context"))}</th><th style="width: 40px"></th>
                  </tr></thead><tbody>${readings}</tbody></table>`
                : ""
            }
            <div><button type="button" class="btn" data-action="add-reading" data-form="${i}">${iconLabel("add", escapeHtml(t("term.reading.add")))}</button></div>
          </div>`;
        })
        .join("");
      const term = isNew ? null : this.termById(this.selectedId);
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(isNew ? t("term.newTerm") : teHeadline(term))}</div>
        <div class="panel-form panel-form--wide">
          ${isNew ? "" : `<div class="panel-readonly-id">ID: ${escapeHtml(term.id)}</div>`}
          <div class="field"><label for="te_kind">${escapeHtml(t("term.field.kind"))}</label><select id="te_kind">${kindOptions}</select></div>
          <div class="field">
            <label for="te_description">${escapeHtml(t("term.field.description"))}</label>
            <textarea id="te_description" class="prose">${escapeHtml(f.description || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("term.field.descriptionHint"))}</div>
          </div>
          <div class="field">
            <label for="te_note">${escapeHtml(t("term.field.note"))}</label>
            <textarea id="te_note" class="prose">${escapeHtml(f.note || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("term.field.noteHint"))}</div>
          </div>
          <div class="panel-section-title">${escapeHtml(t("term.form.title"))}</div>
          <div class="field-hint">${escapeHtml(t("term.form.hint"))}</div>
          ${formsHtml || `<p class="field-hint">${escapeHtml(t("term.form.none"))}</p>`}
          <div><button type="button" class="btn" data-action="add-form">${iconLabel("add", escapeHtml(t("term.form.add")))}</button></div>
          <div class="field-error" id="err_te_form"></div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" data-action="save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            ${isNew ? `<button type="button" class="btn" data-action="cancel-new">${escapeHtml(t("common.button.cancel"))}</button>` : `<button type="button" class="btn btn-danger" data-action="delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>`}
          </div>
        </div>
      `;
      detail.querySelectorAll("[data-action]").forEach((btn) => btn.addEventListener("click", (ev) => this.onAction(detail, ev.currentTarget)));
    }

    // 同じ言語・同じ表記のほかの見出し(同形異義語)があれば知らせる
    homographHint(form) {
      const text = (form.text || "").trim();
      if (!text) return "";
      const others = this.terms.filter(
        (x) => x.id !== this.selectedId && (x.forms || []).some((g) => g.language === form.language && g.text === text)
      );
      if (!others.length) return "";
      return `<div class="field-hint te-homograph">${escapeHtml(t("term.form.homograph", { count: others.length, kinds: others.map((x) => teKindLabel(x.kind)).join(t("common.listSeparator")) }))}</div>`;
    }

    // 画面の入力をthis.formに読む(行の追加・削除・保存の前)
    collect(detail) {
      const f = this.form;
      f.kind = detail.querySelector("#te_kind").value;
      f.description = detail.querySelector("#te_description").value;
      f.note = detail.querySelector("#te_note").value;
      detail.querySelectorAll(".te-form").forEach((box) => {
        const form = f.forms[Number(box.dataset.form)];
        form.language = box.querySelector(".te-f-language").value;
        form.text = box.querySelector(".te-f-text").value;
        form.is_preferred = box.querySelector(".te-f-preferred").checked;
        box.querySelectorAll(".te-reading").forEach((row) => {
          const reading = form.readings[Number(row.dataset.reading)];
          reading.scheme = row.querySelector(".te-r-scheme").value;
          reading.text = row.querySelector(".te-r-text").value;
          reading.is_default = row.querySelector(".te-r-default").checked;
          reading.context = row.querySelector(".te-r-context").value;
        });
      });
    }

    async onAction(detail, button) {
      const action = button.dataset.action;
      this.collect(detail);
      const i = Number(button.dataset.form);
      if (action === "save") {
        await this.withBusy(button, () => this.save(detail));
        return;
      }
      if (action === "delete") return this.remove();
      if (action !== "cancel-new") UnsavedInput.mark();
      if (action === "cancel-new") {
        UnsavedInput.clear();
        this.selectedId = null;
        this.form = null;
      } else if (action === "add-form") {
        const used = new Set(this.form.forms.map((x) => x.language));
        const next = this.languages.find((l) => !used.has(l.code));
        this.form.forms.push(this.newForm(next ? next.code : this.defaultLanguage()));
      } else if (action === "remove-form") {
        this.form.forms.splice(i, 1);
      } else if (action === "add-reading") {
        this.form.forms[i].readings.push(this.newReading(this.form.forms[i].language));
      } else if (action === "remove-reading") {
        this.form.forms[i].readings.splice(Number(button.dataset.reading), 1);
      }
      this.renderBody();
    }

    async withBusy(button, fn) {
      const original = buttonLabel(button);
      button.disabled = true;
      setButtonLabel(button, t("common.saving"));
      try {
        await fn();
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          setButtonLabel(button, original);
        }
      }
    }

    // 空の読み・空の表記の行は送らない(入れかけて消し忘れた行で保存を断らない)
    payload() {
      const f = this.form;
      return {
        kind: f.kind,
        description: f.description,
        note: f.note,
        forms: f.forms
          .filter((form) => (form.text || "").trim())
          .map((form) => ({
            language: form.language,
            text: form.text,
            is_preferred: !!form.is_preferred,
            readings: (form.readings || [])
              .filter((r) => (r.text || "").trim())
              .map((r) => ({ scheme: r.scheme, text: r.text, is_default: !!r.is_default, context: r.context || null, accent: r.accent || null })),
          })),
      };
    }

    async save(detail) {
      const error = detail.querySelector("#err_te_form");
      error.textContent = "";
      const isNew = this.selectedId === TE_NEW;
      try {
        const saved = await apiFetch(isNew ? this.base() : `${this.base()}/${this.selectedId}`, {
          method: isNew ? "POST" : "PUT",
          bodyObj: this.payload(),
        });
        showToast(t("common.toast.saved"), "ok");
        this.selectedId = saved.id;
        await this.reload();
        this.select(saved.id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 400) error.textContent = e.detail;
        else showApiError(e);
      }
    }

    async remove() {
      const term = this.termById(this.selectedId);
      if (!term || !confirm(t("term.confirmDelete", { name: teHeadline(term) }))) return;
      try {
        await apiFetch(`${this.base()}/${term.id}`, { method: "DELETE" });
        this.selectedId = null;
        this.form = null;
        UnsavedInput.clear();
        await this.reload();
        showToast(t("term.deleted"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // ---------------------------------------------------------------
    // CSV・別のプロジェクト
    // ---------------------------------------------------------------

    async exportCsv() {
      try {
        const res = await rawApiFetch(`${this.base()}/csv`);
        const name = ((state.project && state.project.name) || "terms").replace(/[\\/:*?"<>|]/g, "_");
        await saveBlobToFile(await res.blob(), `${name}_terms.csv`, { description: "CSV", accept: { "text/csv": [".csv"] } });
      } catch (e) {
        showApiError(e);
      }
    }

    async importCsv(file) {
      try {
        const content = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        await this.previewImport({ source: "csv", content_base64: content }, file.name);
      } catch (e) {
        this.showImportError(e);
      }
    }

    async chooseProject() {
      try {
        const projects = ((await apiFetch("/projects")).projects || []).filter((p) => p.project_id !== this.projectId);
        if (!projects.length) {
          showToast(t("term.import.noOtherProjects"), "info");
          return;
        }
        const options = projects
          .map((p) => `<option value="${escapeAttr(p.project_id)}">${escapeHtml(p.name)} — ${escapeHtml(p.path)}</option>`)
          .join("");
        openModal({
          title: escapeHtml(t("term.importFromProject")),
          bodyHtml: `
            <div class="field">
              <label for="te_source_project">${escapeHtml(t("term.import.sourceProject"))}</label>
              <select id="te_source_project">${options}</select>
              <div class="field-hint">${escapeHtml(t("term.import.sourceProjectHint"))}</div>
            </div>`,
          buttons: [
            { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
            {
              label: escapeHtml(`${t("common.button.next")}...`),
              primary: true,
              onClick: async () => {
                const select = document.getElementById("te_source_project");
                const project = projects.find((p) => p.project_id === select.value);
                try {
                  await this.previewImport({ source: "project", source_project_id: select.value }, project ? project.name : "");
                } catch (e) {
                  this.showImportError(e);
                }
              },
            },
          ],
        });
      } catch (e) {
        showApiError(e);
      }
    }

    showImportError(e) {
      if (!(e instanceof ApiError) || e.status !== 400) {
        showApiError(e);
        return;
      }
      // CSVの誤りは行の番号つきで長くなるので、トーストではなくダイアログに出す
      openModal({
        title: escapeHtml(t("term.import.title")),
        bodyHtml: `<div class="script-csv-result script-csv-error">${escapeHtml(e.detail)}</div>`,
        buttons: [{ label: escapeHtml(t("common.button.close")), primary: true, onClick: closeModal }],
      });
    }

    // ---------------------------------------------------------------
    // 台本からの収集(Collect from Script)
    // ---------------------------------------------------------------

    // 台本を読む作品と範囲(幕)を選ぶ。Dramaturgy Editorの編集用の下書きがあればその台本(まだ確定していない台詞も)、無ければ確定した作品モデル
    async chooseScript() {
      if (AiJob.busy()) return; // 生成AIの処理は同時に1つだけ
      let draft = null;
      let model = null;
      try {
        draft = (await findEditorDraft(this.projectId)).draft;
        model = draft
          ? await apiFetch(`/projects/${this.projectId}/drama-drafts/${draft.draft_id}/content`)
          : await apiFetch(`/projects/${this.projectId}/drama-model`);
      } catch (e) {
        showApiError(e);
        return;
      }
      const works = (model && model.dramaturgies) || [];
      if (!works.length) {
        showToast(t("term.collect.noWorks"), "info");
        return;
      }
      const chosen = works.some((d) => d.id === this.collectDramaturgyId) ? this.collectDramaturgyId : works[0].id;
      const workOptions = works
        .map((d) => `<option value="${escapeAttr(d.id)}" ${d.id === chosen ? "selected" : ""}>${escapeHtml(d.title || t("common.untitled"))}</option>`)
        .join("");
      const sortedActs = (work) => [...(work.acts || [])].sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
      // 読むシーン(台詞のあるシーン。幕・シーンの順)。actIdが空なら全部の幕
      const targetScenes = (work, actId) =>
        sortedActs(work)
          .filter((act) => !actId || act.id === actId)
          .flatMap((act) =>
            [...(act.scenes || [])]
              .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
              .filter((scene) => ((scene.script && scene.script.lines) || []).length)
              .map((scene) => ({
                id: scene.id,
                label: `${(act.order ?? 0) + 1}-${(scene.order ?? 0) + 1}${scene.title ? ` ${scene.title}` : ""}`,
              }))
          );
      openModal({
        title: escapeHtml(t("term.collect.title")),
        bodyHtml: `
          <div class="field">
            <label for="te_collect_work">${escapeHtml(t("term.collect.work"))}</label>
            <select id="te_collect_work">${workOptions}</select>
            <div class="field-hint">${escapeHtml(draft ? t("term.collect.fromDraft") : t("term.collect.fromVersion"))}</div>
          </div>
          <div class="field">
            <label for="te_collect_act">${escapeHtml(t("term.collect.range"))}</label>
            <select id="te_collect_act"></select>
          </div>
          <div class="field-hint" id="te_collect_count"></div>
          <div class="field-hint">${escapeHtml(t("term.collect.aiHint"))}</div>`,
        onMount: (box) => {
          const workSelect = box.querySelector("#te_collect_work");
          const actSelect = box.querySelector("#te_collect_act");
          const run = box.querySelector(".modal-footer .btn-primary");
          const showCount = () => {
            const work = works.find((d) => d.id === workSelect.value);
            const count = targetScenes(work, actSelect.value).length;
            box.querySelector("#te_collect_count").textContent = t("term.collect.sceneCount", { count });
            run.disabled = !count;
          };
          const fillActs = () => {
            const work = works.find((d) => d.id === workSelect.value);
            actSelect.innerHTML = [
              `<option value="">${escapeHtml(t("term.collect.allActs"))}</option>`,
              ...sortedActs(work).map(
                (act) => `<option value="${escapeAttr(act.id)}">${escapeHtml(t("term.collect.actOption", { act: (act.order ?? 0) + 1 }))}${act.title ? ` ${escapeHtml(act.title)}` : ""}</option>`
              ),
            ].join("");
            showCount();
          };
          workSelect.addEventListener("change", fillActs);
          actSelect.addEventListener("change", showCount);
          fillActs();
        },
        buttons: [
          { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
          {
            label: escapeHtml(t("term.collect.run")),
            icon: "ai_all",
            primary: true,
            onClick: () => {
              const dramaturgyId = document.getElementById("te_collect_work").value;
              const work = works.find((d) => d.id === dramaturgyId);
              const scenes = targetScenes(work, document.getElementById("te_collect_act").value);
              if (!scenes.length) return;
              this.collectDramaturgyId = dramaturgyId;
              this.runCollection(work, scenes, draft);
            },
          },
        ],
      });
    }

    // シーンを1つずつ順に読む(1回の依頼=1シーン。AiJob: 画面を離れても続き、上の帯で止められる)。失敗したシーンは注意に残して先へ進む。
    // 集めた候補はtermCandidatesに残し、このパネルを出していて入力の途中でなければ、一覧を開く
    async runCollection(work, scenes, draft) {
      const projectId = this.projectId;
      const job = AiJob.begin({
        projectId, dramaturgyId: work.id, title: work.title || "", total: scenes.length,
        label: (j) => t("term.collect.progress", { done: j.index + 1, total: j.total, label: j.scene }),
      });
      closeModal();
      if (!job) return;
      const merged = new Map(); // 表記 → 候補(出てくるシーン・回数は足し合わせる)
      const registered = new Set();
      const warnings = [];
      let language = work.input_language || "";
      let read = 0;
      let failuresInRow = 0;
      for (const [i, scene] of scenes.entries()) {
        if (job.stop) break;
        AiJob.step(job, i, scene.label);
        try {
          const result = await AiJob.call(job, () =>
            apiFetch(`/projects/${projectId}/terms/extract`, {
              method: "POST",
              bodyObj: { dramaturgy_id: work.id, scene_id: scene.id, draft_id: draft ? draft.draft_id : null },
            })
          );
          language = result.language;
          (result.registered || []).forEach((x) => registered.add(x));
          warnings.push(...(result.warnings || []));
          for (const c of result.candidates || []) {
            const known = merged.get(c.text);
            if (known) {
              known.scenes.push(...c.scenes);
              known.occurrences += c.occurrences;
            } else merged.set(c.text, { ...c, scenes: [...c.scenes] });
          }
          failuresInRow = 0;
        } catch (e) {
          warnings.push(t("term.collect.sceneFailed", { label: scene.label, detail: e.detail || e.message || String(e) }));
          failuresInRow += 1;
          if (AiJob.hopeless(e, failuresInRow)) {
            warnings.push(t("term.collect.aborted"));
            read = i + 1;
            break;
          }
        }
        read = i + 1;
      }
      const note = read < scenes.length ? t("term.collect.partial", { done: read, total: scenes.length }) : "";
      const rows = [...merged.values()].map((c) => ({ ...c, state: "pending", error: "" }));
      const found = { language, rows, registered: [...registered], warnings, title: work.title || "", note };
      const panel = openedPanel("term-editor-panel");
      const shown = !!panel && panel.projectId === projectId;
      if (!rows.length) {
        const none = t("term.collect.none", { title: found.title, registered: found.registered.length });
        showToast([none, note, ...warnings].filter(Boolean).join("\n"), warnings.length || note ? "warn" : "info");
      } else {
        termCandidates.set(projectId, found);
        showToast([t("term.collect.found", { count: rows.length }), note].filter(Boolean).join("\n"), warnings.length || note ? "warn" : "ok");
      }
      AiJob.end(job);
      if (!shown || !rows.length) return;
      panel.drawCandidatesButton();
      if (!UnsavedInput.dirty() && document.getElementById("modal-backdrop").hidden) panel.showCandidates();
    }

    // まだ反映していない候補があれば、一覧を開くボタンを出す
    drawCandidatesButton() {
      const box = this.querySelector("#te-candidates-button");
      const found = termCandidates.get(this.projectId);
      const left = found ? found.rows.filter((c) => c.state === "pending").length : 0;
      if (!box) return;
      box.innerHTML = left ? `<button type="button" class="btn btn-primary" id="te_candidates">${iconLabel("check", escapeHtml(t("term.collect.review", { count: left })))}</button>` : "";
      if (left) box.querySelector("#te_candidates").addEventListener("click", () => this.showCandidates());
    }

    // 候補の一覧。行ごとに種類・読み・説明を直してApply、残りをまとめてApply All。外した行はApply Allの対象にしない。
    // 閉じても残り、すべて反映するか外すまで開き直せる
    showCandidates() {
      const { language, rows, registered, warnings, title: workTitle, note } = termCandidates.get(this.projectId);
      const kindOptions = (current) =>
        this.kinds.map((k) => `<option value="${escapeAttr(k)}" ${k === current ? "selected" : ""}>${escapeHtml(teKindLabel(k))}</option>`).join("");
      const rowHtml = (c, i) => {
        const done = c.state === "applied";
        const off = c.state === "applied" || c.state === "dismissed";
        // シーンが多い言葉は、最初の3つと残りの数だけ書く
        const shown = c.scenes.slice(0, 3).join(t("common.listSeparator"));
        const scenesText = c.scenes.length > 3 ? t("term.collect.moreScenes", { scenes: shown, rest: c.scenes.length - 3 }) : shown;
        const where = t("term.collect.where", { count: c.occurrences, scenes: scenesText });
        const actions = done
          ? `<span class="te-cand-state">${escapeHtml(t("term.collect.applied"))}</span>`
          : c.state === "dismissed"
            ? `<button type="button" class="btn" data-cand="restore" data-index="${i}">${escapeHtml(t("term.collect.restore"))}</button>`
            : `<button type="button" class="btn" data-cand="apply" data-index="${i}">${iconLabel("check", escapeHtml(t("common.button.apply")))}</button>
               <button type="button" class="btn btn-icon" data-cand="dismiss" data-index="${i}" ${iconOnlyAttrs(t("term.collect.dismiss"))}>${iconSvg("delete")}</button>`;
        return `<tr class="te-cand${off ? " te-cand--off" : ""}" data-index="${i}">
          <td><div class="te-cand-text">${escapeHtml(c.text)}</div><div class="field-hint">${escapeHtml(where)}</div></td>
          <td><select class="te-c-kind" ${off ? "disabled" : ""}>${kindOptions(c.kind)}</select></td>
          <td><input type="text" class="te-c-reading" value="${escapeAttr(c.reading || "")}" title="${escapeAttr(teSchemeLabel(c.scheme))}" ${off ? "disabled" : ""}></td>
          <td><input type="text" class="te-c-description" value="${escapeAttr(c.description || "")}" ${off ? "disabled" : ""}></td>
          <td class="te-cand-actions">${actions}${c.error ? `<div class="field-error">${escapeHtml(c.error)}</div>` : ""}</td>
        </tr>`;
      };
      let busy = false;
      openModal({
        closeOnBackdrop: false, // 集めた候補を、枠の外のクリックで失わないように
        title: escapeHtml(t("term.collect.title")),
        bodyHtml: `
          <div>${escapeHtml(t("term.collect.summary", { title: workTitle, count: rows.length, registered: registered.length }))}</div>
          ${note ? `<div class="field-hint field-warning">${escapeHtml(note)}</div>` : ""}
          ${registered.length ? `<div class="field-hint">${escapeHtml(t("term.collect.registered", { terms: registered.join(t("common.listSeparator")) }))}</div>` : ""}
          ${warnings.map((w) => `<div class="field-hint te-homograph">${escapeHtml(w)}</div>`).join("")}
          <div class="mi-table-wrap"><table class="attr-table te-candidates">
            <thead><tr>
              <th>${escapeHtml(t("term.collect.column.term"))}</th>
              <th style="width: 130px">${escapeHtml(t("term.field.kind"))}</th>
              <th style="width: 160px">${escapeHtml(t("term.collect.column.reading", { scheme: teSchemeLabel((rows[0] || {}).scheme) }))}</th>
              <th>${escapeHtml(t("term.field.description"))}</th>
              <th style="width: 130px"></th>
            </tr></thead>
            <tbody></tbody>
          </table></div>`,
        onMount: (box) => {
          const tbody = box.querySelector(".te-candidates tbody");
          const applyAll = box.querySelector(".modal-footer .btn-primary");
          // 画面の入力を行に読む(描き直す前に)
          const collect = () =>
            tbody.querySelectorAll("tr.te-cand").forEach((tr) => {
              const c = rows[Number(tr.dataset.index)];
              if (c.state === "applied" || c.state === "dismissed") return;
              c.kind = tr.querySelector(".te-c-kind").value;
              c.reading = tr.querySelector(".te-c-reading").value;
              c.description = tr.querySelector(".te-c-description").value;
            });
          this.collectCandidates = collect; // 閉じるときに、直した内容を残す
          const draw = () => {
            tbody.innerHTML = rows.map(rowHtml).join("");
            const left = rows.filter((c) => c.state === "pending").length;
            applyAll.disabled = busy || !left;
            setButtonLabel(applyAll, left ? `${t("term.collect.applyAll")} (${left})` : t("term.collect.applyAll"));
          };
          tbody.addEventListener("click", async (ev) => {
            const button = ev.target.closest("[data-cand]");
            if (!button || busy) return;
            collect();
            const c = rows[Number(button.dataset.index)];
            const action = button.dataset.cand;
            if (action === "dismiss") c.state = "dismissed";
            else if (action === "restore") c.state = "pending";
            else if (action === "apply") {
              busy = true;
              button.disabled = true;
              await this.applyCandidate(c, language);
              busy = false;
              await this.reload();
            }
            if (box.isConnected) draw();
          });
          this.applyAllCandidates = async () => {
            if (busy) return;
            collect();
            busy = true;
            applyAll.disabled = true;
            setButtonLabel(applyAll, t("common.saving"));
            const targets = rows.filter((c) => c.state === "pending");
            for (const c of targets) await this.applyCandidate(c, language);
            busy = false;
            await this.reload();
            const added = targets.filter((c) => c.state === "applied").length;
            showToast(t("term.collect.appliedAll", { count: added }), added === targets.length ? "ok" : "warn");
            if (box.isConnected) draw();
          };
          draw();
        },
        buttons: [
          {
            label: escapeHtml(t("common.button.close")),
            onClick: () => {
              this.collectCandidates();
              closeModal();
              this.drawCandidatesButton();
            },
          },
          { label: escapeHtml(t("term.collect.applyAll")), icon: "check", primary: true, onClick: () => this.applyAllCandidates() },
        ],
      });
    }

    // 候補1つを見出しとして保存する(台本の言語の代表の表記と、読みがあれば既定の読み)。結果はc.state・c.errorに残す
    async applyCandidate(c, language) {
      const reading = (c.reading || "").trim();
      try {
        await apiFetch(this.base(), {
          method: "POST",
          bodyObj: {
            kind: c.kind,
            description: (c.description || "").trim() || null,
            note: null,
            forms: [
              {
                language,
                text: c.text,
                is_preferred: true,
                readings: reading ? [{ scheme: c.scheme, text: reading, is_default: true, context: null, accent: null }] : [],
              },
            ],
          },
        });
        c.state = "applied";
        c.error = "";
      } catch (e) {
        c.state = "pending";
        c.error = e instanceof ApiError ? e.detail : String(e);
      }
    }

    // 見出しごとの状態を見せ、表記が同じ見出しの扱いを選んでから反映する
    async previewImport(request, sourceName) {
      const preview = await apiFetch(`${this.base()}/import`, { method: "POST", bodyObj: { ...request, apply: false } });
      const items = preview.items || [];
      const changed = items.filter((i) => i.status !== "unchanged");
      if (!changed.length) {
        closeModal();
        showToast(t("term.import.nothing", { source: sourceName }), "info");
        return;
      }
      const conflicts = items.filter((i) => i.status === "conflict");
      const counts = (status) => items.filter((i) => i.status === status).length;
      const rows = changed
        .map((item, n) => {
          const choice =
            item.status === "conflict"
              ? ["incoming", "existing", "both"]
                  .map(
                    (r) =>
                      `<label class="te-choice"><input type="radio" name="te_res_${n}" value="${r}" data-key="${escapeAttr(item.key)}"> ${escapeHtml(
                        { incoming: t("term.import.resolution.incoming"), existing: t("term.import.resolution.existing"), both: t("term.import.resolution.both") }[r]
                      )}</label>`
                  )
                  .join("")
              : "";
          return `<tr>
            <td>${escapeHtml(teStatusLabel(item.status))}</td>
            <td>${escapeHtml(teHeadline(item.term))}<div class="field-hint">${escapeHtml(teSubline(item.term))}</div></td>
            <td>${item.existing ? `${escapeHtml(teHeadline(item.existing))}<div class="field-hint">${escapeHtml(teSubline(item.existing))}</div>` : ""}</td>
            <td>${choice}</td>
          </tr>`;
        })
        .join("");
      let applying = false;
      openModal({
        title: escapeHtml(t("term.import.title")),
        bodyHtml: `
          <div>${escapeHtml(t("term.import.summary", { source: sourceName, add: counts("add"), update: counts("update"), conflict: counts("conflict"), unchanged: counts("unchanged") }))}</div>
          ${conflicts.length ? `<div class="field-hint">${escapeHtml(t("term.import.conflictHint"))}</div>` : ""}
          <div class="mi-table-wrap"><table class="attr-table mi-table">
            <thead><tr><th style="width: 90px">${escapeHtml(t("term.import.column.status"))}</th><th>${escapeHtml(t("term.import.column.imported"))}</th><th>${escapeHtml(t("term.import.column.existing"))}</th><th>${escapeHtml(t("term.import.column.resolution"))}</th></tr></thead>
            <tbody>${rows}</tbody>
          </table></div>`,
        onMount: (box) => {
          const applyButton = box.querySelector(".modal-footer .btn-primary");
          const refresh = () => {
            const chosen = box.querySelectorAll(".mi-table input[type=radio]:checked").length;
            applyButton.disabled = chosen < conflicts.length;
          };
          box.querySelectorAll(".mi-table input[type=radio]").forEach((r) => r.addEventListener("change", refresh));
          refresh();
        },
        buttons: [
          { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
          {
            label: escapeHtml(t("common.button.apply")),
            icon: "check",
            primary: true,
            onClick: async () => {
              if (applying) return;
              applying = true;
              const resolutions = {};
              document.querySelectorAll("#modal-box .mi-table input[type=radio]:checked").forEach((r) => (resolutions[r.dataset.key] = r.value));
              try {
                const result = await apiFetch(`${this.base()}/import`, { method: "POST", bodyObj: { ...request, apply: true, resolutions } });
                closeModal();
                showToast(t("term.import.applied", { added: result.added, updated: result.updated, skipped: result.skipped }), "ok");
                await this.reload();
              } catch (e) {
                this.showImportError(e);
              } finally {
                applying = false;
              }
            },
          },
        ],
      });
    }
  }
);
