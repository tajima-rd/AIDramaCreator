"use strict";
/*
 * 台本からの遡り修正(Tools > Reconcile from Script...。docs/architecture.md 11節)。<reconcile-panel>
 * 今の台本を正として、上の工程を1工程ずつ合わせる: 対象のシーンと意図を入れる → Scenes(シーンのあらすじ)→ Synopsis(幕・作品の
 * あらすじ)→ Check(Researcherが配役・人物系・企画書に直す所があるかを確かめる)→ 直す所のある工程だけ → 終わり(変更の記録に残す)。
 * - 各工程は「Propose」を押したときだけ生成AIを呼ぶ(費用がかかるため)。提案は手で直してからApplyでき、Skipで見送れる。Stopで終わりへ
 * - 利用者の意図は原文のまま全工程に渡し、Applyした工程の内容(upstream_note・変わった所)を次の工程へ渡す
 * - 人物系はプロジェクト全体のものなので、Applyの前に確かめる。企画書は既定で「企画からの変更」として記録する(書き換えない)
 * - 生成AIの処理はAiJob(ai_job.js)で走らせる。別の画面に移っても続き、意図・提案・進み具合も残る(app.jsがパネルを取っておき、
 *   戻るとresumeで続ける)。ページを閉じると消える(Applyした内容は下書きに入っている)
 * t/apiFetch/showToast/showApiError/escapeHtml/escapeAttr/EditorDraft/SceneEditsをグローバル利用する。
 */

// 工程(表示名・担当のエージェント・説明。画面の言語で変わるので、使うときに作る)
function reconcileStage(key) {
  const stages = {
    scenes: { label: t("reconcile.stage.scenes"), agent: "Scriptwriter", what: t("reconcile.what.scenes") },
    synopsis: { label: t("reconcile.stage.synopsis"), agent: "Scriptwriter", what: t("reconcile.what.synopsis") },
    check: { label: t("reconcile.stage.check"), agent: "Researcher", what: t("reconcile.what.check") },
    casting: { label: t("reconcile.stage.casting"), agent: "CastingDirector", what: t("reconcile.what.casting") },
    characters: { label: t("reconcile.stage.characters"), agent: "Scriptwriter", what: t("reconcile.what.characters"), world: true },
    groups: { label: t("reconcile.stage.groups"), agent: "Scriptwriter", what: t("reconcile.what.groups"), world: true },
    relationships: { label: t("reconcile.stage.relationships"), agent: "Scriptwriter", what: t("reconcile.what.relationships"), world: true },
    proposal: { label: t("reconcile.stage.proposal"), agent: "Scriptwriter", what: t("reconcile.what.proposal") },
  };
  return stages[key];
}
const RECONCILE_AREAS = ["casting", "characters", "groups", "relationships", "proposal"];
function reconcileAreaLabel(area) {
  const labels = {
    casting: t("reconcile.area.casting"),
    characters: t("reconcile.area.characters"),
    groups: t("reconcile.area.groups"),
    relationships: t("reconcile.area.relationships"),
    proposal: t("reconcile.area.proposal"),
  };
  return labels[area] || area;
}

customElements.define(
  "reconcile-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
      this.draft = null;
      this.content = null; // 下書きの中身
      this.reset();
      // 別の所の生成AIの処理が下書きを変えたら読み直す
      document.addEventListener("ai-job-finished", ({ detail }) => {
        if (detail.changed && detail.owner !== this && detail.job.projectId === this.projectId && this.isConnected) this.resume();
      });
    }

    reset() {
      this.sceneIds = new Set();
      this.intent = "";
      this.stages = ["setup"]; // 進む工程(Checkの結果で足す)
      this.index = 0;
      this.result = null; // 今の工程の提案(ReconcileProposalInfo)
      this.drawnResult = null; // 画面に描いてある提案
      this.notes = []; // 上の工程へ伝えること
      this.applied = []; // Applyした工程の変わった所({stage, changes})
      this.findings = {}; // Checkの結果(area -> {needs_change, points})
      this.directionStale = [];
      this.proposalPoints = []; // 企画からの変更として記録する食い違い
      this.sceneFailures = []; // Scenesで提案を作れなかったシーン({id, label, detail})
      this.busy = null;
    }

    connectedCallback() {
      if (this.querySelector("#rc-body")) return; // 取っておいたパネルを出し直した(resumeが続ける)
      this.innerHTML = `
        <div class="panel-header" id="rc-header"></div>
        <div class="panel-body" id="rc-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>`;
    }

    async load(projectId, dramaturgyId) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = new EditorDraft(projectId);
      try {
        if (!(await this.draft.ensure())) {
          this.dispatchEvent(new CustomEvent("reconcile-closed", { bubbles: true }));
          return;
        }
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      }
      this.render();
    }

    // 離れていた画面に戻った・ほかで下書きが変わった: 下書きを読み直して続ける
    async resume() {
      const before = this.draft.draftId;
      try {
        if (!AiJob.locks(this.projectId)) {
          if (!(await this.draft.ensure())) {
            this.dispatchEvent(new CustomEvent("reconcile-closed", { bubbles: true }));
            return;
          }
          if (this.draft.draftId !== before) this.result = null; // 下書きが新しくなったので、作った提案は使えない
        }
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      }
      this.render();
    }

    async reloadContent() {
      this.content = await this.draft.content();
    }

    get dramaturgy() {
      return ((this.content && this.content.dramaturgies) || []).find((d) => d.id === this.dramaturgyId) || null;
    }

    // [{act, scene, label, value}](幕・シーンの番号は1から)
    sceneEntries() {
      const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0);
      const acts = [...((this.dramaturgy && this.dramaturgy.acts) || [])].sort(byOrder);
      return acts.flatMap((act, i) =>
        [...(act.scenes || [])].sort(byOrder).map((scene, j) => ({
          act: i + 1,
          scene: j + 1,
          value: scene,
          actValue: act,
          label: `${t("common.actScene", { act: i + 1, scene: j + 1 })} ${scene.title || ""}`.trim(),
        }))
      );
    }

    get stage() {
      return this.stages[this.index];
    }

    // -------------------------------------------------------------------
    // 描画
    // -------------------------------------------------------------------

    render() {
      const title = this.dramaturgy ? this.dramaturgy.title : "";
      const header = this.querySelector("#rc-header");
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">${escapeHtml(t("reconcile.title", { title: title || "" }))}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft ? this.draft.versionLabel() : "")}</span>
            <button type="button" class="${this.draft ? this.draft.versionButtonClass() : "btn"}" id="rc_save_version" ${this.busy ? "disabled" : ""}>${iconLabel("version", escapeHtml(t("common.button.saveVersion")))}</button>
          </div>
        </div>`;
      header.querySelector("#rc_save_version").addEventListener("click", () => this.saveVersion());

      const body = this.querySelector("#rc-body");
      const inputs = this.drawnResult === this.result && this.drawnStage === this.stage ? this.currentInputs(body) : [];
      this.drawnResult = this.result;
      this.drawnStage = this.stage;
      if (!this.dramaturgy) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("common.dramaturgyNotFound"))}</p>`;
        return;
      }
      const steps = this.stages
        .map((key, i) => {
          const label = key === "setup" ? t("reconcile.stage.start") : key === "done" ? t("reconcile.stage.done") : reconcileStage(key).label;
          const cls = i < this.index ? "done" : i === this.index ? "current" : "";
          return `<li class="${cls}">${escapeHtml(label)}</li>`;
        })
        .join("");
      body.innerHTML = `
        <ol class="rc-steps">${steps}${this.stages.includes("done") ? "" : `<li class="rc-steps-more">…</li>`}</ol>
        <div class="rc-stage">${this.stageHtml()}</div>`;
      for (const [selector, property, value] of inputs) {
        const el = body.querySelector(selector);
        if (el) el[property] = value;
      }
      this.wire(body);
    }

    // 提案の文を手で直した・項目を外したか
    proposalEdited() {
      return (
        [...this.querySelectorAll("[data-rc-field]")].some((el) => el.value !== el.defaultValue) ||
        [...this.querySelectorAll("[data-rc-item]")].some((el) => !el.checked)
      );
    }

    // 提案と記録の欄の今の入力([セレクタ, 属性, 値])。同じ内容を描き直すとき(処理中の表示・失敗の後・画面に戻ったとき)に、
    // 手で直した内容を戻すため
    currentInputs(body) {
      return [
        ...[...body.querySelectorAll("[id^='rc_log_']")].map((el) => [`#${el.id}`, "value", el.value]),
        ...[...body.querySelectorAll("[data-rc-field]")].map((el) => [`[data-rc-field="${el.dataset.rcField}"]`, "value", el.value]),
        ...[...body.querySelectorAll("[data-rc-item]")].map((el) => [`[data-rc-item="${el.dataset.rcItem}"]`, "checked", el.checked]),
      ];
    }

    stageHtml() {
      if (this.stage === "setup") return this.setupHtml();
      if (this.stage === "done") return this.doneHtml();
      const info = reconcileStage(this.stage);
      const r = this.result;
      // 生成AIの処理の進み具合は、上の帯(ai_job.js)に出る
      const busy = this.busy && !AiJob.current ? `<p class="rc-busy">${escapeHtml(this.busy)}</p>` : "";
      const failures = this.stage === "scenes" && this.sceneFailures.length
        ? `<div class="rc-note field-warning"><b>${escapeHtml(t("reconcile.failedScenes"))}</b><ul>${this.sceneFailures
            .map((f) => `<li>${escapeHtml(f.label)}: ${escapeHtml(f.detail)}</li>`)
            .join("")}</ul><button type="button" class="btn" data-rc="retry-failed" ${this.busy ? "disabled" : ""}>${iconLabel("reload", escapeHtml(t("reconcile.retryFailed")))}</button></div>`
        : "";
      const points = this.findings[this.stage] ? this.findings[this.stage].points : [];
      const pointsHtml = points.length
        ? `<div class="rc-points"><b>${escapeHtml(t("reconcile.researcherPoints"))}</b><ul>${points.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul></div>`
        : "";
      if (this.stage === "proposal" && !r) {
        return `
          <h3 class="panel-section-title">${escapeHtml(info.label)}</h3>
          <p>${escapeHtml(info.what)}</p>${pointsHtml}${busy}
          <div class="panel-actions rc-actions">
            <button type="button" class="btn btn-primary" data-rc="record-proposal" ${this.busy ? "disabled" : ""}>${iconLabel("logging", escapeHtml(t("reconcile.addProposalToLog")))}</button>
            <button type="button" class="btn" data-rc="propose" ${this.busy ? "disabled" : ""} title="${escapeAttr(t("reconcile.proposeRevisionTitle", { agent: info.agent }))}">${iconLabel("ai_single", escapeHtml(t("reconcile.proposeRevision")))}</button>
            <button type="button" class="btn" data-rc="skip" ${this.busy ? "disabled" : ""}>${iconLabel("skip_forward", escapeHtml(t("common.button.skip")))}</button>
          </div>`;
      }
      const head = `
        <h3 class="panel-section-title">${escapeHtml(info.label)} <span class="field-hint">${escapeHtml(t("reconcile.agent", { agent: info.agent }))}</span></h3>
        <p>${escapeHtml(info.what)}</p>${pointsHtml}`;
      if (!r) {
        return `${head}${busy}
          <div class="panel-actions rc-actions">
            <button type="button" class="btn btn-primary" data-rc="propose" ${this.busy ? "disabled" : ""} title="${escapeAttr(t("common.callsAi"))}">${iconLabel(
              this.stage === "scenes" && this.sceneIds.size > 1 ? "ai_all" : "ai_single",
              escapeHtml(this.stage === "check" ? t("reconcile.check") : this.stage === "scenes" ? t("reconcile.proposeScenes", { count: this.sceneIds.size }) : t("reconcile.propose"))
            )}</button>
            <button type="button" class="btn" data-rc="skip" ${this.busy ? "disabled" : ""}>${iconLabel("skip_forward", escapeHtml(t("common.button.skip")))}</button>
            <button type="button" class="btn" data-rc="stop" ${this.busy ? "disabled" : ""}>${iconLabel("check", escapeHtml(t("reconcile.finishHere")))}</button>
          </div>`;
      }
      const list = (title, items) => (items && items.length ? `<div class="rc-note"><b>${escapeHtml(title)}</b><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>` : "");
      const message = `<div class="rc-message">${escapeHtml(r.message || "")}</div>${list(t("reconcile.questions"), r.questions)}${list(t("reconcile.warnings"), r.warnings)}`;
      if (this.stage === "check") {
        const rows = RECONCILE_AREAS.map((area) => {
          const f = this.findings[area] || { needs_change: false, points: [] };
          return `<li class="${f.needs_change ? "rc-mismatch" : ""}"><b>${escapeHtml(reconcileAreaLabel(area))}</b>: ${
            f.needs_change ? `${escapeHtml(t("reconcile.mismatch"))}<ul>${f.points.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>` : escapeHtml(t("reconcile.consistent"))
          }</li>`;
        }).join("");
        return `${head}${message}<ul class="rc-findings">${rows}</ul>
          ${list(t("reconcile.directionStale"), this.directionStale)}${busy}
          <div class="panel-actions rc-actions">
            <button type="button" class="btn btn-primary" data-rc="next" ${this.busy ? "disabled" : ""}>${iconLabel("skip_forward", escapeHtml(t("common.button.next")))}</button>
            <button type="button" class="btn" data-rc="propose" title="${escapeAttr(t("common.callsAi"))}" ${this.busy ? "disabled" : ""}>${iconLabel("ai_single", escapeHtml(t("reconcile.checkAgain")))}</button>
            <button type="button" class="btn" data-rc="stop" ${this.busy ? "disabled" : ""}>${iconLabel("check", escapeHtml(t("reconcile.finishHere")))}</button>
          </div>`;
      }
      if (!r.proposal) {
        return `${head}${message}${failures}<p class="field-hint">${escapeHtml(this.sceneFailures.length ? t("reconcile.nothingElse") : t("reconcile.nothing"))}</p>${busy}
          <div class="panel-actions rc-actions">
            <button type="button" class="btn btn-primary" data-rc="skip" ${this.busy ? "disabled" : ""}>${iconLabel("skip_forward", escapeHtml(t("common.button.next")))}</button>
            <button type="button" class="btn" data-rc="propose" title="${escapeAttr(t("common.callsAi"))}" ${this.busy ? "disabled" : ""}>${iconLabel("ai_single", escapeHtml(t("reconcile.proposeAgain")))}</button>
            <button type="button" class="btn" data-rc="stop" ${this.busy ? "disabled" : ""}>${iconLabel("check", escapeHtml(t("reconcile.finishHere")))}</button>
          </div>`;
      }
      return `${head}${message}${failures}
        <div class="rc-proposal">${this.proposalHtml(r.proposal)}</div>
        ${list(t("reconcile.changes"), r.changes)}${busy}
        <div class="panel-actions rc-actions">
          <button type="button" class="btn btn-primary" data-rc="apply" ${this.busy ? "disabled" : ""}>${iconLabel("check", escapeHtml(info.world ? t("reconcile.applyToProject") : t("common.button.apply")))}</button>
          <button type="button" class="btn" data-rc="propose" title="${escapeAttr(t("common.callsAi"))}" ${this.busy ? "disabled" : ""}>${iconLabel("ai_single", escapeHtml(t("reconcile.proposeAgain")))}</button>
          <button type="button" class="btn" data-rc="skip" ${this.busy ? "disabled" : ""}>${iconLabel("skip_forward", escapeHtml(t("common.button.skip")))}</button>
          <button type="button" class="btn" data-rc="stop" ${this.busy ? "disabled" : ""}>${iconLabel("check", escapeHtml(t("reconcile.finishHere")))}</button>
        </div>
        <p class="field-hint">${escapeHtml(t("reconcile.applyHint"))}</p>`;
    }

    setupHtml() {
      const unsaved = SceneEdits.count(this.dramaturgyId);
      const scenes = this.sceneEntries()
        .map((e) => {
          const lines = ((e.value.script || {}).lines || []).length;
          return `<label class="rc-scene"><input type="checkbox" data-rc-scene="${escapeAttr(e.value.id)}" ${this.sceneIds.has(e.value.id) ? "checked" : ""}>
            ${escapeHtml(e.label)} <span class="field-hint">${escapeHtml(lines ? t("reconcile.lineCount", { count: lines }) : t("reconcile.noLines"))}</span></label>`;
        })
        .join("");
      return `
        <h3 class="panel-section-title">${escapeHtml(t("reconcile.setupTitle"))}</h3>
        <p>${escapeHtml(t("reconcile.setupIntro"))}</p>
        ${unsaved ? `<p class="field-error">${escapeHtml(t("reconcile.unsaved", { count: unsaved }))}</p>` : ""}
        <div class="field">
          <label>${escapeHtml(t("reconcile.scenesLabel"))}</label>
          <div class="rc-scene-tools"><button type="button" class="btn" data-rc="all">${escapeHtml(t("common.button.selectAll"))}</button><button type="button" class="btn" data-rc="none">${escapeHtml(t("common.button.selectNone"))}</button></div>
          <div class="rc-scene-list">${scenes || `<p class="field-hint">${escapeHtml(t("reconcile.noScenes"))}</p>`}</div>
        </div>
        <div class="field">
          <label for="rc_intent">${escapeHtml(t("reconcile.intentLabel"))}</label>
          <textarea id="rc_intent" placeholder="${escapeAttr(t("reconcile.intentPlaceholder"))}">${escapeHtml(this.intent)}</textarea>
        </div>
        <div class="panel-actions rc-actions">
          <button type="button" class="btn btn-primary" data-rc="start" ${unsaved ? "disabled" : ""}>${iconLabel("play", escapeHtml(t("reconcile.start")))}</button>
        </div>`;
    }

    doneHtml() {
      const changes = this.applied.flatMap((a) => a.changes.map((c) => `${reconcileStage(a.stage).label}: ${c}`));
      const labels = this.sceneEntries().filter((e) => this.sceneIds.has(e.value.id)).map((e) => e.label);
      const lines = (items) => escapeHtml(items.join("\n"));
      return `
        <h3 class="panel-section-title">${escapeHtml(t("reconcile.stage.done"))} <span class="field-hint">${escapeHtml(t("reconcile.doneHint"))}</span></h3>
        <p>${escapeHtml(changes.length ? t("reconcile.appliedCount", { count: changes.length }) : t("reconcile.nothingApplied"))}</p>
        ${this.directionStale.length ? `<p class="field-warning field-hint">${escapeHtml(t("reconcile.directionStaleList", { scenes: this.directionStale.join(t("common.listSeparator")) }))}</p>` : ""}
        <p class="field-hint">${escapeHtml(t("reconcile.recordHint"))}</p>
        <div class="field"><label for="rc_log_title">${escapeHtml(t("report.log.fieldTitle"))}</label><input type="text" id="rc_log_title" value="${escapeAttr(t("reconcile.defaultLogTitle"))}"></div>
        <div class="field"><label for="rc_log_intent">${escapeHtml(t("report.log.fieldIntent"))}</label><textarea id="rc_log_intent">${escapeHtml(this.intent)}</textarea></div>
        <div class="field"><label for="rc_log_scenes">${escapeHtml(t("report.log.fieldScenes"))}</label><textarea id="rc_log_scenes">${lines(labels)}</textarea></div>
        <div class="field"><label for="rc_log_changes">${escapeHtml(t("report.log.fieldChanges"))}</label><textarea id="rc_log_changes">${lines(changes)}</textarea></div>
        <div class="field"><label for="rc_log_points">${escapeHtml(t("report.log.fieldProposalPoints"))}</label><textarea id="rc_log_points">${lines(this.proposalPoints)}</textarea></div>
        <div class="panel-actions rc-actions">
          <button type="button" class="btn btn-primary" data-rc="record" ${this.busy ? "disabled" : ""}>${iconLabel("logging", escapeHtml(t("reconcile.addToLog")))}</button>
          <button type="button" class="btn" data-rc="restart" ${this.busy ? "disabled" : ""}>${iconLabel("reset", escapeHtml(t("reconcile.startOver")))}</button>
        </div>`;
    }

    // 提案の項目(チェックボックスで外せる・文は直せる)。data-rc-itemは「配列の名前.番号」、data-rc-fieldはその項目の欄
    proposalHtml(proposal) {
      const entries = this.sceneEntries();
      const acts = [...new Map(entries.map((e) => [e.act, e.actValue])).entries()];
      const text = (path, label, value, current) => `
        <div class="field"><label>${escapeHtml(label)}</label>
          ${current !== undefined ? `<div class="rc-current"><span class="field-hint">${escapeHtml(t("reconcile.current"))}</span> ${escapeHtml(current || t("common.none"))}</div>` : ""}
          <textarea data-rc-field="${path}">${escapeHtml(value || "")}</textarea></div>`;
      const item = (path, title, inner) => `
        <div class="rc-item"><label class="rc-item-head"><input type="checkbox" data-rc-item="${path}" checked> <b>${escapeHtml(title)}</b></label>${inner}</div>`;
      const plain = (v) => (v !== null && typeof v === "object" ? JSON.stringify(v) : String(v)); // 入れ子の値(語尾・特徴等)
      const readOnly = (obj) =>
        `<ul class="rc-readonly">${Object.entries(obj)
          .filter(([, v]) => v !== "" && v !== null && !(Array.isArray(v) && !v.length))
          .map(([k, v]) => `<li><span class="field-hint">${escapeHtml(k)}:</span> ${escapeHtml(Array.isArray(v) ? v.map(plain).join(", ") : plain(v))}</li>`)
          .join("")}</ul>`;
      if (this.stage === "scenes") {
        return proposal.scenes
          .map((s, i) => {
            const e = entries.find((x) => x.act === s.act && x.scene === s.scene);
            return item(`scenes.${i}`, e ? e.label : t("common.actScene", { act: s.act, scene: s.scene }),
              (s.title ? text(`scenes.${i}.title`, t("common.field.title"), s.title, e ? e.value.title : undefined) : "") +
              text(`scenes.${i}.synopsis`, t("common.field.synopsis"), s.synopsis, e ? e.value.synopsis : undefined));
          })
          .join("");
      }
      if (this.stage === "synopsis") {
        const work = proposal.synopsis
          ? item("synopsis", t("reconcile.workSynopsis"), text("synopsis", t("common.field.synopsis"), proposal.synopsis, this.dramaturgy.synopsis))
          : "";
        return work + proposal.acts
          .map((a, i) => {
            const act = (acts.find(([n]) => n === a.number) || [])[1];
            return item(`acts.${i}`, `${t("common.act", { act: a.number })} ${(act && act.title) || ""}`.trim(),
              (a.title ? text(`acts.${i}.title`, t("common.field.title"), a.title, act ? act.title : undefined) : "") +
              (a.synopsis ? text(`acts.${i}.synopsis`, t("common.field.synopsis"), a.synopsis, act ? act.synopsis : undefined) : ""));
          })
          .join("");
      }
      if (this.stage === "proposal") {
        const p = proposal.proposal;
        const current = this.dramaturgy.proposal || {};
        return ["logline", "catchphrase", "intent", "target_area", "synopsis"]
          .filter((k) => (p[k] || "") !== (current[k] || ""))
          .map((k) => text(`proposal.${k}`, proposalFieldLabel(k), p[k], current[k]))
          .join("") || `<p class="field-hint">${escapeHtml(t("reconcile.noTextChanges"))}</p>`;
      }
      // casting・characters・groups・relationships: 項目ごとに外せる(中身は直さない)
      return Object.entries(proposal)
        .flatMap(([key, items]) => (items || []).map((x, i) => item(`${key}.${i}`, x.character || x.name || x.label || `${key} ${i + 1}`, readOnly(x))))
        .join("");
    }

    // 画面の提案を、Applyで送る形に戻す(外した項目を除き、直した文を入れる)
    collectProposal() {
      const proposal = JSON.parse(JSON.stringify(this.result.proposal));
      const box = this.querySelector(".rc-proposal");
      box.querySelectorAll("[data-rc-field]").forEach((el) => {
        const parts = el.dataset.rcField.split(".");
        let target = proposal;
        parts.slice(0, -1).forEach((p) => (target = target[p]));
        target[parts[parts.length - 1]] = el.value;
      });
      const removed = {};
      box.querySelectorAll("[data-rc-item]").forEach((el) => {
        if (el.checked) return;
        const [key, index] = el.dataset.rcItem.split(".");
        if (index === undefined) proposal[key] = "";
        else (removed[key] = removed[key] || new Set()).add(Number(index));
      });
      for (const [key, indexes] of Object.entries(removed)) proposal[key] = proposal[key].filter((_, i) => !indexes.has(i));
      return proposal;
    }

    wire(body) {
      body.querySelectorAll("[data-rc]").forEach((b) => b.addEventListener("click", () => this.action(b.dataset.rc)));
      body.querySelectorAll("[data-rc-scene]").forEach((c) =>
        c.addEventListener("change", () => (c.checked ? this.sceneIds.add(c.dataset.rcScene) : this.sceneIds.delete(c.dataset.rcScene)))
      );
      const intent = body.querySelector("#rc_intent");
      if (intent) intent.addEventListener("input", () => (this.intent = intent.value));
    }

    // -------------------------------------------------------------------
    // 操作
    // -------------------------------------------------------------------

    async action(name) {
      if (this.busy) return;
      if (name === "all" || name === "none") {
        this.sceneIds = new Set(name === "all" ? this.sceneEntries().map((e) => e.value.id) : []);
        return this.render();
      }
      if (name === "start") {
        if (!this.sceneIds.size) return showToast(t("reconcile.chooseScenes"), "error");
        this.stages = ["setup", "scenes", "synopsis", "check"];
        return this.next();
      }
      // 手で直した提案があれば、新しい提案で置き換える前に確かめる
      if (name === "propose" && this.proposalEdited() && !confirm(t("common.confirmUnsaved"))) return;
      if (name === "propose") return this.stage === "scenes" ? this.proposeScenes() : this.propose();
      if (name === "retry-failed") return this.proposeScenes(this.sceneFailures.map((f) => f.id));
      if (name === "apply") return this.apply();
      if (name === "next" || name === "skip") return this.next();
      if (name === "record-proposal") {
        this.proposalPoints = [...(this.findings.proposal ? this.findings.proposal.points : [])];
        showToast(t("reconcile.proposalToLog"), "info");
        return this.next();
      }
      if (name === "stop") {
        this.stages = [...this.stages.slice(0, this.index + 1), "done"];
        return this.next();
      }
      if (name === "record") return this.record();
      if (name === "restart") {
        this.reset();
        await this.reloadContent();
        return this.render();
      }
    }

    next() {
      this.result = null;
      this.sceneFailures = [];
      if (this.stage === "check" && !this.stages.includes("done")) {
        // Checkで食い違いのあった所だけを進む
        this.stages.push(...RECONCILE_AREAS.filter((a) => this.findings[a] && this.findings[a].needs_change), "done");
      }
      this.index = Math.min(this.index + 1, this.stages.length - 1);
      this.render();
    }

    // 生成AIの処理を始める。Saveしていない入力があれば先に保存を求める(下書きの台本を使うため)。始められなければnull
    beginJob(label, total = 1) {
      const unsaved = SceneEdits.count(this.dramaturgyId);
      if (unsaved) {
        showToast(t("reconcile.unsaved", { count: unsaved }), "error");
        return null;
      }
      const job = AiJob.begin({
        projectId: this.projectId, dramaturgyId: this.dramaturgyId, title: this.dramaturgy.title || "", label, total,
      });
      if (!job) return null;
      this.busy = AiJob.status();
      this.render();
      return job;
    }

    // 終わった: 別の画面に移っていれば、戻れば続けられることを知らせる
    endJob(job) {
      this.busy = null;
      AiJob.end(job, { owner: this });
      if (!this.isConnected) showToast(t("reconcile.finishedElsewhere"), "ok");
      this.render();
    }

    async propose() {
      const info = reconcileStage(this.stage);
      const job = this.beginJob(() => t("reconcile.thinking", { agent: info.agent }));
      if (!job) return;
      try {
        this.result = await AiJob.call(job, () => this.requestProposal([...this.sceneIds], job));
        if (this.stage === "check") {
          this.findings = {};
          for (const f of this.result.findings || []) this.findings[f.area] = f;
          this.directionStale = this.result.direction_stale || [];
        }
      } catch (e) {
        showApiError(e);
      } finally {
        this.endJob(job);
      }
    }

    requestProposal(sceneIds, job) {
      return apiFetch(`${this.draft.base()}/reconcile`, {
        method: "POST",
        job,
        bodyObj: {
          dramaturgy_id: this.dramaturgyId,
          stage: this.stage,
          scene_ids: sceneIds,
          intent: this.intent,
          notes: this.notes,
          points: this.findings[this.stage] ? this.findings[this.stage].points : [],
        },
      });
    }

    // Scenes: 選んだシーンを1シーンずつ送り(1回の送信を小さくするため)、提案を1つの一覧に集める。
    // onlyIdsを渡すと、そのシーンだけ送り直して今の一覧に足す(Retry Failed)
    async proposeScenes(onlyIds = null) {
      const entries = this.sceneEntries().filter((e) => this.sceneIds.has(e.value.id) && (!onlyIds || onlyIds.includes(e.value.id)));
      if (!entries.length) return;
      if (entries.length > 1 && !AiJob.current && !confirm(t("reconcile.confirmScenes", { count: entries.length }))) return;
      const job = this.beginJob((j) => t("reconcile.thinkingScene", { index: j.index + 1, total: j.total, scene: j.scene }), entries.length);
      if (!job) return;
      const keep = onlyIds && this.result ? this.result : null;
      const merged = keep
        ? {
            ...keep,
            proposal: keep.proposal ? { scenes: [...keep.proposal.scenes] } : null,
            changes: [...keep.changes],
            warnings: [...keep.warnings],
            questions: [...keep.questions],
            base_revision: keep.proposal ? keep.base_revision : null, // 提案の無い結果の番号は使わない
          }
        : { stage: "scenes", message: "", proposal: null, changes: [], warnings: [], questions: [], upstream_note: "", base_revision: null };
      const messages = keep && keep.message ? [keep.message] : [];
      const notes = keep && keep.upstream_note ? [keep.upstream_note] : [];
      const failures = [];
      for (const [i, entry] of entries.entries()) {
        if (job.stop) {
          failures.push(...entries.slice(i).map((e) => ({ id: e.value.id, label: e.label, detail: t("reconcile.stopped") })));
          break;
        }
        AiJob.step(job, i, entry.label);
        try {
          const r = await AiJob.call(job, () => this.requestProposal([entry.value.id], job));
          if (merged.base_revision === null || merged.base_revision === undefined) merged.base_revision = r.base_revision;
          if (r.message) messages.push(`${entry.label}: ${r.message}`);
          if (r.upstream_note) notes.push(`${entry.label}: ${r.upstream_note}`);
          merged.warnings.push(...(r.warnings || []).map((w) => `${entry.label}: ${w}`));
          merged.questions.push(...(r.questions || []).map((q) => `${entry.label}: ${q}`));
          if (r.proposal && r.proposal.scenes.length) {
            merged.proposal = merged.proposal || { scenes: [] };
            merged.proposal.scenes.push(...r.proposal.scenes);
            merged.changes.push(...r.changes);
          }
        } catch (e) {
          failures.push({ id: entry.value.id, label: entry.label, detail: e.detail || e.message });
          if (e.status === 429 && e.limit === "rpd") {
            failures.push(...entries.slice(i + 1).map((x) => ({ id: x.value.id, label: x.label, detail: t("reconcile.dailyLimit") })));
            break;
          }
        }
      }
      merged.message = messages.join("\n");
      merged.upstream_note = notes.join(" / ");
      this.sceneFailures = failures;
      this.result = merged.base_revision === null || merged.base_revision === undefined ? null : merged;
      if (!this.result && failures.length) {
        showToast(t("reconcile.proposalFailed", { count: failures.length }), "error");
        this.result = { ...merged, proposal: null }; // 失敗の一覧とRetry Failedを出すため(提案が無いのでApplyは出ない)
      }
      if (keep) this.drawnResult = this.result; // 今の一覧の後ろに足しただけなので、手で直した内容を引き継ぐ
      this.endJob(job);
    }

    async apply() {
      const info = reconcileStage(this.stage);
      if (info.world && !confirm(t("reconcile.confirmWorld", { label: info.label }))) return;
      const proposal = this.collectProposal();
      this.busy = t("reconcile.applying");
      this.render();
      try {
        const result = await apiFetch(`${this.draft.base()}/reconcile/apply`, {
          method: "POST",
          bodyObj: {
            dramaturgy_id: this.dramaturgyId,
            stage: this.stage,
            scene_ids: [...this.sceneIds],
            proposal,
            base_revision: this.result.base_revision,
          },
        });
        this.draft.noteChange();
        this.applied.push({ stage: this.stage, changes: result.changes });
        const note = (this.result.upstream_note || "").trim();
        this.notes.push(`${info.label}: ${note || result.changes.join(t("common.listSeparator"))}`);
        showToast(t("reconcile.applied", { label: info.label }), "ok");
        if (result.warnings && result.warnings.length) showToast(result.warnings.join(" / "), "warn");
        await this.reloadContent();
        this.dispatchEvent(new CustomEvent("reconcile-applied", { bubbles: true }));
        this.busy = null;
        this.next();
      } catch (e) {
        this.busy = null;
        showApiError(e);
        this.render();
      }
    }

    async record() {
      const box = this.querySelector(".rc-stage");
      const lines = (id) => box.querySelector(id).value.split("\n").map((x) => x.trim()).filter(Boolean);
      this.busy = t("reconcile.recording");
      try {
        await apiFetch(`/projects/${this.projectId}/change-log`, {
          method: "POST",
          bodyObj: {
            dramaturgy_id: this.dramaturgyId,
            source: "reconcile",
            title: box.querySelector("#rc_log_title").value,
            intent: box.querySelector("#rc_log_intent").value,
            scenes: lines("#rc_log_scenes"),
            changes: lines("#rc_log_changes"),
            proposal_points: lines("#rc_log_points"),
          },
        });
        showToast(t("reconcile.recorded"), "ok");
        this.busy = null;
        this.reset();
        await this.reloadContent();
      } catch (e) {
        this.busy = null;
        showApiError(e);
        return; // 描き直すと、記録する内容の入力が消える
      }
      this.render();
    }

    async saveVersion() {
      try {
        if (!(await SceneEdits.beforeVersion(this.draft, this.dramaturgyId))) return;
        const version = await this.draft.confirm();
        if (version === null) {
          showToast(t("draft.nothingToConfirm", { version: this.draft.versionLabel() }), "info");
          return;
        }
        showToast(t("draft.confirmed", { version }), "ok");
        this.dispatchEvent(new CustomEvent("reconcile-saved", { bubbles: true }));
        await this.reloadContent();
        this.result = null; // 下書きが新しくなったので、作った提案は使えない
        this.render();
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
