"use strict";
/*
 * SpeechShare — シーンの配役ごとの話す割合(speech_shares。台詞の文字数の%。任意)の入力欄。Dramaturgy EditorのScenesタブ・
 * AI EditorのScenesとScriptで共通。決まりはサーバーのcore/prompt/ai_build/speech_share.pyと同じ:
 * - 空欄は「おまかせ」。0%の人物は、そのシーンに登場しない
 * - 話せる人物が1人だけ(配役が1人か、ほかの全員が0%)なら、その人物は100%に固定する(欄は直せない。値は保存しない)
 * - 合計が100%を超える・全員に指定して100%にならないときは、保存できない
 * 欄の値は[{cast: 配役のid, percent}]で扱い、保存の直前に配役のkeyへの参照にする(patch)。keyは下書きを読み直すたびに振り直されるため。
 * t/escapeHtml/escapeAttr/iconLabel/showToastをグローバル利用する。
 */

const SpeechShare = {
  // 下書きのシーンの割合を、欄の値の形にする(固定される人物の割合は除く)
  saved(casts, scene) {
    const ids = new Map(casts.map((c) => [c.key, c.id]));
    const shares = new Map((scene.speech_shares || []).map((s) => [ids.get(s.cast.ref), s.percent]));
    const fixed = this.fixedCast(casts.map((c) => c.id), (id) => shares.get(id));
    return casts.filter((c) => shares.has(c.id) && c.id !== fixed).map((c) => ({ cast: c.id, percent: shares.get(c.id) }));
  },

  // 100%に固定する配役のid(いなければnull)。percentOfは配役のidから割合を返す
  fixedCast(ids, percentOf) {
    if (ids.length === 1) return ids[0];
    const speaking = ids.filter((id) => percentOf(id) !== 0);
    return speaking.length === 1 ? speaking[0] : null;
  },

  // シーンの各配役の指定({percent: 数かnull(おまかせ)})。Scriptの、指定と実際の割合の表示に使う
  targets(casts, scene) {
    const saved = new Map(this.saved(casts, scene).map((s) => [s.cast, s.percent]));
    const fixed = this.fixedCast(casts.map((c) => c.id), (id) => saved.get(id));
    return new Map(casts.map((c) => [c.id, c.id === fixed ? 100 : (saved.get(c.id) ?? null)]));
  },

  // idは欄の名前。nameOfは配役の人物の名前を返す。配役が無ければ何も出さない
  fieldHtml(id, casts, scene, nameOf) {
    if (!casts.length) return "";
    const saved = new Map(this.saved(casts, scene).map((s) => [s.cast, s.percent]));
    const open = casts.length === 1 || saved.size > 0;
    const lines = (cast) => ((scene.script || {}).lines || []).filter((line) => line.cast.ref === cast.key).length;
    return `
      <div class="field speech-share" data-speech-share="${escapeAttr(id)}">
        <button type="button" class="btn" data-share-add ${open ? "hidden" : ""}>${iconLabel("add", escapeHtml(t("speechShare.add")))}</button>
        <div data-share-body ${open ? "" : "hidden"}>
          <label>${escapeHtml(t("speechShare.label"))}</label>
          <div class="speech-share-rows">
            ${casts
              .map(
                (cast) => `
              <label for="${escapeAttr(`${id}_${cast.id}`)}">${escapeHtml(nameOf(cast))}</label>
              <span><input type="number" id="${escapeAttr(`${id}_${cast.id}`)}" data-share-cast="${escapeAttr(cast.id)}" data-share-lines="${lines(cast)}"
                min="0" max="100" step="1" placeholder="${escapeAttr(t("speechShare.auto"))}" value="${saved.has(cast.id) ? saved.get(cast.id) : ""}"> %</span>
              <span class="field-hint" data-share-note></span>`
              )
              .join("")}
          </div>
          <div class="field-hint" data-share-hint></div>
        </div>
      </div>`;
  },

  // containerの中のすべての欄の、ボタン・100%の固定・合計の表示をつなぐ
  wire(container) {
    container.querySelectorAll("[data-speech-share]").forEach((field) => {
      field.querySelector("[data-share-add]").addEventListener("click", (ev) => {
        ev.currentTarget.hidden = true;
        field.querySelector("[data-share-body]").hidden = false;
        const first = field.querySelector("input:not(:disabled)");
        if (first) first.focus();
      });
      field.addEventListener("input", () => this.show(field));
      this.show(field);
    });
  },

  // 固定・注記・合計を、今の入力に合わせる
  show(field) {
    const inputs = [...field.querySelectorAll("input")];
    // 固定が外れるかを、固定する前の値で決める
    const own = new Map(inputs.map((el) => [el.dataset.shareCast, el.disabled ? el.dataset.shareOwn || "" : el.value.trim()]));
    const fixed = this.fixedCast([...own.keys()], (id) => (own.get(id) === "" ? null : Number(own.get(id))));
    inputs.forEach((el) => {
      const cast = el.dataset.shareCast;
      const isFixed = cast === fixed;
      if (isFixed && !el.disabled) el.dataset.shareOwn = own.get(cast);
      if (isFixed) el.value = "100";
      else if (el.disabled) el.value = own.get(cast);
      el.disabled = isFixed;
      const note = el.parentElement.nextElementSibling;
      const count = Number(el.dataset.shareLines);
      const absent = !isFixed && el.value.trim() !== "" && Number(el.value) === 0;
      note.textContent = isFixed
        ? t("speechShare.fixed")
        : absent
          ? count
            ? t("speechShare.absentWithLines", { count })
            : t("speechShare.absent")
          : "";
      note.classList.toggle("field-warning", absent && count > 0);
    });
    const { error, total, blank } = this.check(field);
    const hint = field.querySelector("[data-share-hint]");
    hint.textContent =
      error ||
      (fixed ? "" : total === null ? t("speechShare.hint") : blank ? t("speechShare.totalRest", { total, rest: 100 - total }) : t("speechShare.total", { total }));
    hint.classList.toggle("field-warning", !!error);
  },

  // 欄の検査。errorは正しくないときの文(正しければnull)、totalは合計(指定が無ければnull)、blankはおまかせの人数
  check(field) {
    const inputs = [...field.querySelectorAll("input")].filter((el) => !el.disabled);
    const hasFixed = !!field.querySelector("input:disabled");
    if (inputs.some((el) => el.validity.badInput || (el.value.trim() !== "" && !(Number.isInteger(Number(el.value)) && Number(el.value) >= 0 && Number(el.value) <= 100)))) {
      return { error: t("speechShare.invalid"), total: null, blank: 0 };
    }
    const values = inputs.filter((el) => el.value.trim() !== "").map((el) => Number(el.value));
    const blank = inputs.length - values.length;
    const total = values.length ? values.reduce((sum, v) => sum + v, 0) : null;
    let error = null;
    if (!hasFixed && total !== null) {
      if (total > 100) error = t("speechShare.over", { total });
      else if (!blank && total !== 100) error = t("speechShare.notFull", { total });
    }
    return { error, total, blank };
  },

  field(container, id) {
    return container.querySelector(`[data-speech-share="${id}"]`);
  },

  // 欄の値([{cast, percent}])。正しくなければundefined。欄が無い(配役が無い)ときは空
  parse(container, id) {
    const field = this.field(container, id);
    if (!field) return [];
    if (this.check(field).error) return undefined;
    return [...field.querySelectorAll("input:not(:disabled)")]
      .filter((el) => el.value.trim() !== "")
      .map((el) => ({ cast: el.dataset.shareCast, percent: Number(el.value) }));
  },

  // 保存の前に読む。正しくなければ知らせてundefinedを返す
  read(container, id) {
    const value = this.parse(container, id);
    if (value === undefined) {
      const field = this.field(container, id);
      showToast(this.check(field).error, "error");
      field.querySelector("input:not(:disabled)").focus();
    }
    return value;
  },

  // 部分YAMLに書く値(指定が無ければnull=設定を消す)
  patch(casts, value) {
    const keys = new Map(casts.map((c) => [c.id, c.key]));
    return value.length ? value.map((s) => ({ cast: { ref: keys.get(s.cast) }, percent: s.percent })) : null;
  },

  // 欄の値が下書きと違うか(正しくない値も「違う」)
  changed(container, id, casts, scene) {
    return JSON.stringify(this.parse(container, id)) !== JSON.stringify(this.field(container, id) ? this.saved(casts, scene) : []);
  },
};
