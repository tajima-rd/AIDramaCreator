"use strict";
/*
 * SceneEdits — シーンごとの台詞(script)・演出付きの原稿(direction)の、まだSaveしていない入力。
 * AI EditorのScript・Directionと、Dramaturgy EditorのScenesタブのScriptで共通。
 * - 入力はシーンごとに覚えておき、シーン・タブ・パネルを切り替えても消さない(ページを閉じるまで)
 * - save()で、覚えている入力をまとめて下書きに保存する(Save All。1シーンだけのSaveも同じ処理)
 * - 入力を始めた後に、下書きの同じ所が別の操作(提案のApply・CSV等)で変わっていたら、古い入力は使わずに捨てて知らせる
 * 下書きのkeyは書き出すたびに振り直されるので、覚えるのはid(台詞・配役)だけにし、保存するときに今のkeyを引く。
 * showToastをグローバル利用する。
 */

const SCENE_EDIT_DIRECTION_FIELDS = ["style", "pace", "dynamics", "emotion", "pause_after"];

const SceneEdits = {
  buffers: new Map(), // `${step}:${シーンのid}` → {step, dramaturgyId, sceneId, base, data}(baseは入力を始めたときの下書きの内容)

  ordered(items) {
    return [...(items || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  },

  lines(scene) {
    return this.ordered((scene.script || {}).lines);
  },

  // 演出付きの台詞(原稿)を、台詞の行のkeyで引く
  dialogues(scene) {
    return new Map((scene.elements || []).filter((e) => e.type === "dialogue" && e.line).map((e) => [e.line.ref, e]));
  },

  // 下書きにある内容(画面の欄の形)。script: [{id, cast, text}](castは配役のid)、direction: [{line, text, action, style, ...}](lineは台詞のid)
  saved(step, dramaturgy, scene) {
    if (step === "script") {
      const castIds = new Map((dramaturgy.casts || []).map((c) => [c.key, c.id]));
      return this.lines(scene).map((l) => ({ id: l.id, cast: (l.cast && castIds.get(l.cast.ref)) || "", text: l.text || "" }));
    }
    const dialogues = this.dialogues(scene);
    return this.lines(scene).map((l) => {
      const e = dialogues.get(l.key) || {};
      const values = { line: l.id, text: e.text || "", action: e.action || "" };
      for (const f of SCENE_EDIT_DIRECTION_FIELDS) values[f] = (e.direction || {})[f] || "";
      return values;
    });
  },

  // 比べるための文字列(前後の空白と、台詞の空の行は違いとみなさない)
  signature(step, data) {
    const rows = data.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, typeof v === "string" ? v.trim() : v])));
    return JSON.stringify(step === "script" ? rows.filter((r) => r.text) : rows);
  },

  // 画面に出す内容: Saveしていない入力があればそれ、無ければ下書きの内容(どちらも写し)
  current(step, dramaturgy, scene) {
    const saved = this.saved(step, dramaturgy, scene);
    const buffer = this.buffers.get(`${step}:${scene.id}`);
    if (!buffer) return saved;
    if (buffer.base !== this.signature(step, saved)) {
      this.buffers.delete(`${step}:${scene.id}`);
      showToast(t("sceneEdits.changedElsewhere", { scene: scene.title || t("sceneEdits.untitledScene") }), "warn");
      return saved;
    }
    return buffer.data.map((row) => ({ ...row }));
  },

  // 画面の入力を覚える(下書きと同じなら忘れる)。未保存かどうかを返す
  set(step, dramaturgy, scene, data) {
    const key = `${step}:${scene.id}`;
    const base = this.signature(step, this.saved(step, dramaturgy, scene));
    if (base === this.signature(step, data)) {
      this.buffers.delete(key);
      return false;
    }
    this.buffers.set(key, { step, dramaturgyId: dramaturgy.id, sceneId: scene.id, base, data: data.map((row) => ({ ...row })) });
    return true;
  },

  has(step, sceneId) {
    return this.buffers.has(`${step}:${sceneId}`);
  },

  discard(step, sceneId) {
    this.buffers.delete(`${step}:${sceneId}`);
  },

  // 未保存のシーンの数(台詞と原稿の両方が未保存でも1つ)
  count(dramaturgyId) {
    return new Set([...this.buffers.values()].filter((b) => b.dramaturgyId === dramaturgyId).map((b) => b.sceneId)).size;
  },

  // 未保存の入力(onlyを渡せば、その工程・シーンだけ)を下書きに保存する。保存したシーンの数と、捨てた入力の説明を返す。
  // 台詞を先に保存し、原稿はその後の下書きに重ねる。話者の無い台詞があれば、何も保存せずにエラーにする
  async save(draft, dramaturgyId, only = null) {
    const scenes = new Set();
    const dropped = [];
    for (const step of ["script", "direction"]) {
      const targets = [...this.buffers.entries()].filter(
        ([, b]) => b.step === step && b.dramaturgyId === dramaturgyId && (!only || (only.step === step && only.sceneId === b.sceneId))
      );
      if (!targets.length) continue;
      const dramaturgy = ((await draft.content()).dramaturgies || []).find((d) => d.id === dramaturgyId);
      const acts = new Map();
      const done = [];
      for (const [key, buffer] of targets) {
        const act = ((dramaturgy && dramaturgy.acts) || []).find((a) => (a.scenes || []).some((s) => s.id === buffer.sceneId));
        const scene = act && act.scenes.find((s) => s.id === buffer.sceneId);
        if (!scene || this.signature(step, this.saved(step, dramaturgy, scene)) !== buffer.base) {
          this.buffers.delete(key);
          dropped.push((scene && scene.title) || t("sceneEdits.deletedScene"));
          continue;
        }
        const patch = step === "script" ? this.scriptPatch(dramaturgy, scene, buffer.data) : this.directionPatch(dramaturgy, scene, buffer.data);
        done.push([key, buffer]);
        if (!patch) continue;
        if (!acts.has(act.id)) acts.set(act.id, { id: act.id, scenes: [] });
        acts.get(act.id).scenes.push({ id: scene.id, ...patch });
      }
      if (acts.size) await draft.edit({ dramaturgies: [{ id: dramaturgyId, acts: [...acts.values()] }] });
      for (const [key, buffer] of done) {
        if (this.buffers.get(key) === buffer) this.buffers.delete(key); // 保存の間に書き足した入力は残す
        scenes.add(buffer.sceneId);
      }
    }
    return { saved: scenes.size, dropped };
  },

  // save()の結果を知らせる
  notify({ saved, dropped }) {
    const lost = dropped.length ? t("common.sentenceSeparator") + t("sceneEdits.notSaved", { scenes: dropped.join(t("common.listSeparator")) }) : "";
    if (saved || lost) showToast(t("sceneEdits.saved", { count: saved }) + lost, lost ? "warn" : "ok");
  },

  // Save Versionの前に: 未保存の入力があれば、保存してから確定するかを確かめる。やめるならfalse
  async beforeVersion(draft, dramaturgyId) {
    const count = this.count(dramaturgyId);
    if (!count) return true;
    if (!confirm(t("sceneEdits.saveBeforeVersion", { count }))) return false;
    const result = await this.save(draft, dramaturgyId);
    if (result.dropped.length) this.notify(result);
    return !result.dropped.length;
  },

  // 台詞の並びごとの部分YAML(残した行は識別子を保って書き換え、消した行は削除し、新しい行は足す)。
  // 消した行の原稿も消し、話者を変えた行は原稿の配役も変える(音声は原稿の配役の声で作るため)
  scriptPatch(dramaturgy, scene, data) {
    const castKeys = new Map((dramaturgy.casts || []).map((c) => [c.id, c.key]));
    const rows = data.filter((row) => row.text.trim());
    if (rows.some((row) => !castKeys.has(row.cast))) throw new Error(t("sceneEdits.noSpeaker", { scene: scene.title || t("sceneEdits.untitledScene") }));
    const lines = this.lines(scene);
    const dialogues = this.dialogues(scene);
    const kept = new Map(rows.filter((row) => row.id).map((row) => [row.id, row]));
    const elements = [];
    for (const line of lines) {
      const dialogue = dialogues.get(line.key);
      if (!dialogue) continue;
      const row = kept.get(line.id);
      if (!row) elements.push({ id: dialogue.id, delete: true });
      else if (!dialogue.cast || dialogue.cast.ref !== castKeys.get(row.cast)) elements.push({ id: dialogue.id, cast: { ref: castKeys.get(row.cast) } });
    }
    return {
      script: {
        lines: [
          ...rows.map((row, order) => ({ ...(row.id ? { id: row.id } : {}), order, cast: { ref: castKeys.get(row.cast) }, text: row.text.trim() })),
          ...lines.filter((line) => !kept.has(line.id)).map((line) => ({ id: line.id, delete: true })),
        ],
      },
      ...(elements.length ? { elements } : {}),
    };
  },

  // 台詞ごとの原稿の部分YAML(原稿のある台詞は書き換え、無い台詞は何か書いたときだけ作る。音声にする文が空なら台詞のまま。訳文は変えない)
  directionPatch(dramaturgy, scene, data) {
    const dialogues = this.dialogues(scene);
    const byLine = new Map(data.map((row) => [row.line, row]));
    const value = (text) => text.trim() || null; // nullはその属性を消す
    const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== null));
    const before = new Map(this.saved("direction", dramaturgy, scene).map((row) => [row.line, row]));
    const elements = [];
    this.lines(scene).forEach((line, i) => {
      const row = byLine.get(line.id);
      if (!row || this.signature("direction", [row]) === this.signature("direction", [before.get(line.id)])) return;
      const own = { text: value(row.text) || line.text, action: value(row.action) };
      const direction = Object.fromEntries(SCENE_EDIT_DIRECTION_FIELDS.map((f) => [f, value(row[f])]));
      const current = dialogues.get(line.key);
      if (current) elements.push({ id: current.id, ...own, direction });
      else {
        elements.push({
          type: "dialogue",
          order: line.order ?? i,
          line: { ref: line.key },
          cast: { ref: line.cast.ref },
          ...compact(own),
          direction: compact(direction),
        });
      }
    });
    return elements.length ? { elements } : null;
  },
};

// ページを閉じる・再読み込みすると、覚えている入力は消える
window.addEventListener("beforeunload", (ev) => {
  if (SceneEdits.buffers.size) ev.preventDefault();
});
