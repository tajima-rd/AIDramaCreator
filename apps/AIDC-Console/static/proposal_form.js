"use strict";
/*
 * ProposalForm — 企画書(Proposal)のフォーム。Dramaturgy EditorのProposalタブと、AI EditorのProposalタブで共通に使う。
 * 題・キャッチコピー・ログライン・企画意図・対象地域・あらすじ・登場人物(名前と説明の行を追加・削除)を編集し、Saveで
 * 呼び出し側(onSave)に、下書きへ重ねる企画書の値(空の項目はnull=消す。登場人物は一覧ごと)を渡す。
 * 登場人物は、名前から書く新しい行と、プロジェクトに登録済みの人物(charactersOf()が返す一覧)から選んだ行を足せる。登録済みの人物とは
 * 名前で結び付き(前後の空白は無視。サーバーのproposal.registered_charactersと同じ)、AI EditorのProposalではその設定が生成AIに渡る。
 * withImportならImport from YAML(企画書のYAMLをフォームに読み込む。下書きにはSaveで入る)を置く。
 * textField/escapeHtml/escapeAttr/showToast/jsyamlをグローバル利用する。入力欄のidは"pp_"で始まる(1画面に1つだけ置く)。
 */

// 企画書(モデル定義YAMLのproposal。core.schema.formats.dramaturgy_definition.ProposalSpec)の項目
const PROPOSAL_FIELDS = ["title", "catchphrase", "logline", "intent", "target_area", "synopsis", "characters"];
const PROPOSAL_TEXT_FIELDS = ["title", "catchphrase", "logline", "intent", "target_area", "synopsis"];
const PROPOSAL_CHARACTER_FIELDS = ["name", "description"];
// 項目の表示名(AI Editorの提案の表示にも使う)
function proposalFieldLabel(field) {
  const labels = {
    title: t("proposal.field.title"),
    catchphrase: t("proposal.field.catchphrase"),
    logline: t("proposal.field.logline"),
    intent: t("proposal.field.intent"),
    target_area: t("proposal.field.targetArea"),
    synopsis: t("proposal.field.synopsis"),
    characters: t("proposal.field.characters"),
  };
  return labels[field] || field;
}

// 企画書のYAMLの文字列から、企画書(proposalの対応表)を取り出す。読める形は、最上位がproposalの文書と、
// モデル定義YAML(dramaturgy.proposal、またはdramaturgiesの一覧の中で企画書を持つ最初の作品)。
// 知らない項目は書き誤りとして断る(モデル定義YAMLと同じく、黙って捨てない)。
function proposalFromYaml(text) {
  const documents = jsyaml.loadAll(text).filter((d) => d !== null && d !== undefined);
  let proposal = null;
  for (const doc of documents) {
    if (typeof doc !== "object" || Array.isArray(doc)) continue;
    const candidates = [doc.proposal, doc.dramaturgy && doc.dramaturgy.proposal, ...(doc.dramaturgies || []).map((d) => d && d.proposal)];
    proposal = candidates.find((p) => p && typeof p === "object") || null;
    if (proposal) break;
  }
  if (!proposal) throw new Error(t("proposal.yaml.notFound"));
  const unknown = Object.keys(proposal).filter((k) => !PROPOSAL_FIELDS.includes(k));
  if (unknown.length) throw new Error(t("proposal.yaml.unknownFields", { fields: unknown.join(", ") }));
  const characters = proposal.characters || [];
  if (!Array.isArray(characters)) throw new Error(t("proposal.yaml.charactersList"));
  characters.forEach((c, i) => {
    if (!c || typeof c !== "object") throw new Error(t("proposal.yaml.characterShape", { index: i }));
    const bad = Object.keys(c).filter((k) => !PROPOSAL_CHARACTER_FIELDS.includes(k));
    if (bad.length) throw new Error(t("proposal.yaml.characterUnknown", { index: i, fields: bad.join(", ") }));
  });
  const text_ = (v) => (v === null || v === undefined ? "" : String(v));
  return {
    ...Object.fromEntries(PROPOSAL_TEXT_FIELDS.map((key) => [key, text_(proposal[key])])),
    characters: characters.map((c) => ({ name: text_(c.name), description: text_(c.description) })),
  };
}

class ProposalForm {
  // onSave(values)は、下書きへ重ねる企画書の値を受け取って保存する(失敗は呼び出し側で知らせる)
  constructor(container, { onSave, charactersOf = () => [], withImport = false }) {
    this.container = container;
    this.onSave = onSave;
    this.charactersOf = charactersOf;
    this.withImport = withImport;
  }

  render(proposal) {
    const p = proposal || {};
    const area = (id, label, value, hint) => `
      <div class="field">
        <label for="${id}">${label}</label>
        <textarea id="${id}" class="prose">${escapeHtml(value || "")}</textarea>
        ${hint ? `<div class="field-hint">${hint}</div>` : ""}
      </div>`;
    this.container.innerHTML = `
      <div class="panel-form panel-form--wide">
        <div class="field-hint">${escapeHtml(t("proposal.formHint"))}</div>
        ${textField("pp_title", escapeHtml(t("proposal.field.title")), p.title || "", escapeHtml(t("proposal.hint.title")))}
        ${textField("pp_catchphrase", escapeHtml(t("proposal.field.catchphrase")), p.catchphrase || "", escapeHtml(t("proposal.hint.catchphrase")))}
        ${area("pp_logline", escapeHtml(t("proposal.field.logline")), p.logline, escapeHtml(t("proposal.hint.logline")))}
        ${area("pp_intent", escapeHtml(t("proposal.field.intent")), p.intent, escapeHtml(t("proposal.hint.intent")))}
        ${textField("pp_target_area", escapeHtml(t("proposal.field.targetArea")), p.target_area || "", escapeHtml(t("proposal.hint.targetArea")))}
        ${area("pp_synopsis", escapeHtml(t("proposal.field.synopsis")), p.synopsis, escapeHtml(t("proposal.hint.synopsis")))}
        <div class="field">
          <label>${escapeHtml(t("proposal.field.characters"))}</label>
          <div id="pp_characters"></div>
          <div class="field-hint">${escapeHtml(t("proposal.hint.characters"))}</div>
          <div class="proposal-character-add">
            <button type="button" class="btn" id="pp_add_character">${iconLabel("add", escapeHtml(t("proposal.addCharacter")))}</button>
            <span class="proposal-character-existing">
              <select id="pp_existing_character" aria-label="${escapeAttr(t("proposal.existingCharacter"))}"></select>
              <button type="button" class="btn" id="pp_add_existing">${iconLabel("add", escapeHtml(t("proposal.addExistingCharacter")))}</button>
            </span>
          </div>
          <div class="field-hint">${escapeHtml(t("proposal.hint.existingCharacters"))}</div>
        </div>
        <div class="panel-actions panel-actions--sticky">
          ${this.withImport ? `<button type="button" class="btn" id="pp_import">${iconLabel("import", escapeHtml(t("proposal.importYaml")))}</button>` : ""}
          <button type="button" class="btn btn-primary" id="pp_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
          ${this.withImport ? `<input type="file" id="pp_import_file" accept=".yaml,.yml" hidden>` : ""}
        </div>
      </div>
    `;
    this.renderCharacters((p.characters || []).map((c) => ({ ...c })));
    if (this.withImport) {
      const fileInput = this.container.querySelector("#pp_import_file");
      this.container.querySelector("#pp_import").addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", async () => {
        const file = fileInput.files[0];
        fileInput.value = ""; // 同じファイルを選び直しても読めるように
        if (file) await this.importFile(file);
      });
    }
    this.container.querySelector("#pp_add_character").addEventListener("click", () => {
      UnsavedInput.mark();
      this.renderCharacters([...this.readCharacters(), { name: "", description: "" }]);
    });
    this.container.querySelector("#pp_add_existing").addEventListener("click", () => {
      const name = this.container.querySelector("#pp_existing_character").value;
      if (!name) return;
      UnsavedInput.mark();
      this.renderCharacters([...this.readCharacters(), { name, description: "" }]);
    });
    this.container.querySelector("#pp_characters").addEventListener("input", (ev) => {
      if (ev.target.classList.contains("pc-name")) this.refreshExisting();
    });
    this.container.querySelector("#pp_save").addEventListener("click", async (ev) => {
      const button = ev.currentTarget;
      button.disabled = true;
      setButtonLabel(button, t("common.saving"));
      try {
        await this.onSave(this.values());
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          setButtonLabel(button, t("common.button.save"));
        }
      }
    });
  }

  // 企画書のYAMLを読み、フォームに入れる(下書きにはSaveで保存する)。今の入力は置き換わる。
  async importFile(file) {
    let proposal;
    try {
      proposal = proposalFromYaml(await file.text());
    } catch (e) {
      showToast(t("proposal.cannotRead", { file: file.name, error: e.message }), "error");
      return;
    }
    for (const key of PROPOSAL_TEXT_FIELDS) {
      this.container.querySelector(`#pp_${key}`).value = proposal[key];
    }
    this.renderCharacters(proposal.characters);
    UnsavedInput.mark();
    showToast(t("proposal.loaded", { file: file.name }), "warn");
  }

  // 登場人物の行(名前・説明・削除)。入力中の値は、行を足す・消すときにDOMから読み直して保つ。
  renderCharacters(characters) {
    const container = this.container.querySelector("#pp_characters");
    if (characters.length === 0) {
      container.innerHTML = `<p class="field-hint">${escapeHtml(t("proposal.noCharacters"))}</p>`;
      this.refreshExisting();
      return;
    }
    container.innerHTML = characters
      .map(
        (c, i) => `
      <div class="panel-form-row proposal-character-row" data-index="${i}">
        <div class="field proposal-character-name">
          <input type="text" class="pc-name" placeholder="${escapeAttr(t("proposal.characterName"))}" value="${escapeAttr(c.name || "")}">
        </div>
        <div class="field">
          <input type="text" class="pc-description" placeholder="${escapeAttr(t("proposal.characterDescription"))}" value="${escapeAttr(c.description || "")}">
        </div>
        <span class="dataset-badge pc-registered" title="${escapeAttr(t("proposal.registeredTitle"))}" hidden>${escapeHtml(t("proposal.registered"))}</span>
        <button type="button" class="btn btn-icon pc-remove" ${iconOnlyAttrs(t("proposal.removeCharacter"))}>${iconSvg("delete")}</button>
      </div>`
      )
      .join("");
    container.querySelectorAll(".pc-remove").forEach((btn) => {
      btn.addEventListener("click", () => {
        const index = Number(btn.closest(".proposal-character-row").dataset.index);
        const current = this.readCharacters();
        current.splice(index, 1);
        UnsavedInput.mark();
        this.renderCharacters(current);
      });
    });
    this.refreshExisting();
  }

  // 登録済みの人物の選択肢(まだ行に無い人物だけ)と、登録済みの人物と名前が同じ行の印を、今の入力に合わせる
  refreshExisting() {
    const registered = [...new Set(this.charactersOf().map((c) => (c.name || "").trim()).filter(Boolean))];
    const rows = [...this.container.querySelectorAll(".proposal-character-row")];
    const used = new Set(rows.map((row) => row.querySelector(".pc-name").value.trim()));
    for (const row of rows) {
      row.querySelector(".pc-registered").hidden = !registered.includes(row.querySelector(".pc-name").value.trim());
    }
    const select = this.container.querySelector("#pp_existing_character");
    const candidates = registered.filter((name) => !used.has(name));
    const selected = select.value;
    select.innerHTML = candidates.length
      ? candidates.map((name) => `<option value="${escapeAttr(name)}">${escapeHtml(name)}</option>`).join("")
      : `<option value="">${escapeHtml(registered.length ? t("proposal.allExistingAdded") : t("proposal.noExistingCharacters"))}</option>`;
    if (candidates.includes(selected)) select.value = selected;
    select.disabled = !candidates.length;
    this.container.querySelector("#pp_add_existing").disabled = !candidates.length;
  }

  readCharacters() {
    return [...this.container.querySelectorAll(".proposal-character-row")].map((row) => ({
      name: row.querySelector(".pc-name").value,
      description: row.querySelector(".pc-description").value,
    }));
  }

  // 下書きへ重ねる企画書の値(空の項目はnull=その属性を消す)。名前も説明も空の登場人物は捨てる。
  // 登場人物の一覧は丸ごと置き換わる(識別子の無い仮の設定のため)
  values() {
    const value = (key) => this.container.querySelector(`#pp_${key}`).value.trim() || null;
    const characters = this.readCharacters()
      .map((c) => ({ name: c.name.trim() || null, description: c.description.trim() || null }))
      .filter((c) => c.name || c.description)
      .map((c) => Object.fromEntries(Object.entries(c).filter(([, v]) => v !== null)));
    return { ...Object.fromEntries(PROPOSAL_TEXT_FIELDS.map((key) => [key, value(key)])), characters };
  }
}
