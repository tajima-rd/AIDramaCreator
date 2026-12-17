"use strict";
/*
 * <report-editor-panel> — Edit > Report Editor が開く、Treeで選んだ作品の制作報告書と変更の記録のパネル(docs/architecture.md 12節)。
 * 中身は<production-report-view>(下)。報告書・変更の記録は下書きを通らずにすぐ保存されるので、Save Versionは置かない。
 *
 * <production-report-view>:
 * 上: 選んだ報告書・変更の記録への操作の行(保存・生成AI・PDF/Markdownの出力・Finalize(発行)等。Dramaturgy EditorのScenesタブ・用語辞書と同じ置き方)。
 * 左: 報告書の一覧(第1報・第2報…)・New Report(段階を選ぶ)・Change Log(変更の記録)。
 * 右: 選んだ報告書の編集(Basic Infoの見出しの横の歯車で基本情報の固定項目を入れる。章ごとにDraft(生成AIのアイコン)を選び、文章を書く/書かせる。
 *     協議事項)。
 * 画面の文字列はt()で引く(i18n.js。キーはreport.*)。報告書の中身(基本情報の表の行・事実・章の文章・出力)は報告書の言語(日本語)のまま。
 * - 事実(表・一覧)は確定した正本から集める。未確定の変更は入らないので、Reload Factsの前にSave Versionする
 * - 発行した報告書は直せない(出力だけ)。発行の前でもPDFを下書きとして出せる
 * t/apiFetch/rawApiFetch/withRateLimitRetry/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/escapeAttrをグローバル利用する。
 */

// 段階・章・基本情報の固定項目の表示名(キーはリテラルで書く。i18n.js)
function rpStageLabel(key, fallback) {
  const labels = {
    proposal: t("report.stage.proposal"),
    characters: t("report.stage.characters"),
    scenes: t("report.stage.scenes"),
    script: t("report.stage.script"),
    direction: t("report.stage.direction"),
    translation: t("report.stage.translation"),
    recording: t("report.stage.recording"),
    final: t("report.stage.final"),
  };
  return labels[key] || fallback || key;
}
function rpSectionLabel(key, fallback) {
  const labels = {
    overview: t("report.section.overview"),
    progress: t("report.section.progress"),
    results: t("report.section.results"),
    consistency: t("report.section.consistency"),
    diff: t("report.section.diff"),
  };
  return labels[key] || fallback || key;
}
function rpProfileFields() {
  return [
    ["business_name", t("report.profile.businessName")],
    ["client", t("report.profile.client")],
    ["contractor", t("report.profile.contractor")],
    ["contract_period", t("report.profile.contractPeriod")],
    ["person_in_charge", t("report.profile.personInCharge")],
  ];
}
function rpSourceLabel(source) {
  if (source === "reconcile") return t("report.log.sourceReconcile");
  if (source === "comparison") return t("report.log.sourceComparison");
  return t("report.log.sourceManual");
}
const rpStatusLabel = (status) => (status === "issued" ? t("report.status.finalized") : t("report.status.draft"));
// 見出しと、報告書(出力)での章の名前が違えば、出力の名前を説明として添える
const rpOutputNameHint = (heading, outputName) =>
  outputName && outputName !== heading ? ` <span class="field-hint">${escapeHtml(outputName)}</span>` : "";

// 集めた事実(ProductionReportBlockの並び)を、表・箇条書きのHTMLにする(Markdownの文字列では出さない)
function rpFactsHtml(blocks) {
  if (!blocks.length) return `<p class="field-hint">${escapeHtml(t("report.detail.noFacts"))}</p>`;
  return blocks
    .map((b) => {
      if (b.kind === "note") return `<div class="rp-fact-note">${escapeHtml(b.text)}</div>`;
      if (b.kind === "ul") return `<ul class="rp-fact-list">${b.items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`;
      if (b.kind === "table") {
        const head = b.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("");
        const rows = b.rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("");
        return `<table class="rp-fact-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
      }
      return `<p class="rp-fact-text">${escapeHtml(b.text)}</p>`;
    })
    .join("");
}

customElements.define(
  "production-report-view",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
      this.draft = null;
      this.reports = [];
      this.stages = {};
      this.selected = null; // 報告書の番号、または"log"(変更の記録)・"compare"(企画書との比較。proposal_comparison.js)
      this.report = null; // 選んだ報告書(ProductionReportInfo)
      this.log = []; // 変更の記録
      this.busy = null;
      this.busyNumber = null; // 処理中の報告書の番号(待つ間に、ほかの項目を選べる)
      // 画面を離れて戻った後に、章の下書きが終わった: 書けた報告書を読み直す
      this.onJobFinished = ({ detail }) => {
        if (detail.owner !== this && detail.job.target === this.jobTarget(this.selected)) this.select(this.selected);
      };
    }

    connectedCallback() {
      document.addEventListener("ai-job-finished", this.onJobFinished);
    }

    disconnectedCallback() {
      document.removeEventListener("ai-job-finished", this.onJobFinished);
    }

    // 章の下書きの処理(AiJob)の対象の名前
    jobTarget(number) {
      return `report/${this.projectId}/${this.dramaturgyId}/${number}`;
    }

    // 生成AIが書いている報告書か(書き終わるまで、その報告書は直せない)
    writing(number) {
      return !!AiJob.current && AiJob.current.target === this.jobTarget(number);
    }

    async load(projectId, dramaturgyId, draft) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = draft;
      this.innerHTML = `
        <div class="script-csv-bar" id="rp-bar"></div>
        <div class="panel-master-detail panel-master-detail--fill">
          <div class="panel-master" id="rp-master"></div>
          <div class="panel-detail" id="rp-detail"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
        </div>`;
      try {
        await ProposalComparison.fetch(projectId, dramaturgyId); // 企画書との比較の途中経過があれば、一覧に出す
      } catch (e) {
        showApiError(e);
      }
      await this.reloadList();
      const last = this.reports[this.reports.length - 1];
      await this.select(last ? last.number : "log");
    }

    get base() {
      return `/projects/${this.projectId}/production-reports`;
    }

    query() {
      return `dramaturgy_id=${encodeURIComponent(this.dramaturgyId)}`;
    }

    async reloadList() {
      try {
        const result = await apiFetch(`${this.base}?${this.query()}`);
        this.reports = result.reports || [];
        this.stages = result.stages || {};
      } catch (e) {
        showApiError(e);
      }
      this.renderMaster();
    }

    async select(key) {
      this.selected = key;
      this.report = null;
      let report = null;
      try {
        if (key === "compare") {
          // 比較の結果は画面が持つ(読み込むものは無い)
        } else if (key === "log") {
          this.log = (await apiFetch(`/projects/${this.projectId}/change-log?${this.query()}`)).entries || [];
        } else {
          report = await apiFetch(`${this.base}/${key}?${this.query()}`);
        }
      } catch (e) {
        showApiError(e);
      }
      if (this.selected !== key) return; // 読む間に別の項目を選んだ
      this.report = report;
      this.renderMaster();
      this.renderDetail();
    }

    // -------------------------------------------------------------------
    // 左: 一覧
    // -------------------------------------------------------------------

    renderMaster() {
      const master = this.querySelector("#rp-master");
      if (!master) return;
      const hasDraft = this.reports.some((r) => r.status === "draft");
      const items = this.reports
        .map(
          (r) => `<div class="panel-master-item ${this.selected === r.number ? "selected" : ""}" data-report="${r.number}">
            <b>${escapeHtml(t("report.reportName", { number: r.number }))}</b> ${escapeHtml(rpStageLabel(r.stage, r.stage_label))}
            <span class="rp-status rp-status--${r.status}">${rpStatusLabel(r.status)}</span>
            <div class="field-hint">${escapeHtml(r.report_date)}</div></div>`
        )
        .reverse()
        .join("");
      const options = Object.entries(this.stages)
        .map(([key, label]) => `<option value="${escapeAttr(key)}">${escapeHtml(rpStageLabel(key, label))}</option>`)
        .join("");
      // 一覧はその中だけでスクロールし、下に作るボタンの行を固定で置く(Scenesタブと同じ方式)
      const scrollTop = master.querySelector(".panel-master-list") ? master.querySelector(".panel-master-list").scrollTop : 0;
      const { list, bar } = masterWithBar(master);
      list.innerHTML = `
        <div class="panel-master-item ${this.selected === "log" ? "selected" : ""}" data-report="log"><b>${escapeHtml(t("report.log.title"))}</b>
          <div class="field-hint">${escapeHtml(t("report.list.changeLogHint"))}</div></div>
        ${ProposalComparison.find(this.projectId, this.dramaturgyId)
          ? `<div class="panel-master-item ${this.selected === "compare" ? "selected" : ""}" data-report="compare"><b>${escapeHtml(t("comparison.title"))}</b>
          <div class="field-hint">${escapeHtml(t("comparison.listHint"))}</div></div>`
          : ""}
        ${items || `<div class="panel-master-empty">${escapeHtml(t("report.list.empty"))}</div>`}`;
      list.scrollTop = scrollTop;
      bar.innerHTML = `
        <select id="rp_stage" title="${escapeAttr(t("report.stage.selectTitle"))}" ${hasDraft ? "disabled" : ""}>${options}</select>
        <button type="button" class="btn btn-primary btn-icon" id="rp_new" ${hasDraft ? "disabled" : ""}
          ${iconOnlyAttrs(hasDraft ? t("report.list.newReportBlocked") : t("report.list.newReport"))}>${iconSvg("new_file")}</button>`;
      master.querySelector("#rp_new").addEventListener("click", () => this.create());
      master.querySelectorAll("[data-report]").forEach((el) =>
        el.addEventListener("click", () => this.select(/^\d+$/.test(el.dataset.report) ? Number(el.dataset.report) : el.dataset.report))
      );
    }

    async create() {
      const stage = this.querySelector("#rp_stage").value;
      try {
        const report = await apiFetch(this.base, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId, stage } });
        showToast(t("report.list.created", { number: report.number }), "ok");
        await this.reloadList();
        await this.select(report.number);
      } catch (e) {
        showApiError(e);
      }
    }

    async editProfile() {
      let profile;
      try {
        profile = await apiFetch(`/projects/${this.projectId}/report-profile?${this.query()}`);
      } catch (e) {
        showApiError(e);
        return;
      }
      const fields = rpProfileFields();
      openModal({
        title: escapeHtml(t("report.profile.dialogTitle")),
        bodyHtml:
          fields.map(([key, label]) => textField(`rp_p_${key}`, escapeHtml(label), profile[key] || "")).join("") +
          `<div class="field-hint">${escapeHtml(t("report.profile.dialogHint"))}</div>`,
        buttons: [
          { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
          {
            label: escapeHtml(t("common.button.save")), icon: "save",
            primary: true,
            onClick: async () => {
              const box = document.getElementById("modal-box");
              const body = { dramaturgy_id: this.dramaturgyId };
              for (const [key] of fields) body[key] = box.querySelector(`#rp_p_${key}`).value;
              try {
                await apiFetch(`/projects/${this.projectId}/report-profile`, { method: "PUT", bodyObj: body });
                closeModal();
                showToast(t("report.profile.saved"), "ok");
                if (this.report) await this.select(this.report.number);
              } catch (e) {
                showApiError(e);
              }
            },
          },
        ],
      });
    }

    // -------------------------------------------------------------------
    // 右: 報告書・変更の記録
    // -------------------------------------------------------------------

    // 上の行: 選んだ報告書(または変更の記録)への操作
    renderBar() {
      const bar = this.querySelector("#rp-bar");
      if (!bar) return;
      const r = this.report;
      if (this.selected === "log") {
        bar.innerHTML = `
          <button type="button" class="btn btn-primary" id="rp_log_add">${iconLabel("logging", escapeHtml(t("report.log.addEntry")))}</button>
          <button type="button" class="btn" id="rp_compare" title="${escapeAttr(t("comparison.buttonTitle"))}">${iconLabel("ai_all", escapeHtml(`${t("comparison.title")}...`))}</button>`;
        bar.querySelector("#rp_compare").addEventListener("click", () => this.startComparison());
        bar.querySelector("#rp_log_add").addEventListener("click", () => this.addLogEntry());
        return;
      }
      if (!r) {
        bar.innerHTML = "";
        return;
      }
      const draft = r.status === "draft";
      const lock = this.busy || this.writing(r.number) ? "disabled" : "";
      const button = (name, icon, label, title = "", primary = false) =>
        `<button type="button" class="btn ${primary ? "btn-primary" : ""}" data-rp="${name}" ${lock} title="${escapeAttr(title)}">${iconLabel(icon, escapeHtml(label))}</button>`;
      bar.innerHTML = [
        draft ? button("save", "save", t("common.button.save"), "", true) : "",
        draft ? button("generate", "ai_single", t("report.action.draftChecked"), t("report.action.draftCheckedTitle")) : "",
        draft ? button("refresh", "reload", t("report.action.reloadFacts"), t("report.action.reloadFactsTitle")) : "",
        button("pdf", "download", draft ? t("report.action.downloadPdfDraft") : t("report.action.downloadPdf")),
        button("md", "download", t("report.action.downloadMarkdown")),
        draft ? button("issue", "stamp", t("report.action.finalize"), t("report.action.finalizeTitle")) : "",
        draft ? button("delete", "delete", t("common.button.delete")) : "",
        this.busy
          ? `<span class="rc-busy">${escapeHtml(this.busyNumber === r.number ? this.busy : `${t("report.reportName", { number: this.busyNumber })}: ${this.busy}`)}</span>`
          : "",
      ].join("");
      bar.querySelectorAll("[data-rp]").forEach((b) => b.addEventListener("click", () => this.action(b.dataset.rp)));
    }

    startComparison() {
      const unconfirmed = !!(this.draft && this.draft.changeCount > 0);
      return ProposalComparison.open(this.projectId, this.dramaturgyId, unconfirmed, async (comparison) => {
        await this.select("compare");
        comparison.start();
      });
    }

    renderDetail() {
      const detail = this.querySelector("#rp-detail");
      if (!detail) return;
      if (this.selected === "compare") {
        return ProposalComparison.find(this.projectId, this.dramaturgyId).render(this);
      }
      this.renderBar();
      if (this.selected === "log") return this.renderLog(detail);
      const r = this.report;
      if (!r) {
        detail.innerHTML = "";
        return;
      }
      const draft = r.status === "draft";
      const lock = draft && !this.busy && !this.writing(r.number) ? "" : "disabled";
      const unconfirmed = this.draft && this.draft.changeCount > 0;
      const stageOptions = Object.entries(this.stages)
        .map(([key, label]) => `<option value="${escapeAttr(key)}" ${key === r.stage ? "selected" : ""}>${escapeHtml(rpStageLabel(key, label))}</option>`)
        .join("");
      const sections = r.sections
        .map(
          (s) => {
            const heading = rpSectionLabel(s.key === "progress" && r.final ? "results" : s.key, s.title);
            return `
        <div class="rp-section" data-section="${s.key}">
          <div class="rp-section-head">
            <h3 class="panel-section-title">${escapeHtml(heading)}${rpOutputNameHint(heading, s.title)}</h3>
            <label class="rp-ai" title="${escapeAttr(t("report.detail.draftCheckboxTitle"))}"><input type="checkbox" data-ai="${s.key}" ${s.source === "ai" ? "checked" : ""} ${lock}> ${iconSvg("ai_single")} ${escapeHtml(t("report.detail.draftCheckbox"))}</label>
          </div>
          <div class="field"><textarea class="prose" data-text="${s.key}" ${lock} placeholder="${draft ? escapeAttr(t("report.detail.textPlaceholder")) : ""}">${escapeHtml(s.text)}</textarea></div>
          <details class="rp-facts"><summary>${escapeHtml(t("report.detail.collectedFacts"))} <span class="field-hint">${escapeHtml(t("report.detail.collectedFactsHint"))}</span></summary><div class="rp-facts-body">${rpFactsHtml(s.facts)}</div></details>
        </div>`;
          }
        )
        .join("");
      detail.innerHTML = `
        <div class="rp-head">
          <h2>${escapeHtml(t("report.reportName", { number: r.number }))}
            <span class="rp-status rp-status--${r.status}">${escapeHtml(draft ? t("report.status.draft") : t("report.status.finalizedOn", { date: (r.issued_at || "").slice(0, 10) }))}</span></h2>
          <div class="rp-meta">
            <label>${escapeHtml(t("report.stage.title"))} <select id="rp_stage_edit" ${lock}>${stageOptions}</select></label>
            <label>${escapeHtml(t("report.detail.reportDate"))} <input type="date" id="rp_date" value="${escapeAttr(r.report_date)}" ${lock}></label>
            <span class="field-hint">${escapeHtml(t("report.detail.factsCollected", { time: (r.collected_at || "").slice(0, 16).replace("T", " ") }))}</span>
          </div>
          ${draft && unconfirmed ? `<p class="field-warning field-hint">${escapeHtml(t("report.detail.unconfirmedWarning"))}</p>` : ""}
        </div>
        <div class="rp-section">
          <div class="rp-section-head">
            <h3 class="panel-section-title">${escapeHtml(t("report.section.basicInfo"))}
              <button type="button" class="btn btn-icon rp-title-btn" id="rp_profile" ${iconOnlyAttrs(t("report.profile.editButton"))}>${iconSvg("setting")}</button></h3>
          </div>
          <table class="rp-basic">${r.basic
            .map((b) => `<tr><th>${escapeHtml(b.label)}</th><td>${escapeHtml(b.value) || `<span class="field-hint">-</span>`}</td></tr>`)
            .join("")}</table>
${draft ? "" : `<div class="field-hint">${escapeHtml(t("report.profile.finalizedHint"))}</div>`}
        </div>
        ${sections}
        <div class="rp-section">
          <h3 class="panel-section-title">${escapeHtml(t("report.section.consultation"))}</h3>
          <div class="field"><textarea class="prose" id="rp_consultation" ${lock} placeholder="${escapeAttr(t("report.detail.consultationPlaceholder"))}">${escapeHtml(r.consultation.join("\n"))}</textarea></div>
        </div>`;
      detail.querySelector("#rp_profile").addEventListener("click", () => this.editProfile());
    }

    collect() {
      const detail = this.querySelector("#rp-detail");
      return {
        dramaturgy_id: this.dramaturgyId,
        stage: detail.querySelector("#rp_stage_edit").value,
        report_date: detail.querySelector("#rp_date").value,
        sections: this.report.sections.map((s) => ({
          key: s.key,
          source: detail.querySelector(`[data-ai="${s.key}"]`).checked ? "ai" : "manual",
          text: detail.querySelector(`[data-text="${s.key}"]`).value,
        })),
        consultation: detail.querySelector("#rp_consultation").value.split("\n"),
      };
    }

    // 報告書(number)の処理の結果を画面に入れる。待つ間に別の項目を選んでいれば、その画面には入れない
    setReport(number, report) {
      if (this.selected === number) this.report = report;
    }

    // bodyは押した時点の入力(描き直す前に取っておく。描き直すと入力が消えるため)
    async save(number, body, quiet = false) {
      this.setReport(number, await apiFetch(`${this.base}/${number}`, { method: "PUT", bodyObj: body }));
      if (!quiet) showToast(t("report.toast.saved"), "ok");
    }

    async action(name) {
      if (this.busy || this.writing(this.report.number)) return;
      const r = this.report;
      const input = r.status === "draft" ? this.collect() : null; // 描き直す前の入力
      // 処理中の報告書を出していれば描き直す。ほかの報告書なら上の行だけ直し、変更の記録・比較の画面には触らない(入力が消えるため)
      const redraw = () => {
        if (this.selected === r.number) this.renderDetail();
        else if (this.report) this.renderBar();
      };
      const run = async (label, fn) => {
        this.busy = label;
        this.busyNumber = r.number;
        redraw();
        try {
          await fn();
        } catch (e) {
          showApiError(e);
        } finally {
          this.busy = null;
          this.busyNumber = null;
          redraw();
        }
      };
      if (name === "save") return run(t("report.busy.saving"), () => this.save(r.number, input));
      if (name === "refresh") {
        return run(t("report.busy.reloadingFacts"), async () => {
          await this.save(r.number, input, true);
          this.setReport(r.number, await apiFetch(`${this.base}/${r.number}/refresh`, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId } }));
          showToast(t("report.toast.factsReloaded"), "ok");
        });
      }
      if (name === "generate") {
        const keys = input.sections.filter((s) => s.source === "ai").map((s) => s.key);
        if (!keys.length) return showToast(t("report.toast.checkChapters"), "error");
        const titles = r.sections
          .filter((s) => keys.includes(s.key))
          .map((s) => rpSectionLabel(s.key === "progress" && r.final ? "results" : s.key, s.title))
          .join(t("report.titleSeparator"));
        if (AiJob.busy()) return;
        // 今の文章を置き換えるときだけ確かめる
        const replaced = input.sections.some((s) => keys.includes(s.key) && s.text.trim());
        if (replaced && !confirm(t("report.confirm.draft", { titles }))) return;
        // 報告書は確定した版から書くので、作品の下書きはロックしない(この報告書だけを止める)
        const job = AiJob.begin({
          projectId: this.projectId, dramaturgyId: this.dramaturgyId, title: dramaturgyTitle(this.dramaturgyId), locksDraft: false,
          target: this.jobTarget(r.number),
          label: () => t("report.writing", { number: r.number, titles }),
        });
        if (!job) return;
        try {
          await this.save(r.number, input, true);
          redraw();
          const result = await AiJob.call(job, () =>
            apiFetch(`${this.base}/${r.number}/generate`, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId, sections: keys } })
          );
          this.setReport(r.number, result.report);
          const warnings = result.warnings || [];
          showToast([t("report.toast.drafted", { number: r.number }), ...warnings].join("\n"), warnings.length ? "warn" : "ok");
        } catch (e) {
          showApiError(e);
        } finally {
          AiJob.end(job, { owner: this });
          redraw();
        }
        return;
      }
      if (name === "pdf" || name === "md") {
        return run(t("report.busy.exporting"), async () => {
          if (input) await this.save(r.number, input, true);
          const res = await rawApiFetch(`${this.base}/${r.number}/${name === "pdf" ? "pdf" : "markdown"}?${this.query()}`);
          const suffix = r.status === "draft" ? t("report.file.draftSuffix") : "";
          const filename = `${t("report.file.name", { number: r.number })}${suffix}.${name === "pdf" ? "pdf" : "md"}`;
          const type = name === "pdf" ? { description: "PDF", accept: { "application/pdf": [".pdf"] } } : { description: "Markdown", accept: { "text/markdown": [".md"] } };
          await saveBlobToFile(await res.blob(), filename, type);
        });
      }
      if (name === "issue") {
        if (!confirm(t("report.confirm.finalize", { number: r.number }))) return;
        return run(t("report.busy.finalizing"), async () => {
          await this.save(r.number, input, true);
          this.setReport(r.number, await apiFetch(`${this.base}/${r.number}/issue`, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId } }));
          showToast(t("report.toast.finalized", { number: r.number }), "ok");
          await this.reloadList();
        });
      }
      if (name === "delete") {
        if (!confirm(t("report.confirm.delete", { number: r.number }))) return;
        try {
          await apiFetch(`${this.base}/${r.number}?${this.query()}`, { method: "DELETE" });
          showToast(t("report.toast.deleted", { number: r.number }), "ok");
          await this.reloadList();
          const last = this.reports[this.reports.length - 1];
          await this.select(last ? last.number : "log");
        } catch (e) {
          showApiError(e);
        }
      }
    }

    // 変更の記録(遡り修正のDoneで自動で足され、ここで手で足し・直す)
    renderLog(detail) {
      const lines = (items) => escapeHtml((items || []).join("\n"));
      const entry = (e) => `
        <div class="rp-section rp-log" data-entry="${escapeAttr(e.id)}">
          <div class="rp-section-head"><b>${escapeHtml(e.created_at.slice(0, 10))}</b>
            <span class="field-hint">${escapeHtml(rpSourceLabel(e.source))}</span></div>
          <div class="field"><label>${escapeHtml(t("report.log.fieldTitle"))}</label><input type="text" data-f="title" value="${escapeAttr(e.title)}"></div>
          <div class="field"><label>${escapeHtml(t("report.log.fieldIntent"))}</label><textarea data-f="intent">${escapeHtml(e.intent)}</textarea></div>
          <div class="field"><label>${escapeHtml(t("report.log.fieldScenes"))}</label><textarea data-f="scenes">${lines(e.scenes)}</textarea></div>
          <div class="field"><label>${escapeHtml(t("report.log.fieldChanges"))}</label><textarea data-f="changes">${lines(e.changes)}</textarea></div>
          <div class="field"><label>${escapeHtml(t("report.log.fieldProposalPoints"))}</label><textarea data-f="proposal_points">${lines(e.proposal_points)}</textarea></div>
          <div class="panel-actions rp-actions">
            <button type="button" class="btn btn-primary" data-log-save="${escapeAttr(e.id)}">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn" data-log-delete="${escapeAttr(e.id)}">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>
          </div>
        </div>`;
      detail.innerHTML = `
        <div class="rp-head"><h2>${escapeHtml(t("report.log.title"))}</h2>
          <p class="field-hint">${escapeHtml(t("report.log.hint"))}</p>
        </div>
        ${this.log.length ? [...this.log].reverse().map(entry).join("") : `<p class="field-hint">${escapeHtml(t("report.log.empty"))}</p>`}`;
      const values = (box) => {
        const get = (f) => box.querySelector(`[data-f="${f}"]`).value;
        const list = (f) => get(f).split("\n").map((x) => x.trim()).filter(Boolean);
        return { title: get("title"), intent: get("intent"), scenes: list("scenes"), changes: list("changes"), proposal_points: list("proposal_points") };
      };
      detail.querySelectorAll("[data-log-save]").forEach((b) =>
        b.addEventListener("click", async () => {
          const box = b.closest("[data-entry]");
          try {
            await apiFetch(`/projects/${this.projectId}/change-log/${b.dataset.logSave}`, {
              method: "PUT",
              bodyObj: { dramaturgy_id: this.dramaturgyId, ...values(box) },
            });
            showToast(t("report.log.saved"), "ok");
            UnsavedInput.settle(box); // 描き直さない(ほかの記録の、保存していない入力を残す)
          } catch (e) {
            showApiError(e);
          }
        })
      );
      detail.querySelectorAll("[data-log-delete]").forEach((b) =>
        b.addEventListener("click", async () => {
          if (!confirm(t("report.log.confirmDelete"))) return;
          try {
            await apiFetch(`/projects/${this.projectId}/change-log/${b.dataset.logDelete}?${this.query()}`, { method: "DELETE" });
            this.log = this.log.filter((e) => e.id !== b.dataset.logDelete);
            if (this.log.length) b.closest("[data-entry]").remove(); // ほかの記録の、保存していない入力を残す
            else this.renderLog(detail);
          } catch (e) {
            showApiError(e);
          }
        })
      );
    }

    addLogEntry() {
      openModal({
        title: escapeHtml(t("report.log.addDialogTitle")),
        bodyHtml:
          textField("rp_l_title", escapeHtml(t("report.log.fieldTitle"))) +
          `<div class="field"><label for="rp_l_intent">${escapeHtml(t("report.log.fieldIntent"))}</label><textarea id="rp_l_intent"></textarea></div>
           <div class="field"><label for="rp_l_changes">${escapeHtml(t("report.log.fieldChanges"))}</label><textarea id="rp_l_changes"></textarea></div>
           <div class="field"><label for="rp_l_points">${escapeHtml(t("report.log.fieldProposalPoints"))}</label><textarea id="rp_l_points"></textarea></div>
           <div class="field-error" id="err_rp_l_title"></div>`,
        buttons: [
          { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
          {
            label: escapeHtml(t("common.button.add")), icon: "logging",
            primary: true,
            onClick: async () => {
              const box = document.getElementById("modal-box");
              const list = (id) => box.querySelector(id).value.split("\n").map((x) => x.trim()).filter(Boolean);
              try {
                await apiFetch(`/projects/${this.projectId}/change-log`, {
                  method: "POST",
                  bodyObj: {
                    dramaturgy_id: this.dramaturgyId,
                    source: "manual",
                    title: box.querySelector("#rp_l_title").value,
                    intent: box.querySelector("#rp_l_intent").value,
                    changes: list("#rp_l_changes"),
                    proposal_points: list("#rp_l_points"),
                  },
                });
                closeModal();
                await this.select("log");
              } catch (e) {
                showApiError(e);
              }
            },
          },
        ],
      });
    }
  }
);

customElements.define(
  "report-editor-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
    }

    connectedCallback() {
      this.innerHTML = `
        <div class="panel-header"><div class="panel-header-row"><span class="panel-header-title" id="re-title">${escapeHtml(t("report.editorTitle"))}</span></div></div>
        <div class="panel-body" id="re-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
      `;
    }

    // titleは作品の題(見出しに出す)。報告書の事実は確定した版から集めるので、編集用の下書きに未確定の変更があれば知らせる
    // (下書きは作らない。変更の数だけを見る)
    async load(projectId, dramaturgyId, title) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.querySelector("#re-title").textContent = title ? t("report.editorTitleWithWork", { title }) : t("report.editorTitle");
      const body = this.querySelector("#re-body");
      try {
        const { changeCount } = await findEditorDraft(projectId);
        body.innerHTML = "";
        const view = document.createElement("production-report-view");
        body.appendChild(view);
        await view.load(projectId, dramaturgyId, { changeCount });
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
