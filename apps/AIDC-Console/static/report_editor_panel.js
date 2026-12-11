"use strict";
/*
 * <report-editor-panel> — Edit > Report Editor が開く、Treeで選んだ作品の制作報告書と変更の記録のパネル(docs/architecture.md 12節)。
 * 中身は<production-report-view>(下)。報告書・変更の記録は下書きを通らずにすぐ保存されるので、Save Versionは置かない。
 *
 * <production-report-view>:
 * 左: 報告書の一覧(第1報・第2報…)・New Report(段階を選ぶ)・Change Log(変更の記録)。
 * 右: 選んだ報告書の編集(Basic Infoの見出しの横の歯車で基本情報の固定項目を入れる。章ごとにDraft(生成AIのアイコン)を選び、文章を書く/書かせる。
 *     協議事項)・PDF/Markdownの出力・Finalize(発行)。
 * 表記は英語(見出し・項目名・ボタン・状態)。報告書の中身(出力)は日本語なので、章・段階の日本語の名前を説明として添える。
 * - 事実(表・一覧)は確定した正本から集める。未確定の変更は入らないので、Reload Factsの前にSave Versionする
 * - 発行した報告書は直せない(出力だけ)。発行の前でもPDFを下書きとして出せる
 * apiFetch/rawApiFetch/withRateLimitRetry/openModal/closeModal/saveBlobToFile/showToast/showApiError/escapeHtml/escapeAttrをグローバル利用する。
 */

// 画面の表記は英語(報告書の中身=出力は日本語のまま。段階・章の日本語の名前は説明として添える)
const RP_STAGE_LABELS = {
  proposal: "Proposal",
  characters: "Characters",
  scenes: "Scenes",
  script: "Script",
  direction: "Direction",
  translation: "Translation",
  recording: "Recording",
  final: "Final Report",
};
const RP_SECTION_LABELS = {
  overview: "Overview",
  progress: "Progress",
  results: "Production Results",
  consistency: "Consistency with Proposal",
  diff: "Changes since Last Report",
};
const RP_PROFILE_FIELDS = [
  ["business_name", "Business Name", "業務名"],
  ["client", "Client", "発注者"],
  ["contractor", "Contractor", "受注者"],
  ["contract_period", "Contract Period", "契約期間"],
  ["person_in_charge", "Person in Charge", "担当者"],
];
const rpStageLabel = (key, fallback) => RP_STAGE_LABELS[key] || fallback || key;
const rpStatusLabel = (status) => (status === "issued" ? "Finalized" : "Draft");

// 集めた事実(ProductionReportBlockの並び)を、表・箇条書きのHTMLにする(Markdownの文字列では出さない)
function rpFactsHtml(blocks) {
  if (!blocks.length) return `<p class="field-hint">(集めた事実はありません)</p>`;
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
      this.selected = null; // 報告書の番号、または"log"(変更の記録)
      this.report = null; // 選んだ報告書(ProductionReportInfo)
      this.log = []; // 変更の記録
      this.busy = null;
    }

    async load(projectId, dramaturgyId, draft) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = draft;
      this.innerHTML = `
        <div class="panel-master-detail panel-master-detail--fill">
          <div class="panel-master" id="rp-master"></div>
          <div class="panel-detail" id="rp-detail"><p class="placeholder">読み込んでいます…</p></div>
        </div>`;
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
      try {
        if (key === "log") {
          this.log = (await apiFetch(`/projects/${this.projectId}/change-log?${this.query()}`)).entries || [];
        } else {
          this.report = await apiFetch(`${this.base}/${key}?${this.query()}`);
        }
      } catch (e) {
        showApiError(e);
      }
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
            <b>Report ${r.number}</b> ${escapeHtml(rpStageLabel(r.stage, r.stage_label))}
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
        <div class="panel-master-item ${this.selected === "log" ? "selected" : ""}" data-report="log"><b>Change Log</b>
          <div class="field-hint">変更の記録(企画からの変更の理由)</div></div>
        ${items || `<div class="panel-master-empty">報告書はまだありません。</div>`}`;
      list.scrollTop = scrollTop;
      bar.innerHTML = `
        <select id="rp_stage" title="Stage: 報告の段階" ${hasDraft ? "disabled" : ""}>${options}</select>
        <button type="button" class="btn btn-primary btn-icon" id="rp_new" ${hasDraft ? "disabled" : ""}
          ${iconOnlyAttrs(`New Report: ${hasDraft ? "発行していない報告書があります。先にFinalizeするか削除してください" : "今の作品(確定した版)から、次の報告書を作ります"}`)}>${iconSvg("new_file")}</button>`;
      master.querySelector("#rp_new").addEventListener("click", () => this.create());
      master.querySelectorAll("[data-report]").forEach((el) =>
        el.addEventListener("click", () => this.select(el.dataset.report === "log" ? "log" : Number(el.dataset.report)))
      );
    }

    async create() {
      const stage = this.querySelector("#rp_stage").value;
      try {
        const report = await apiFetch(this.base, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId, stage } });
        showToast(`Report ${report.number}(第${report.number}報。下書き)を作りました`, "ok");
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
      const fields = RP_PROFILE_FIELDS;
      openModal({
        title: "Edit Basic Info",
        bodyHtml:
          fields.map(([key, label, ja]) => textField(`rp_p_${key}`, `${label}(${ja})`, profile[key] || "")).join("") +
          `<div class="field-hint">この作品の報告書すべてで使います(発行済みの報告書は、発行したときの内容のまま)。</div>`,
        buttons: [
          { label: "Cancel", onClick: closeModal },
          {
            label: "Save", icon: "save",
            primary: true,
            onClick: async () => {
              const box = document.getElementById("modal-box");
              const body = { dramaturgy_id: this.dramaturgyId };
              for (const [key] of fields) body[key] = box.querySelector(`#rp_p_${key}`).value;
              try {
                await apiFetch(`/projects/${this.projectId}/report-profile`, { method: "PUT", bodyObj: body });
                closeModal();
                showToast("基本情報を保存しました", "ok");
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

    renderDetail() {
      const detail = this.querySelector("#rp-detail");
      if (!detail) return;
      if (this.selected === "log") return this.renderLog(detail);
      const r = this.report;
      if (!r) {
        detail.innerHTML = "";
        return;
      }
      const draft = r.status === "draft";
      const lock = draft && !this.busy ? "" : "disabled";
      const unconfirmed = this.draft && this.draft.changeCount > 0;
      const stageOptions = Object.entries(this.stages)
        .map(([key, label]) => `<option value="${escapeAttr(key)}" ${key === r.stage ? "selected" : ""}>${escapeHtml(rpStageLabel(key, label))}</option>`)
        .join("");
      const sections = r.sections
        .map(
          (s) => `
        <div class="rp-section" data-section="${s.key}">
          <div class="rp-section-head">
            <h3 class="panel-section-title">${escapeHtml(RP_SECTION_LABELS[s.key === "progress" && r.final ? "results" : s.key] || s.title)}
              <span class="field-hint">${escapeHtml(s.title)}</span></h3>
            <label class="rp-ai" title="チェックした章は、Draft Checkedで生成AI(Researcher)に書かせます"><input type="checkbox" data-ai="${s.key}" ${s.source === "ai" ? "checked" : ""} ${lock}> ${iconSvg("ai_single")} Draft</label>
          </div>
          <div class="field"><textarea class="prose" data-text="${s.key}" ${lock} placeholder="${draft ? "この章の文章(自分で書くか、チェックして生成AIに書かせる)。無ければ事実の表だけを載せます" : ""}">${escapeHtml(s.text)}</textarea></div>
          <details class="rp-facts"><summary>Collected Facts <span class="field-hint">報告書に載る表・一覧</span></summary><div class="rp-facts-body">${rpFactsHtml(s.facts)}</div></details>
        </div>`
        )
        .join("");
      detail.innerHTML = `
        <div class="rp-head">
          <h2>Report ${r.number} <span class="field-hint">第${r.number}報</span>
            <span class="rp-status rp-status--${r.status}">${draft ? "Draft" : `Finalized ${escapeHtml((r.issued_at || "").slice(0, 10))}`}</span></h2>
          <div class="rp-meta">
            <label>Stage <select id="rp_stage_edit" ${lock}>${stageOptions}</select></label>
            <label>Report Date <input type="date" id="rp_date" value="${escapeAttr(r.report_date)}" ${lock}></label>
            <span class="field-hint">Facts collected: ${escapeHtml((r.collected_at || "").slice(0, 16).replace("T", " "))}(確定した版から)</span>
          </div>
          ${draft && unconfirmed ? `<p class="field-warning field-hint">編集中の作品に未確定の変更があります(Save Versionで確定します)。報告書の事実は確定した版から集めるので、Save Versionしてから「Reload Facts」を押してください。</p>` : ""}
        </div>
        <div class="rp-section">
          <div class="rp-section-head">
            <h3 class="panel-section-title">Basic Info <span class="field-hint">基本情報</span>
              <button type="button" class="btn btn-icon rp-title-btn" id="rp_profile" ${iconOnlyAttrs("Edit Basic Info...: 業務名・発注者など、この作品の報告書すべてで使う固定項目を入れます")}>${iconSvg("setting")}</button></h3>
          </div>
          <table class="rp-basic">${r.basic
            .map((b) => `<tr><th>${escapeHtml(b.label)}</th><td>${escapeHtml(b.value) || `<span class="field-hint">-</span>`}</td></tr>`)
            .join("")}</table>
${draft ? "" : `<div class="field-hint">発行済みの報告書は、発行したときの基本情報のままです。</div>`}
        </div>
        ${sections}
        <div class="rp-section">
          <h3 class="panel-section-title">Consultation Items <span class="field-hint">行政側への確認・協議事項</span></h3>
          <div class="field"><textarea class="prose" id="rp_consultation" ${lock} placeholder="1行に1項目。無ければこの章は報告書から省きます">${escapeHtml(r.consultation.join("\n"))}</textarea></div>
        </div>
        <div class="panel-actions panel-actions--sticky rp-actions">
          ${draft ? `<button type="button" class="btn btn-primary" data-rp="save" ${lock}>${iconLabel("save", "Save")}</button>
            <button type="button" class="btn" data-rp="generate" ${lock} title="チェックした章の文章を、Researcherに書かせます(生成AIを呼びます。書いた文章で置き換えます)">${iconLabel("generate", "Draft Checked")}</button>
            <button type="button" class="btn" data-rp="refresh" ${lock} title="今の作品(確定した版)から事実を集め直します(文章は残ります)">${iconLabel("reload", "Reload Facts")}</button>` : ""}
          <button type="button" class="btn" data-rp="pdf" ${this.busy ? "disabled" : ""}>${iconLabel("download", draft ? "Download PDF (Draft)" : "Download PDF")}</button>
          <button type="button" class="btn" data-rp="md" ${this.busy ? "disabled" : ""}>${iconLabel("download", "Download Markdown")}</button>
          ${draft ? `<button type="button" class="btn" data-rp="issue" ${lock} title="発行すると直せなくなり、次の報告書の比較元になります">${iconLabel("stamp", "Finalize")}</button>
            <button type="button" class="btn" data-rp="delete" ${lock}>${iconLabel("delete", "Delete")}</button>` : ""}
          ${this.busy ? `<span class="rc-busy">${escapeHtml(this.busy)}</span>` : ""}
        </div>`;
      detail.querySelectorAll("[data-rp]").forEach((b) => b.addEventListener("click", () => this.action(b.dataset.rp)));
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

    // bodyは押した時点の入力(描き直す前に取っておく。描き直すと入力が消えるため)
    async save(quiet = false, body = null) {
      this.report = await apiFetch(`${this.base}/${this.report.number}`, { method: "PUT", bodyObj: body || this.collect() });
      if (!quiet) showToast("保存しました", "ok");
    }

    async action(name) {
      if (this.busy) return;
      const r = this.report;
      const input = r.status === "draft" ? this.collect() : null; // 描き直す前の入力
      const run = async (label, fn) => {
        this.busy = label;
        this.renderDetail();
        try {
          await fn();
        } catch (e) {
          showApiError(e);
        } finally {
          this.busy = null;
          this.renderDetail();
        }
      };
      if (name === "save") return run("保存しています…", () => this.save(false, input));
      if (name === "refresh") {
        return run("事実を集め直しています…", async () => {
          await this.save(true, input);
          this.report = await apiFetch(`${this.base}/${r.number}/refresh`, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId } });
          showToast("今の作品(確定した版)から事実を集め直しました", "ok");
        });
      }
      if (name === "generate") {
        const keys = input.sections.filter((s) => s.source === "ai").map((s) => s.key);
        if (!keys.length) return showToast("生成AIに書かせる章にチェックを入れてください", "error");
        const titles = r.sections.filter((s) => keys.includes(s.key)).map((s) => s.title).join("・");
        if (!confirm(`「${titles}」の文章をResearcherに書かせます(生成AIを呼びます。今の文章は置き換わります)。よろしいですか?`)) return;
        return run(`Researcherが書いています…(${titles})`, async () => {
          await this.save(true, input);
          const result = await withRateLimitRetry(
            () => apiFetch(`${this.base}/${r.number}/generate`, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId, sections: keys } }),
            (left) => {
              this.busy = `Researcherが書いています…(生成AIの上限のため待っています… あと${left}秒)`;
              this.renderDetail();
            }
          );
          this.report = result.report;
          showToast("章の文章を書かせました。内容を確かめてください", "ok");
          if (result.warnings && result.warnings.length) showToast(result.warnings.join(" / "), "warn");
        });
      }
      if (name === "pdf" || name === "md") {
        return run("書き出しています…", async () => {
          if (input) await this.save(true, input);
          const res = await rawApiFetch(`${this.base}/${r.number}/${name === "pdf" ? "pdf" : "markdown"}?${this.query()}`);
          const suffix = r.status === "draft" ? "_下書き" : "";
          const filename = `制作報告書_第${r.number}報${suffix}.${name === "pdf" ? "pdf" : "md"}`;
          const type = name === "pdf" ? { description: "PDF", accept: { "application/pdf": [".pdf"] } } : { description: "Markdown", accept: { "text/markdown": [".md"] } };
          await saveBlobToFile(await res.blob(), filename, type);
        });
      }
      if (name === "issue") {
        if (!confirm(`第${r.number}報を発行します。発行すると直せなくなり、次の報告書の「前回からの差分」の比較元になります。よろしいですか?`)) return;
        return run("発行しています…", async () => {
          await this.save(true, input);
          this.report = await apiFetch(`${this.base}/${r.number}/issue`, { method: "POST", bodyObj: { dramaturgy_id: this.dramaturgyId } });
          showToast(`第${r.number}報を発行しました`, "ok");
          await this.reloadList();
        });
      }
      if (name === "delete") {
        if (!confirm(`第${r.number}報(下書き)を削除します。よろしいですか?`)) return;
        try {
          await apiFetch(`${this.base}/${r.number}?${this.query()}`, { method: "DELETE" });
          showToast(`第${r.number}報を削除しました`, "ok");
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
            <span class="field-hint">${e.source === "reconcile" ? "Reconcile(遡り修正)" : "Manual(手で記録)"}</span></div>
          <div class="field"><label>Title</label><input type="text" data-f="title" value="${escapeAttr(e.title)}"></div>
          <div class="field"><label>Intent(なぜ変えたか)</label><textarea data-f="intent">${escapeHtml(e.intent)}</textarea></div>
          <div class="field"><label>Scenes(1行に1項目)</label><textarea data-f="scenes">${lines(e.scenes)}</textarea></div>
          <div class="field"><label>Changes(何を変えたか。1行に1項目)</label><textarea data-f="changes">${lines(e.changes)}</textarea></div>
          <div class="field"><label>Changes from Proposal(企画書との違い。1行に1項目)</label><textarea data-f="proposal_points">${lines(e.proposal_points)}</textarea></div>
          <div class="panel-actions rp-actions">
            <button type="button" class="btn btn-primary" data-log-save="${escapeAttr(e.id)}">${iconLabel("save", "Save")}</button>
            <button type="button" class="btn" data-log-delete="${escapeAttr(e.id)}">${iconLabel("delete", "Delete")}</button>
          </div>
        </div>`;
      detail.innerHTML = `
        <div class="rp-head"><h2>Change Log</h2>
          <p class="field-hint">作品作りの途中で方針を変えたことと、その理由の記録です。報告書の「企画書との整合性」「制作工程の実施実績」に載ります。
            遡り修正(Tools > Reconcile from Script...)のDoneで自動で足されます。</p>
          <div class="panel-actions rp-actions"><button type="button" class="btn btn-primary" id="rp_log_add">${iconLabel("logging", "Add Entry")}</button></div>
        </div>
        ${this.log.length ? [...this.log].reverse().map(entry).join("") : `<p class="field-hint">記録はまだありません。</p>`}`;
      const values = (box) => {
        const get = (f) => box.querySelector(`[data-f="${f}"]`).value;
        const list = (f) => get(f).split("\n").map((x) => x.trim()).filter(Boolean);
        return { title: get("title"), intent: get("intent"), scenes: list("scenes"), changes: list("changes"), proposal_points: list("proposal_points") };
      };
      detail.querySelector("#rp_log_add").addEventListener("click", () => this.addLogEntry());
      detail.querySelectorAll("[data-log-save]").forEach((b) =>
        b.addEventListener("click", async () => {
          const box = b.closest("[data-entry]");
          try {
            await apiFetch(`/projects/${this.projectId}/change-log/${b.dataset.logSave}`, {
              method: "PUT",
              bodyObj: { dramaturgy_id: this.dramaturgyId, ...values(box) },
            });
            showToast("記録を保存しました", "ok");
            await this.select("log");
          } catch (e) {
            showApiError(e);
          }
        })
      );
      detail.querySelectorAll("[data-log-delete]").forEach((b) =>
        b.addEventListener("click", async () => {
          if (!confirm("この記録を削除します。よろしいですか?")) return;
          try {
            await apiFetch(`/projects/${this.projectId}/change-log/${b.dataset.logDelete}?${this.query()}`, { method: "DELETE" });
            await this.select("log");
          } catch (e) {
            showApiError(e);
          }
        })
      );
    }

    addLogEntry() {
      openModal({
        title: "Add Change Log Entry",
        bodyHtml:
          textField("rp_l_title", "Title") +
          `<div class="field"><label for="rp_l_intent">Intent(なぜ変えたか)</label><textarea id="rp_l_intent"></textarea></div>
           <div class="field"><label for="rp_l_changes">Changes(何を変えたか。1行に1項目)</label><textarea id="rp_l_changes"></textarea></div>
           <div class="field"><label for="rp_l_points">Changes from Proposal(企画書との違い。1行に1項目)</label><textarea id="rp_l_points"></textarea></div>
           <div class="field-error" id="err_rp_l_title"></div>`,
        buttons: [
          { label: "Cancel", onClick: closeModal },
          {
            label: "Add", icon: "logging",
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
        <div class="panel-header"><div class="panel-header-row"><span class="panel-header-title" id="re-title">Report Editor</span></div></div>
        <div class="panel-body" id="re-body"><p class="placeholder">読み込んでいます…</p></div>
      `;
    }

    // titleは作品の題(見出しに出す)。報告書の事実は確定した版から集めるので、編集用の下書きに未確定の変更があれば知らせる
    // (下書きは作らない。変更の数だけを見る)
    async load(projectId, dramaturgyId, title) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.querySelector("#re-title").textContent = title ? `Report Editor — ${title}` : "Report Editor";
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
