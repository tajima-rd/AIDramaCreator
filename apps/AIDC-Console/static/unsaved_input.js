"use strict";
/*
 * UnsavedInput — まだSaveしていない入力の見張り(docs/architecture.md 8節「保存していない入力」)。
 * - パネルの欄を触り始めたときの値を覚え、今の値と違えば「未保存」とみなす(元に戻せば未保存ではない)
 * - 入力が消える操作の前に確かめる: パネルの中のタブ・一覧の項目・Save Version等(UNSAVED_NAVIGATION)はここでクリックを横取りし、
 *   別のパネルへの移動(Tree・メニュー)・選択肢での切り替えは、呼ぶ側がconfirmLeave()を呼ぶ
 * - 切り替えても残る入力は見張らない(UNSAVED_IGNORE)。台詞・原稿・訳文(scene_edits.js)、音声の共通設定、AI Editorの入力欄、遡り修正等
 * - パネルが自分の状態として持つ入力は、パネルのlosesInput(how)で知らせる(how: "leave"=パネルを離れる、"item"=一覧で別の項目を選ぶ)
 * 入力の行を足す・消す等で欄を作り直すパネルは、mark()で未保存と知らせる。下書きを読み直して描き直したらclear()を呼ぶ。
 */

// 見張らない欄: 絞り込み・表示の切り替え・追加や移動の対象の選択と、切り替えても残る入力
const UNSAVED_IGNORE = [
  ".panel-master *", ".script-csv-bar *", ".lm-toolbar *", ".lm-left *", ".lm-table-view *", ".leaflet-container *",
  "reconcile-panel *", "drama-analysis-panel *", "data-viewer-panel *", ".pc-card *",
  ".ab-left *", ".ab-scene-tools *", ".ab-scene-select *",
  "[type=file]", "[type=search]", "[type=range]", "[type=radio]",
  "[id$='_move_act']", "[id$='_move_position']", "[id$='_ins_act']", "[id$='_ins_position']", "[id$='_ins_title']",
  "#dsa_act", "#dsa_position", "#dch_assign_character", "#dc_add_character", "#dc_add_voice_language", "#dl_act",
  "#lm_assign_scene", "#lm_scene_location", "[id^='lm_conv_']", "[data-key]",
  "#rf_filter", "#ci_dramaturgy", "#dr_language", "#dtr_language",
  "[data-line-text]", "[data-line-cast]", "[id^='dd_']", "[id^='dtr_']:not(#dtr_notes)", "[id^='dr_setting']",
  "[id^='pf_']", "[id^='nd_']",
].join(", ");

// 押すと、今の欄が描き直されて入力が消える所(パネルの中)
const UNSAVED_NAVIGATION = [
  ".panel-tab", ".panel-master-item", ".panel-master-bar button",
  "[id$='_save_version']", "[id$='_move_to']", "[id$='_move_up']", "[id$='_move_down']", "#lm_bulk", "[data-script-csv^='upload']",
  "#ds_save_all", "#ds_reset", "#ab_save_all", "#ab_reset",
  "#lm_save", "#lm_table", "#lm_scene_assign", "#lm_scene_unassign",
  "#rp_log_add", "#rp_compare", "#rp_profile",
].join(", ");

const UnsavedInput = {
  originals: new WeakMap(), // 欄 → 触り始めたときの値
  touched: new Set(), // 値を変えた欄
  marked: null, // 欄を作り直したが未保存、と知らせたフォームの欄(この欄が画面にある間は未保存)

  value(el) {
    return el.type === "checkbox" ? el.checked : el.value;
  },

  panel() {
    return document.getElementById("main-area").firstElementChild;
  },

  // 欄に、保存していない入力があるか
  dirty() {
    if (this.marked && this.marked.isConnected) return true;
    for (const el of this.touched) if (!el.isConnected) this.touched.delete(el);
    return [...this.touched].some((el) => this.value(el) !== this.originals.get(el));
  },

  // その操作で消える入力があるか(howはlosesInputと同じ)
  loses(how) {
    const panel = this.panel();
    return this.dirty() || !!(panel && panel.losesInput && panel.losesInput(how));
  },

  watched(el) {
    return el.matches("input, textarea, select") && !el.matches(UNSAVED_IGNORE);
  },

  // 行の追加・削除等で欄を作り直す(直した)ときに呼ぶ。作り直しが済んだ後の欄を目印にする
  mark() {
    queueMicrotask(() => {
      const fields = document.querySelectorAll("#main-area input, #main-area textarea, #main-area select");
      this.marked = [...fields].find((el) => this.watched(el)) || null;
    });
  },

  clear() {
    this.touched.clear();
    this.marked = null;
  },

  // rootの中の欄を保存したが描き直さないとき: 今の値を元の値にする
  settle(root) {
    for (const el of [...this.touched]) {
      if (!root.contains(el)) continue;
      this.originals.set(el, this.value(el));
      this.touched.delete(el);
    }
  },

  // 消える入力があれば、続けてよいかを確かめる。やめるならfalse。見張りはここでは外さない(続けた操作が断られて入力が残ることが
  // あるため。欄が画面から消えれば外れる)
  confirmLeave(how = "leave") {
    return !this.loses(how) || confirm(t("common.confirmUnsaved"));
  },

  watch() {
    const area = document.getElementById("main-area");
    area.addEventListener("focusin", (ev) => {
      if (this.watched(ev.target) && !this.originals.has(ev.target)) this.originals.set(ev.target, this.value(ev.target));
    });
    area.addEventListener("input", (ev) => {
      if (this.watched(ev.target)) this.touched.add(ev.target);
    });
    // 各ボタンの処理より先に確かめる(やめたら、処理に届かせない)
    area.addEventListener(
      "click",
      (ev) => {
        const target = ev.target.closest(UNSAVED_NAVIGATION);
        if (!target || this.confirmLeave(target.matches(".panel-master-item, .panel-master-bar button") ? "item" : "tab")) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
      },
      true
    );
  },
};

document.addEventListener("DOMContentLoaded", () => UnsavedInput.watch());

// ページを閉じる・読み込み直すと消える
window.addEventListener("beforeunload", (ev) => {
  if (UnsavedInput.loses("leave")) ev.preventDefault();
});
