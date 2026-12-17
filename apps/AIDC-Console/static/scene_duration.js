"use strict";
/*
 * SceneDuration — シーンの想定再生時間(expected_minutes。分。任意)の入力欄。Dramaturgy EditorのScenesタブ・AI EditorのScenesと
 * Script・Location Editorのシーンの詳細で共通。
 * - 設定が無いシーンは「想定再生時間を追加」のボタンだけを出し、押すと欄が開く。欄を空にして保存すると、設定が消える
 * - 台詞の文字数の目安(1分=SCRIPT_CHARS_PER_MINUTE字)に換算して示す。空なら既定(SCENE_DEFAULT_CHARS字)
 * t/escapeHtml/escapeAttr/iconLabel/showToast/SCRIPT_CHARS_PER_MINUTEをグローバル利用する。
 */

const SCENE_DEFAULT_CHARS = 350; // サーバーのcore.prompt.ai_build.script.DEFAULT_SCENE_CHARSと同じ
const SCENE_MAX_MINUTES = 60; // サーバーのSceneSpec.expected_minutesの上限と同じ

const SceneDuration = {
  // 台詞全体の文字数の目安
  targetChars(minutes) {
    return minutes ? Math.max(1, Math.round(minutes * SCRIPT_CHARS_PER_MINUTE)) : SCENE_DEFAULT_CHARS;
  },

  // idは入力欄のid。extraは入力欄の右に置くHTML(Saveのボタン等)
  fieldHtml(id, minutes, extra = "") {
    const set = minutes !== null && minutes !== undefined;
    return `
      <div class="field scene-duration" data-duration="${escapeAttr(id)}">
        <button type="button" class="btn" data-duration-add ${set ? "hidden" : ""}>${iconLabel("add", escapeHtml(t("sceneDuration.add")))}</button>
        <div data-duration-body ${set ? "" : "hidden"}>
          <label for="${escapeAttr(id)}">${escapeHtml(t("sceneDuration.label"))}</label>
          <div class="field-file-row">
            <input type="number" id="${escapeAttr(id)}" min="0" max="${SCENE_MAX_MINUTES}" step="any" value="${set ? escapeAttr(String(minutes)) : ""}">
            <span>${escapeHtml(t("sceneDuration.unit"))}</span>${extra}
          </div>
          <div class="field-hint" data-duration-hint></div>
        </div>
      </div>`;
  },

  // containerの中のすべての欄の、ボタンと換算の表示をつなぐ
  wire(container) {
    container.querySelectorAll("[data-duration]").forEach((field) => {
      const input = field.querySelector("input");
      const show = () => {
        const value = this.parse(input);
        field.querySelector("[data-duration-hint]").textContent =
          value === undefined
            ? t("sceneDuration.invalid", { max: SCENE_MAX_MINUTES })
            : value === null
              ? t("sceneDuration.defaultHint", { count: SCENE_DEFAULT_CHARS })
              : t("sceneDuration.hint", { count: this.targetChars(value), perMinute: SCRIPT_CHARS_PER_MINUTE });
      };
      field.querySelector("[data-duration-add]").addEventListener("click", (ev) => {
        ev.currentTarget.hidden = true;
        field.querySelector("[data-duration-body]").hidden = false;
        input.focus();
      });
      input.addEventListener("input", show);
      show();
    });
  },

  // 欄の値: 分の数。空ならnull(設定を消す)、正しくなければundefined
  parse(input) {
    if (input.validity.badInput) return undefined;
    if (input.value.trim() === "") return null;
    const value = Number(input.value);
    return value > 0 && value <= SCENE_MAX_MINUTES ? value : undefined;
  },

  // 保存の前に読む。正しくなければ知らせてundefinedを返す
  read(container, id) {
    const input = container.querySelector(`#${id}`);
    const value = this.parse(input);
    if (value === undefined) {
      showToast(t("sceneDuration.invalid", { max: SCENE_MAX_MINUTES }), "error");
      input.focus();
    }
    return value;
  },
};
