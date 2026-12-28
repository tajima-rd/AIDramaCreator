"use strict";
/*
 * AiJob — 下書きに関わる生成AIの処理(AI Editorの送信・一括の下書き、遡り修正の提案、人物の取り込み、翻訳、音声の生成と共通設定の提案)の
 * 共通の仕組み(docs/architecture.md 8節「生成AIの処理中のロック」)。
 * - 同時に1つだけ走らせる。処理はパネルの外で続くので、別の画面に移っても止まらない
 * - 進み具合と停止は、どの画面でも同じ所(main-areaの上の帯 #ai-job-bar)に出す
 * - 処理の間は、そのプロジェクトの編集用の下書きをロックする: 下書きを編集するパネルの入力・ボタンを止め(見るための操作は残す)、
 *   止め漏れがあっても書き込めないように、apiFetchでも処理自身(job)以外の書き込みを断る(refuses)
 * - documentに知らせる: ai-job-changed(始まった・次の対象へ進んだ)・ai-job-finished(終わった。detail: {job, changed, owner}。
 *   changed=下書きを変えた、owner=自分で画面を直すパネル)
 * ページを読み込み直すと、処理もロックも消える。
 */

// 下書きを編集するパネル(どれもprojectIdを持つ)
const AI_LOCK_PANELS = ["dramaturgy-editor-panel", "character-editor-panel", "ai-build-panel", "reconcile-panel", "location-map-panel"];
// ロックの間も使える、見るための操作(切り替え・絞り込み・表示・書き出し)
const AI_LOCK_VIEW = [
  ".panel-tab",
  "[data-ai-view]",
  "#ab_scene",
  "#dr_language",
  "#dr_download_all",
  "#dtr_language",
  "#rf_filter",
  "#dc_open_character_editor",
  "[data-script-csv^='download']",
  "[data-script-pdf]",
  "[data-open-scene]",
  ".leaflet-control-layers input",
  "#lm_tree",
  "#lm_table",
  "#lm_fit",
  "#lm_base_opacity",
  "#lm_mode",
].join(", ");
// 書き込みを断るAPI(GET以外)
const AI_LOCK_PATHS = /^\/projects\/([^/]+)\/(drama-drafts|ai-build|recordings)(\/|\?|$)/;

const AI_JOB_MAX_FAILURES = 3; // 1件ずつの処理: 続けてこの数だけ失敗したら止める

// 1件ずつの処理の結果の欄: 見出し・閉じるボタン(id)・一覧([見出し, 項目])
function aiJobResultHtml(head, closeId, lists) {
  return `<div class="ab-batch-result"><b>${escapeHtml(head)}</b>
    <button type="button" class="btn" id="${closeId}" data-ai-view>${escapeHtml(t("common.button.close"))}</button>
    ${lists
      .filter(([, items]) => items.length)
      .map(([title, items]) => `<div>${escapeHtml(title)}</div><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>`)
      .join("")}</div>`;
}

const AiJob = {
  // {kind, target, locksDraft, projectId, dramaturgyId, title, icon, label(job), total, index, scene, waitSeconds, stop}
  current: null,

  // 始める。ほかの処理が走っていれば、知らせてnullを返す。labelは進み具合の文を返す関数(画面の言語が変わっても出し直せるように)。
  // 下書きを読まない・書かない処理(制作報告書・企画書との比較)はlocksDraftをfalseにする。kind・targetは、終わったことを受け取る
  // パネルが自分の処理かを見分けるための名前
  begin({ projectId, dramaturgyId = null, title = "", icon = null, label, total = 1, locksDraft = true, kind = "", target = "" }) {
    if (this.busy()) return null;
    const mark = icon || (total > 1 ? "ai_all" : "ai_single");
    const job = (this.current = { kind, target, locksDraft, projectId, dramaturgyId, title, icon: mark, label, total, index: 0, scene: "", waitSeconds: 0, stop: false });
    this.drawBar();
    this.lockControls();
    document.dispatchEvent(new CustomEvent("ai-job-changed"));
    return job;
  },

  // ほかの処理が走っていれば、知らせてtrueを返す
  busy() {
    if (!this.current) return false;
    showToast(t("aiJob.busy", { status: this.status() }), "warn");
    return true;
  },

  // 次の対象(シーン等)へ進む
  step(job, index, scene) {
    Object.assign(job, { index, scene, waitSeconds: 0 });
    this.drawBar();
    document.dispatchEvent(new CustomEvent("ai-job-changed"));
  },

  // 生成AIを呼ぶ。上限(429)なら待って送り直す
  call(job, send) {
    return withRateLimitRetry(
      () => {
        job.waitSeconds = 0;
        this.drawBar();
        return send();
      },
      (left) => {
        job.waitSeconds = left;
        this.drawBar();
      },
      () => job.stop
    );
  },

  // 1件ずつの処理で、次も失敗する見込みが高い失敗(設定の誤り・接続の失敗・1日の上限・続けての失敗)か。そうでなければ飛ばして続ける
  hopeless(e, failuresInRow) {
    return (e.status !== 502 && e.status !== 429) || e.limit === "rpd" || failuresInRow >= AI_JOB_MAX_FAILURES;
  },

  end(job, { changed = false, owner = null } = {}) {
    if (this.current !== job) return;
    this.current = null;
    this.drawBar();
    this.unlockControls();
    document.dispatchEvent(new CustomEvent("ai-job-finished", { detail: { job, changed, owner } }));
  },

  requestStop() {
    if (!this.current || this.current.stop) return;
    this.current.stop = true;
    this.drawBar();
  },

  // プロジェクトの下書きをロックしているか
  locks(projectId) {
    return !!this.current && this.current.locksDraft && this.current.projectId === projectId;
  },

  // ロックしていれば、知らせてtrueを返す
  blocked(projectId) {
    if (!this.locks(projectId)) return false;
    showToast(t("aiJob.locked"), "warn");
    return true;
  },

  // 下書きへの書き込みを断るか(apiFetchが送る前に確かめる)
  refuses(path, method, job) {
    if (!this.current || method === "GET" || job === this.current) return false;
    const match = AI_LOCK_PATHS.exec(path);
    return !!match && this.locks(match[1]);
  },

  // 進み具合の文
  status() {
    const job = this.current;
    if (!job) return "";
    if (job.stop) return t("aiJob.stopping");
    return job.label(job) + (job.waitSeconds ? ` ${t("common.waitingRateLimit", { seconds: job.waitSeconds })}` : "");
  },

  // 帯。押している途中のStopが作り直されないように、処理ごとに1回だけ組み立てて、後は文だけを直す
  drawBar() {
    const bar = document.getElementById("ai-job-bar");
    const job = this.current;
    bar.hidden = !job;
    if (!job) {
      bar.innerHTML = "";
      this.drawn = null;
      return;
    }
    const language = I18N.language;
    if (!this.drawn || this.drawn.job !== job || this.drawn.language !== language) {
      this.drawn = { job, language };
      bar.innerHTML = `${iconSvg(job.icon)}<span id="ai-job-text"></span>
        <button type="button" class="btn btn-danger" id="ai-job-stop">${iconLabel("stop", escapeHtml(t("common.button.stop")))}</button>
        <span class="field-hint" id="ai-job-hint"></span>`;
      bar.querySelector("#ai-job-stop").addEventListener("click", () => this.requestStop());
    }
    bar.querySelector("#ai-job-text").textContent = `${job.title ? `${job.title} · ` : ""}${this.status()}`;
    // 1回だけの呼び出しは途中で止められない(上限で待っている間だけ止められる)
    const stop = bar.querySelector("#ai-job-stop");
    stop.hidden = job.total <= 1 && !job.waitSeconds;
    stop.disabled = job.stop;
    bar.querySelector("#ai-job-hint").textContent = state.project && this.locks(state.project.project_id) ? t("aiJob.lockHint") : "";
  },

  // ロックしているプロジェクトのパネルの入力・ボタンを止める。文字の欄は、読む・写すことができるようにreadOnlyにする
  lockControls() {
    document.body.classList.toggle("ai-locked", !!state.project && this.locks(state.project.project_id));
    if (!this.current) return;
    for (const panel of document.querySelectorAll(AI_LOCK_PANELS.join(", "))) {
      if (!this.locks(panel.projectId)) continue;
      for (const el of panel.querySelectorAll("button, input, select, textarea")) {
        if (el.matches(AI_LOCK_VIEW)) continue;
        const text = el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && ["text", "number", "date"].includes(el.type));
        const property = text ? "readOnly" : "disabled";
        if (el[property]) continue; // もともと押せない・もう止めてある
        el[property] = true;
        el.dataset.aiLock = property;
      }
    }
  },

  unlockControls() {
    document.body.classList.remove("ai-locked");
    document.querySelectorAll("[data-ai-lock]").forEach((el) => {
      el[el.dataset.aiLock] = false;
      delete el.dataset.aiLock;
    });
  },

  // パネルが描き直した入力・ボタンも止める
  watch() {
    new MutationObserver(() => {
      if (this.current) this.lockControls();
    }).observe(document.getElementById("main-area"), {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "readonly"],
    });
  },
};

document.addEventListener("DOMContentLoaded", () => AiJob.watch());

// 処理の途中でページを閉じる・読み込み直すと、処理が止まる
window.addEventListener("beforeunload", (ev) => {
  if (AiJob.current) ev.preventDefault();
});
