"use strict";
/*
 * <character-editor-panel> — Edit > Character Editor が開く、人物パネル(docs/architecture.md 9節)。
 * 世界観(プロジェクト)の人物・人物のまとまり・人物関係を編集する。作品を選んでいなくても開ける。
 * どの作品からも使われない人物・設定の少ない人物は普通のことなので、不備として扱わない(名前だけで登録できる)。
 * apiFetch/state/showToast/showApiError/textField/fieldError/escapeHtml/escapeAttr/EditorDraftをグローバル利用する。
 *
 * Dramaturgy Editorと同じ編集用の下書き(editor_draft.js)を通して編集し、ヘッダーのSave Versionで確定する。
 *
 * タブ:
 * - Characters: 人物の一覧と編集(名前・読み・性別・年齢・話し方・特徴・経歴)。Import from Proposalで、作品を選び、
 *   企画書の登場人物を取り込む(作業補助の生成AIを使う。名前が同じなら同じ人物とみなす)。未登録はImportで骨組みから登録し、
 *   登録済みはCheckで矛盾を確かめてから、キャンセル・統合(Merge)・置き換え(Replace)を選ぶ。矛盾の理由は今は保存しない
 * - Groups: 人物のまとまり(名前・種類・説明・メンバー)
 * - Relationships: 人物関係(誰から誰へ・ラベル・呼び方・口調・時期・説明)
 * 経歴・人物関係の時期は、下書きにある時期(temporal_nodes)から選ぶだけ(時期の編集の置き場所は保留)。
 * 他から参照されている人物・人物関係は削除せず、参照している所を示す(参照切れを作らない)。
 *
 * 埋め込み(loadEmbedded): AI Editorの右側で、決まったタブだけを出す(ヘッダー・タブは隠し、編集用の下書きは埋め込む側の
 * EditorDraftを共有する)。編集したら"character-editor-edited"を出す(埋め込む側がSave Versionの表示を直すため)。
 */

// 新しい要素を編集中であることを示す選択の値
const CE_NEW = "__new__";

// 語尾の種類(core.model.drama.speech_style.SentenceEndingKind)と表示名
function ceEndingKinds() {
  return [
    ["normal", t("character.ending.normal")],
    ["conjecture", t("character.ending.conjecture")],
    ["question", t("character.ending.question")],
    ["negation", t("character.ending.negation")],
    ["command", t("character.ending.command")],
    ["request", t("character.ending.request")],
    ["exclamation", t("character.ending.exclamation")],
  ];
}

// 語尾の例の区切り(1つの入力欄に複数の例を書く)
const CE_EXAMPLE_SEPARATOR = " / ";

// 空文字をnullに(部分YAMLのnullは、その属性を消す)
function ceText(value) {
  const text = (value || "").trim();
  return text || null;
}

// 対応表からnullの項目を除く(丸ごと置き換える一覧の要素・新しい要素に使う)
function ceCompact(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null && v !== undefined));
}

// 矛盾の確認の結果のうち、画面を離れている間に届いたもの(projectId → {dramaturgyId, results})。次に開いたときに出す
const characterImportChecks = new Map();

customElements.define(
  "character-editor-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.draft = null; // 編集用の下書き(EditorDraft)
      this.content = null; // 下書きの中身(モデル定義YAMLの対応表)
      this.activeTab = "characters";
      this.selectedCharacterId = null; // CE_NEWなら新しい人物
      this.characterView = "detail"; // detail / import
      this.importDramaturgyId = null;
      this.importResults = {}; // 企画書の登場人物の名前 → {conflict, reasons}(Checkの結果)
      this.importBusy = null; // 生成AIを呼んでいる登場人物の名前
      this.selectedGroupId = null;
      this.selectedRelationshipId = null;
      this.relationshipFilter = ""; // 人物のkey(空ならすべて)
      this.embedded = false; // 他のパネルに埋め込んで、決まったタブだけを出す
      // 別の所の生成AIの処理が下書きを変えたら読み直す(処理の間は編集できないので、失う入力は無い)
      this.onJobFinished = async ({ detail }) => {
        if (this.embedded || !this.content || !detail.changed || detail.owner === this || detail.job.projectId !== this.projectId) return;
        try {
          await this.draft.refresh();
          await this.reloadContent();
        } catch (e) {
          showApiError(e);
        }
      };
    }

    disconnectedCallback() {
      document.removeEventListener("ai-job-finished", this.onJobFinished);
    }

    connectedCallback() {
      document.addEventListener("ai-job-finished", this.onJobFinished);
      this.innerHTML = `
        <div class="panel-header" id="ce-header"></div>
        <div class="panel-tabs" id="ce-tabs"></div>
        <div class="panel-body" id="ce-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
      `;
    }

    // characterKeyを渡すと、Charactersタブでその人物を選んだ状態で開く
    async load(projectId, { characterKey = null } = {}) {
      this.projectId = projectId;
      this.draft = new EditorDraft(projectId);
      this.importResults = {};
      try {
        if (!(await this.draft.ensure())) {
          this.dispatchEvent(new CustomEvent("character-editor-closed", { bubbles: true }));
          return;
        }
        this.takeImportCheck();
        await this.reloadContent();
        const character = characterKey ? this.characterByKey(characterKey) : null;
        if (character) {
          this.activeTab = "characters";
          this.selectedCharacterId = character.id;
          this.render();
        }
      } catch (e) {
        showApiError(e);
      }
    }

    // 他のパネル(AI Editor)に埋め込む。draftは埋め込む側のEditorDraft、tabは出すタブ(characters・groups・relationships)
    async loadEmbedded(projectId, draft, tab) {
      this.embedded = true;
      this.projectId = projectId;
      this.draft = draft;
      this.activeTab = tab;
      this.importResults = {};
      this.takeImportCheck();
      try {
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      }
    }

    // 離れている間に届いた矛盾の確認の結果があれば、取り込みの画面で出す
    takeImportCheck() {
      const check = characterImportChecks.get(this.projectId);
      if (!check || this.activeTab !== "characters") return;
      characterImportChecks.delete(this.projectId);
      this.characterView = "import";
      this.importDramaturgyId = check.dramaturgyId;
      this.importResults = check.results;
    }

    async reloadContent() {
      this.content = await this.draft.content();
      if (this.selectedCharacterId && this.selectedCharacterId !== CE_NEW && !this.characterById(this.selectedCharacterId)) {
        this.selectedCharacterId = null;
      }
      if (this.selectedGroupId && this.selectedGroupId !== CE_NEW && !this.groups().some((g) => g.id === this.selectedGroupId)) {
        this.selectedGroupId = null;
      }
      if (
        this.selectedRelationshipId &&
        this.selectedRelationshipId !== CE_NEW &&
        !this.relationships().some((r) => r.id === this.selectedRelationshipId)
      ) {
        this.selectedRelationshipId = null;
      }
      this.render();
      UnsavedInput.clear(); // 下書きの内容で描き直した
    }

    // 部分YAMLを下書きに重ねて、読み直す
    async edit(patch) {
      await this.draft.edit(patch);
      await this.reloadContent();
      if (this.embedded) this.dispatchEvent(new CustomEvent("character-editor-edited", { bubbles: true }));
    }

    async withButtonBusy(button, label, fn) {
      const original = buttonLabel(button);
      button.disabled = true;
      setButtonLabel(button, label);
      try {
        await fn();
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          setButtonLabel(button, original);
        }
      }
    }

    // ---------------------------------------------------------------
    // 下書きの中身の参照
    // ---------------------------------------------------------------

    characters() {
      return this.content.characters || [];
    }
    groups() {
      return this.content.character_groups || [];
    }
    relationships() {
      return this.content.relationships || [];
    }
    dramaturgies() {
      return this.content.dramaturgies || [];
    }
    temporalNodes() {
      return this.content.temporal_nodes || [];
    }
    characterById(id) {
      return this.characters().find((c) => c.id === id) || null;
    }
    characterByKey(key) {
      return this.characters().find((c) => c.key === key) || null;
    }
    characterName(key) {
      const c = this.characterByKey(key);
      return c ? c.name : key;
    }
    nodeLabel(key) {
      const node = this.temporalNodes().find((n) => n.key === key);
      return node ? node.label || node.string_date || node.key : key;
    }
    // 名前で同じ人物とみなす(前後の空白は無視。企画書の取り込みと同じ規則)
    characterByName(name) {
      const target = (name || "").trim();
      return this.characters().find((c) => (c.name || "").trim() === target) || null;
    }
    // 要素の一覧に新しく加わったものの識別子(追加の直後に選ぶため)
    static newId(before, after) {
      const known = new Set(before.map((x) => x.id));
      const added = after.find((x) => !known.has(x.id));
      return added ? added.id : null;
    }

    // ---------------------------------------------------------------
    // 枠
    // ---------------------------------------------------------------

    render() {
      this.querySelector("#ce-header").hidden = this.embedded;
      this.querySelector("#ce-tabs").hidden = this.embedded;
      if (!this.embedded) {
        this.renderHeader();
        this.renderTabs();
      }
      this.renderBody();
    }

    renderHeader() {
      const header = this.querySelector("#ce-header");
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">${escapeHtml(t("character.title"))}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft.versionLabel())}</span>
            <button type="button" class="${this.draft.versionButtonClass()}" id="ce_save_version">${iconLabel("version", escapeHtml(t("common.button.saveVersion")))}</button>
          </div>
        </div>
      `;
      header.querySelector("#ce_save_version").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveVersion())
      );
    }

    async saveVersion() {
      try {
        const version = await this.draft.confirm();
        if (version === null) {
          showToast(t("draft.nothingToConfirm", { version: this.draft.versionLabel() }), "info");
          return;
        }
        showToast(t("draft.confirmed", { version }), "ok");
        this.dispatchEvent(new CustomEvent("character-editor-saved", { bubbles: true }));
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      }
    }

    renderTabs() {
      const tabs = this.querySelector("#ce-tabs");
      tabs.innerHTML = "";
      for (const [key, label] of [
        ["characters", t("character.tab.characters")],
        ["groups", t("character.tab.groups")],
        ["relationships", t("character.tab.relationships")],
      ]) {
        const btn = document.createElement("button");
        btn.className = "panel-tab" + (this.activeTab === key ? " active" : "");
        btn.textContent = label;
        btn.addEventListener("click", () => {
          this.activeTab = key;
          this.render();
        });
        tabs.appendChild(btn);
      }
    }

    renderBody() {
      const body = this.querySelector("#ce-body");
      if (this.activeTab === "characters") this.renderCharactersTab(body);
      else if (this.activeTab === "groups") this.renderGroupsTab(body);
      else if (this.activeTab === "relationships") this.renderRelationshipsTab(body);
    }

    // 一覧(左)の共通の組み立て。items: [{id, alias, name}]。一覧はその中だけでスクロールし、
    // extraButtons(追加・取り込み)は下の行に固定で置く(Dramaturgy EditorのScenesタブと同じ方式。人物が多くても隠れない)
    renderMaster(master, items, selectedId, emptyLabel, onSelect, extraButtons) {
      const { list, bar } = masterWithBar(master);
      if (items.length === 0) list.innerHTML = `<div class="panel-master-empty">${escapeHtml(emptyLabel)}</div>`;
      for (const it of items) {
        const item = document.createElement("div");
        item.className = "panel-master-item" + (it.id === selectedId ? " selected" : "");
        item.innerHTML = `<div class="item-alias">${escapeHtml(it.alias)}</div><div class="item-name">${escapeHtml(it.name)}</div>`;
        item.addEventListener("click", () => onSelect(it.id));
        list.appendChild(item);
      }
      // extraButtonsは[表示名, 押したとき, アイコン(無ければadd)]
      for (const [label, onClick, icon] of extraButtons) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn";
        btn.innerHTML = iconLabel(icon || "add", escapeHtml(label));
        btn.addEventListener("click", onClick);
        bar.appendChild(btn);
      }
    }

    // ---------------------------------------------------------------
    // Characters
    // ---------------------------------------------------------------

    renderCharactersTab(body) {
      body.innerHTML = `
        <div class="panel-master-detail">
          <div class="panel-master" id="ce-character-master"></div>
          <div class="panel-detail" id="ce-character-detail"></div>
        </div>
      `;
      this.renderCharacterMaster(body);
      const detail = body.querySelector("#ce-character-detail");
      if (this.characterView === "import") this.renderImport(detail);
      else this.renderCharacterDetail(detail);
    }

    // 左の人物の一覧と、その下のボタン
    renderCharacterMaster(body) {
      const items = [...this.characters()]
        .sort((a, b) => (a.reading || a.name).localeCompare(b.reading || b.name, "ja"))
        .map((c) => ({ id: c.id, alias: c.name, name: [c.reading, c.gender, c.age].filter(Boolean).join(" · ") || " " }));
      const selected = this.characterView === "import" ? null : this.selectedCharacterId;
      this.renderMaster(body.querySelector("#ce-character-master"), items, selected, t("character.noCharacters"), (id) => {
        this.characterView = "detail";
        this.selectedCharacterId = id;
        this.renderBody();
      }, [
        [t("character.addCharacter"), () => {
          this.characterView = "detail";
          this.selectedCharacterId = CE_NEW;
          this.renderBody();
        }],
        [`${t("character.importFromProposal")}...`, () => {
          this.characterView = "import";
          this.renderBody();
        }, "import"],
      ]);
    }

    renderCharacterDetail(detail) {
      if (!this.selectedCharacterId) {
        detail.innerHTML = "";
        return;
      }
      const character = this.selectedCharacterId === CE_NEW ? null : this.characterById(this.selectedCharacterId);
      this.renderCharacterForm(detail, character, this.characterToForm(character));
    }

    // 人物(CharacterSpecの対応表)を、編集フォームの値にする
    characterToForm(character) {
      const c = character || {};
      const speech = c.speech_style || {};
      return {
        name: c.name || "",
        reading: c.reading || "",
        gender: c.gender || "",
        age: c.age || "",
        first_person: speech.first_person || "",
        tone: speech.tone || "",
        speech_description: speech.description || "",
        endings: (speech.endings || []).map((e) => ({
          kind: e.kind,
          examples: (e.examples || []).join(CE_EXAMPLE_SEPARATOR),
          description: e.description || "",
        })),
        characteristics: (c.characteristics || []).map((ch) => ({
          item: ch.item || "",
          definition: ch.definition || "",
          description: ch.description || "",
          features: (ch.features || []).map((f) => ({
            item: f.item || "",
            value: f.value || "",
            definition: f.definition || "",
            description: f.description || "",
          })),
        })),
        biographies: (c.biographies || []).map((b) => ({
          id: b.id,
          period: b.period ? b.period.ref : "",
          episode: b.episode || "",
          involved: (b.involved_relationships || []).map((r) => r.ref),
        })),
        deletedBiographyIds: [],
      };
    }

    // この人物を使っている所(作品の参照・配役・人物関係・まとまり)。削除できるかの判断と表示に使う
    characterUsages(character) {
      const usages = [];
      for (const d of this.dramaturgies()) {
        if ((d.characters || []).some((r) => r.ref === character.key)) usages.push(t("character.usage.workCharacter", { title: d.title }));
        if ((d.casts || []).some((cast) => cast.character && cast.character.ref === character.key)) usages.push(t("character.usage.workCast", { title: d.title }));
      }
      const relationshipCount = this.relationships().filter((r) => r.source.ref === character.key || r.target.ref === character.key).length;
      if (relationshipCount) usages.push(t("character.usage.relationships", { count: relationshipCount }));
      for (const g of this.groups()) {
        if ((g.members || []).some((m) => m.ref === character.key)) usages.push(t("character.usage.group", { name: g.name }));
      }
      return usages;
    }

    renderCharacterForm(detail, character, form) {
      this.characterForm = form;
      const isNew = !character;
      const area = (id, label, value, hint) => `
        <div class="field">
          <label for="${id}">${label}</label>
          <textarea id="${id}" class="prose">${escapeHtml(value)}</textarea>
          ${hint ? `<div class="field-hint">${hint}</div>` : ""}
        </div>`;
      const kindOptions = (current) =>
        ceEndingKinds().map(([v, l]) => `<option value="${v}" ${v === current ? "selected" : ""}>${escapeHtml(l)}</option>`).join("");
      const endingsHtml = form.endings
        .map(
          (e, i) => `
        <div class="panel-form-row cf-ending" data-index="${i}">
          <div class="field" style="flex: 0 0 110px"><select class="cf-ending-kind">${kindOptions(e.kind)}</select></div>
          <div class="field"><input type="text" class="cf-ending-examples" placeholder="${escapeAttr(t("character.ending.examplesPlaceholder", { separator: CE_EXAMPLE_SEPARATOR.trim() }))}" value="${escapeAttr(e.examples)}"></div>
          <div class="field"><input type="text" class="cf-ending-description" placeholder="${escapeAttr(t("character.descriptionPlaceholder"))}" value="${escapeAttr(e.description)}"></div>
          <button type="button" class="btn btn-icon" data-action="remove-ending" data-index="${i}" ${iconOnlyAttrs(t("character.ending.remove"))}>${iconSvg("delete")}</button>
        </div>`
        )
        .join("");
      const characteristicsHtml = form.characteristics
        .map(
          (ch, i) => `
        <div class="agent-task cf-characteristic" data-index="${i}">
          <div class="panel-form-row">
            <div class="field"><label>${escapeHtml(t("character.characteristic.item"))}</label><input type="text" class="cf-char-item" placeholder="${escapeAttr(t("character.characteristic.itemPlaceholder"))}" value="${escapeAttr(ch.item)}"></div>
            <div class="field"><label>${escapeHtml(t("character.characteristic.definition"))}</label><input type="text" class="cf-char-definition" placeholder="${escapeAttr(t("character.characteristic.definitionPlaceholder"))}" value="${escapeAttr(ch.definition)}"></div>
            <button type="button" class="btn btn-icon" data-action="remove-characteristic" data-index="${i}" ${iconOnlyAttrs(t("character.characteristic.remove"))}>${iconSvg("delete")}</button>
          </div>
          <div class="field"><textarea class="prose cf-char-description" placeholder="${escapeAttr(t("character.optionalDescription"))}">${escapeHtml(ch.description)}</textarea></div>
          ${ch.features
            .map(
              (f, j) => `
            <div class="panel-form-row cf-feature" data-index="${j}">
              <div class="field"><input type="text" class="cf-feat-item" placeholder="${escapeAttr(t("character.feature.item"))}" value="${escapeAttr(f.item)}"></div>
              <div class="field"><input type="text" class="cf-feat-value" placeholder="${escapeAttr(t("character.feature.value"))}" value="${escapeAttr(f.value)}"></div>
              <div class="field"><input type="text" class="cf-feat-definition" placeholder="${escapeAttr(t("character.feature.definition"))}" value="${escapeAttr(f.definition)}"></div>
              <div class="field"><input type="text" class="cf-feat-description" placeholder="${escapeAttr(t("character.optionalDescription"))}" value="${escapeAttr(f.description)}"></div>
              <button type="button" class="btn btn-icon" data-action="remove-feature" data-index="${i}" data-feature="${j}" ${iconOnlyAttrs(t("character.feature.remove"))}>${iconSvg("delete")}</button>
            </div>`
            )
            .join("")}
          <div><button type="button" class="btn" data-action="add-feature" data-index="${i}">${iconLabel("add", escapeHtml(t("character.feature.add")))}</button></div>
        </div>`
        )
        .join("");
      const nodes = this.temporalNodes();
      const ownRelationships = character
        ? this.relationships().filter((r) => r.source.ref === character.key || r.target.ref === character.key)
        : [];
      const biographiesHtml = form.biographies
        .map((b, i) => {
          const periodOptions = [
            `<option value="" ${b.period ? "" : "selected"}>${escapeHtml(t("character.biography.selectPeriod"))}</option>`,
            ...nodes.map((n) => `<option value="${escapeAttr(n.key)}" ${n.key === b.period ? "selected" : ""}>${escapeHtml(this.nodeLabel(n.key))}</option>`),
          ].join("");
          const relationshipChecks = ownRelationships
            .map(
              (r) => `
              <label class="field-hint"><input type="checkbox" class="cf-bio-relationship" value="${escapeAttr(r.key)}" ${b.involved.includes(r.key) ? "checked" : ""}>
                ${escapeHtml(this.relationshipLabel(r))}</label>`
            )
            .join("");
          return `
          <div class="agent-task cf-biography" data-index="${i}" data-id="${escapeAttr(b.id || "")}">
            <div class="panel-form-row">
              <div class="field"><label>${escapeHtml(t("character.biography.period"))}</label><select class="cf-bio-period">${periodOptions}</select></div>
              <button type="button" class="btn btn-icon" data-action="remove-biography" data-index="${i}" ${iconOnlyAttrs(t("character.biography.remove"))}>${iconSvg("delete")}</button>
            </div>
            <div class="field"><label>${escapeHtml(t("character.biography.episode"))}</label><textarea class="prose cf-bio-episode">${escapeHtml(b.episode)}</textarea></div>
            ${ownRelationships.length ? `<div class="field"><label>${escapeHtml(t("character.biography.involvedRelationships"))}</label>${relationshipChecks}</div>` : ""}
          </div>`;
        })
        .join("");
      const usages = character ? this.characterUsages(character) : [];
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(isNew ? t("character.newCharacter") : character.name)}</div>
        <div class="panel-form panel-form--wide">
          ${isNew ? "" : `<div class="panel-readonly-id">ID: ${escapeHtml(character.id)}</div>`}
          <div class="field-hint">${escapeHtml(t("character.nameOnlyHint"))}</div>
          <div class="panel-form-row">
            ${textField("cf_name", escapeHtml(t("character.field.name")), form.name)}
            ${textField("cf_reading", escapeHtml(t("character.field.reading")), form.reading, escapeHtml(t("character.field.readingHint")))}
          </div>
          <div class="panel-form-row">
            ${textField("cf_gender", escapeHtml(t("character.field.gender")), form.gender)}
            ${textField("cf_age", escapeHtml(t("character.field.age")), form.age, escapeHtml(t("character.field.ageHint")))}
          </div>
          <div class="panel-section-title">${escapeHtml(t("character.speech.title"))}</div>
          <div class="panel-form-row">
            ${textField("cf_first_person", escapeHtml(t("character.speech.firstPerson")), form.first_person, escapeHtml(t("character.speech.firstPersonHint")))}
            ${textField("cf_tone", escapeHtml(t("character.speech.tone")), form.tone, escapeHtml(t("character.speech.toneHint")))}
          </div>
          ${area("cf_speech_description", escapeHtml(t("character.field.description")), form.speech_description, escapeHtml(t("character.speech.descriptionHint")))}
          <div class="field">
            <label>${escapeHtml(t("character.ending.title"))}</label>
            ${endingsHtml || `<p class="field-hint">${escapeHtml(t("character.ending.none"))}</p>`}
            <div><button type="button" class="btn" data-action="add-ending">${iconLabel("add", escapeHtml(t("character.ending.add")))}</button></div>
          </div>
          <div class="panel-section-title">${escapeHtml(t("character.characteristic.title"))}</div>
          <div class="field-hint">${escapeHtml(t("character.characteristic.hint"))}</div>
          ${characteristicsHtml || `<p class="field-hint">${escapeHtml(t("character.characteristic.none"))}</p>`}
          <div><button type="button" class="btn" data-action="add-characteristic">${iconLabel("add", escapeHtml(t("character.characteristic.add")))}</button></div>
          <div class="panel-section-title">${escapeHtml(t("character.biography.title"))}</div>
          ${biographiesHtml || `<p class="field-hint">${escapeHtml(t("character.biography.none"))}</p>`}
          <div>
            <button type="button" class="btn" data-action="add-biography" ${nodes.length ? "" : "disabled"}>${iconLabel("add", escapeHtml(t("character.biography.add")))}</button>
            ${nodes.length ? "" : `<div class="field-hint">${escapeHtml(t("character.biography.needPeriods"))}</div>`}
          </div>
          ${usages.length ? `<div class="field-hint">${escapeHtml(t("character.usedIn", { places: usages.join(t("common.listSeparator")) }))}</div>` : ""}
          <div class="field-error" id="err_cf_form"></div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" data-action="save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            ${isNew ? `<button type="button" class="btn" data-action="cancel-new">${escapeHtml(t("common.button.cancel"))}</button>` : `<button type="button" class="btn btn-danger" data-action="delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>`}
          </div>
        </div>
      `;
      detail.querySelectorAll("[data-action]").forEach((btn) => {
        btn.addEventListener("click", (ev) => this.onCharacterAction(detail, character, ev.currentTarget));
      });
    }

    async onCharacterAction(detail, character, button) {
      const action = button.dataset.action;
      const index = Number(button.dataset.index);
      if (action === "save") return this.withButtonBusy(button, t("common.saving"), () => this.saveCharacter(detail, character));
      if (action === "delete") return this.deleteCharacter(character);
      if (action === "cancel-new") {
        UnsavedInput.clear();
        this.selectedCharacterId = null;
        this.renderBody();
        return;
      }
      // 行の追加・削除: 入力中の値を読み直してから組み立て直す
      const form = this.readCharacterForm(detail);
      UnsavedInput.mark();
      if (action === "add-ending") form.endings.push({ kind: "normal", examples: "", description: "" });
      else if (action === "remove-ending") form.endings.splice(index, 1);
      else if (action === "add-characteristic") form.characteristics.push({ item: "", definition: "", description: "", features: [] });
      else if (action === "remove-characteristic") form.characteristics.splice(index, 1);
      else if (action === "add-feature") form.characteristics[index].features.push({ item: "", value: "", definition: "", description: "" });
      else if (action === "remove-feature") form.characteristics[index].features.splice(Number(button.dataset.feature), 1);
      else if (action === "add-biography") form.biographies.push({ id: null, period: "", episode: "", involved: [] });
      else if (action === "remove-biography") {
        const [removed] = form.biographies.splice(index, 1);
        if (removed.id) form.deletedBiographyIds.push(removed.id);
      }
      this.renderCharacterForm(detail, character, form);
    }

    readCharacterForm(detail) {
      const value = (id) => detail.querySelector(`#${id}`).value;
      const within = (el, selector) => el.querySelector(selector).value;
      return {
        name: value("cf_name"),
        reading: value("cf_reading"),
        gender: value("cf_gender"),
        age: value("cf_age"),
        first_person: value("cf_first_person"),
        tone: value("cf_tone"),
        speech_description: value("cf_speech_description"),
        endings: [...detail.querySelectorAll(".cf-ending")].map((row) => ({
          kind: within(row, ".cf-ending-kind"),
          examples: within(row, ".cf-ending-examples"),
          description: within(row, ".cf-ending-description"),
        })),
        characteristics: [...detail.querySelectorAll(".cf-characteristic")].map((block) => ({
          item: within(block, ".cf-char-item"),
          definition: within(block, ".cf-char-definition"),
          description: within(block, ".cf-char-description"),
          features: [...block.querySelectorAll(".cf-feature")].map((row) => ({
            item: within(row, ".cf-feat-item"),
            value: within(row, ".cf-feat-value"),
            definition: within(row, ".cf-feat-definition"),
            description: within(row, ".cf-feat-description"),
          })),
        })),
        biographies: [...detail.querySelectorAll(".cf-biography")].map((block) => ({
          id: block.dataset.id || null,
          period: within(block, ".cf-bio-period"),
          episode: within(block, ".cf-bio-episode"),
          involved: [...block.querySelectorAll(".cf-bio-relationship:checked")].map((cb) => cb.value),
        })),
        deletedBiographyIds: [...this.characterForm.deletedBiographyIds],
      };
    }

    // フォームの値を、部分YAMLの人物にする。入力に誤りがあればnull(理由はフォームに出す)
    characterPatch(detail, form, character) {
      fieldError(detail, "cf_name", "");
      fieldError(detail, "cf_form", "");
      const name = form.name.trim();
      if (!name) {
        fieldError(detail, "cf_name", t("common.validation.required"));
        return null;
      }
      const other = this.characterByName(name);
      if (other && (!character || other.id !== character.id)) {
        fieldError(detail, "cf_name", t("character.duplicateName"));
        return null;
      }
      if (form.characteristics.some((ch) => !ch.item.trim() || ch.features.some((f) => !f.item.trim()))) {
        fieldError(detail, "cf_form", t("character.characteristic.needItem"));
        return null;
      }
      if (form.biographies.some((b) => !b.period || !b.episode.trim())) {
        fieldError(detail, "cf_form", t("character.biography.needPeriodEpisode"));
        return null;
      }
      const endings = form.endings.map((e) =>
        ceCompact({
          kind: e.kind,
          examples: e.examples.split(CE_EXAMPLE_SEPARATOR.trim()).map((s) => s.trim()).filter(Boolean),
          description: ceText(e.description),
        })
      );
      const characteristics = form.characteristics.map((ch) =>
        ceCompact({
          item: ch.item.trim(),
          definition: ceText(ch.definition),
          description: ceText(ch.description),
          features: ch.features.map((f) =>
            ceCompact({ item: f.item.trim(), value: ceText(f.value), definition: ceText(f.definition), description: ceText(f.description) })
          ),
        })
      );
      const biographies = [
        ...form.biographies.map((b) =>
          ceCompact({
            id: b.id,
            period: { ref: b.period },
            episode: b.episode.trim(),
            involved_relationships: b.involved.map((key) => ({ ref: key })),
          })
        ),
        ...form.deletedBiographyIds.map((id) => ({ id, delete: true })),
      ];
      const patch = {
        name,
        reading: ceText(form.reading),
        gender: ceText(form.gender),
        age: ceText(form.age),
        speech_style: {
          first_person: ceText(form.first_person),
          tone: ceText(form.tone),
          description: ceText(form.speech_description),
          endings,
        },
        characteristics,
        biographies,
      };
      // 新しい人物は値のある項目だけを書く(nullは既存の値を消す指定のため)
      if (!character) return { ...ceCompact(patch), speech_style: ceCompact(patch.speech_style) };
      return { id: character.id, ...patch };
    }

    async saveCharacter(detail, character) {
      const form = this.readCharacterForm(detail);
      const patch = this.characterPatch(detail, form, character);
      if (!patch) return;
      const before = this.characters();
      try {
        await this.edit({ characters: [patch] });
        if (!character) this.selectedCharacterId = this.constructor.newId(before, this.characters());
        this.renderBody();
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async deleteCharacter(character) {
      const usages = this.characterUsages(character);
      if (usages.length) {
        showToast(t("character.cannotDelete", { name: character.name, places: usages.join(t("common.listSeparator")) }), "error");
        return;
      }
      if (!confirm(t("character.confirmDelete", { name: character.name }))) return;
      try {
        await this.edit({ characters: [{ id: character.id, delete: true }] });
        this.selectedCharacterId = null;
        this.renderBody();
        showToast(t("draft.deletedFromDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // ---------------------------------------------------------------
    // Characters > Import from Proposal
    // ---------------------------------------------------------------

    renderImport(detail) {
      const dramaturgies = this.dramaturgies();
      if (dramaturgies.length === 0) {
        detail.innerHTML = `<p class="placeholder">${escapeHtml(t("character.import.noDramaturgies"))}</p>`;
        return;
      }
      if (!dramaturgies.some((d) => d.id === this.importDramaturgyId)) {
        this.importDramaturgyId = dramaturgies.some((d) => d.id === state.selectedDramaturgyId)
          ? state.selectedDramaturgyId
          : dramaturgies[0].id;
      }
      const dramaturgy = dramaturgies.find((d) => d.id === this.importDramaturgyId);
      const options = dramaturgies
        .map((d) => `<option value="${escapeAttr(d.id)}" ${d.id === dramaturgy.id ? "selected" : ""}>${escapeHtml(d.title)}</option>`)
        .join("");
      const proposalCharacters = (dramaturgy.proposal && dramaturgy.proposal.characters) || [];
      const cards = proposalCharacters.map((pc) => this.importCardHtml(dramaturgy, pc)).join("");
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(t("character.importFromProposal"))}</div>
        <div class="panel-form panel-form--wide">
          <div class="field">
            <label for="ci_dramaturgy">${escapeHtml(t("character.import.dramaturgy"))}</label>
            <select id="ci_dramaturgy">${options}</select>
            <div class="field-hint">${escapeHtml(t("character.import.hint"))}</div>
          </div>
          ${
            proposalCharacters.length
              ? `<div class="ci-list">${cards}</div>`
              : `<p class="field-hint">${escapeHtml(t("character.import.noProposalCharacters"))}</p>`
          }
        </div>
      `;
      detail.querySelector("#ci_dramaturgy").addEventListener("change", (ev) => {
        this.importDramaturgyId = ev.target.value;
        this.importResults = {};
        this.renderImport(detail);
      });
      detail.querySelectorAll("[data-import-action]").forEach((btn) => {
        btn.addEventListener("click", () => this.onImportAction(btn.dataset.importAction, btn.dataset.name, dramaturgy));
      });
    }

    // 企画書の登場人物1人のカード(名前と状態・説明・Checkの結果・操作のボタンを縦に並べる。表にすると、長い説明で
    // 横にはみ出してボタンが押せなくなる)
    importCardHtml(dramaturgy, pc) {
      const name = (pc.name || "").trim();
      const card = (status, message, actions) => `
        <div class="ci-card">
          <div class="ci-head"><span class="ci-name">${escapeHtml(name || t("common.noName"))}</span><span class="dataset-badge">${escapeHtml(status)}</span></div>
          ${pc.description ? `<div class="ci-description">${escapeHtml(pc.description)}</div>` : ""}
          ${message}
          ${actions ? `<div class="panel-actions">${actions}</div>` : ""}
        </div>`;
      if (!name) return card(t("character.import.cannot"), `<div class="field-hint">${escapeHtml(t("character.import.noName"))}</div>`, "");
      const registered = this.characterByName(name);
      const inWork = registered && (dramaturgy.characters || []).some((r) => r.ref === registered.key);
      const busy = this.importBusy !== null;
      const running = this.importBusy === name;
      const importIcons = { create: "ai_single", check: "ai_single", merge: "ai_single", replace: "ai_single", link: "link_on" };
      const button = (action, label, primary) =>
        `<button type="button" class="btn ${primary ? "btn-primary" : ""}" data-import-action="${action}" data-name="${escapeAttr(name)}" title="${importIcons[action] === "ai_single" ? escapeAttr(t("common.callsAi")) : ""}" ${busy ? "disabled" : ""}>${
          importIcons[action] ? iconLabel(importIcons[action], escapeHtml(label)) : escapeHtml(label)
        }</button>`;
      if (!registered) return card(t("character.import.notRegistered"), "", running ? escapeHtml(t("character.import.generating")) : button("create", t("common.button.import"), true));
      const status = inWork ? t("character.import.registeredInWork") : t("character.import.registered");
      const result = this.importResults[name];
      if (!result) return card(status, "", running ? escapeHtml(t("character.import.checking")) : button("check", t("character.import.check"), false));
      // Checkの結果: 矛盾があればキャンセル・統合・置き換え、無ければ同じ人物として作品に加えるか統合する
      const reasons = result.reasons.length
        ? `<ul>${result.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>`
        : "";
      const message = result.conflict
        ? `<div class="field-error">${escapeHtml(t("character.import.conflict"))}</div>${reasons}`
        : `<div class="field-hint">${escapeHtml(t("character.import.noConflict"))}</div>`;
      const actions = running
        ? escapeHtml(t("character.import.generating"))
        : [
            button("cancel", t("common.button.cancel"), false),
            button("merge", t("character.import.merge"), !result.conflict),
            result.conflict ? button("replace", t("character.import.replace"), false) : "",
            !result.conflict && !inWork ? button("link", t("character.import.addToDramaturgy"), false) : "",
          ].join("");
      return card(status, message, actions);
    }

    async onImportAction(action, name, dramaturgy) {
      if (action === "cancel") {
        delete this.importResults[name];
        this.renderBody();
        showToast(t("character.import.cancelled", { name }), "info");
        return;
      }
      if (action === "link") return this.linkToDramaturgy(name, dramaturgy);
      if (AiJob.busy()) return;
      // 登録済みの人物の設定が変わるときだけ確かめる
      if (
        (action === "replace" && !confirm(t("character.import.confirmReplace", { name }))) ||
        (action === "merge" && !confirm(t("character.import.confirmMerge", { name })))
      ) {
        return;
      }
      // 取り込みの画面を出しているか(待つ間に、人物の編集・ほかのタブへ移れる)
      const shown = () => this.activeTab === "characters" && this.characterView === "import";
      const base = this.draft.base();
      const job = AiJob.begin({
        projectId: this.projectId, dramaturgyId: dramaturgy.id, title: dramaturgy.title || "",
        label: () => (action === "check" ? t("character.import.workingCheck", { name }) : t("character.import.working", { name })),
      });
      if (!job) return;
      let changed = false;
      this.importBusy = name;
      this.renderBody();
      try {
        if (action === "check") {
          const result = await AiJob.call(job, () =>
            apiFetch(`${base}/character-import/check`, { method: "POST", bodyObj: { dramaturgy_id: dramaturgy.id, name }, job })
          );
          this.importResults[name] = result;
          if (!this.isConnected) {
            characterImportChecks.set(job.projectId, { dramaturgyId: dramaturgy.id, results: this.importResults });
            showToast(t("character.import.checked", { name }), "ok");
          }
        } else {
          const result = await AiJob.call(job, () =>
            apiFetch(`${base}/character-import`, { method: "POST", bodyObj: { dramaturgy_id: dramaturgy.id, name, mode: action }, job })
          );
          changed = true;
          this.draft.noteChange();
          if (this.embedded) this.dispatchEvent(new CustomEvent("character-editor-edited", { bubbles: true }));
          delete this.importResults[name];
          const done = { create: t("character.import.created", { name }), merge: t("character.import.merged", { name }), replace: t("character.import.replaced", { name }) }[action];
          showToast(done + t("common.sentenceSeparator") + t("character.import.checkHint"), "warn");
          if (shown()) this.selectedCharacterId = result.character_id;
        }
      } catch (e) {
        showApiError(e);
      } finally {
        this.importBusy = null;
        AiJob.end(job, { changed, owner: this.isConnected ? this : null });
      }
      if (!this.isConnected) return;
      try {
        if (shown()) {
          await this.reloadContent();
          return;
        }
        // 別の画面を編集中: 入力を消さないように、右側は描き直さず、ヘッダーと人物の一覧だけを新しくする
        this.content = await this.draft.content();
        if (!this.embedded) this.renderHeader();
        if (this.activeTab === "characters") this.renderCharacterMaster(this.querySelector("#ce-body"));
      } catch (e) {
        showApiError(e);
      }
    }

    // 矛盾の無い登録済みの人物を、同じ人物としてこの作品の登場人物に加える(生成AIは使わない)
    async linkToDramaturgy(name, dramaturgy) {
      const character = this.characterByName(name);
      const refs = [...(dramaturgy.characters || []), { ref: character.key }];
      try {
        await this.edit({ dramaturgies: [{ id: dramaturgy.id, characters: refs }] });
        delete this.importResults[name];
        this.renderBody();
        showToast(t("character.import.linked", { name, title: dramaturgy.title }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // ---------------------------------------------------------------
    // Groups
    // ---------------------------------------------------------------

    renderGroupsTab(body) {
      body.innerHTML = `
        <div class="panel-master-detail">
          <div class="panel-master" id="ce-group-master"></div>
          <div class="panel-detail" id="ce-group-detail"></div>
        </div>
      `;
      const items = this.groups().map((g) => ({
        id: g.id,
        alias: g.name,
        name: [g.kind, t("character.group.memberCount", { count: (g.members || []).length })].filter(Boolean).join(" · "),
      }));
      this.renderMaster(body.querySelector("#ce-group-master"), items, this.selectedGroupId, t("character.group.none"), (id) => {
        this.selectedGroupId = id;
        this.renderBody();
      }, [[t("character.group.add"), () => {
        this.selectedGroupId = CE_NEW;
        this.renderBody();
      }]]);
      this.renderGroupDetail(body.querySelector("#ce-group-detail"));
    }

    renderGroupDetail(detail) {
      if (!this.selectedGroupId) {
        detail.innerHTML = "";
        return;
      }
      const group = this.selectedGroupId === CE_NEW ? null : this.groups().find((g) => g.id === this.selectedGroupId);
      const g = group || {};
      const members = new Set((g.members || []).map((m) => m.ref));
      const checks = [...this.characters()]
        .sort((a, b) => (a.reading || a.name).localeCompare(b.reading || b.name, "ja"))
        .map(
          (c) => `<label class="field-hint"><input type="checkbox" class="gf-member" value="${escapeAttr(c.key)}" ${members.has(c.key) ? "checked" : ""}> ${escapeHtml(c.name)}</label>`
        )
        .join("");
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(group ? group.name : t("character.group.new"))}</div>
        <div class="panel-form">
          ${group ? `<div class="panel-readonly-id">ID: ${escapeHtml(group.id)}</div>` : ""}
          ${textField("gf_name", escapeHtml(t("character.field.name")), g.name || "")}
          ${textField("gf_kind", escapeHtml(t("character.group.kind")), g.kind || "", escapeHtml(t("character.group.kindHint")))}
          <div class="field">
            <label for="gf_description">${escapeHtml(t("character.field.description"))}</label>
            <textarea id="gf_description" class="prose">${escapeHtml(g.description || "")}</textarea>
          </div>
          <div class="field">
            <label>${escapeHtml(t("character.group.members"))}</label>
            ${checks || `<p class="field-hint">${escapeHtml(t("character.group.noCharacters"))}</p>`}
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="gf_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            ${group ? `<button type="button" class="btn btn-danger" id="gf_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>` : `<button type="button" class="btn" id="gf_cancel">${escapeHtml(t("common.button.cancel"))}</button>`}
          </div>
        </div>
      `;
      detail.querySelector("#gf_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveGroup(detail, group))
      );
      const del = detail.querySelector("#gf_delete");
      if (del) del.addEventListener("click", () => this.deleteGroup(group));
      const cancel = detail.querySelector("#gf_cancel");
      if (cancel) cancel.addEventListener("click", () => {
        this.selectedGroupId = null;
        this.renderBody();
      });
    }

    async saveGroup(detail, group) {
      const name = detail.querySelector("#gf_name").value.trim();
      fieldError(detail, "gf_name", "");
      if (!name) {
        fieldError(detail, "gf_name", t("common.validation.required"));
        return;
      }
      const patch = {
        name,
        kind: ceText(detail.querySelector("#gf_kind").value),
        description: ceText(detail.querySelector("#gf_description").value),
        members: [...detail.querySelectorAll(".gf-member:checked")].map((cb) => ({ ref: cb.value })),
      };
      const before = this.groups();
      try {
        await this.edit({ character_groups: [group ? { id: group.id, ...patch } : ceCompact(patch)] });
        if (!group) this.selectedGroupId = this.constructor.newId(before, this.groups());
        this.renderBody();
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async deleteGroup(group) {
      if (!confirm(t("character.group.confirmDelete", { name: group.name }))) return;
      try {
        await this.edit({ character_groups: [{ id: group.id, delete: true }] });
        this.selectedGroupId = null;
        this.renderBody();
        showToast(t("draft.deletedFromDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // ---------------------------------------------------------------
    // Relationships
    // ---------------------------------------------------------------

    relationshipLabel(r) {
      return `${this.characterName(r.source.ref)} → ${this.characterName(r.target.ref)}: ${r.label}`;
    }

    // この人物関係を使っている所(作品の参照・経歴)
    relationshipUsages(relationship) {
      const usages = [];
      for (const d of this.dramaturgies()) {
        if ((d.relationships || []).some((r) => r.ref === relationship.key)) usages.push(t("character.usage.work", { title: d.title }));
      }
      for (const c of this.characters()) {
        if ((c.biographies || []).some((b) => (b.involved_relationships || []).some((r) => r.ref === relationship.key))) {
          usages.push(t("character.usage.biography", { name: c.name }));
        }
      }
      return usages;
    }

    renderRelationshipsTab(body) {
      const characterOptions = [
        `<option value="">${escapeHtml(t("character.relationship.allCharacters"))}</option>`,
        ...this.characters().map(
          (c) => `<option value="${escapeAttr(c.key)}" ${c.key === this.relationshipFilter ? "selected" : ""}>${escapeHtml(c.name)}</option>`
        ),
      ].join("");
      body.innerHTML = `
        <div class="field">
          <label for="rf_filter">${escapeHtml(t("character.relationship.filter"))}</label>
          <select id="rf_filter">${characterOptions}</select>
        </div>
        <div class="panel-master-detail">
          <div class="panel-master" id="ce-relationship-master"></div>
          <div class="panel-detail" id="ce-relationship-detail"></div>
        </div>
      `;
      body.querySelector("#rf_filter").addEventListener("change", (ev) => {
        this.relationshipFilter = ev.target.value;
        this.renderBody();
      });
      const filter = this.relationshipFilter;
      const items = this.relationships()
        .filter((r) => !filter || r.source.ref === filter || r.target.ref === filter)
        .map((r) => ({
          id: r.id,
          alias: `${this.characterName(r.source.ref)} → ${this.characterName(r.target.ref)}`,
          name: r.label + (r.period ? ` · ${this.nodeLabel(r.period.ref)}` : ""),
        }));
      this.renderMaster(body.querySelector("#ce-relationship-master"), items, this.selectedRelationshipId, t("character.relationship.none"), (id) => {
        this.selectedRelationshipId = id;
        this.renderBody();
      }, [[t("character.relationship.add"), () => {
        this.selectedRelationshipId = CE_NEW;
        this.renderBody();
      }]]);
      this.renderRelationshipDetail(body.querySelector("#ce-relationship-detail"));
    }

    renderRelationshipDetail(detail) {
      if (!this.selectedRelationshipId) {
        detail.innerHTML = "";
        return;
      }
      const relationship = this.selectedRelationshipId === CE_NEW ? null : this.relationships().find((r) => r.id === this.selectedRelationshipId);
      if (this.characters().length === 0) {
        detail.innerHTML = `<p class="placeholder">${escapeHtml(t("character.relationship.noCharacters"))}</p>`;
        return;
      }
      const r = relationship || { source: { ref: this.relationshipFilter }, target: { ref: "" } };
      const characterSelect = (id, current) =>
        `<select id="${id}">${[
          `<option value="" ${current ? "" : "selected"}>${escapeHtml(t("common.select"))}</option>`,
          ...this.characters().map((c) => `<option value="${escapeAttr(c.key)}" ${c.key === current ? "selected" : ""}>${escapeHtml(c.name)}</option>`),
        ].join("")}</select>`;
      const period = r.period ? r.period.ref : "";
      const periodOptions = [
        `<option value="" ${period ? "" : "selected"}>${escapeHtml(t("character.relationship.noPeriod"))}</option>`,
        ...this.temporalNodes().map((n) => `<option value="${escapeAttr(n.key)}" ${n.key === period ? "selected" : ""}>${escapeHtml(this.nodeLabel(n.key))}</option>`),
      ].join("");
      const usages = relationship ? this.relationshipUsages(relationship) : [];
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(relationship ? this.relationshipLabel(relationship) : t("character.relationship.new"))}</div>
        <div class="panel-form">
          ${relationship ? `<div class="panel-readonly-id">ID: ${escapeHtml(relationship.id)}</div>` : ""}
          <div class="panel-form-row">
            <div class="field"><label for="rf_source">${escapeHtml(t("character.relationship.source"))}</label>${characterSelect("rf_source", r.source.ref)}<div class="field-error" id="err_rf_source"></div></div>
            <div class="field"><label for="rf_target">${escapeHtml(t("character.relationship.target"))}</label>${characterSelect("rf_target", r.target.ref)}<div class="field-error" id="err_rf_target"></div></div>
          </div>
          <div class="field-hint">${escapeHtml(t("character.relationship.directionHint"))}</div>
          ${textField("rf_label", escapeHtml(t("character.relationship.label")), r.label || "", escapeHtml(t("character.relationship.labelHint")))}
          <div class="panel-form-row">
            ${textField("rf_form_of_address", escapeHtml(t("character.relationship.formOfAddress")), r.form_of_address || "", escapeHtml(t("character.relationship.formOfAddressHint")))}
            ${textField("rf_tone", escapeHtml(t("character.speech.tone")), r.tone || "", escapeHtml(t("character.relationship.toneHint")))}
          </div>
          <div class="field">
            <label for="rf_period">${escapeHtml(t("character.biography.period"))}</label>
            <select id="rf_period">${periodOptions}</select>
            <div class="field-hint">${escapeHtml(t("character.relationship.periodHint"))}</div>
          </div>
          <div class="field">
            <label for="rf_description">${escapeHtml(t("character.field.description"))}</label>
            <textarea id="rf_description" class="prose">${escapeHtml(r.description || "")}</textarea>
          </div>
          ${usages.length ? `<div class="field-hint">${escapeHtml(t("character.usedIn", { places: usages.join(t("common.listSeparator")) }))}</div>` : ""}
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="rf_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            ${relationship ? `<button type="button" class="btn btn-danger" id="rf_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>` : `<button type="button" class="btn" id="rf_cancel">${escapeHtml(t("common.button.cancel"))}</button>`}
          </div>
        </div>
      `;
      detail.querySelector("#rf_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveRelationship(detail, relationship))
      );
      const del = detail.querySelector("#rf_delete");
      if (del) del.addEventListener("click", () => this.deleteRelationship(relationship));
      const cancel = detail.querySelector("#rf_cancel");
      if (cancel) cancel.addEventListener("click", () => {
        this.selectedRelationshipId = null;
        this.renderBody();
      });
    }

    async saveRelationship(detail, relationship) {
      const value = (id) => detail.querySelector(`#${id}`).value;
      let ok = true;
      for (const id of ["rf_source", "rf_target", "rf_label"]) {
        fieldError(detail, id, "");
        if (!value(id).trim()) {
          fieldError(detail, id, id === "rf_label" ? t("common.validation.required") : t("common.validation.choose"));
          ok = false;
        }
      }
      if (!ok) return;
      const patch = {
        source: { ref: value("rf_source") },
        target: { ref: value("rf_target") },
        label: value("rf_label").trim(),
        period: value("rf_period") ? { ref: value("rf_period") } : null,
        form_of_address: ceText(value("rf_form_of_address")),
        tone: ceText(value("rf_tone")),
        description: ceText(value("rf_description")),
      };
      const before = this.relationships();
      try {
        await this.edit({ relationships: [relationship ? { id: relationship.id, ...patch } : ceCompact(patch)] });
        if (!relationship) this.selectedRelationshipId = this.constructor.newId(before, this.relationships());
        this.renderBody();
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async deleteRelationship(relationship) {
      const usages = this.relationshipUsages(relationship);
      if (usages.length) {
        showToast(t("character.relationship.cannotDelete", { places: usages.join(t("common.listSeparator")) }), "error");
        return;
      }
      if (!confirm(t("character.relationship.confirmDelete", { label: this.relationshipLabel(relationship) }))) return;
      try {
        await this.edit({ relationships: [{ id: relationship.id, delete: true }] });
        this.selectedRelationshipId = null;
        this.renderBody();
        showToast(t("draft.deletedFromDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
