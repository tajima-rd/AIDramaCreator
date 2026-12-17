"use strict";
/*
 * 企画書と今の作品の段階的な比較(Report EditorのChange LogのCompare with Proposal...。docs/architecture.md 12節)。
 * production-report-view(report_editor_panel.js)が、上の行(#rp-bar)と右側(#rp-detail)をこのクラスに描かせる。
 *
 * - 段階: シーン(1シーンずつ)→ 作品のあらすじ → 幕のあらすじ(1幕ずつ)→ 登場人物 → サマリ(それまでの結果の整理)。1段階ずつサーバーに頼む
 * - 途中経過はサーバーに一時的に残る(作品ごとに1つ。run)。止めても・失敗しても・ページを読み込み直しても、残りから続けられる
 * - 変更の記録に足せるのはサマリの違いだけ。直した文・理由・選択は、記録するまで画面だけが覚える(proposalComparisonsに作品ごとに1つ)
 * - 入力は打つたびに状態へ写す(描き直しても消えないように)
 * t/apiFetch/withRateLimitRetry/openModal/closeModal/showToast/showApiError/escapeHtml/escapeAttr/iconLabelをグローバル利用する。
 */

const proposalComparisons = new Map(); // `${projectId}/${dramaturgyId}` → ProposalComparison

function pcKindLabel(kind) {
  const labels = { differs: t("comparison.kind.differs"), missing: t("comparison.kind.missing"), added: t("comparison.kind.added") };
  return labels[kind] || kind;
}
const pcSceneLabel = (s) => t("comparison.sceneLabel", { act: s.act, scene: s.scene, title: s.title });
function pcBaselineLabel(key, version, date) {
  return key === "first" ? t("comparison.baseline.first", { version, date }) : t("comparison.baseline.current", { version, date });
}
function pcStageLabel(stage) {
  if (stage.kind === "scene") return pcSceneLabel({ act: stage.act_number, scene: stage.scene_number, title: stage.title });
  if (stage.kind === "act") return `${t("common.act", { act: stage.act_number })} ${stage.title}`.trim();
  if (stage.kind === "work") return t("comparison.stage.work");
  if (stage.kind === "characters") return t("comparison.stage.characters");
  return t("comparison.stage.summary");
}

class ProposalComparison {
  constructor(projectId, run) {
    this.projectId = projectId;
    this.run = run; // サーバーの途中経過(ComparisonRun)
    this.cards = []; // サマリの違いの、画面での編集({title, proposal_text, work_text, places, reason, checked})
    this.active = null; // 今比べている段階の番号
    this.failed = null; // 失敗した段階の{index, message}
    this.stop = false;
    this.waiting = null; // 上限で待つ残りの秒数
    this.view = null; // 今描いているproduction-report-view
    this.syncCards();
  }

  static find(projectId, dramaturgyId) {
    return proposalComparisons.get(`${projectId}/${dramaturgyId}`) || null;
  }

  static base(projectId) {
    return `/projects/${projectId}/proposal-comparison`;
  }

  static keep(projectId, dramaturgyId, run) {
    const key = `${projectId}/${dramaturgyId}`;
    const known = proposalComparisons.get(key);
    if (!run) proposalComparisons.delete(key);
    else if (!known || known.run.id !== run.id) proposalComparisons.set(key, new ProposalComparison(projectId, run));
    return proposalComparisons.get(key) || null;
  }

  // サーバーに残っている途中経過を読む(画面で編集中のものがあれば、そのまま使う)
  static async fetch(projectId, dramaturgyId) {
    const { run } = await apiFetch(`${this.base(projectId)}?dramaturgy_id=${encodeURIComponent(dramaturgyId)}`);
    return this.keep(projectId, dramaturgyId, run);
  }

  get dramaturgyId() {
    return this.run.dramaturgy_id;
  }

  get running() {
    return this.active !== null;
  }

  get summary() {
    return this.run.stages[this.run.stages.length - 1];
  }

  // 比べる内容を選ぶダイアログ。始めたら、新しい比較をonStartに渡す
  static async open(projectId, dramaturgyId, unconfirmed, onStart) {
    const current = this.find(projectId, dramaturgyId);
    if (current && current.running) return showToast(t("comparison.alreadyRunning"), "warn");
    let options;
    try {
      options = await apiFetch(`${this.base(projectId)}/options?dramaturgy_id=${encodeURIComponent(dramaturgyId)}`);
    } catch (e) {
      return showApiError(e);
    }
    if (!options.baselines.length) return showToast(t("comparison.noProposal"), "error");
    const check = (id, label, calls) => `<label><input type="checkbox" id="${id}" data-pc-calls="${calls}" checked> ${escapeHtml(label)}</label>`;
    const sceneRows = options.scenes
      .map((s) => `<label><input type="checkbox" data-pc-scene="${escapeAttr(s.id)}" data-pc-calls="1" checked> ${escapeHtml(pcSceneLabel(s))} <span class="field-hint">${escapeHtml(t("comparison.dialog.lines", { count: s.lines }))}</span></label>`)
      .join("");
    openModal({
      title: escapeHtml(t("comparison.title")),
      bodyHtml: `
        <p class="field-hint">${escapeHtml(t("comparison.dialog.hint", { version: options.version }))}</p>
        ${unconfirmed ? `<p class="field-hint field-warning">${escapeHtml(t("comparison.dialog.unconfirmed"))}</p>` : ""}
        <div class="field"><label for="pc_baseline">${escapeHtml(t("comparison.dialog.baseline"))}</label>
          <select id="pc_baseline">${options.baselines.map((b) => `<option value="${b.key}">${escapeHtml(pcBaselineLabel(b.key, b.version, b.date))}</option>`).join("")}</select></div>
        ${options.scenes.length ? `<div class="pc-choices">
          <label><input type="checkbox" id="pc_all_scenes"> <b>${escapeHtml(t("comparison.dialog.scenes"))}</b></label>
          <label>${escapeHtml(t("comparison.dialog.sceneContent"))} <select id="pc_script">
            <option value="">${escapeHtml(t("comparison.dialog.contentSynopsis"))}</option>
            <option value="1">${escapeHtml(t("comparison.dialog.contentScript"))}</option></select></label>
          <div class="pc-scenes">${sceneRows}</div>
        </div>` : ""}
        <div class="pc-choices">
          ${check("pc_work", t("comparison.stage.work"), 1)}
          ${options.act_count ? check("pc_acts", t("comparison.dialog.acts"), options.act_count) : ""}
          ${check("pc_characters", t("comparison.stage.characters"), 1)}
        </div>
        <p id="pc_count"></p>
        <p class="field-hint" id="pc_partial">${escapeHtml(t("comparison.dialog.partial"))}</p>`,
      onMount: (box) => {
        const all = box.querySelector("#pc_all_scenes");
        const scenes = [...box.querySelectorAll("[data-pc-scene]")];
        const update = () => {
          const picked = scenes.filter((x) => x.checked).length;
          if (all) {
            all.checked = picked === scenes.length;
            all.indeterminate = picked > 0 && picked < scenes.length;
          }
          const calls = [...box.querySelectorAll("[data-pc-calls]:checked")].reduce((sum, x) => sum + Number(x.dataset.pcCalls), 0);
          box.querySelector("#pc_count").textContent = t("comparison.dialog.count", { count: calls ? calls + 1 : 0 }); // +1はサマリ
          box.querySelector("#pc_partial").hidden = picked > 0 && picked === scenes.length;
          box.querySelector(".modal-footer .btn-primary").disabled = !calls;
        };
        if (all) {
          all.addEventListener("change", () => {
            scenes.forEach((x) => (x.checked = all.checked));
            update();
          });
        }
        box.querySelectorAll("[data-pc-calls]").forEach((x) => x.addEventListener("change", update));
        update();
      },
      buttons: [
        { label: escapeHtml(t("common.button.cancel")), onClick: closeModal },
        {
          label: escapeHtml(t("comparison.start")), icon: "generate",
          primary: true,
          onClick: async () => {
            if (current && !confirm(t("comparison.confirmReplace"))) return;
            const box = document.getElementById("modal-box");
            const checked = (id) => !!(box.querySelector(id) && box.querySelector(id).checked);
            try {
              const { run } = await apiFetch(this.base(projectId), {
                method: "POST",
                bodyObj: {
                  dramaturgy_id: dramaturgyId,
                  baseline: box.querySelector("#pc_baseline").value,
                  scene_ids: [...box.querySelectorAll("[data-pc-scene]:checked")].map((x) => x.dataset.pcScene),
                  with_script: !!(box.querySelector("#pc_script") && box.querySelector("#pc_script").value),
                  work: checked("#pc_work"),
                  acts: checked("#pc_acts"),
                  characters: checked("#pc_characters"),
                },
              });
              closeModal();
              onStart(this.keep(projectId, dramaturgyId, run));
            } catch (e) {
              showApiError(e);
            }
          },
        },
      ],
    });
  }

  remaining() {
    return this.run.stages.filter((s) => !s.done).length;
  }

  // サマリができたら、違いごとの編集の欄を用意する
  syncCards() {
    if (this.cards.length || !this.summary.done) return;
    this.cards = this.summary.differences.map((d) => ({
      title: d.title, proposal_text: d.proposal_text, work_text: d.work_text, places: d.places.join("\n"), reason: "", checked: false,
    }));
  }

  // 記録する違いの番号
  selected() {
    return this.cards.map((_, i) => i).filter((i) => this.cards[i].checked && !this.summary.differences[i].recorded);
  }

  // 報告書エディタで、この比較を描いている(ほかの項目・ほかのパネルへ移っていない)か
  get shown() {
    return !!(this.view && this.view.isConnected && this.view.selected === "compare");
  }

  // 残りの段階を順に比べる。止める・失敗する・報告書エディタを閉じると、そこで終わる(続きはContinueで)
  async start() {
    if (this.running) return;
    this.stop = false;
    this.failed = null;
    const halted = () => this.stop || !(this.view && this.view.isConnected);
    try {
      for (let index = 0; index < this.run.stages.length; index++) {
        if (this.run.stages[index].done) continue;
        if (halted()) break;
        this.active = index;
        this.renderStage(index);
        this.renderBar();
        const { run } = await withRateLimitRetry(
          () =>
            apiFetch(`${ProposalComparison.base(this.projectId)}/stage`, {
              method: "POST",
              bodyObj: { dramaturgy_id: this.dramaturgyId, run_id: this.run.id, index },
            }),
          (left) => {
            this.waiting = left;
            this.renderBar();
          },
          halted
        );
        this.waiting = null;
        this.run = run;
        this.active = null;
        this.syncCards();
        this.renderStage(index);
      }
    } catch (e) {
      if (!halted()) {
        this.failed = { index: this.active, message: String(e.detail || e.message || e) };
        showApiError(e);
      }
    } finally {
      const index = this.active;
      this.active = null;
      this.waiting = null;
      if (index !== null) this.renderStage(index);
      this.renderBar();
    }
  }

  async record() {
    const indexes = this.selected();
    if (!indexes.length) return showToast(t("comparison.selectFirst"), "error");
    const items = indexes.map((index) => {
      const card = this.cards[index];
      const places = card.places.split("\n").map((x) => x.trim()).filter(Boolean);
      return { index, kind: this.summary.differences[index].kind, title: card.title, proposal_text: card.proposal_text, work_text: card.work_text, places, reason: card.reason };
    });
    try {
      const { run } = await apiFetch(`${ProposalComparison.base(this.projectId)}/record`, {
        method: "POST",
        bodyObj: { dramaturgy_id: this.dramaturgyId, run_id: this.run.id, items },
      });
      this.run = run;
    } catch (e) {
      return showApiError(e);
    }
    showToast(t("comparison.recorded", { count: items.length }), "ok");
    this.renderStage(this.run.stages.length - 1);
    this.renderBar();
  }

  async discard() {
    if (!confirm(t("comparison.confirmDiscard"))) return;
    try {
      await apiFetch(`${ProposalComparison.base(this.projectId)}?dramaturgy_id=${encodeURIComponent(this.dramaturgyId)}`, { method: "DELETE" });
      ProposalComparison.keep(this.projectId, this.dramaturgyId, null);
      await this.view.select("log");
    } catch (e) {
      showApiError(e);
    }
  }

  // -------------------------------------------------------------------
  // 描画(viewはproduction-report-view)。サマリを先に、その下に途中経過を置く
  // -------------------------------------------------------------------

  render(view) {
    this.view = view;
    const last = this.run.stages.length - 1;
    const box = (i) => `<div data-pc-stage="${i}"></div>`;
    view.querySelector("#rp-detail").innerHTML = `
      <div class="rp-head"><h2>${escapeHtml(t("comparison.title"))}</h2>
        <div class="rp-meta"><span>${escapeHtml(t("comparison.dialog.baseline"))}: ${escapeHtml(pcBaselineLabel(this.run.baseline_key, this.run.baseline_version, this.run.baseline_date))}</span>
          <span>${escapeHtml(t("comparison.workVersion", { version: this.run.work_version }))}</span></div>
        <p class="field-hint">${escapeHtml(t("comparison.hint"))}</p></div>
      <div class="rp-section"><h3 class="panel-section-title">${escapeHtml(t("comparison.stage.summary"))}</h3>${box(last)}</div>
      <div class="rp-section"><h3 class="panel-section-title">${escapeHtml(t("comparison.progressTitle"))}</h3>${this.run.stages.slice(0, last).map((_, i) => box(i)).join("")}</div>`;
    this.run.stages.forEach((_, i) => this.renderStage(i));
    this.renderBar();
  }

  renderBar() {
    if (!this.shown) return;
    const bar = this.view.querySelector("#rp-bar");
    const count = this.selected().length;
    const total = this.run.stages.length;
    const progress = this.waiting
      ? t("comparison.waitingRateLimit", { seconds: this.waiting })
      : t("comparison.progress", { done: total - this.remaining(), total });
    bar.innerHTML = `
      <button type="button" class="btn btn-primary" data-pc="record" ${count ? "" : "disabled"}>${iconLabel("logging", escapeHtml(t("comparison.record", { count })))}</button>
      ${this.running
        ? `<button type="button" class="btn" data-pc="stop" ${this.stop ? "disabled" : ""}>${iconLabel("stop", escapeHtml(t("common.button.stop")))}</button>`
        : `${this.remaining() ? `<button type="button" class="btn" data-pc="continue">${iconLabel("generate", escapeHtml(t("comparison.continue", { count: this.remaining() })))}</button>` : ""}
          <button type="button" class="btn" data-pc="discard">${iconLabel("delete", escapeHtml(t("comparison.discard")))}</button>`}
      ${this.remaining() ? `<span class="rc-busy">${escapeHtml(progress)}</span>` : ""}`;
    const actions = {
      record: () => this.record(),
      continue: () => this.start(),
      discard: () => this.discard(),
      stop: () => {
        this.stop = true;
        this.renderBar();
      },
    };
    bar.querySelectorAll("[data-pc]").forEach((b) => b.addEventListener("click", actions[b.dataset.pc]));
  }

  renderStage(index) {
    if (!this.shown) return;
    const box = this.view.querySelector(`[data-pc-stage="${index}"]`);
    if (!box) return;
    const stage = this.run.stages[index];
    const isSummary = stage.kind === "summary";
    const failed = this.failed && this.failed.index === index ? this.failed.message : "";
    const status = this.active === index ? t("comparison.status.running") : failed || (isSummary ? t("comparison.status.summaryWaiting") : t("comparison.status.waiting"));
    const statusHtml = `<span class="field-hint ${failed ? "field-warning" : ""}">${escapeHtml(status)}</span>`;
    const warnings = stage.warnings.map((w) => `<p class="field-hint field-warning">${escapeHtml(w)}</p>`).join("");
    if (isSummary) {
      box.innerHTML = stage.done
        ? `<p class="rp-fact-text">${escapeHtml(stage.message)}</p>${warnings}
          ${this.run.all_scenes ? "" : `<p class="field-hint">${escapeHtml(t("comparison.partialHint"))}</p>`}
          ${stage.differences.map((d, i) => this.cardHtml(d, i)).join("") || `<p class="field-hint">${escapeHtml(t("comparison.noDifference"))}</p>`}`
        : statusHtml;
      this.wireCards(box);
      return;
    }
    const label = escapeHtml(pcStageLabel(stage));
    if (!stage.done) {
      box.innerHTML = `<div class="pc-stage"><b>${label}</b> ${statusHtml}</div>`;
      return;
    }
    const differences = stage.differences
      .map((d) => `<li>${escapeHtml(pcKindLabel(d.kind))}: <b>${escapeHtml(d.title)}</b>
        ${d.proposal_text ? `<div class="rc-current">${escapeHtml(t("comparison.card.proposal"))}: ${escapeHtml(d.proposal_text)}</div>` : ""}
        ${d.work_text ? `<div class="rc-current">${escapeHtml(t("comparison.card.work"))}: ${escapeHtml(d.work_text)}</div>` : ""}</li>`)
      .join("");
    box.innerHTML = `
      <details class="rp-facts pc-stage"><summary><b>${label}</b> ${escapeHtml(t("comparison.differenceCount", { count: stage.differences.length }))}</summary>
        <div class="rp-facts-body"><p class="rp-fact-text">${escapeHtml(stage.message)}</p>${warnings}
          ${differences ? `<ul class="rp-fact-list">${differences}</ul>` : ""}
          ${stage.covered.length ? `<p class="field-hint">${escapeHtml(t("comparison.covered"))}: ${escapeHtml(stage.covered.join(" / "))}</p>` : ""}</div></details>`;
  }

  wireCards(box) {
    box.querySelectorAll("[data-pc-card]").forEach((el) => {
      const card = this.cards[Number(el.dataset.pcCard)];
      el.querySelector("[data-pc-check]").addEventListener("change", (ev) => {
        card.checked = ev.target.checked;
        this.renderBar();
      });
      el.querySelectorAll("[data-pc-f]").forEach((input) =>
        input.addEventListener("input", () => {
          card[input.dataset.pcF] = input.value;
        })
      );
    });
  }

  cardHtml(d, index) {
    const card = this.cards[index];
    const lock = d.recorded ? "disabled" : "";
    const area = (key, label, placeholder = "") =>
      `<div class="field"><label>${escapeHtml(label)}</label><textarea data-pc-f="${key}" ${lock} placeholder="${escapeAttr(placeholder)}">${escapeHtml(card[key])}</textarea></div>`;
    return `
      <div class="rp-log pc-card" data-pc-card="${index}">
        <div class="pc-card-head">
          <label class="pc-check"><input type="checkbox" data-pc-check ${card.checked || d.recorded ? "checked" : ""} ${lock}> ${escapeHtml(d.recorded ? t("comparison.card.recorded") : t("comparison.card.select"))}</label>
          <span class="rp-status">${escapeHtml(pcKindLabel(d.kind))}</span>
          ${d.kind === "missing" ? `<span class="field-hint field-warning">${escapeHtml(t("comparison.card.missingHint"))}</span>` : ""}
        </div>
        <div class="field"><label>${escapeHtml(t("report.log.fieldTitle"))}</label><input type="text" data-pc-f="title" value="${escapeAttr(card.title)}" ${lock}></div>
        ${area("proposal_text", t("comparison.card.proposal"))}
        ${area("work_text", t("comparison.card.work"))}
        ${area("places", t("comparison.card.place"))}
        ${area("reason", t("comparison.card.reason"), t("comparison.card.reasonPlaceholder"))}
      </div>`;
  }
}
