"use strict";
/*
 * SceneReset — 作品のすべてのシーンの台詞(script)・演出付きの原稿(direction)・訳文(translation)を、まとめて消す(リセット)。
 * Dramaturgy EditorのScenesタブ(Reset…で種類を選ぶ)と、AI EditorのScript・Direction・Translationの工程(その工程の分)で共通。
 * - 消すと、それに結び付くものも消える: 台詞を消すと原稿と訳文も、原稿を消すと訳文も(訳文は原稿の台詞ごとに持つ)。
 *   台詞以外の要素(効果音等)・シーンの題とあらすじ・言語ごとの翻訳の方針は残す
 * - 編集用の下書きへの変更(Save Versionで確定するまで、版には前の内容が残る)。音声(Recordingタブ)は消さない
 * - 消す種類の、まだSaveしていない入力(scene_edits.js)も捨てる
 * t/showToast/showApiError/escapeHtml/openModal/closeModal/SceneEditsをグローバル利用する。
 */

const SceneReset = {
  KINDS: ["script", "direction", "translation"],

  // 種類の名前(キーを文字どおり書く。未使用のキーの検査が見つけられるように)
  kindLabel(kind) {
    return { script: t("sceneReset.kind.script"), direction: t("sceneReset.kind.direction"), translation: t("sceneReset.kind.translation") }[kind];
  },

  scenes(dramaturgy) {
    return ((dramaturgy && dramaturgy.acts) || []).flatMap((act) => (act.scenes || []).map((scene) => ({ act, scene })));
  },

  dialogues(scene) {
    return (scene.elements || []).filter((e) => e.type === "dialogue");
  },

  // 消えるものの数({scenes, lines, dialogues, translations, languages})
  counts(dramaturgy) {
    const entries = this.scenes(dramaturgy);
    const dialogues = entries.flatMap(({ scene }) => this.dialogues(scene));
    const translations = dialogues.flatMap((e) => e.translations || []);
    return {
      scenes: entries.filter(({ scene }) => ((scene.script || {}).lines || []).length).length,
      lines: entries.reduce((n, { scene }) => n + ((scene.script || {}).lines || []).length, 0),
      dialogues: dialogues.length,
      translations: translations.length,
      languages: [...new Set(translations.map((x) => x.language))],
    };
  },

  // 消すものがあるか
  hasAny(kind, dramaturgy) {
    const c = this.counts(dramaturgy);
    return kind === "script" ? c.lines > 0 || c.dialogues > 0 : kind === "direction" ? c.dialogues > 0 : c.translations > 0;
  },

  // 作品の部分YAMLのacts(消すものの無いシーンは含めない)
  patch(kind, dramaturgy) {
    const acts = new Map();
    for (const { act, scene } of this.scenes(dramaturgy)) {
      const dialogues = this.dialogues(scene);
      const patch = {};
      if (kind === "script") {
        const lines = (scene.script || {}).lines || [];
        if (lines.length) patch.script = { lines: lines.map((line) => ({ id: line.id, delete: true })) };
      }
      if (kind === "script" || kind === "direction") {
        if (dialogues.length) patch.elements = dialogues.map((e) => ({ id: e.id, delete: true }));
      } else {
        const translated = dialogues.filter((e) => (e.translations || []).length);
        if (translated.length) patch.elements = translated.map((e) => ({ id: e.id, translations: [] })); // 訳文の一覧は丸ごと置き換える
      }
      if (!Object.keys(patch).length) continue;
      if (!acts.has(act.id)) acts.set(act.id, { id: act.id, scenes: [] });
      acts.get(act.id).scenes.push({ id: scene.id, ...patch });
    }
    return [...acts.values()];
  },

  // 何が消えるかの説明(確認と選択の画面に出す)
  describe(kind, dramaturgy) {
    const c = this.counts(dramaturgy);
    if (kind === "script") return t("sceneReset.describe.script", { lines: c.lines, scenes: c.scenes, dialogues: c.dialogues, translations: c.translations });
    if (kind === "direction") return t("sceneReset.describe.direction", { count: c.dialogues, translations: c.translations });
    return t("sceneReset.describe.translation", { count: c.translations, languages: c.languages.join(", ") || "-" });
  },

  // 確かめてから消す。消したらtrue
  async run(kind, { draft, dramaturgy }) {
    const message = [
      t("sceneReset.confirm", { kind: this.kindLabel(kind), title: dramaturgy.title || "" }),
      this.describe(kind, dramaturgy),
      t("sceneReset.confirmNote"),
    ].join("\n\n");
    if (!confirm(message)) return false;
    const steps = kind === "script" ? ["script", "direction"] : kind === "direction" ? ["direction"] : []; // 訳文の入力は、どの種類でも捨てる
    try {
      const acts = this.patch(kind, dramaturgy);
      if (acts.length) await draft.edit({ dramaturgies: [{ id: dramaturgy.id, acts }] });
      for (const [key, buffer] of [...SceneEdits.buffers.entries()]) {
        if (buffer.dramaturgyId === dramaturgy.id && (steps.includes(buffer.step) || SceneEdits.translationLanguage(buffer.step))) SceneEdits.buffers.delete(key);
      }
      showToast(t("sceneReset.done", { kind: this.kindLabel(kind) }), "ok");
      return true;
    } catch (e) {
      showApiError(e);
      return false;
    }
  },

  // Dramaturgy EditorのScenesタブ: 消す種類を選んで消す。onDoneは消した後に呼ぶ
  openChooser({ draft, dramaturgy, onDone }) {
    const options = this.KINDS.map((kind) => {
      const enabled = this.hasAny(kind, dramaturgy);
      return `
        <label class="scene-reset-option${enabled ? "" : " scene-reset-option--off"}">
          <input type="radio" name="scene_reset_kind" value="${kind}" ${enabled ? "" : "disabled"}>
          <span><b>${escapeHtml(this.kindLabel(kind))}</b>
            <span class="field-hint">${escapeHtml(enabled ? this.describe(kind, dramaturgy) : t("sceneReset.nothing"))}</span></span>
        </label>`;
    }).join("");
    let chosen = null;
    openModal({
      title: escapeHtml(t("sceneReset.title")),
      bodyHtml: `<p class="field-hint">${escapeHtml(t("sceneReset.chooseHint"))}</p><div class="scene-reset-options">${options}</div>`,
      onMount: (box) => {
        const run = box.querySelector("[data-btn-index='1']");
        run.disabled = true;
        run.classList.add("btn-danger");
        box.querySelectorAll("input[name='scene_reset_kind']").forEach((input) =>
          input.addEventListener("change", () => {
            chosen = input.value;
            run.disabled = false;
          })
        );
      },
      buttons: [
        { label: escapeHtml(t("common.button.cancel")), onClick: () => closeModal() },
        {
          label: escapeHtml(t("sceneReset.run")),
          icon: "reset",
          onClick: async () => {
            if (!chosen) return;
            closeModal();
            if (await this.run(chosen, { draft, dramaturgy })) await onDone();
          },
        },
      ],
    });
  },
};
