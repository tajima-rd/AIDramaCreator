"use strict";
/*
 * <drama-analysis-panel> — Tools > Analyze Dramaturgy が開く、Treeで選んだ作品の分析のパネル(docs/architecture.md 14節)。
 * シーン・幕ごとの台本の文字数、文字数からの目安の時間、想定再生時間(利用者の設定)、生成した音声の実再生時間を、数値(合計のカードと表)と
 * 横棒のグラフで見せる。読むだけ(作品も下書きも変えない)。編集用の下書きがあればその内容、無ければ確定した版を読む。
 * - グラフはライブラリを使わずHTML/CSSで描く。色は値の種類で決まる(文字数・目安=--chart-script、実再生時間=--chart-recorded)
 * - 棒にポインターを当てる・キーボードで選ぶと、その行のすべての値を出す(同じ値は下の表にもある)
 * - 制作時間のタブは、生成AIを呼んだ時間の合計(手作業の時間を含まない)。実測と、記録の無い分の推定を分けて出す
 * t/apiFetch/showApiError/escapeHtml/escapeAttr/iconSvg/iconOnlyAttrs/languageOptionLabel/findEditorDraftをグローバル利用する。
 */

// 秒を「分:秒」(1時間以上は「時:分:秒」)にする。値が無ければ「-」
function daTime(seconds) {
  if (seconds === null || seconds === undefined) return "-";
  const total = Math.round(Math.abs(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
const daCount = (value) => value.toLocaleString("en-US");
// 差(+1:05・-0:12)
const daDifference = (seconds) => (seconds === null ? "-" : (Math.round(seconds) < 0 ? "-" : Math.round(seconds) > 0 ? "+" : "±") + daTime(seconds));

const daTile = (label, value, hint) =>
  `<div class="da-tile"><div class="da-tile-label">${escapeHtml(label)}</div><div class="da-tile-value">${escapeHtml(value)}</div><div class="field-hint">${escapeHtml(hint)}</div></div>`;

// 制作時間の作業の種類(production_time_estimator.CATEGORIES)の表示名
const DA_WORK_LABELS = {
  proposal: () => t("analysis.production.category.proposal"),
  characters: () => t("analysis.production.category.characters"),
  casting: () => t("analysis.production.category.casting"),
  synopsis: () => t("analysis.production.category.synopsis"),
  script: () => t("analysis.production.category.script"),
  direction: () => t("analysis.production.category.direction"),
  translation: () => t("analysis.production.category.translation"),
  recording: () => t("analysis.production.category.recording"),
  review: () => t("analysis.production.category.review"),
  report: () => t("analysis.production.category.report"),
  terms: () => t("analysis.production.category.terms"),
  other: () => t("analysis.production.category.other"),
};

// 目盛りの間隔: 4〜5本に収まる、きりのよい数(時間は秒で、分のきりのよい所)
function daStep(max, time) {
  if (time) {
    const steps = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
    return steps.find((s) => max / s <= 5) || Math.ceil(max / 5 / 3600) * 3600;
  }
  const power = 10 ** Math.floor(Math.log10(Math.max(max, 1) / 5));
  return Math.max(1, [1, 2, 5, 10].map((x) => x * power).find((s) => max / s <= 5));
}

customElements.define(
  "drama-analysis-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
      this.workTitle = "";
      this.language = "";
      this.tab = "scenes"; // scenes(シーンごと)・acts(幕ごと)・production(制作時間)
      this.data = null; // DramaAnalysisResult
      this.serial = 0; // 読み込みの番号(古い応答を捨てる)
      this.onJobFinished = ({ detail }) => {
        if (this.dramaturgyId && detail.job.projectId === this.projectId) this.reload(); // 台詞・音声が変わった
      };
    }

    disconnectedCallback() {
      document.removeEventListener("ai-job-finished", this.onJobFinished);
    }

    connectedCallback() {
      document.addEventListener("ai-job-finished", this.onJobFinished);
      this.innerHTML = `
        <div class="panel-header" id="da-header"></div>
        <div class="panel-tabs" id="da-tabs"></div>
        <div class="panel-body" id="da-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
        <div class="da-tooltip" id="da-tooltip" role="tooltip" hidden></div>`;
    }

    async load(projectId, dramaturgyId, title) {
      if (dramaturgyId !== this.dramaturgyId) this.language = "";
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.workTitle = title || "";
      this.renderHeader();
      this.renderTabs();
      await this.reload();
    }

    async reload() {
      const serial = ++this.serial;
      const body = this.querySelector("#da-body");
      body.classList.add("da-loading"); // 読み直す間は、前の表示を薄くして残す
      try {
        const { draft } = await findEditorDraft(this.projectId);
        const params = new URLSearchParams({ dramaturgy_id: this.dramaturgyId, language: this.language });
        if (draft) params.set("draft_id", draft.draft_id);
        const data = await apiFetch(`/projects/${this.projectId}/drama-analysis?${params}`);
        if (serial !== this.serial) return;
        this.data = data;
        this.language = data.language || "";
        this.renderBody();
      } catch (e) {
        if (serial !== this.serial) return;
        if (!this.data) body.innerHTML = `<p class="placeholder">${escapeHtml(t("analysis.failed"))}</p>`;
        showApiError(e);
      } finally {
        if (serial === this.serial) body.classList.remove("da-loading");
      }
    }

    renderHeader() {
      const header = this.querySelector("#da-header");
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">${escapeHtml(t("analysis.title", { title: this.workTitle }))}</span>
          <div class="panel-header-actions">
            <button type="button" class="btn btn-icon" id="da_reload" ${iconOnlyAttrs(t("analysis.reload"))}>${iconSvg("reload")}</button>
          </div>
        </div>`;
      header.querySelector("#da_reload").addEventListener("click", () => this.reload());
    }

    renderTabs() {
      const tabs = this.querySelector("#da-tabs");
      const defs = [["scenes", t("analysis.tab.scenes")], ["acts", t("analysis.tab.acts")], ["production", t("analysis.tab.production")]];
      tabs.innerHTML = defs
        .map(([key, label]) => `<button type="button" class="panel-tab ${this.tab === key ? "active" : ""}" data-tab="${key}">${escapeHtml(label)}</button>`)
        .join("");
      tabs.querySelectorAll("[data-tab]").forEach((b) =>
        b.addEventListener("click", () => {
          this.tab = b.dataset.tab;
          this.renderTabs();
          if (this.data) this.renderBody();
        })
      );
    }

    // 今のタブの行: {label, group, 各値}。シーンのgroupは幕の番号(グラフで幕の見出しを挟む)
    rows() {
      const named = (number, title) => (title ? `${number} ${title}` : number);
      if (this.tab === "acts") {
        return this.data.acts.map((a) => ({
          label: named(t("common.act", { act: a.act_number }), a.title),
          group: null,
          ...a.totals,
          complete: a.totals.recorded_count > 0 && a.totals.unrecorded_count === 0,
        }));
      }
      return this.data.scenes.map((s) => ({
        ...s,
        label: named(`${s.act_number}-${s.scene_number}`, s.title),
        group: s.act_number,
        complete: s.recorded_seconds !== null && s.recorded_seconds !== undefined,
      }));
    }

    // 実再生時間と目安の差。音声のそろっていない幕・作品では比べられないのでnull
    difference(row) {
      return row.complete ? row.recorded_seconds - row.estimated_seconds : null;
    }

    expectedText(row) {
      const time = daTime(row.expected_seconds);
      const partial = row.expected_count > 0 && row.expected_count < row.scene_count;
      return partial ? `${time} (${row.expected_count}/${row.scene_count})` : time;
    }

    recordedText(row) {
      if (row.recorded && !row.complete) return t("analysis.unreadable");
      const time = daTime(row.recorded_seconds);
      const partial = row.recorded_count > 0 && row.unrecorded_count > 0;
      return partial ? `${time} (${row.recorded_count}/${row.recorded_count + row.unrecorded_count})` : time;
    }

    renderBody() {
      this.hideTooltip();
      const body = this.querySelector("#da-body");
      if (this.tab === "production") {
        body.innerHTML = this.productionHtml(this.data.production_time);
        return;
      }
      const d = this.data;
      const total = { ...d.totals, complete: d.totals.recorded_count > 0 && d.totals.unrecorded_count === 0 };
      const rows = this.rows();
      const scripted = total.recorded_count + total.unrecorded_count;
      const difference = this.difference(total);
      const recordedHint = !d.language
        ? t("analysis.tile.noLanguage")
        : t("analysis.tile.recordedHint", { count: total.recorded_count, total: scripted }) +
          (difference === null ? "" : ` · ${t("analysis.tile.difference", { time: daDifference(difference) })}`);
      const languages = d.languages
        .map((code) => `<option value="${escapeAttr(code)}" ${code === d.language ? "selected" : ""}>${escapeHtml(languageOptionLabel(code))}</option>`)
        .join("");
      body.innerHTML = `
        <div class="script-csv-bar">
          <label for="da_language">${escapeHtml(t("analysis.language"))}</label>
          <select id="da_language" ${d.languages.length ? "" : "disabled"}>${languages || `<option>${escapeHtml(t("common.none"))}</option>`}</select>
          <span class="field-hint">${escapeHtml(d.source === "draft" ? t("analysis.sourceDraft") : t("analysis.sourceConfirmed"))}</span>
        </div>
        <div class="da-tiles">
          ${daTile(t("analysis.value.chars"), daCount(total.chars), t("analysis.tile.charsHint", { scenes: total.scene_count, lines: daCount(total.line_count) }))}
          ${daTile(t("analysis.value.estimated"), daTime(total.estimated_seconds), t("analysis.tile.estimatedHint", { count: d.chars_per_minute }))}
          ${daTile(t("analysis.value.expected"), daTime(total.expected_seconds), t("analysis.tile.expectedHint", { count: total.expected_count, total: total.scene_count }))}
          ${daTile(t("analysis.value.recorded"), daTime(total.recorded_seconds), recordedHint)}
        </div>
        ${rows.length ? `
          <h3 class="panel-section-title">${escapeHtml(t("analysis.chart.chars"))}</h3>
          ${this.chartHtml(rows, "chars")}
          <h3 class="panel-section-title">${escapeHtml(t("analysis.chart.time"))}</h3>
          <div class="da-legend">
            <span><i class="da-key da-bar--script"></i>${escapeHtml(t("analysis.value.estimated"))}</span>
            <span><i class="da-key da-bar--recorded"></i>${escapeHtml(t("analysis.value.recorded"))}</span>
            <span><i class="da-key-mark"></i>${escapeHtml(t("analysis.value.expected"))}</span>
          </div>
          ${this.chartHtml(rows, "time")}
          <h3 class="panel-section-title">${escapeHtml(t("analysis.table"))}</h3>
          ${this.tableHtml(rows, total)}` : `<p class="placeholder">${escapeHtml(t("analysis.empty"))}</p>`}`;
      body.querySelector("#da_language").addEventListener("change", (ev) => {
        this.language = ev.target.value;
        this.reload();
      });
      this.wireTooltip(body, rows);
    }

    // 制作時間のタブ: 生成AIを呼んだ時間の合計と、作業の種類ごとの内訳(実測・推定)
    productionHtml(time) {
      if (!time.items.length) return `<p class="placeholder">${escapeHtml(t("analysis.production.empty"))}</p>`;
      const since = time.measured_since
        ? t("analysis.production.since", { date: new Date(time.measured_since).toLocaleDateString(I18N.language) })
        : t("analysis.production.notStarted");
      const cells = (r) =>
        [daCount(r.measured_count), daTime(r.measured_seconds), daCount(r.estimated_count), daTime(r.estimated_seconds), daTime(r.total_seconds)]
          .map((value) => `<td>${escapeHtml(value)}</td>`).join("");
      const sum = (name) => time.items.reduce((total, item) => total + item[name], 0);
      const heads = [
        t("analysis.production.measuredCount"),
        t("analysis.production.measured"),
        t("analysis.production.estimatedCount"),
        t("analysis.production.estimated"),
        t("analysis.production.total"),
      ];
      return `
        <div class="da-tiles">
          ${daTile(t("analysis.production.total"), daTime(time.total_seconds), t("analysis.production.totalHint"))}
          ${daTile(t("analysis.production.measured"), daTime(time.measured_seconds), since)}
          ${daTile(t("analysis.production.estimated"), daTime(time.estimated_seconds), t("analysis.production.estimatedHint"))}
        </div>
        <h3 class="panel-section-title">${escapeHtml(t("analysis.production.breakdown"))}</h3>
        <div class="data-table-wrap da-table-wrap"><table class="data-table da-table">
          <thead><tr><th>${escapeHtml(t("analysis.production.work"))}</th>${heads.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
          <tbody>${time.items.map((r) => `<tr><td>${escapeHtml(DA_WORK_LABELS[r.category]())}</td>${cells(r)}</tr>`).join("")}</tbody>
          <tfoot><tr><td>${escapeHtml(t("analysis.total"))}</td>${cells({ ...time, measured_count: sum("measured_count"), estimated_count: sum("estimated_count") })}</tr></tfoot>
        </table></div>
        <p class="field-hint">${escapeHtml(t("analysis.production.hint"))}</p>`;
    }

    // 横棒のグラフ。kind=chars(文字数)・time(目安と実再生時間の2本と、想定再生時間の印)
    chartHtml(rows, kind) {
      const time = kind === "time";
      const values = rows.flatMap((r) => (time ? [r.estimated_seconds, r.recorded_seconds || 0, r.expected_seconds || 0] : [r.chars]));
      const largest = Math.max(...values);
      const step = daStep(largest, time);
      const max = Math.max(1, Math.ceil(largest / step)) * step;
      const percent = (value) => `${((value / max) * 100).toFixed(3)}%`;
      const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
      const format = time ? daTime : daCount;
      const bar = (value, name) =>
        `<div class="da-bar-line">${value ? `<div class="da-bar da-bar--${name}" style="width:${percent(value)}"></div>` : ""}<span class="da-bar-value">${value ? escapeHtml(format(value)) : ""}</span></div>`;
      let group = null;
      const body = rows
        .map((r, i) => {
          let heading = "";
          if (r.group !== null && r.group !== group) {
            group = r.group;
            const act = this.data.acts.find((a) => a.act_number === group);
            heading = `<div class="da-group">${escapeHtml(t("common.act", { act: group }))} ${escapeHtml(act ? act.title : "")}</div>`;
          }
          const mark = time && r.expected_seconds ? `<i class="da-mark" style="left:${percent(r.expected_seconds)}"></i>` : "";
          return `${heading}<div class="da-row" data-da-row="${i}" tabindex="0" role="img" aria-label="${escapeAttr(this.summary(r))}">
            <div class="da-row-label">${escapeHtml(r.label)}</div>
            <div class="da-plot">${time ? bar(r.estimated_seconds, "script") + bar(r.recorded_seconds, "recorded") : bar(r.chars, "script")}${mark}</div></div>`;
        })
        .join("");
      // 目盛りの線は、行の後ろに1組だけ重ねる
      return `
        <div class="da-chart" data-chart="${kind}">
          <div class="da-grid" aria-hidden="true"><div></div><div class="da-plot">${ticks.map((v) => `<i style="left:${percent(v)}"></i>`).join("")}</div></div>
          ${body}
          <div class="da-axis" aria-hidden="true"><div></div><div class="da-plot">${ticks.map((v) => `<span style="left:${percent(v)}">${escapeHtml(format(v))}</span>`).join("")}</div></div>
        </div>`;
    }

    // 行のすべての値([表示名, 値, 色の種類])
    values(r) {
      return [
        [t("analysis.value.chars"), daCount(r.chars), ""],
        [t("analysis.value.estimated"), daTime(r.estimated_seconds), "script"],
        [t("analysis.value.expected"), this.expectedText(r), ""],
        [t("analysis.value.recorded"), this.recordedText(r), "recorded"],
        [t("analysis.value.difference"), daDifference(this.difference(r)), ""],
      ];
    }

    summary(r) {
      return `${r.label}: ${this.values(r).map(([label, value]) => `${label} ${value}`).join(", ")}`;
    }

    tableHtml(rows, total) {
      const acts = this.tab === "acts";
      const cells = (r) => `${acts ? `<td>${daCount(r.scene_count)}</td>` : ""}<td>${daCount(r.line_count)}</td>${this.values(r).map(([, value]) => `<td>${escapeHtml(value)}</td>`).join("")}`;
      const heads = [
        ...(acts ? [t("analysis.value.scenes")] : []),
        t("analysis.value.lines"),
        ...this.values(total).map(([label]) => label),
      ];
      return `
        <div class="data-table-wrap da-table-wrap"><table class="data-table da-table">
          <thead><tr><th>${escapeHtml(acts ? t("analysis.act") : t("analysis.scene"))}</th>${heads.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>
          <tbody>${rows.map((r) => `<tr><td>${escapeHtml(r.label)}</td>${cells(r)}</tr>`).join("")}</tbody>
          <tfoot><tr><td>${escapeHtml(t("analysis.total"))}</td>${cells(total)}</tr></tfoot>
        </table></div>
        <p class="field-hint">${escapeHtml(t("analysis.tableHint"))}</p>`;
    }

    wireTooltip(body, rows) {
      body.querySelectorAll("[data-da-row]").forEach((el) => {
        const row = rows[Number(el.dataset.daRow)];
        el.addEventListener("pointermove", (ev) => this.showTooltip(row, ev.clientX, ev.clientY));
        el.addEventListener("pointerleave", () => this.hideTooltip());
        el.addEventListener("focus", () => {
          const box = el.querySelector(".da-plot").getBoundingClientRect();
          this.showTooltip(row, box.left, box.bottom);
        });
        el.addEventListener("blur", () => this.hideTooltip());
      });
      body.onscroll = () => this.hideTooltip();
    }

    showTooltip(row, x, y) {
      const tip = this.querySelector("#da-tooltip");
      tip.innerHTML = `<div class="da-tooltip-title">${escapeHtml(row.label)}</div>${this.values(row)
        .map(([label, value, name]) => `<div class="da-tooltip-row"><i class="${name ? `da-bar--${name}` : ""}"></i><b>${escapeHtml(value)}</b><span>${escapeHtml(label)}</span></div>`)
        .join("")}`;
      tip.hidden = false;
      const left = Math.min(x + 14, window.innerWidth - tip.offsetWidth - 8);
      const top = y + 14 + tip.offsetHeight > window.innerHeight ? y - tip.offsetHeight - 10 : y + 14;
      tip.style.left = `${Math.max(8, left)}px`;
      tip.style.top = `${Math.max(8, top)}px`;
    }

    hideTooltip() {
      this.querySelector("#da-tooltip").hidden = true;
    }
  }
);
