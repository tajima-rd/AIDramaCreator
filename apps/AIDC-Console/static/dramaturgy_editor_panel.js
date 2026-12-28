"use strict";
/*
 * <dramaturgy-editor-panel> — Edit > Dramaturgy Editor(またはTreeの作品)が開く、作品(Dramaturgy)の
 * タブ切り替え式の編集パネル。QIDMのDomain Editorにならう。
 * apiFetch/state/showToast/showApiError/textField/fieldError/escapeHtml/escapeAttr/EditorDraftをグローバル利用する。
 *
 * 正本を変えるのは下書きの確定だけ(docs/architecture.md 7節)なので、このパネルは人物パネルと共有する編集用の下書き
 * (editor_draft.jsのEditorDraft)を通して編集する。ヘッダーのSave Versionが確定(QIDMのSave Schemaにあたる)。
 *
 * タブ: Properties(題・あらすじ・言語)・Proposal(企画書。作品の初期シードで、題・あらすじ・登場人物は作品と共有しない)・
 * Agents(作品作りに参加するエージェント。役割・性格づけ・厳守事項・禁止事項・タスクの文面を書き換える。足りない職能は
 * タブを開いたときにプロジェクトのユーザー既定から読み込む。Reset to User Defaultはユーザー既定に戻し、空にした項目はシステム既定になる。
 * Save as User Default・Reset to System Defaultでプロジェクトのユーザー既定を書き換える。Actorは出さない)・
 * Characters(登場人物。プロジェクトのCharacter Poolから人物をこの作品に登録・解除する。人物の中身はCharacter Editorで直す。
 * 配役のある人物は解除しない)・
 * Casts(配役。人物ごとの役の重さ(主役・脇役・端役)・演じ方・声の条件と、演者(Actor)の声。声の一覧は音声合成の提供元から取る)・
 * Locations(作品で使う場所(Location)と、場所の間の移動(SiteFlow)。場所の実体はプロジェクトにあり、作品は参照で持つ。
 * Import Mapで地図(KML・KMZ・GeoPackage)を、Import from Another Dramaturgyで他の作品の場所の複製(location_import.js)を取り込み、Make Scenesで、シーンの無い場所からシーンを機械的に作る)・Acts(幕の一覧と詳細。追加・削除)・
 * Scenes(すべての幕のシーンの一覧と詳細。一覧はその中でスクロールし、下にAdd Scene・Move Up・Move Down(幕の中で1つずつ)。
 * 挿入(Add Sceneで幕と位置を選ぶ。後ろのシーンのorderをずらす)・削除・Move To(詳細のPlotのOrder。幕をまたげる)。詳細はPlot(題・あらすじ・場所)・Script(台詞の行の編集。+で上に行を挿入。台詞を消すと
 * その行の原稿も消す)・Direction(演出付きの原稿。AI EditorのDirectionと同じ)・Translation(言語を選び、原稿のその言語の訳文を編集。訳文は言語ごとにいくつでも持てる。Translateで生成AIが訳した文を欄に入れ、
 * 確かめて直してからSave))・Recording(言語を選び、演出付きの原稿からシーンごとの音声を作る。
 * Record Allは作れるシーンを順に作る(RecordingJob: 別のタブ・画面に移っても続き、上の帯(ai_job.js)で進み具合を見て止められる)。音声はプロジェクトのrecordings/に置き、生成し直すと上書き)。幕・シーンのorderは0から連番で、削除したら残りを詰める。
 *
 * 埋め込み(loadEmbedded): AI Editorの右側で、決まったタブだけを出す(ヘッダー・タブは隠し、編集用の下書きは埋め込む側の
 * EditorDraftを共有する)。下書きを読み直したら"dramaturgy-editor-edited"を出す(埋め込む側がSave Versionの表示を直すため)。
 * 埋め込み専用のタブSynopsis(作品全体のあらすじと、幕ごとの題・あらすじをまとめて直す。幕の追加・削除はActsタブ)と
 * scene_synopsis(すべてのシーンの題・あらすじをまとめて直す。上の欄で幕と位置を選んでシーンを挿入できる。場所の変更・シーンの削除はScenesタブ)と、
 * script(埋め込む側が選んだシーン(loadEmbeddedのsceneId)の台詞。話者は配役から選ぶ。行の追加・挿入・削除)と、
 * direction(選んだシーンの演出付きの原稿。台詞ごとに音声にする文・ト書き・演出・訳文。Clear Directionで原稿を消す)もある。
 */

// 作品の言語の一覧(GET /languages。システム既定core/default/languages.yaml)。パネルをまたいで1回だけ読む
let DRAMATURGY_LANGUAGES = null;

// 役の重さ(core.model.drama.cast.CastBilling)と表示名。空は未設定
function castBillings() {
  return [
    ["", t("common.notSet")],
    ["lead", t("cast.billing.lead")],
    ["supporting", t("cast.billing.supporting")],
    ["minor", t("cast.billing.minor")],
  ];
}
// 声を当てるときの性別(core.model.drama.cast.VoiceGender)
function castVoiceGenders() {
  return [
    ["", t("common.notSet")],
    ["male", t("cast.voiceGender.male")],
    ["female", t("cast.voiceGender.female")],
    ["neutral", t("cast.voiceGender.neutral")],
  ];
}

// 移動(SiteFlow)の向き([値, 表示])。値は線を引いた向き(origin→destination)に対する向き。空は未設定
function siteFlowDirections() {
  return [
    ["", t("common.notSet")],
    ["forward", t("siteFlow.forward")],
    ["backward", t("siteFlow.backward")],
    ["both", t("siteFlow.both")],
  ];
}

// WKTの形の種類(POLYGON等)。無ければnull
function wktKind(wkt) {
  const m = /^\s*([A-Za-z]+)/.exec(wkt || "");
  return m ? m[1].toUpperCase() : null;
}

// 場所(下書きの対応表。keyを持つ)を、移動(SiteFlow)を辿った順に並べる。移動の向き(direction)に従い(未設定はforward)、入ってくる移動が無く
// 出ていく移動がある場所から深さ優先で辿る(分岐は移動の並びの順)。辿れなかった場所(環の中だけにあるもの)はそこから
// 辿り直し、どの移動にもつながらない場所は末尾に置く(どちらも場所の並びの順)。Make Scenesと地図の画面の一括追加が使う。
// モデル定義の対応表valueの中の、key(場所・移動等)への参照({ref: key})の数
function countModelRefs(value, key) {
  if (Array.isArray(value)) return value.reduce((n, child) => n + countModelRefs(child, key), 0);
  if (!value || typeof value !== "object") return 0;
  let n = value.ref === key && !("key" in value) ? 1 : 0;
  for (const child of Object.values(value)) n += countModelRefs(child, key);
  return n;
}

function siteFlowOrderedLocations(locations, flows) {
  const keys = new Set(locations.map((l) => l.key));
  const next = new Map(locations.map((l) => [l.key, []]));
  const incoming = new Set();
  const link = (from, to) => {
    if (!keys.has(from) || !keys.has(to)) return;
    next.get(from).push(to);
    incoming.add(to);
  };
  for (const flow of flows) {
    const origin = flow.origin.ref;
    const destination = flow.destination.ref;
    if (flow.direction === "backward") link(destination, origin);
    else if (flow.direction === "both") {
      link(origin, destination);
      link(destination, origin);
    } else link(origin, destination);
  }
  const ordered = [];
  const visited = new Set();
  const visit = (key) => {
    if (visited.has(key)) return;
    visited.add(key);
    ordered.push(key);
    for (const to of next.get(key)) visit(to);
  };
  const linked = (key) => incoming.has(key) || next.get(key).length > 0;
  for (const l of locations) if (!incoming.has(l.key) && linked(l.key)) visit(l.key);
  for (const l of locations) if (linked(l.key)) visit(l.key);
  for (const l of locations) visit(l.key);
  const byKey = new Map(locations.map((l) => [l.key, l]));
  return ordered.map((key) => byKey.get(key));
}

// 幕のシーンを、orderの順に
function orderedScenes(act) {
  return [...((act && act.scenes) || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

// 幕の中でシーンを入れる位置の選択肢([位置, 表示])。位置は、並びの中でシーンが入る添字(0=先頭、シーンの数=末尾)。
// excludeSceneIdを渡すと、そのシーン(動かすシーン)を除いた並びでの位置にする(表示のScene nは今の番号のまま)
function sceneInsertPositions(act, excludeSceneId = null) {
  const others = orderedScenes(act)
    .map((s, i) => ({ s, number: i + 1 }))
    .filter(({ s }) => s.id !== excludeSceneId);
  return [
    [0, t("scene.positionFirst")],
    ...others.map(({ s, number }, i) => [i + 1, t("scene.positionAfter", { scene: `${t("scene.scene", { scene: number })}${s.title ? ` ${s.title}` : ""}` })]),
  ];
}

// 幕の表示名(Act n 題)
function sceneActLabel(act) {
  return `${t("common.act", { act: (act.order ?? 0) + 1 })}${act.title ? ` ${act.title}` : ""}`;
}

// 幕と挿入の位置の選択欄(#<prefix>_act・#<prefix>_positionのselect)を埋める。幕を変えると位置の選択肢を作り直す(既定は末尾)。
// actsは作品の幕(orderの順)、act・indexは既定の幕と位置。戻り値は、選んでいる幕と位置を返す関数({act, index})。
// excludeSceneIdは、動かすシーン(Move To。位置はそのシーンを除いた並びで数える)。
// Dramaturgy EditorのScenesタブ・AI EditorのScenes・地図の画面が使う
function wireSceneInsertFields(container, prefix, acts, act, index, excludeSceneId = null) {
  const actSelect = container.querySelector(`#${prefix}_act`);
  const positionSelect = container.querySelector(`#${prefix}_position`);
  actSelect.innerHTML = acts
    .map((a) => `<option value="${escapeAttr(a.id)}" ${act && a.id === act.id ? "selected" : ""}>${escapeHtml(sceneActLabel(a))}</option>`)
    .join("");
  const selectedAct = () => acts.find((a) => a.id === actSelect.value) || acts[acts.length - 1];
  const fill = (at) => {
    const positions = sceneInsertPositions(selectedAct(), excludeSceneId);
    const chosen = Math.min(at, positions.length - 1);
    positionSelect.innerHTML = positions
      .map(([i, label]) => `<option value="${i}" ${i === chosen ? "selected" : ""}>${escapeHtml(label)}</option>`)
      .join("");
  };
  fill(index);
  actSelect.addEventListener("change", () => fill(Infinity));
  return () => ({ act: selectedAct(), index: Number(positionSelect.value) });
}

// シーン(sceneId)を、幕targetActIdの並びの位置index(そのシーンを除いた並びでの添字)へ動かす部分YAML(acts[]の一覧)と、
// 動かした後のorder。actsは作品の幕(下書きの対応表。シーンの中身を含む)。同じ幕なら後ろのシーンのorderを付け直すだけ。
// 幕をまたぐときは、元の幕から消し、移す先の幕へ同じidで中身ごと足す(台詞・演出付きの原稿・訳文も一緒に動く)。
// どちらの幕もorderを0からの連番に詰め直す。位置が変わらなければnull
function sceneMovePatch(acts, sceneId, targetActId, index) {
  const source = acts.find((a) => (a.scenes || []).some((s) => s.id === sceneId));
  const target = acts.find((a) => a.id === targetActId);
  if (!source || !target) return null;
  const scene = source.scenes.find((s) => s.id === sceneId);
  const renumber = (scenes) =>
    scenes.flatMap((s, i) => ((s.order ?? 0) !== i ? [{ id: s.id, order: i }] : []));
  const others = orderedScenes(target).filter((s) => s.id !== sceneId);
  const at = Math.max(0, Math.min(Number(index) || 0, others.length));
  if (source.id === target.id) {
    const now = orderedScenes(source).findIndex((s) => s.id === sceneId);
    if (now === at) return null;
    const moved = [...others.slice(0, at), scene, ...others.slice(at)];
    return { acts: [{ id: source.id, scenes: renumber(moved) }], order: at };
  }
  const copy = { ...structuredClone(scene), order: at };
  const remaining = orderedScenes(source).filter((s) => s.id !== sceneId);
  const after = [...others.slice(0, at), copy, ...others.slice(at)];
  return {
    acts: [
      { id: source.id, scenes: [{ id: sceneId, delete: true }, ...renumber(remaining)] },
      {
        id: target.id,
        scenes: [copy, ...after.flatMap((s, i) => (s === copy || (s.order ?? 0) === i ? [] : [{ id: s.id, order: i }]))],
      },
    ],
    order: at,
  };
}

// シーンの一覧の下に置く、Move Up・Move Downのボタン(幕の中で1つずつ動かす。幕の境目で止まる)。
// シーンを選んでいなければ(act・sceneがnull)押せない。Dramaturgy EditorのScenesタブと地図の画面が使う
function sceneMoveButtonsHtml(prefix, act, scene) {
  const scenes = act ? orderedScenes(act) : [];
  const at = scene ? scenes.findIndex((s) => s.id === scene.id) : -1;
  const hint = t("scene.moveHint");
  return `
    <button type="button" class="btn btn-icon" id="${prefix}_move_up" title="${escapeAttr(`${t("scene.moveUp")}: ${hint}`)}" aria-label="${escapeAttr(t("scene.moveUp"))}" ${at > 0 ? "" : "disabled"}>${iconSvg("move_up")}</button>
    <button type="button" class="btn btn-icon" id="${prefix}_move_down" title="${escapeAttr(`${t("scene.moveDown")}: ${hint}`)}" aria-label="${escapeAttr(t("scene.moveDown"))}" ${at >= 0 && at < scenes.length - 1 ? "" : "disabled"}>${iconSvg("move_down")}</button>`;
}

// Move Up・Move Downの操作をつなぐ。move(actId, index)は、そのシーンを除いた並びでの位置へ動かす処理
function wireSceneMoveButtons(container, prefix, act, scene, move) {
  const at = orderedScenes(act).findIndex((s) => s.id === scene.id);
  for (const [id, index] of [["move_up", at - 1], ["move_down", at + 1]]) {
    const el = container.querySelector(`#${prefix}_${id}`);
    el.addEventListener("click", async () => {
      el.disabled = true;
      try {
        await move(act.id, index);
      } finally {
        if (el.isConnected) el.disabled = false;
      }
    });
  }
}

// シーンの詳細のOrderの欄(Move To。Act・Positionを選んで動かす。幕をまたげる)。prefixは要素のidの頭
function sceneOrderSectionHtml(prefix) {
  return `
    <div class="panel-section-title">${escapeHtml(t("scene.order"))}</div>
    <div class="panel-form">
      <div class="field-hint">${escapeHtml(t("scene.moveToHint"))}</div>
      <div class="field"><label for="${prefix}_move_act">${escapeHtml(t("scene.act"))}</label><select id="${prefix}_move_act"></select></div>
      <div class="field"><label for="${prefix}_move_position">${escapeHtml(t("scene.position"))}</label><select id="${prefix}_move_position"></select></div>
      <div class="panel-actions"><button type="button" class="btn" id="${prefix}_move_to">${iconLabel("move_to", escapeHtml(t("dramaturgyEditor.scene.moveTo")))}</button></div>
    </div>`;
}

// Orderの欄の操作をつなぐ。move(actId, index)は、そのシーンを除いた並びでの位置へ動かす処理
function wireSceneOrderSection(container, prefix, acts, act, scene, move) {
  const at = orderedScenes(act).findIndex((s) => s.id === scene.id);
  const position = wireSceneInsertFields(container, `${prefix}_move`, acts, act, at, scene.id);
  const el = container.querySelector(`#${prefix}_move_to`);
  el.addEventListener("click", async () => {
    el.disabled = true;
    try {
      const { act: target, index } = position();
      await move(target.id, index);
    } finally {
      if (el.isConnected) el.disabled = false;
    }
  });
}

// 幕actからシーン(sceneId)を消す部分YAML(acts[]の1要素)。同じ幕の残りのシーンのorderを0から詰め直す(1回の直接編集で)。
// 台詞・演出付きの原稿はシーンの中にあるので、一緒に消える。Dramaturgy EditorのScenesタブと地図の画面が使う
function sceneDeletePatch(act, sceneId) {
  const patchScenes = [{ id: sceneId, delete: true }];
  orderedScenes(act)
    .filter((s) => s.id !== sceneId)
    .forEach((s, i) => {
      if ((s.order ?? 0) !== i) patchScenes.push({ id: s.id, order: i });
    });
  return { id: act.id, scenes: patchScenes };
}

// 幕actの並びの位置indexにシーンを挿入する部分YAML(acts[]の1要素)と、新しいシーンのorder。
// 後ろのシーンのorderを1つずつずらす(幕のシーンのorderは0からの連番に詰め直す)。台詞・原稿はシーンの中にあるので、一緒に動く。
// fieldsは新しいシーンの属性(題・あらすじ・場所等。空の値は書かない)。
function sceneInsertPatch(act, index, fields) {
  const scenes = orderedScenes(act);
  const at = Math.max(0, Math.min(Number(index) || 0, scenes.length));
  const patchScenes = [];
  scenes.forEach((s, i) => {
    const order = i < at ? i : i + 1;
    if ((s.order ?? 0) !== order) patchScenes.push({ id: s.id, order });
  });
  const values = Object.fromEntries(Object.entries(fields || {}).filter(([, v]) => v !== null && v !== undefined && v !== ""));
  patchScenes.push({ order: at, ...values });
  return { patch: { id: act.id, scenes: patchScenes }, order: at };
}

// Agentsタブに出す職能([モデル定義YAMLのdramaturgy.agentsの区画名, 職能の名前, 表示名])。並びが一覧の順。
// Actor(演者)は配役ごとに置くので出さない(置き場所は保留。docs/future_design.md)
const AGENT_SECTIONS = [
  ["researchers", "researcher", "Researcher"],
  ["casting_directors", "casting_director", "Casting Director"],
  ["scriptwriters", "scriptwriter", "Scriptwriter"],
  ["directors", "director", "Director"],
  ["stage_managers", "stage_manager", "Stage Manager"],
  ["sound_engineers", "sound_engineer", "Sound Engineer"],
];

// 台詞の読み上げの時間の目安: この文字数で1分(AI EditorのScriptの長さの既定(台詞全体で350字程度)と同じ)
const SCRIPT_CHARS_PER_MINUTE = 350; // 台本のPDF(core/service/process/edit/script_pdf_exporter.pyのCHARS_PER_MINUTE)と揃える

// 台詞の文字数(空白・改行は数えない。サロゲートペアも1字)
function scriptLength(text) {
  return [...(text || "").replace(/\s/g, "")].length;
}

function scriptLengthLabel(count) {
  return t("script.length", { count, minutes: (count / SCRIPT_CHARS_PER_MINUTE).toFixed(1) });
}

// 1行に1つ書いた文(厳守事項・禁止事項)を一覧にする
function linesToList(text) {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

// ---------------------------------------------------------------------------
// 音声の生成(RecordingタブのRecord・Record All)。パネルから切り離して走らせる(ai_job.jsのAiJob。別のタブ・画面に移っても続く)
// ---------------------------------------------------------------------------
const RecordingJob = {
  results: new Map(), // `${projectId}/${dramaturgyId}` → 直前の結果({done, total, stopped, failures})。失敗・停止のときだけ残す(Closeまで)

  // シーンを順に音声にする(1シーンずつ要求する。失敗したシーンは飛ばす)。作品・言語・下書きは始めたときのものを使う。
  // できるごとにdocumentへrecording-scene-doneを送る(detail: {projectId, dramaturgyId, language, scene})。作れたシーンの数を返す
  async run({ projectId, dramaturgyId, title, language, draft, scenes }) {
    const job = AiJob.begin({
      projectId, dramaturgyId, title, icon: "mic", total: scenes.length, kind: "recording",
      label: (j) => t("recording.working", { index: j.index + 1, total: j.total, scene: j.scene, language }),
    });
    if (!job) return 0;
    const result = { done: 0, total: scenes.length, stopped: false, failures: [] };
    let failuresInRow = 0;
    for (const [i, scene] of scenes.entries()) {
      if (job.stop) {
        result.stopped = true;
        break;
      }
      const label = t("common.actScene", { act: scene.act_number, scene: scene.scene_number });
      AiJob.step(job, i, label);
      try {
        const recorded = await AiJob.call(job, () =>
          apiFetch(`/projects/${projectId}/recordings`, {
            method: "POST",
            bodyObj: { draft_id: draft.draftId, dramaturgy_id: dramaturgyId, scene_id: scene.scene_id, language },
            job,
          })
        );
        result.done += 1;
        failuresInRow = 0;
        document.dispatchEvent(new CustomEvent("recording-scene-done", { detail: { projectId, dramaturgyId, language, scene: recorded } }));
      } catch (e) {
        result.failures.push(`${label}: ${e.detail || e.message || e}`);
        failuresInRow += 1;
        if (AiJob.hopeless(e, failuresInRow)) {
          result.stopped = i + 1 < scenes.length;
          break;
        }
      }
    }
    const key = `${projectId}/${dramaturgyId}`;
    const complete = result.done === result.total;
    if (complete) this.results.delete(key);
    else this.results.set(key, result);
    const message = complete ? t("recording.done", { count: result.done }) : this.head(result);
    // 通知は1つしか出ないので、結果と失敗の原因を1つにまとめる
    showToast([`${title ? `${title}: ` : ""}${message}`, ...result.failures].join("\n"), complete ? "ok" : result.done || !result.failures.length ? "warn" : "error");
    AiJob.end(job);
    return result.done;
  },

  // 失敗・停止のときの結果の見出し
  head(result) {
    return result.stopped ? t("recording.stoppedAfter", { count: result.done }) : t("recording.finishedResult", { done: result.done, total: result.total });
  },
};

// 音声の共通設定の、保存していない入力と、画面を離れている間に届いた提案(`${projectId}/${dramaturgyId}` → RecordingSettingSuggestResult)。
// Recordingタブを開くと、保存していない入力として欄に入れる
const voiceSettingSuggestions = new Map();

customElements.define(
  "dramaturgy-editor-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
      this.draft = null; // 編集用の下書き(EditorDraft)
      this.content = null; // 下書きの中身(モデル定義YAMLの対応表。人物の名前を引くため)
      this.dramaturgy = null; // 下書きの中の作品(DramaturgySpecの対応表。削除済みならnull)
      this.selectedAgentId = null;
      this.activeTab = "properties";
      this.selectedActId = null;
      this.selectedLocationId = null;
      this.selectedSceneId = null;
      this.sceneAdding = false; // Scenesタブの右の欄に、シーンの挿入のフォームを出している
      this.selectedCastId = null;
      this.selectedCharacterKey = null; // Charactersタブで選んだ登場人物(Character Poolの人物のkey)
      this.embedded = false; // 他のパネルに埋め込んで、決まったタブだけを出す
      this.voiceLists = {}; // 言語→声の一覧の取得結果(VoiceListResult。失敗なら{error})
      this.addedVoiceLanguages = {}; // 配役のid→Voices by Languageで足した言語(声を選んで保存するまで、描き直しても残す)
      this.castVoiceForm = null; // 開いている配役の声の欄の状態({castId, voice: {result}, languages: {languages, lists}})
      this.sceneDetailTab = "plot"; // Scenesタブの詳細のタブ(plot・script・direction・translation)
      this.translationLanguage = ""; // ScenesタブのTranslationで選んだ言語
      this.translationView = null; // 最後に描いた訳文の欄({body, sceneId, language})
      this.translating = new Set(); // 生成AIの訳を待っている`${工程}:${シーンのid}`
      this.translationWarnings = new Map(); // 同じkey → 生成AIの訳の注意(Saveするまで出す)
      this.updateSaveAll = () => {}; // ScenesタブのSave Allの数を直す
      this.languages = []; // 作品の言語の一覧(LanguageInfo[])
      this.recordingLanguage = ""; // Recordingタブで選んだ言語(空なら最初の言語)
      this.recordingList = null; // RecordingListResult(読み込み中・失敗ならnull)
      this.resetVoiceSetting();
      this.onJobFinished = (ev) => this.jobFinished(ev.detail);
      this.onSceneRecorded = (ev) => this.sceneRecorded(ev.detail);
    }

    disconnectedCallback() {
      document.removeEventListener("ai-job-finished", this.onJobFinished);
      document.removeEventListener("recording-scene-done", this.onSceneRecorded);
      this.keepVoiceSetting();
    }

    connectedCallback() {
      document.addEventListener("ai-job-finished", this.onJobFinished);
      document.addEventListener("recording-scene-done", this.onSceneRecorded);
      this.innerHTML = `
        <div class="panel-header" id="de-header"></div>
        <div class="panel-tabs" id="de-tabs"></div>
        <div class="panel-body" id="de-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
      `;
    }

    async load(projectId, dramaturgyId) {
      this.keepVoiceSetting();
      this.resetVoiceSetting();
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.activeTab = "properties";
      this.selectedActId = null;
      this.selectedAgentId = null;
      this.selectedLocationId = null;
      this.selectedSceneId = null;
      this.selectedCharacterKey = null;
      this.agentDefaultsFailed = false;
      this.draft = new EditorDraft(projectId);
      try {
        if (!(await this.draft.ensure())) {
          this.dispatchEvent(new CustomEvent("dramaturgy-editor-closed", { bubbles: true }));
          return;
        }
        await this.ensureLanguages();
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      }
    }

    // AI Editorの右側に、決まったタブ(tab)だけを出す。編集用の下書き(draft)は埋め込む側と共有する
    async loadEmbedded(projectId, dramaturgyId, draft, tab, sceneId = null) {
      this.embedded = true;
      this.selectedSceneId = sceneId; // scriptのタブの対象のシーン
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = draft;
      this.activeTab = tab;
      try {
        await this.ensureLanguages();
        await this.reloadContent();
        if (tab === "scene_synopsis") this.showSynopsisScene(sceneId, false);
      } catch (e) {
        showApiError(e);
      }
    }

    async reloadContent() {
      const content = await this.draft.content();
      this.content = content;
      this.dramaturgy = (content.dramaturgies || []).find((d) => d.id === this.dramaturgyId) || null;
      if (this.dramaturgy && this.selectedActId && !this.acts().some((a) => a.id === this.selectedActId)) {
        this.selectedActId = null;
      }
      this.render();
      UnsavedInput.clear(); // 下書きの内容で描き直した
      if (this.embedded) this.dispatchEvent(new CustomEvent("dramaturgy-editor-edited", { bubbles: true }));
    }

    async ensureLanguages() {
      if (!DRAMATURGY_LANGUAGES) {
        DRAMATURGY_LANGUAGES = apiFetch("/languages").then((result) => result.languages || []);
        DRAMATURGY_LANGUAGES.catch(() => (DRAMATURGY_LANGUAGES = null)); // 失敗したら次に読み直す
      }
      this.languages = await DRAMATURGY_LANGUAGES;
    }

    // 言語の表示名(一覧に無いコードはコードのまま)
    languageLabel(code) {
      const entry = this.languages.find((l) => l.code === code);
      if (!entry) return code;
      // 英語の名前とその言語での名前(同じなら1つ)とコード。例: Japanese · 日本語 (ja)
      return entry.label === entry.name ? `${entry.label} (${code})` : `${entry.label} · ${entry.name} (${code})`;
    }

    // 言語のプルダウンの選択肢。一覧に無い今の値も残す。emptyは未設定の選択肢の文言(nullなら出さない)
    languageOptions(selected, { exclude = [], empty = t("common.notSet"), note = () => "" } = {}) {
      const codes = this.languages.map((l) => l.code).filter((code) => !exclude.includes(code));
      if (selected && !codes.includes(selected) && !exclude.includes(selected)) codes.push(selected);
      return (
        (empty !== null ? `<option value="" ${selected ? "" : "selected"}>${escapeHtml(empty)}</option>` : "") +
        codes
          .map(
            (code) =>
              `<option value="${escapeAttr(code)}" ${code === selected ? "selected" : ""}>${escapeHtml(this.languageLabel(code))}${escapeHtml(note(code))}</option>`
          )
          .join("")
      );
    }

    acts() {
      return [...((this.dramaturgy && this.dramaturgy.acts) || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    }

    // 部分YAML(この作品の中の変えたい部分)を下書きに重ねて、読み直す。
    async editDramaturgy(patch) {
      await this.draft.edit({ dramaturgies: [{ id: this.dramaturgyId, ...patch }] });
      await this.reloadContent();
    }

    async withButtonBusy(button, label, fn) {
      const original = buttonLabel(button);
      button.disabled = true;
      setButtonLabel(button, label);
      try {
        await fn();
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          setButtonLabel(button, original);
        }
      }
    }

    render() {
      this.querySelector("#de-header").hidden = this.embedded;
      this.querySelector("#de-tabs").hidden = this.embedded;
      if (!this.embedded) {
        this.renderHeader();
        this.renderTabs();
      }
      this.renderBody();
    }

    // Save Versionは、どのタブで変更しても押し忘れないよう、タブに関係なく常に見えるヘッダーに置く。
    // 変更が無ければグレー、確定していない変更があれば緑。
    renderHeader() {
      const header = this.querySelector("#de-header");
      const title = this.dramaturgy ? this.dramaturgy.title : t("dramaturgyEditor.deleted");
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">${escapeHtml(t("dramaturgyEditor.title", { title }))}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft.versionLabel())}</span>
            <button type="button" class="${this.draft.versionButtonClass()}" id="de_save_version">${iconLabel("version", escapeHtml(t("common.button.saveVersion")))}</button>
          </div>
        </div>
      `;
      header.querySelector("#de_save_version").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveVersion())
      );
    }

    async saveVersion() {
      try {
        if (!(await SceneEdits.beforeVersion(this.draft, this.dramaturgyId))) return;
        const version = await this.draft.confirm();
        if (version === null) {
          showToast(t("draft.nothingToConfirm", { version: this.draft.versionLabel() }), "info");
          return;
        }
        showToast(t("draft.confirmed", { version }), "ok");
        this.dispatchEvent(new CustomEvent("dramaturgy-editor-saved", { bubbles: true }));
        await this.reloadContent();
        // 削除を確定した作品は正本からも消えたので、パネルを閉じる
        if (!this.dramaturgy) this.dispatchEvent(new CustomEvent("dramaturgy-editor-closed", { bubbles: true }));
      } catch (e) {
        showApiError(e);
      }
    }

    renderTabs() {
      const tabs = this.querySelector("#de-tabs");
      tabs.innerHTML = "";
      if (!this.dramaturgy) return;
      const defs = [
        ["properties", t("dramaturgyEditor.tab.general")],
        ["proposal", t("dramaturgyEditor.tab.proposal")],
        ["agents", t("dramaturgyEditor.tab.agents")],
        ["characters", t("dramaturgyEditor.tab.characters")],
        ["casts", t("dramaturgyEditor.tab.casts")],
        ["locations", t("dramaturgyEditor.tab.locations")],
        ["acts", t("dramaturgyEditor.tab.acts")],
        ["scenes", t("dramaturgyEditor.tab.scenes")],
        ["recording", t("dramaturgyEditor.tab.recording")],
      ];
      for (const [key, label] of defs) {
        const btn = document.createElement("button");
        btn.className = "panel-tab" + (this.activeTab === key ? " active" : "");
        btn.textContent = label;
        btn.addEventListener("click", () => {
          this.activeTab = key;
          this.render();
        });
        tabs.appendChild(btn);
      }
    }

    renderBody() {
      const body = this.querySelector("#de-body");
      if (!this.dramaturgy) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.deletedInDraft"))}</p>`;
        return;
      }
      if (this.activeTab === "properties") this.renderPropertiesTab(body);
      else if (this.activeTab === "proposal") this.renderProposalTab(body);
      else if (this.activeTab === "agents") this.renderAgentsTab(body);
      else if (this.activeTab === "characters") this.renderCharactersTab(body);
      else if (this.activeTab === "casts") this.renderCastsTab(body);
      else if (this.activeTab === "locations") this.renderLocationsTab(body);
      else if (this.activeTab === "acts") this.renderActsTab(body);
      else if (this.activeTab === "scenes") this.renderScenesTab(body);
      else if (this.activeTab === "recording") this.renderRecordingTab(body);
      else if (this.activeTab === "synopsis") this.renderSynopsisTab(body);
      else if (this.activeTab === "scene_synopsis") this.renderSceneSynopsisTab(body);
      else if (this.activeTab === "script") this.renderScriptTab(body);
      else if (this.activeTab === "direction") this.renderDirectionTab(body);
      else if (this.activeTab === "translation") this.renderTranslationTab(body);
    }

    // -------------------------------------------------------------------
    // Recording(言語を選び、シーンごとの音声を作る)
    // -------------------------------------------------------------------

    renderRecordingTab(body) {
      body.innerHTML = `<div class="dr-root" id="dr-root"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>`;
      this.reloadRecordings();
    }

    // 音声の共通設定の、画面の状態(保存していない入力は、タブを切り替えても残す。作品を切り替えたら捨てる)
    resetVoiceSetting() {
      this.voiceSetting = null; // RecordingSettingInfo(入力中の値。読み込み前・失敗ならnull)
      this.voiceSettingDirty = false;
      this.voiceSettingBusy = false; // 自動設定を待っている
      this.voiceSettingWarnings = []; // 自動設定の注意
      this.voiceSettingOpen = true;
    }

    // 保存していない共通設定の入力を、次に開いたときのために取っておく
    keepVoiceSetting() {
      if (!this.voiceSetting || !this.voiceSettingDirty) return;
      voiceSettingSuggestions.set(`${this.projectId}/${this.dramaturgyId}`, { setting: this.voiceSetting, warnings: this.voiceSettingWarnings });
    }

    // 共通設定を読む。保存していない入力(離れている間に取っておいたもの・届いた提案を含む)があれば、今の配役に重ねて残す
    async loadVoiceSetting() {
      const dramaturgyId = this.dramaturgyId;
      const key = `${this.projectId}/${dramaturgyId}`;
      if (voiceSettingSuggestions.has(key)) {
        this.applyVoiceSuggestion(voiceSettingSuggestions.get(key));
        voiceSettingSuggestions.delete(key);
      }
      const params = new URLSearchParams({ draft_id: this.draft.draftId });
      const saved = await apiFetch(`/projects/${this.projectId}/recordings/${dramaturgyId}/setting?${params}`);
      if (dramaturgyId !== this.dramaturgyId) return;
      const mine = this.voiceSetting;
      if (mine && this.voiceSettingDirty) {
        const profiles = new Map(mine.casts.map((c) => [c.cast_id, c.profile]));
        saved.common = mine.common;
        saved.casts.forEach((c) => (c.profile = profiles.has(c.cast_id) ? profiles.get(c.cast_id) : c.profile));
      }
      this.voiceSetting = saved;
    }

    applyVoiceSuggestion(result) {
      this.voiceSetting = result.setting;
      this.voiceSettingDirty = true;
      this.voiceSettingWarnings = result.warnings || [];
    }

    voiceSettingBody() {
      const v = this.voiceSetting;
      return { common: v.common, casts: v.casts.map((c) => ({ cast_id: c.cast_id, profile: c.profile })) };
    }

    // 下書きではなくプロジェクトのrecordings/<作品>.yamlに保存する。保存できたらtrue
    async saveVoiceSetting() {
      try {
        await apiFetch(`/projects/${this.projectId}/recordings/${this.dramaturgyId}/setting`, {
          method: "PUT",
          bodyObj: this.voiceSettingBody(),
        });
        this.voiceSettingDirty = false;
        this.voiceSettingWarnings = [];
        return true;
      } catch (e) {
        showApiError(e);
        return false;
      }
    }

    // 配役・人物の設定から生成AIに提案させて、欄に入れる(保存はしない)
    async suggestVoiceSetting() {
      if (AiJob.busy() || this.blockedByUnsaved()) return;
      const v = this.voiceSetting;
      if ((v.common.trim() || v.casts.some((c) => c.profile.trim())) && !confirm(t("recording.setting.confirmSuggest"))) return;
      const dramaturgyId = this.dramaturgyId;
      const job = AiJob.begin({
        projectId: this.projectId, dramaturgyId, title: this.dramaturgy.title || "", label: () => t("recording.setting.suggesting"),
      });
      if (!job) return;
      this.voiceSettingBusy = true;
      this.drawRecordings();
      try {
        const body = { draft_id: this.draft.draftId, current: this.voiceSettingBody() };
        const result = await AiJob.call(job, () =>
          apiFetch(`/projects/${job.projectId}/recordings/${dramaturgyId}/setting/suggest`, { method: "POST", bodyObj: body, job })
        );
        if (this.isConnected && dramaturgyId === this.dramaturgyId) this.applyVoiceSuggestion(result);
        else voiceSettingSuggestions.set(`${job.projectId}/${dramaturgyId}`, result); // 離れていたら、開いたときに入れる
        showToast(t("recording.setting.suggested"), "ok");
      } catch (e) {
        showApiError(e);
      } finally {
        AiJob.end(job, { owner: this });
        if (dramaturgyId === this.dramaturgyId) {
          this.voiceSettingBusy = false;
          this.drawRecordings();
        }
      }
    }

    voiceSettingHtml(locked) {
      const v = this.voiceSetting;
      if (!v) return "";
      const off = locked ? "disabled" : "";
      const casts = v.casts
        .map(
          (c, i) => `
          <div class="field">
            <label for="dr_setting_cast_${i}">${escapeHtml(t("recording.setting.castProfile", { name: c.name }))}</label>
            <textarea id="dr_setting_cast_${i}" data-setting-cast="${i}" ${off}>${escapeHtml(c.profile)}</textarea>
          </div>`
        )
        .join("");
      const warnings = this.voiceSettingWarnings.length
        ? `<ul class="dr-notices">${this.voiceSettingWarnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul>`
        : "";
      return `
        <details class="dr-setting" id="dr_setting" ${this.voiceSettingOpen ? "open" : ""}>
          <summary>${escapeHtml(t("recording.setting.title"))}</summary>
          <div class="dr-setting-body">
            <div class="field-hint">${escapeHtml(t("recording.setting.hint"))}</div>
            <div class="field">
              <label for="dr_setting_common">${escapeHtml(t("recording.setting.common"))}</label>
              <textarea id="dr_setting_common" ${off}>${escapeHtml(v.common)}</textarea>
            </div>
            ${casts}
            ${warnings}
            <div class="panel-actions">
              <span class="field-hint" id="dr_setting_unsaved" ${this.voiceSettingDirty ? "" : "hidden"}>${escapeHtml(t("recording.setting.unsaved"))}</span>
              <button type="button" class="btn" id="dr_setting_suggest" title="${escapeAttr(t("recording.setting.suggestTitle"))}"
                ${locked || !v.casts.length ? "disabled" : ""}>${iconLabel("ai_single", escapeHtml(this.voiceSettingBusy ? t("recording.setting.suggesting") : t("recording.setting.suggest")))}</button>
              <button type="button" class="btn" id="dr_setting_revert" ${locked || !this.voiceSettingDirty ? "disabled" : ""}>${iconLabel("undo", escapeHtml(t("dramaturgyEditor.revert")))}</button>
              <button type="button" class="btn btn-primary" id="dr_setting_save" ${locked || !this.voiceSettingDirty ? "disabled" : ""}>${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            </div>
          </div>
        </details>`;
    }

    bindVoiceSetting(root) {
      const box = root.querySelector("#dr_setting");
      if (!box) return;
      const v = this.voiceSetting;
      // 入力中に描き直すとカーソルが飛ぶので、ボタンと表示だけを変える
      const changed = () => {
        this.voiceSettingDirty = true;
        box.querySelector("#dr_setting_unsaved").hidden = false;
        box.querySelector("#dr_setting_revert").disabled = false;
        box.querySelector("#dr_setting_save").disabled = false;
      };
      box.addEventListener("toggle", () => (this.voiceSettingOpen = box.open));
      box.querySelector("#dr_setting_common").addEventListener("input", (ev) => {
        v.common = ev.target.value;
        changed();
      });
      box.querySelectorAll("[data-setting-cast]").forEach((area) =>
        area.addEventListener("input", () => {
          v.casts[Number(area.dataset.settingCast)].profile = area.value;
          changed();
        })
      );
      box.querySelector("#dr_setting_suggest").addEventListener("click", () => this.suggestVoiceSetting());
      box.querySelector("#dr_setting_revert").addEventListener("click", () => {
        this.voiceSettingDirty = false;
        this.voiceSettingWarnings = [];
        this.reloadRecordings();
      });
      box.querySelector("#dr_setting_save").addEventListener("click", async () => {
        if (!(await this.saveVoiceSetting())) return;
        showToast(t("recording.setting.saved"), "ok");
        this.drawRecordings();
      });
    }

    async reloadRecordings() {
      this.recordingStale = false;
      try {
        const params = new URLSearchParams({
          draft_id: this.draft.draftId,
          dramaturgy_id: this.dramaturgyId,
          language: this.recordingLanguage,
        });
        this.recordingList = await apiFetch(`/projects/${this.projectId}/recordings?${params}`);
        this.recordingLanguage = this.recordingList.language || "";
        await this.loadVoiceSetting();
      } catch (e) {
        this.recordingList = null;
        showApiError(e);
      }
      this.drawRecordings();
    }

    // 生成AIの処理が終わった: 別の所で下書きが変わっていれば読み直す。音声を作った後は、一覧を読み直す
    async jobFinished({ job, changed, owner }) {
      if (this.embedded || !this.dramaturgy || job.projectId !== this.projectId || owner === this) return;
      try {
        if (changed) {
          await this.draft.refresh();
          await this.reloadContent();
        } else if (this.activeTab !== "recording") return;
        else if (job.kind === "recording" && this.recordingList && !this.recordingStale) this.drawRecordingSummary(); // 行はもう出ている(再生を止めない)
        else await this.reloadRecordings();
      } catch (e) {
        showApiError(e);
      }
    }

    // 1シーンの音声ができた: その行だけを描き直す(ほかの行の再生を止めない)
    sceneRecorded({ projectId, dramaturgyId, language, scene }) {
      const list = this.recordingList;
      const row = this.querySelector(`[data-scene-row="${scene.scene_id}"]`);
      if (projectId !== this.projectId || dramaturgyId !== this.dramaturgyId || !list || !row) return;
      const index = list.scenes.findIndex((s) => s.scene_id === scene.scene_id);
      if (language !== this.recordingLanguage || index < 0) {
        this.recordingStale = true; // 別の言語の一覧を見ている: 終わったら読み直す(すべての言語の音声の数)
        return;
      }
      if (!list.scenes[index].recorded) list.recorded_total = (list.recorded_total || 0) + 1;
      Object.assign(list.scenes[index], { recorded: scene.recorded, recorded_at: scene.recorded_at, size: scene.size });
      row.outerHTML = this.recordingRowHtml(list.scenes[index]);
      this.drawDownloadAll();
    }

    // 一括ダウンロードのボタン(数は、今の言語の音声のあるシーン)
    drawDownloadAll() {
      const button = this.querySelector("#dr_download_all");
      if (!button) return;
      const count = this.recordingList.scenes.filter((s) => s.recorded).length;
      button.disabled = this.downloadingAll || !count;
      setButtonLabel(button, t("recording.downloadAll", { count }));
    }

    // 今の言語の音声を、1つのzipで保存する
    async downloadAllRecordings() {
      if (this.downloadingAll) return;
      this.downloadingAll = true;
      this.drawDownloadAll();
      try {
        const language = this.recordingLanguage;
        const name = ((this.dramaturgy && this.dramaturgy.title) || "recordings").replace(/[\\/:*?"<>|]/g, "_");
        const params = new URLSearchParams({ draft_id: this.draft.draftId });
        const res = await rawApiFetch(`/projects/${this.projectId}/recordings/${this.dramaturgyId}/${language}/archive.zip?${params}`);
        await saveBlobToFile(await res.blob(), `${name}_${language}.zip`, { description: "ZIP", accept: { "application/zip": [".zip"] } });
      } catch (e) {
        showApiError(e);
      } finally {
        this.downloadingAll = false;
        if (this.recordingList) this.drawDownloadAll();
      }
    }

    // 録音の一覧の、行のほかの部分: 消す音声の数と、直前の録音で失敗したシーン
    drawRecordingSummary() {
      const total = (this.recordingList && this.recordingList.recorded_total) || 0;
      const reset = this.querySelector("#dr_reset");
      if (!reset) return;
      reset.disabled = !total;
      setButtonLabel(reset, t("recording.reset", { count: total }));
      this.drawDownloadAll();
      const box = this.querySelector("#dr-result");
      const key = `${this.projectId}/${this.dramaturgyId}`;
      const result = RecordingJob.results.get(key);
      box.innerHTML = result ? aiJobResultHtml(RecordingJob.head(result), "dr_result_close", [[t("recording.failures"), result.failures]]) : "";
      const close = box.querySelector("#dr_result_close");
      if (close) {
        close.addEventListener("click", () => {
          RecordingJob.results.delete(key);
          box.innerHTML = "";
        });
      }
    }

    // 生成AIは下書きの内容を読むので、Saveしていない入力があれば先に保存してもらう(あれば知らせてtrue)。
    // 訳文の入力だけなら構わないときは、translationsをfalseにする
    blockedByUnsaved({ translations = true } = {}) {
      const count = SceneEdits.count(this.dramaturgyId, { translations });
      if (count) showToast(t("scriptCsv.unsavedFirst", { count }), "error");
      return count > 0;
    }

    recordingUrl(scene) {
      const path = `/projects/${this.projectId}/recordings/${this.dramaturgyId}/${this.recordingLanguage}/${scene.scene_id}.mp3`;
      const params = new URLSearchParams({ filename: scene.download_name, t: scene.recorded_at || "" });
      return `${state.serverBaseUrl.replace(/\/$/, "")}${path}?${params}`;
    }

    // シーン1つの行(状態・音声・録音のボタン)
    recordingRowHtml(s) {
      const label = `${escapeHtml(t("common.actScene", { act: s.act_number, scene: s.scene_number }))}${s.title ? ` ${escapeHtml(s.title)}` : ""}`;
      const status =
        (s.problems.length
          ? `<ul class="dr-problems">${s.problems.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`
          : `<span class="field-hint">${escapeHtml(t("reconcile.lineCount", { count: s.line_count }))}</span>`) +
        (s.notices && s.notices.length ? `<ul class="dr-notices">${s.notices.map((n) => `<li>${escapeHtml(n)}</li>`).join("")}</ul>` : "") +
        (s.readings && s.readings.length
          ? `<div class="field-hint dr-readings" title="${escapeAttr(t("recording.readingsTitle"))}">${escapeHtml(t("recording.readings", { items: s.readings.join(t("common.listSeparator")) }))}</div>`
          : "");
      const audio = s.recorded
        ? `<audio controls preload="none" src="${escapeAttr(this.recordingUrl(s))}"></audio>
           <div class="field-hint">${escapeHtml(new Date(s.recorded_at).toLocaleString())} · <a href="${escapeAttr(this.recordingUrl(s))}" download="${escapeAttr(s.download_name)}">${escapeHtml(t("common.button.download"))}</a></div>`
        : `<span class="field-hint">${escapeHtml(t("recording.notYet"))}</span>`;
      return `
        <div class="dr-row" data-scene-row="${escapeAttr(s.scene_id)}">
          <div class="dr-scene"><b>${label}</b>${status}</div>
          <div class="dr-audio">${audio}</div>
          <div><button type="button" class="btn" data-record="${escapeAttr(s.scene_id)}" ${this.voiceSettingBusy || s.problems.length ? "disabled" : ""}>
            ${iconLabel("mic", escapeHtml(s.recorded ? t("recording.rerecord") : t("recording.record")))}</button></div>
        </div>`;
    }

    drawRecordings() {
      const root = this.querySelector("#dr-root");
      if (!root || this.activeTab !== "recording") return;
      const list = this.recordingList;
      if (!list) {
        root.innerHTML = `<p class="placeholder">${escapeHtml(t("recording.loadFailed"))}</p>`;
        return;
      }
      if (!list.languages.length) {
        root.innerHTML = `<p class="placeholder">${escapeHtml(t("recording.needLanguages"))}</p>`;
        return;
      }
      const locked = this.voiceSettingBusy; // 共通設定の自動設定を待つ間も、録音を始めさせない
      const sourceLabel = { text: t("recording.readsText"), translation: t("recording.readsTranslation") };
      const options = list.languages
        .map(
          (l) =>
            `<option value="${escapeAttr(l.code)}" ${l.code === list.language ? "selected" : ""}>${escapeHtml(this.languageLabel(l.code))} — ${sourceLabel[l.source]}</option>`
        )
        .join("");
      const ready = list.scenes.filter((s) => !s.problems.length);
      const rows = list.scenes.map((s) => this.recordingRowHtml(s)).join("");
      root.innerHTML = `
        <div class="panel-form-row dr-head">
          <div class="field">
            <label for="dr_language">${escapeHtml(t("dramaturgyEditor.language"))}</label>
            <select id="dr_language">${options}</select>
          </div>
          <div class="panel-actions">
            <button type="button" class="btn btn-primary" id="dr_all" ${locked || !ready.length ? "disabled" : ""}>${iconLabel("mic", escapeHtml(t("recording.recordAll", { count: ready.length })))}</button>
            <button type="button" class="btn" id="dr_download_all" title="${escapeAttr(t("recording.downloadAllTitle"))}"
              >${iconLabel("download", "")}</button>
            <button type="button" class="btn" id="dr_reset" title="${escapeAttr(t("recording.resetTitle"))}"
              >${iconLabel("reset", "")}</button>
          </div>
        </div>
        ${this.voiceSettingHtml(locked)}
        <div class="field-hint">${escapeHtml(t("recording.hint"))}</div>
        <div id="dr-result"></div>
        <div class="dr-list">${rows || `<p class="placeholder">${escapeHtml(t("reconcile.noScenes"))}</p>`}</div>
      `;
      this.bindVoiceSetting(root);
      root.querySelector("#dr_language").addEventListener("change", (ev) => {
        this.recordingLanguage = ev.target.value;
        this.reloadRecordings();
      });
      root.querySelector(".dr-list").addEventListener("click", (ev) => {
        const btn = ev.target.closest("[data-record]");
        if (!btn) return;
        const scene = list.scenes.find((s) => s.scene_id === btn.dataset.record);
        if (AiJob.busy() || this.blockedByUnsaved() || !confirm(t("recording.confirmOne", { count: scene.line_count }))) return;
        this.recordScenes([scene]);
      });
      root.querySelector("#dr_all").addEventListener("click", () => {
        if (AiJob.busy() || this.blockedByUnsaved()) return;
        const lines = ready.reduce((n, s) => n + s.line_count, 0);
        const skipped = list.scenes.length - ready.length;
        const message =
          t("recording.confirmAll", { scenes: ready.length, lines }) +
          (skipped ? `\n${t("recording.skipped", { count: skipped })}` : "") +
          `\n${t("aiBuild.batch.continue")}`;
        if (!confirm(message)) return;
        this.recordScenes(ready);
      });
      root.querySelector("#dr_download_all").addEventListener("click", () => this.downloadAllRecordings());
      root.querySelector("#dr_reset").addEventListener("click", () => this.resetRecordings());
      this.drawRecordingSummary();
    }

    // 作品の音声を、すべての言語の分まで消す(取り消せない。生成中は押せない)
    async resetRecordings() {
      const count = (this.recordingList && this.recordingList.recorded_total) || 0;
      if (!count) return;
      if (!confirm(t("recording.resetConfirm", { count, title: this.dramaturgy ? this.dramaturgy.title : "" }))) return;
      try {
        const result = await apiFetch(`/projects/${this.projectId}/recordings/${this.dramaturgyId}`, { method: "DELETE" });
        showToast(t("recording.resetDone", { count: result.deleted }), "ok");
      } catch (e) {
        showApiError(e);
      }
      this.reloadRecordings();
    }

    // シーンを順に音声にする(RecordingJob。この画面を離れても続き、上の帯で止められる)
    async recordScenes(scenes) {
      // 画面に出ている共通設定で作る(保存していない入力は先に保存する。保存できなければ始めない)
      if (this.voiceSettingDirty && !(await this.saveVoiceSetting())) return 0;
      const done = await RecordingJob.run({
        projectId: this.projectId,
        dramaturgyId: this.dramaturgyId,
        title: this.dramaturgy ? this.dramaturgy.title : "",
        language: this.recordingLanguage,
        draft: this.draft,
        scenes,
      });
      return done;
    }

    // -------------------------------------------------------------------
    // Synopsis(埋め込み専用。AI EditorのSynopsisの工程)
    // -------------------------------------------------------------------

    renderSynopsisTab(body) {
      const d = this.dramaturgy;
      const acts = this.acts();
      const actFields = acts
        .map(
          (act, i) => `
          <div class="panel-section-title">${escapeHtml(t("common.act", { act: (act.order ?? 0) + 1 }))}</div>
          ${textField(`dy_act_title_${i}`, escapeHtml(t("common.field.title")), act.title || "")}
          <div class="field">
            <label for="dy_act_synopsis_${i}">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="dy_act_synopsis_${i}">${escapeHtml(act.synopsis || "")}</textarea>
          </div>`
        )
        .join("");
      body.innerHTML = `
        <div class="panel-form">
          <div class="field">
            <label for="dy_synopsis">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="dy_synopsis">${escapeHtml(d.synopsis || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.workSynopsisHint"))}</div>
          </div>
          ${actFields || `<p class="field-hint">${escapeHtml(this.embedded ? t("dramaturgyEditor.noActsEmbedded") : t("dramaturgyEditor.noActs"))}</p>`}
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="dy_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
          </div>
        </div>
      `;
      body.querySelector("#dy_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveSynopsis(acts))
      );
    }

    // -------------------------------------------------------------------
    // scene_synopsis(埋め込み専用。AI EditorのScenesの工程)
    // -------------------------------------------------------------------

    renderSceneSynopsisTab(body) {
      const names = new Map((this.content.locations || []).map((l) => [l.key, l.name]));
      const acts = this.acts();
      const sections = acts
        .map((act, a) => {
          const scenes = [...(act.scenes || [])].sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
          const fields = scenes
            .map((scene, i) => {
              const place = scene.location ? names.get(scene.location.ref) : null;
              return `
              <div class="panel-section-title${scene.id === this.selectedSceneId ? " dz-selected" : ""}" data-synopsis-scene="${escapeAttr(scene.id)}">${escapeHtml(t("common.actScene", { act: a + 1, scene: i + 1 }))}${place ? ` <span class="field-hint">${escapeHtml(place)}</span>` : ""}</div>
              ${textField(`dz_title_${a}_${i}`, escapeHtml(t("common.field.title")), scene.title || "")}
              <div class="field">
                <label for="dz_synopsis_${a}_${i}">${escapeHtml(t("common.field.synopsis"))}</label>
                <textarea id="dz_synopsis_${a}_${i}">${escapeHtml(scene.synopsis || "")}</textarea>
              </div>
              ${SceneDuration.fieldHtml(`dz_duration_${a}_${i}`, scene.expected_minutes)}
              ${this.speechShareHtml(`dz_share_${a}_${i}`, scene)}`;
            })
            .join("");
          return fields;
        })
        .join("");
      const insertBar = acts.length
        ? `
          <div class="panel-form-row dz-insert">
            <div class="field"><label for="dz_ins_act">${escapeHtml(t("scene.act"))}</label><select id="dz_ins_act"></select></div>
            <div class="field"><label for="dz_ins_position">${escapeHtml(t("scene.position"))}</label><select id="dz_ins_position"></select></div>
            <div class="field"><label for="dz_ins_title">${escapeHtml(t("common.field.title"))}</label><input type="text" id="dz_ins_title"></div>
            <div class="field dz-insert-action"><button type="button" class="btn" id="dz_insert">${iconLabel("add", escapeHtml(t("scene.insertScene")))}</button></div>
          </div>
          <div class="field-hint">${escapeHtml(t("scene.insertAtHint"))}</div>`
        : `<p class="field-hint">${escapeHtml(this.embedded ? t("dramaturgyEditor.noActsInsertEmbedded") : t("dramaturgyEditor.noActsInsert"))}</p>`;
      body.innerHTML = `
        <div class="panel-form">
          ${insertBar}
          ${sections}
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="dz_save" ${sections ? "" : "disabled"}>${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
          </div>
        </div>
      `;
      SceneDuration.wire(body);
      SpeechShare.wire(body);
      body.querySelector("#dz_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveSceneSynopsis(acts))
      );
      if (acts.length) {
        const last = acts[acts.length - 1];
        const position = this.wireSceneInsertFields(body, "dz_ins", last, orderedScenes(last).length);
        body.querySelector("#dz_insert").addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("location.inserting"), async () => {
            // 保存していない題・あらすじの入力は、描き直すと消えるので、同じ直接編集で一緒に保存する
            const edits = this.sceneSynopsisDirty(acts) ? this.sceneSynopsisPatch(acts) : [];
            if (!edits) return;
            if (edits.length && !confirm(t("dramaturgyEditor.confirmSaveBeforeInsert"))) {
              return;
            }
            const { act, index } = position();
            const title = body.querySelector("#dz_ins_title").value.trim() || null;
            await this.insertScene(act, index, { title }, edits);
          })
        );
      }
    }

    // scene_synopsisの欄の値で、すべてのシーンの題・あらすじ・想定再生時間・話す割合を書く部分YAML(acts[]。空の欄はその属性を消す)。
    // 想定再生時間・話す割合に正しくない値があれば、知らせてnullを返す
    sceneSynopsisPatch(acts) {
      const body = this.querySelector("#de-body");
      const wrong = [...body.querySelectorAll("[data-duration] input")].find((el) => SceneDuration.parse(el) === undefined);
      if (wrong) {
        SceneDuration.read(body, wrong.id);
        return null;
      }
      const wrongShare = [...body.querySelectorAll("[data-speech-share]")].find((el) => SpeechShare.check(el).error);
      if (wrongShare) {
        SpeechShare.read(body, wrongShare.dataset.speechShare);
        return null;
      }
      const value = (id) => body.querySelector(`#${id}`).value.trim() || null; // nullはその属性を消す
      return acts
        .filter((act) => (act.scenes || []).length)
        .map((act) => {
          const a = acts.indexOf(act);
          return {
            id: act.id,
            scenes: orderedScenes(act).map((scene, i) => ({
              id: scene.id,
              title: value(`dz_title_${a}_${i}`),
              synopsis: value(`dz_synopsis_${a}_${i}`),
              expected_minutes: SceneDuration.parse(body.querySelector(`#dz_duration_${a}_${i}`)),
              speech_shares: this.speechSharePatch(SpeechShare.parse(body, `dz_share_${a}_${i}`)),
            })),
          };
        });
    }

    // scene_synopsisの一覧で、埋め込む側が選んだシーンを示して、見える所へ送る(欄は描き直さない)。
    // forceがfalseなら、最初のシーンのときは送らない(上の挿入の欄が隠れないように)
    showSynopsisScene(sceneId, force = true) {
      this.selectedSceneId = sceneId;
      const titles = [...this.querySelectorAll("[data-synopsis-scene]")];
      titles.forEach((el) => el.classList.toggle("dz-selected", el.dataset.synopsisScene === sceneId));
      const index = titles.findIndex((el) => el.dataset.synopsisScene === sceneId);
      if (index > 0 || (index === 0 && force)) titles[index].scrollIntoView({ block: "start" });
    }

    // scene_synopsisの欄に、下書きと違う(保存していない)入力があるシーンの数
    unsavedSynopsisCount() {
      if (!this.dramaturgy || !this.querySelector("#dz_save")) return 0;
      return this.unsavedSynopsisScenes(this.acts()).length;
    }

    sceneSynopsisDirty(acts) {
      return this.unsavedSynopsisScenes(acts).length > 0;
    }

    unsavedSynopsisScenes(acts) {
      const body = this.querySelector("#de-body");
      return acts.flatMap((act, a) =>
        orderedScenes(act).filter((scene, i) =>
          SceneDuration.parse(body.querySelector(`#dz_duration_${a}_${i}`)) !== (scene.expected_minutes ?? null) ||
          SpeechShare.changed(body, `dz_share_${a}_${i}`, this.dramaturgy.casts || [], scene) ||
          [
            [`dz_title_${a}_${i}`, scene.title],
            [`dz_synopsis_${a}_${i}`, scene.synopsis],
          ].some(([id, saved]) => (body.querySelector(`#${id}`).value.trim() || "") !== (saved || "").trim())
        )
      );
    }

    async saveSceneSynopsis(acts) {
      const patch = this.sceneSynopsisPatch(acts);
      if (!patch) return;
      try {
        await this.editDramaturgy({ acts: patch });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // script(埋め込み専用。AI EditorのScriptの工程。選んだシーンの台詞)
    // -------------------------------------------------------------------

    renderScriptTab(body) {
      const entry = this.sceneEntries().find(({ scene }) => scene.id === this.selectedSceneId);
      if (!entry) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.chooseScene"))}</p>`;
        return;
      }
      this.renderScriptEditor(body, entry);
    }

    // シーンの演出付きの台詞(原稿)を、台詞の行のkeyで引く
    sceneDialogues(scene) {
      return SceneEdits.dialogues(scene);
    }

    // 台詞の行の編集(AI EditorのScriptの工程・ScenesタブのScript)。原稿のある行は、文言が原稿と食い違えば示す
    renderScriptEditor(container, entry) {
      // 想定再生時間と話す割合は、台詞とは別に保存する(台詞の行を足すたびに描き直す所の外に置く)
      container.innerHTML = `
        <div class="panel-form">${SceneDuration.fieldHtml(
          "dt_duration",
          entry.scene.expected_minutes
        )}
        ${this.speechShareHtml("dt_share", entry.scene)}
        <div><button type="button" class="btn" id="dt_duration_save">${iconLabel("save", escapeHtml(t("sceneDuration.save")))}</button></div></div>
        <div data-script-body></div>`;
      SceneDuration.wire(container);
      SpeechShare.wire(container);
      container.querySelector("#dt_duration_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveSceneTargets(entry, container))
      );
      const body = container.querySelector("[data-script-body]");
      const casts = this.dramaturgy.casts || [];
      const dialogues = this.sceneDialogues(entry.scene);
      const directed = new Map(SceneEdits.lines(entry.scene).map((line) => [line.id, dialogues.get(line.key)]));
      const bare = (text) => (text || "").replace(/\[[^\]]*\]/g, "").replace(/\s/g, "");
      // 原稿のある行は、下書きの原稿と今の文言が食い違えば示す
      const stale = (row) => !!(row.id && directed.get(row.id)) && bare(directed.get(row.id).text) !== bare(row.text);
      const rows = SceneEdits.current("script", this.dramaturgy, entry.scene);
      const castOptions = (selected) =>
        `<option value="">(Speaker)</option>` +
        casts
          .map(
            (c) =>
              `<option value="${escapeAttr(c.id)}" ${c.id === selected ? "selected" : ""}>${escapeHtml(this.characterName(c.character.ref))}</option>`
          )
          .join("");
      const draw = () => {
        body.innerHTML = `
          <div class="panel-form">
            <div class="ab-script-total" data-script-total></div>
            <div class="ab-share-actual" data-script-shares></div>
            ${casts.length ? "" : `<p class="field-hint">${escapeHtml(this.embedded ? t("dramaturgyEditor.noCastsEmbedded") : t("dramaturgyEditor.noCasts"))}</p>`}
            ${dialogues.size ? `<p class="field-hint">${escapeHtml(this.embedded ? t("dramaturgyEditor.script.hasDirectionEmbedded") : t("dramaturgyEditor.script.hasDirection"))}</p>` : ""}
            <div class="ab-script-lines">
              ${rows
                .map(
                  (row, i) => `
                <div class="ab-script-line">
                  <div class="ab-script-line-speaker">
                    <select data-line-cast="${i}">${castOptions(row.cast)}</select>
                    <div class="field-hint" data-line-length="${i}"></div>
                  </div>
                  <div class="ab-script-line-text">
                    <textarea data-line-text="${i}" rows="2">${escapeHtml(row.text)}</textarea>
                    ${stale(row) ? `<div class="field-error">${escapeHtml(t("dramaturgyEditor.script.stale"))}</div>` : ""}
                  </div>
                  <div class="ab-script-line-buttons">
                    <button type="button" class="btn btn-icon" data-line-insert="${i}" ${iconOnlyAttrs(t("dramaturgyEditor.script.insertLine"))}>${iconSvg("add")}</button>
                    <button type="button" class="btn btn-icon" data-line-delete="${i}" ${iconOnlyAttrs(t("dramaturgyEditor.script.deleteLine"))}>${iconSvg("delete")}</button>
                  </div>
                </div>`
                )
                .join("") || `<p class="field-hint">${escapeHtml(t("dramaturgyEditor.script.noLines"))}</p>`}
            </div>
            <div class="panel-actions panel-actions--sticky">
              <button type="button" class="btn" id="dt_add">${iconLabel("add", escapeHtml(t("dramaturgyEditor.script.addLine")))}</button>
              ${this.sceneSaveHtml()}
            </div>
          </div>
        `;
        const read = () =>
          rows.forEach((row, i) => {
            row.cast = body.querySelector(`[data-line-cast="${i}"]`).value;
            row.text = body.querySelector(`[data-line-text="${i}"]`).value;
          });
        const changed = this.wireSceneSave(body, "script", entry, () => {
          read();
          return rows;
        });
        // 文字数と、読み上げの時間の目安(行ごとと、シーン全体)。入力のたびに直す
        const showLength = () => {
          let total = 0;
          const spoken = new Map(); // 配役のid → 台詞の文字数
          body.querySelectorAll("[data-line-text]").forEach((el) => {
            const count = scriptLength(el.value);
            total += count;
            const speaker = body.querySelector(`[data-line-cast="${el.dataset.lineText}"]`).value;
            spoken.set(speaker, (spoken.get(speaker) || 0) + count);
            body.querySelector(`[data-line-length="${el.dataset.lineText}"]`).textContent = scriptLengthLabel(count);
          });
          body.querySelector("[data-script-total]").innerHTML =
            `${escapeHtml(t("dramaturgyEditor.script.sceneTotal"))} <b>${escapeHtml(scriptLengthLabel(total))}</b> · ${escapeHtml(t("sceneDuration.target", { count: SceneDuration.targetChars(entry.scene.expected_minutes) }))} <span class="field-hint">${escapeHtml(t("dramaturgyEditor.script.lengthHint", { count: SCRIPT_CHARS_PER_MINUTE }))}</span>`;
          body.querySelector("[data-script-shares]").innerHTML = this.actualSharesHtml(entry.scene, spoken, total);
        };
        showLength();
        body.querySelectorAll("[data-line-cast]").forEach((el) => el.addEventListener("input", showLength));
        body.querySelectorAll("[data-line-text]").forEach((el) => el.addEventListener("input", showLength));
        body.querySelectorAll("[data-line-cast], [data-line-text]").forEach((el) => el.addEventListener("input", changed));
        body.querySelectorAll("[data-line-delete]").forEach((btn) =>
          btn.addEventListener("click", () => {
            read();
            rows.splice(Number(btn.dataset.lineDelete), 1);
            draw();
            body.querySelector("[data-scene-save]").dispatchEvent(new Event("scene-edit"));
          })
        );
        // 新しい行を足して、その台詞の欄にカーソルを置く(話者は前の行と同じ。無ければ次の行と同じ)
        const insert = (i) => {
          read();
          const near = rows[i - 1] || rows[i];
          rows.splice(i, 0, { id: null, cast: near ? near.cast : "", text: "" });
          draw();
          body.querySelector(`[data-line-text="${i}"]`).focus();
        };
        body.querySelectorAll("[data-line-insert]").forEach((btn) => btn.addEventListener("click", () => insert(Number(btn.dataset.lineInsert))));
        body.querySelector("#dt_add").addEventListener("click", () => insert(rows.length));
      };
      draw();
    }

    speechShareHtml(id, scene) {
      return SpeechShare.fieldHtml(id, this.dramaturgy.casts || [], scene, (cast) => this.characterName(cast.character.ref));
    }

    speechSharePatch(value) {
      return SpeechShare.patch(this.dramaturgy.casts || [], value);
    }

    // 人物ごとの、今の台詞の割合(文字数)と指定。登場しない(0%の)人物に台詞が残っていれば目立たせる
    actualSharesHtml(scene, spoken, total) {
      const casts = this.dramaturgy.casts || [];
      if (!total || !casts.length) return "";
      const targets = SpeechShare.targets(casts, scene);
      const items = casts
        .filter((c) => spoken.get(c.id) || targets.get(c.id))
        .map((c) => {
          const target = targets.get(c.id);
          const values = { name: this.characterName(c.character.ref), actual: Math.round(((spoken.get(c.id) || 0) * 100) / total), target };
          const text = escapeHtml(target === null ? t("speechShare.actual", values) : t("speechShare.actualTarget", values));
          return target === 0 ? `<span class="field-warning">${text}</span>` : `<span>${text}</span>`;
        });
      return `${escapeHtml(t("speechShare.actualLabel"))} ${items.join(" · ")}`;
    }

    // Scriptの上の、想定再生時間と話す割合を保存する
    async saveSceneTargets({ act, scene }, container) {
      const minutes = SceneDuration.read(container, "dt_duration");
      if (minutes === undefined) return;
      const shares = SpeechShare.read(container, "dt_share");
      if (shares === undefined) return;
      try {
        await this.editDramaturgy({ acts: [{ id: act.id, scenes: [{ id: scene.id, expected_minutes: minutes, speech_shares: this.speechSharePatch(shares) }] }] });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // シーンごとのSave・Revertと、保存の状態(台詞・原稿・訳文で共通。未保存の入力はscene_edits.jsが覚える)
    sceneSaveHtml() {
      return `<button type="button" class="btn" data-scene-revert title="${escapeAttr(t("dramaturgyEditor.revertTitle"))}">${iconLabel("undo", escapeHtml(t("dramaturgyEditor.revert")))}</button>
        <button type="button" class="btn btn-primary" data-scene-save>${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
        <span class="field-hint" data-scene-status></span>`;
    }

    // 上のボタンをつなぐ。readは今の入力を返す。入力が変わったときに呼ぶ関数を返す
    wireSceneSave(body, step, entry, read) {
      const save = body.querySelector("[data-scene-save]");
      const revert = body.querySelector("[data-scene-revert]");
      const show = () => {
        const unsaved = SceneEdits.has(step, entry.scene.id);
        save.disabled = revert.disabled = !unsaved;
        const status = body.querySelector("[data-scene-status]");
        status.textContent = unsaved ? t("dramaturgyEditor.unsavedStatus") : t("dramaturgyEditor.savedStatus");
        status.classList.toggle("field-warning", unsaved);
      };
      const changed = () => {
        SceneEdits.set(step, this.dramaturgy, entry.scene, read());
        show();
        this.dispatchEvent(new CustomEvent("scene-edits-changed", { bubbles: true }));
      };
      save.addEventListener("scene-edit", changed);
      save.addEventListener("click", () =>
        this.withButtonBusy(save, t("common.saving"), () => this.saveSceneEdits({ step, sceneId: entry.scene.id }))
      );
      revert.addEventListener("click", () => {
        SceneEdits.discard(step, entry.scene.id);
        this.renderBody();
        this.dispatchEvent(new CustomEvent("scene-edits-changed", { bubbles: true }));
      });
      show();
      return changed;
    }

    // 未保存の入力を下書きに保存して読み直す(onlyを渡せばその工程・シーンだけ、nullならすべて=Save All)
    async saveSceneEdits(only = null) {
      try {
        SceneEdits.notify(await SceneEdits.save(this.draft, this.dramaturgyId, only));
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // direction(埋め込み専用。AI EditorのDirectionの工程。選んだシーンの演出付きの原稿)
    // -------------------------------------------------------------------

    // 埋め込み専用のtranslation(AI EditorのTranslationの工程。選んだシーンの訳文と、言語ごとの翻訳の方針)
    renderTranslationTab(body) {
      const entry = this.sceneEntries().find(({ scene }) => scene.id === this.selectedSceneId);
      if (!entry) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.chooseScene"))}</p>`;
        return;
      }
      this.renderTranslationEditor(body, entry);
    }

    renderDirectionTab(body) {
      const entry = this.sceneEntries().find(({ scene }) => scene.id === this.selectedSceneId);
      if (!entry) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.chooseScene"))}</p>`;
        return;
      }
      this.renderDirectionEditor(body, entry);
    }

    // 台詞ごとの演出付きの原稿の編集(AI EditorのDirectionの工程・ScenesタブのDirection)
    renderDirectionEditor(body, entry) {
      const d = this.dramaturgy;
      const lines = [...((entry.scene.script || {}).lines || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const castCharacter = new Map((d.casts || []).map((c) => [c.key, this.characterName(c.character.ref)]));
      const dialogues = (entry.scene.elements || []).filter((e) => e.type === "dialogue" && e.line);
      const elementOf = (line) => dialogues.find((e) => e.line.ref === line.key) || null;
      const rows = SceneEdits.current("direction", d, entry.scene);
      const field = (id, label, value, rows = 0) =>
        rows
          ? `<div class="field"><label for="${id}">${label}</label><textarea id="${id}" rows="${rows}">${escapeHtml(value || "")}</textarea></div>`
          : textField(id, label, value || "");
      if (!lines.length) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.noLinesInScene"))}</p>`;
        return;
      }
      body.innerHTML = `
        <div class="panel-form">
          <p class="field-hint">${escapeHtml(this.embedded ? t("dramaturgyEditor.direction.hintEmbedded") : t("dramaturgyEditor.direction.hint"))}</p>
          ${lines
            .map((line, i) => {
              const row = rows[i];
              return `
            <div class="panel-section-title">${i + 1}. ${escapeHtml(castCharacter.get(line.cast && line.cast.ref) || "")}
              <span class="field-hint">${escapeHtml(line.text)}</span>${elementOf(line) ? "" : ` <span class="dataset-badge">${escapeHtml(t("dramaturgyEditor.direction.notDirected"))}</span>`}</div>
            ${field(`dd_text_${i}`, escapeHtml(t("dramaturgyEditor.direction.text")), row.text, 2)}
            <div class="panel-form-row">
              ${field(`dd_emotion_${i}`, escapeHtml(t("dramaturgyEditor.direction.emotion")), row.emotion)}
              ${field(`dd_pace_${i}`, escapeHtml(t("dramaturgyEditor.pace")), row.pace)}
              ${field(`dd_pause_${i}`, escapeHtml(t("dramaturgyEditor.direction.pauseAfter")), row.pause_after)}
            </div>`;
            })
            .join("")}
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-danger" id="dd_clear" ${dialogues.length ? "" : "disabled"}>${iconLabel("clear", escapeHtml(t("dramaturgyEditor.direction.clear")))}</button>
            ${this.sceneSaveHtml()}
          </div>
        </div>
      `;
      const ids = { text: "text", emotion: "emotion", pace: "pace", pause_after: "pause" };
      const changed = this.wireSceneSave(body, "direction", entry, () =>
        rows.map((row, i) => {
          const values = { line: row.line };
          for (const [field, id] of Object.entries(ids)) values[field] = body.querySelector(`#dd_${id}_${i}`).value;
          return values;
        })
      );
      body.querySelectorAll(".panel-form input, .panel-form textarea").forEach((el) => el.addEventListener("input", changed));
      body.querySelector("#dd_clear").addEventListener("click", () => this.clearDirection(entry, dialogues));
    }

    // シーンの演出付きの台詞を消す(台詞をScriptの工程で書き直せるようにする)
    async clearDirection(entry, dialogues) {
      if (!confirm(t("dramaturgyEditor.direction.confirmClear"))) return;
      SceneEdits.discard("direction", entry.scene.id);
      try {
        await this.editDramaturgy({
          acts: [{ id: entry.act.id, scenes: [{ id: entry.scene.id, elements: dialogues.map((e) => ({ id: e.id, delete: true })) }] }],
        });
        showToast(t("dramaturgyEditor.direction.cleared"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // ScenesタブのTranslation: 言語を選び、台詞ごとの原稿のその言語の訳文を編集する(訳文は言語ごとにいくつでも)。
    // Translateは生成AIの訳を欄に入れるだけ(Saveで下書きへ)。Saveしていない入力は、言語・シーンを切り替えても残る(scene_edits.js)
    renderTranslationEditor(body, entry) {
      const d = this.dramaturgy;
      if (!d.input_language) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.translation.needInput"))}</p>`;
        return;
      }
      const lines = [...((entry.scene.script || {}).lines || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      if (!lines.length) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.noLinesInScene"))}</p>`;
        return;
      }
      const dialogues = this.sceneDialogues(entry.scene);
      const translationOf = (dialogue, language) =>
        ((dialogue && dialogue.translations) || []).find((t) => t.language === language) || null;
      // 選べる言語: 制作の言語以外の一覧と、一覧に無いが訳文のある言語。既定は作品のOutput Language
      const saved = new Set([...dialogues.values()].flatMap((e) => (e.translations || []).map((t) => t.language)));
      const candidates = [...this.languages.map((l) => l.code), ...[...saved].filter((c) => !this.languages.some((l) => l.code === c))].filter(
        (code) => code !== d.input_language
      );
      if (!candidates.includes(this.translationLanguage)) {
        this.translationLanguage = candidates.includes(d.output_language) ? d.output_language : candidates[0] || "";
      }
      const language = this.translationLanguage;
      const step = SceneEdits.translationStep(language);
      const key = `${step}:${entry.scene.id}`;
      const rows = SceneEdits.current(step, d, entry.scene);
      this.translationView = { body, sceneId: entry.scene.id, language };
      const warnings = (SceneEdits.has(step, entry.scene.id) && this.translationWarnings.get(key)) || [];
      const translating = this.translating.has(key);
      // 埋め込み(AI EditorのTranslation)では、言語を埋め込む側に知らせる(会話・一括処理は言語ごと)
      if (this.embedded) this.dispatchEvent(new CustomEvent("translation-language-changed", { bubbles: true, detail: { language } }));
      const note = ((d.translation_notes || []).find((n) => n.language === language) || {}).text || "";
      const countOf = (code) => lines.filter((line) => translationOf(dialogues.get(line.key), code)).length;
      const castCharacter = new Map((d.casts || []).map((c) => [c.key, this.characterName(c.character.ref)]));
      const bare = (text) => (text || "").replace(/\[[^\]]*\]/g, "").replace(/\s/g, "");
      body.innerHTML = `
        <div class="panel-form">
          <div class="field">
            <label for="dtr_language">${escapeHtml(t("dramaturgyEditor.language"))}</label>
            <select id="dtr_language">${this.languageOptions(language, {
              exclude: [d.input_language],
              empty: null,
              note: (code) => {
                const n = countOf(code);
                return `${code === d.output_language ? ` — ${t("dramaturgyEditor.translation.default")}` : ""}${n ? ` — ${t("dramaturgyEditor.translation.count", { done: n, total: lines.length })}` : ""}`;
              },
            })}</select>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.translation.hint", { language: this.languageLabel(d.input_language) }))}</div>
          </div>
          <div class="field">
            <label for="dtr_notes">${escapeHtml(t("dramaturgyEditor.translation.notes", { language: this.languageLabel(language) }))}</label>
            <textarea id="dtr_notes" rows="2">${escapeHtml(note)}</textarea>
            <div class="field-row field-row--hint">
              <div class="field-hint">${escapeHtml(t("dramaturgyEditor.translation.notesHint"))}</div>
              <button type="button" class="btn" id="dtr_notes_save">${iconLabel("save", escapeHtml(t("dramaturgyEditor.translation.notesSave")))}</button>
            </div>
          </div>
          <div id="dt-warnings">${
            warnings.length
              ? `<div class="ab-msg-list"><b>${escapeHtml(t("reconcile.warnings"))}</b><ul>${warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join("")}</ul></div>`
              : ""
          }</div>
          ${lines
            .map((line, i) => {
              const dialogue = dialogues.get(line.key);
              // 原稿の音声にする文(感情タグ入り)を訳す。原稿が今の台詞と食い違えば台詞を訳す
              const stale = dialogue && bare(dialogue.text) !== bare(line.text);
              const source = dialogue && !stale && dialogue.text !== line.text ? dialogue.text : null;
              return `
            <div class="field">
              <label for="dtr_${i}">${i + 1}. ${escapeHtml(castCharacter.get(line.cast && line.cast.ref) || "")}: ${escapeHtml(line.text)}</label>
              ${source ? `<div class="field-hint">${escapeHtml(t("dramaturgyEditor.translation.source", { text: source }))}</div>` : ""}
              ${stale ? `<div class="field-error">${escapeHtml(t("dramaturgyEditor.translation.stale"))}</div>` : ""}
              <textarea id="dtr_${i}" rows="2">${escapeHtml(rows[i].text)}</textarea>
            </div>`;
            })
            .join("")}
          <div class="panel-actions panel-actions--sticky">
            ${this.embedded ? "" : `<button type="button" class="btn" id="dtr_translate" title="${escapeAttr(t("common.callsAi"))}" ${translating ? "disabled" : ""}>${iconLabel("ai_single", escapeHtml(translating ? t("dramaturgyEditor.translating") : t("dramaturgyEditor.translation.translate")))}</button>`}
            ${this.sceneSaveHtml()}
          </div>
        </div>
      `;
      body.querySelector("#dtr_language").addEventListener("change", (ev) => {
        if (!UnsavedInput.confirmLeave("tab")) {
          ev.target.value = language; // 翻訳の方針の入力を残す
          return;
        }
        this.translationLanguage = ev.target.value;
        this.renderTranslationEditor(body, entry);
      });
      const translate = body.querySelector("#dtr_translate");
      if (translate) {
        translate.addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("dramaturgyEditor.translating"), () => this.translateScene(entry, language))
        );
      }
      body.querySelector("#dtr_notes_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveTranslationNote(body.querySelector("#dtr_notes").value, language))
      );
      const changed = this.wireSceneSave(body, step, entry, () =>
        rows.map((row, i) => ({ line: row.line, text: body.querySelector(`#dtr_${i}`).value }))
      );
      rows.forEach((_, i) => body.querySelector(`#dtr_${i}`).addEventListener("input", changed));
    }

    // 生成AIの訳を、頼んだシーン・言語の未保存の入力(scene_edits.js)に入れる。待つ間にシーン・言語・タブ・画面を切り替えても、
    // 訳は頼んだ所に入り、開けば出る
    async translateScene(entry, language) {
      const dramaturgy = this.dramaturgy;
      const sceneId = entry.scene.id;
      const step = SceneEdits.translationStep(language);
      const key = `${step}:${sceneId}`;
      if (this.translating.has(key) || AiJob.busy() || this.blockedByUnsaved({ translations: false })) return;
      const filled = SceneEdits.current(step, dramaturgy, entry.scene).some((row) => row.text.trim());
      if (filled && !confirm(t("dramaturgyEditor.translation.confirmReplace", { language: this.languageLabel(language) }))) return;
      const job = AiJob.begin({
        projectId: this.projectId, dramaturgyId: dramaturgy.id, title: dramaturgy.title || "",
        label: () => t("dramaturgyEditor.translation.working", { scene: entry.scene.title || t("sceneEdits.untitledScene"), language }),
      });
      if (!job) return;
      this.translating.add(key);
      try {
        const path = `${this.draft.base()}/scene-translation`;
        const result = await AiJob.call(job, () =>
          apiFetch(path, { method: "POST", bodyObj: { dramaturgy_id: dramaturgy.id, scene_id: sceneId, language }, job })
        );
        const byLine = new Map(result.lines.map((l) => [l.line_id, l.translated_text]));
        // 待つ間に読み直した下書きがあれば、それに重ねる(別の作品に切り替わっていれば、頼んだときの内容)
        const same = this.dramaturgy && this.dramaturgy.id === dramaturgy.id;
        const now = (same && this.sceneEntries().find(({ scene }) => scene.id === sceneId)) || entry;
        const work = same ? this.dramaturgy : dramaturgy;
        const rows = SceneEdits.current(step, work, now.scene).map((row) => ({ ...row, text: byLine.get(row.line) || row.text }));
        SceneEdits.set(step, work, now.scene, rows);
        this.translationWarnings.set(key, result.warnings || []);
        this.translating.delete(key);
        const view = this.shownTranslation(sceneId, language);
        if (view) this.redrawTranslation(view, now);
        this.updateSaveAll();
        showToast(
          view
            ? t("dramaturgyEditor.translation.filled")
            : t("dramaturgyEditor.translation.filledElsewhere", { scene: now.scene.title || t("sceneEdits.untitledScene"), language: this.languageLabel(language) }),
          "ok"
        );
      } catch (e) {
        showApiError(e);
        this.translating.delete(key);
        const view = this.shownTranslation(sceneId, language);
        if (view) this.redrawTranslation(view, entry);
      } finally {
        AiJob.end(job, { owner: this });
      }
    }

    // 画面に出ている訳文の欄が、そのシーン・言語のものなら返す
    shownTranslation(sceneId, language) {
      const view = this.translationView;
      const shown = view && view.body.isConnected && view.body.querySelector("#dtr_notes");
      return shown && view.sceneId === sceneId && view.language === language ? view : null;
    }

    // 訳文の欄を描き直す(保存していない翻訳の方針の入力は残す)
    redrawTranslation(view, entry) {
      const unsaved = UnsavedInput.dirty();
      const notes = view.body.querySelector("#dtr_notes").value;
      this.renderTranslationEditor(view.body, entry);
      view.body.querySelector("#dtr_notes").value = notes;
      if (unsaved) UnsavedInput.mark();
    }

    // 言語ごとの翻訳の方針(作品の一部。一覧ごと置き換える。空にするとその言語の方針を消す)
    async saveTranslationNote(text, language) {
      const notes = (this.dramaturgy.translation_notes || []).filter((n) => n.language !== language);
      if (text.trim()) notes.push({ language, text: text.trim() });
      try {
        await this.editDramaturgy({ translation_notes: notes });
        showToast(t("dramaturgyEditor.translation.notesSaved", { language: this.languageLabel(language) }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async saveSynopsis(acts) {
      const body = this.querySelector("#de-body");
      const value = (id) => body.querySelector(`#${id}`).value.trim() || null; // nullはその属性を消す
      try {
        await this.editDramaturgy({
          synopsis: value("dy_synopsis"),
          acts: acts.map((act, i) => ({
            id: act.id,
            title: value(`dy_act_title_${i}`),
            synopsis: value(`dy_act_synopsis_${i}`),
          })),
        });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Properties
    // -------------------------------------------------------------------

    renderPropertiesTab(body) {
      const d = this.dramaturgy;
      body.innerHTML = `
        <div class="panel-form">
          <div class="panel-readonly-id">ID: ${escapeHtml(d.id)}</div>
          ${textField("dp_title", escapeHtml(t("common.field.title")), d.title || "")}
          <div class="field">
            <label for="dp_synopsis">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="dp_synopsis">${escapeHtml(d.synopsis || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.workSynopsisHint"))}</div>
          </div>
          <div class="panel-form-row">
            <div class="field">
              <label for="dp_input_language">${escapeHtml(t("dramaturgy.new.inputLanguage"))}</label>
              <select id="dp_input_language">${this.languageOptions(d.input_language || "")}</select>
              <div class="field-hint">${escapeHtml(t("dramaturgy.new.inputLanguageHint"))}</div>
            </div>
            <div class="field">
              <label for="dp_output_language">${escapeHtml(t("dramaturgy.new.outputLanguage"))}</label>
              <select id="dp_output_language">${this.languageOptions(d.output_language || "")}</select>
              <div class="field-hint">${escapeHtml(t("dramaturgyEditor.outputLanguageHint"))}</div>
            </div>
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="dp_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn btn-danger" id="dp_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>
          </div>
        </div>
      `;
      body.querySelector("#dp_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveProperties())
      );
      body.querySelector("#dp_delete").addEventListener("click", () => this.deleteDramaturgy());
    }

    async saveProperties() {
      const body = this.querySelector("#de-body");
      const title = body.querySelector("#dp_title").value.trim();
      fieldError(body, "dp_title", "");
      if (!title) {
        fieldError(body, "dp_title", t("common.validation.required"));
        return;
      }
      const value = (id) => body.querySelector(`#${id}`).value.trim() || null; // nullはその属性を消す
      try {
        await this.editDramaturgy({
          title,
          synopsis: value("dp_synopsis"),
          input_language: value("dp_input_language"),
          output_language: value("dp_output_language"),
        });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async deleteDramaturgy() {
      if (!confirm(t("dramaturgyEditor.confirmDelete", { title: this.dramaturgy.title }))) {
        return;
      }
      try {
        await this.editDramaturgy({ delete: true });
        showToast(t("draft.deletedFromDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Proposal(企画書)
    // -------------------------------------------------------------------

    renderProposalTab(body) {
      new ProposalForm(body, {
        withImport: true,
        charactersOf: () => (this.content && this.content.characters) || [],
        onSave: async (values) => {
          try {
            await this.editDramaturgy({ proposal: values });
            showToast(t("draft.savedToDraft"), "ok");
          } catch (e) {
            showApiError(e);
          }
        },
      }).render(this.dramaturgy.proposal);
    }

    // -------------------------------------------------------------------
    // Agents
    // -------------------------------------------------------------------

    // 作品のエージェント(Agentsタブに出す職能だけ)を、職能の順に平らな一覧にする({section, roleName, label, agent})
    agentEntries() {
      const groups = (this.dramaturgy && this.dramaturgy.agents) || {};
      return AGENT_SECTIONS.flatMap(([section, roleName, label]) =>
        (groups[section] || []).map((agent) => ({ section, roleName, label, agent }))
      );
    }

    // プロジェクトのユーザー既定(職能の名前→エージェント)
    async fetchAgentDefaults() {
      const result = await apiFetch(`/projects/${this.projectId}/agent-defaults`);
      return result.defaults || {};
    }

    renderAgentsTab(body) {
      const groups = (this.dramaturgy && this.dramaturgy.agents) || {};
      const missing = AGENT_SECTIONS.filter(([section]) => !(groups[section] || []).length);
      if (missing.length && !this.agentDefaultsFailed) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.agent.loadingMissing"))}</p>`;
        this.loadMissingAgents(missing);
        return;
      }
      body.innerHTML = `
        <div class="panel-master-detail">
          <div class="panel-master" id="de-agent-master"></div>
          <div class="panel-detail" id="de-agent-detail"></div>
        </div>
      `;
      const master = body.querySelector("#de-agent-master");
      const entries = this.agentEntries();
      if (entries.length === 0) master.innerHTML = `<div class="panel-master-empty">(No Agents)</div>`;
      for (const { label, agent } of entries) {
        const item = document.createElement("div");
        item.className = "panel-master-item" + (agent.id === this.selectedAgentId ? " selected" : "");
        item.innerHTML = `<div class="item-alias">${escapeHtml(agent.name)}</div><div class="item-name">${escapeHtml(label)}</div>`;
        item.addEventListener("click", () => {
          this.selectedAgentId = agent.id;
          this.renderBody();
        });
        master.appendChild(item);
      }
      this.renderAgentDetail(body.querySelector("#de-agent-detail"));
    }

    // 作品に無い職能のエージェントを、プロジェクトのユーザー既定から下書きに読み込む(Agentsタブを開いたとき。
    // 未確定の変更になる)。失敗したら、作品を読み直すまで繰り返さない。
    async loadMissingAgents(missing) {
      if (this.loadingAgentDefaults) return;
      this.loadingAgentDefaults = true;
      try {
        const defaults = await this.fetchAgentDefaults();
        const agents = {};
        for (const [section, roleName] of missing) agents[section] = [defaults[roleName]];
        await this.editDramaturgy({ agents });
        showToast(t("dramaturgyEditor.agent.loadedMissing"), "info");
      } catch (e) {
        this.agentDefaultsFailed = true;
        showApiError(e);
        this.renderBody();
      } finally {
        this.loadingAgentDefaults = false;
      }
    }

    renderAgentDetail(detail) {
      const entry = this.agentEntries().find((e) => e.agent.id === this.selectedAgentId);
      if (!entry) {
        detail.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.agent.choose"))}</p>`;
        return;
      }
      const { section, roleName, label, agent } = entry;
      const linesArea = (id, title, items, hint) => `
        <div class="field">
          <label for="${id}">${title}</label>
          <textarea id="${id}" class="prose">${escapeHtml((items || []).join("\n"))}</textarea>
          <div class="field-hint">${hint}</div>
        </div>`;
      const taskHtml = (agent.tasks || [])
        .map(
          (task, i) => `
        <div class="agent-task" data-code="${escapeAttr(task.code)}">
          <div class="panel-subsection-title">${escapeHtml(task.title || task.code)} <span class="panel-readonly-id">${escapeHtml(task.code)}</span></div>
          ${textField(`at_title_${i}`, escapeHtml(t("common.field.title")), task.title || "")}
          <div class="field">
            <label for="at_description_${i}">${escapeHtml(t("character.field.description"))}</label>
            <textarea id="at_description_${i}" class="prose">${escapeHtml(task.description || "")}</textarea>
          </div>
          <div class="panel-form-row">
            ${linesArea(`at_rules_${i}`, escapeHtml(t("dramaturgyEditor.agent.rules")), task.rules, escapeHtml(t("dramaturgyEditor.agent.taskRulesHint")))}
            ${linesArea(`at_prohibitions_${i}`, escapeHtml(t("dramaturgyEditor.agent.prohibitions")), task.prohibitions, escapeHtml(t("dramaturgyEditor.agent.taskProhibitionsHint")))}
          </div>
        </div>`
        )
        .join("");
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(agent.name)} <span class="dataset-badge">${escapeHtml(label)}</span></div>
        <div class="panel-form panel-form--wide">
          <div class="panel-readonly-id">ID: ${escapeHtml(agent.id)}</div>
          <div class="field-hint">${escapeHtml(t("dramaturgyEditor.agent.hint"))}</div>
          ${textField("ag_name", escapeHtml(t("character.field.name")), agent.name || "")}
          <div class="field">
            <label for="ag_role">${escapeHtml(t("dramaturgyEditor.agent.role"))}</label>
            <textarea id="ag_role" class="prose">${escapeHtml(agent.role || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.agent.roleHint"))}</div>
          </div>
          <div class="field">
            <label for="ag_persona">${escapeHtml(t("dramaturgyEditor.agent.persona"))}</label>
            <textarea id="ag_persona" class="prose">${escapeHtml(agent.persona || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.agent.personaHint"))}</div>
          </div>
          ${linesArea("ag_rules", escapeHtml(t("dramaturgyEditor.agent.rules")), agent.rules, escapeHtml(t("dramaturgyEditor.agent.rulesHint")))}
          ${linesArea("ag_prohibitions", escapeHtml(t("dramaturgyEditor.agent.prohibitions")), agent.prohibitions, escapeHtml(t("dramaturgyEditor.agent.prohibitionsHint")))}
          <div class="panel-section-title">${escapeHtml(t("dramaturgyEditor.agent.tasks"))}</div>
          ${taskHtml || `<p class="field-hint">${escapeHtml(t("dramaturgyEditor.agent.noTasks"))}</p>`}
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="ag_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn" id="ag_reset">${iconLabel("reset", escapeHtml(t("dramaturgyEditor.agent.resetUser")))}</button>
            <button type="button" class="btn" id="ag_save_default">${iconLabel("save", escapeHtml(t("dramaturgyEditor.agent.saveUser")))}</button>
            <button type="button" class="btn" id="ag_restore_system">${iconLabel("reset", escapeHtml(t("dramaturgyEditor.agent.resetSystem")))}</button>
          </div>
          <div class="field-hint">${escapeHtml(t("dramaturgyEditor.agent.defaultsHint", { role: label }))}</div>
        </div>
      `;
      detail.querySelector("#ag_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveAgent(section, agent))
      );
      detail.querySelector("#ag_reset").addEventListener("click", () => this.resetAgent(section, roleName, agent));
      detail.querySelector("#ag_save_default").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveAsUserDefault(roleName, label))
      );
      detail.querySelector("#ag_restore_system").addEventListener("click", () => this.restoreSystemDefault(roleName, label));
    }

    // 入力からエージェントの内容を読む。空にした項目はnull(=システム既定)。タスクは書いた項目だけを持つ。名前が空ならnull
    readAgentForm() {
      const detail = this.querySelector("#de-agent-detail");
      const value = (id) => detail.querySelector(`#${id}`).value.trim();
      const name = value("ag_name");
      fieldError(detail, "ag_name", "");
      if (!name) {
        fieldError(detail, "ag_name", t("common.validation.required"));
        return null;
      }
      const linesOrNull = (id) => {
        const items = linesToList(detail.querySelector(`#${id}`).value);
        return items.length ? items : null;
      };
      const tasks = [...detail.querySelectorAll(".agent-task")].map((el, i) => {
        const task = { code: el.dataset.code };
        const title = value(`at_title_${i}`);
        const description = value(`at_description_${i}`);
        const rules = linesToList(detail.querySelector(`#at_rules_${i}`).value);
        const prohibitions = linesToList(detail.querySelector(`#at_prohibitions_${i}`).value);
        if (title) task.title = title;
        if (description) task.description = description;
        if (rules.length) task.rules = rules;
        if (prohibitions.length) task.prohibitions = prohibitions;
        return task;
      });
      return {
        name,
        role: value("ag_role") || null,
        persona: value("ag_persona") || null,
        rules: linesOrNull("ag_rules"),
        prohibitions: linesOrNull("ag_prohibitions"),
        tasks,
      };
    }

    async saveAgent(section, agent) {
      const form = this.readAgentForm();
      if (!form) return;
      try {
        await this.editDramaturgy({ agents: { [section]: [{ id: agent.id, ...form }] } });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // この作品のエージェントを、プロジェクトのユーザー既定の内容(名前・性格づけも含めて)で置き換える
    async resetAgent(section, roleName, agent) {
      if (!confirm(t("dramaturgyEditor.agent.confirmReset", { name: agent.name }))) {
        return;
      }
      try {
        const spec = (await this.fetchAgentDefaults())[roleName];
        const patch = {
          id: agent.id,
          name: spec.name,
          role: spec.role ?? null,
          persona: spec.persona ?? null,
          rules: spec.rules ?? null,
          prohibitions: spec.prohibitions ?? null,
          tasks: spec.tasks ?? null,
        };
        await this.editDramaturgy({ agents: { [section]: [patch] } });
        showToast(t("dramaturgyEditor.agent.reset"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async saveAsUserDefault(roleName, label) {
      const form = this.readAgentForm();
      if (!form) return;
      if (!confirm(t("dramaturgyEditor.agent.confirmSaveDefault", { role: label }))) return;
      // 空にした項目(null)は送らない(=システム既定で補う)
      const spec = Object.fromEntries(Object.entries(form).filter(([, v]) => v !== null));
      try {
        await apiFetch(`/projects/${this.projectId}/agent-defaults/${roleName}`, { method: "PUT", bodyObj: spec });
        showToast(t("dramaturgyEditor.agent.savedDefault", { role: label }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async restoreSystemDefault(roleName, label) {
      if (!confirm(t("dramaturgyEditor.agent.confirmRestoreSystem", { role: label }))) return;
      try {
        await apiFetch(`/projects/${this.projectId}/agent-defaults/${roleName}/restore`, { method: "POST" });
        showToast(t("dramaturgyEditor.agent.restoredSystem", { role: label }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Characters(Character Poolからこの作品への登録・解除。人物の中身は直さない)
    // -------------------------------------------------------------------

    // この作品に登録した人物のkey(登録の順)
    registeredCharacterKeys() {
      return (this.dramaturgy.characters || []).map((r) => r.ref);
    }

    openCharacterEditor(characterKey) {
      this.dispatchEvent(
        new CustomEvent("dramaturgy-editor-open-character-editor", { bubbles: true, detail: { characterKey } })
      );
    }

    renderCharactersTab(body) {
      body.innerHTML = `
        <div class="panel-master-detail">
          <div class="panel-master" id="de-character-master"></div>
          <div class="panel-detail" id="de-character-detail"></div>
        </div>
      `;
      const { list, bar } = masterWithBar(body.querySelector("#de-character-master"));
      const registered = this.registeredCharacterKeys();
      const castKeys = new Set((this.dramaturgy.casts || []).map((c) => c.character.ref));
      if (registered.length === 0) {
        list.innerHTML = `<div class="panel-master-empty">${escapeHtml(t("dramaturgyEditor.character.none"))}</div>`;
      }
      for (const key of registered) {
        const item = document.createElement("div");
        item.className = "panel-master-item" + (key === this.selectedCharacterKey ? " selected" : "");
        item.innerHTML =
          `<div class="item-alias">${escapeHtml(this.characterName(key))}</div>` +
          `<div class="item-name">${escapeHtml(castKeys.has(key) ? t("dramaturgyEditor.character.cast") : t("dramaturgyEditor.character.notCast"))}</div>`;
        item.addEventListener("click", () => {
          this.selectedCharacterKey = key;
          this.renderBody();
        });
        list.appendChild(item);
      }
      // Character Poolの人物のうち、まだ登録していない人物から選んで登録する
      const registeredSet = new Set(registered);
      const candidates = (this.content.characters || []).filter((c) => !registeredSet.has(c.key));
      bar.innerHTML = candidates.length
        ? `<select id="dch_assign_character" title="${escapeAttr(t("dramaturgyEditor.character.assignCharacterTitle"))}">${candidates
            .map((c) => `<option value="${escapeAttr(c.key)}">${escapeHtml(c.name || c.key)}</option>`)
            .join("")}</select><button type="button" class="btn" id="dch_assign" title="${escapeAttr(t("dramaturgyEditor.character.assignTitle"))}">${iconLabel("link_on", escapeHtml(t("dramaturgyEditor.character.assign")))}</button>`
        : `<div class="field-hint">${escapeHtml(t("dramaturgyEditor.character.allAssigned"))}</div>`;
      bar.insertAdjacentHTML(
        "beforeend",
        `<button type="button" class="btn" id="dch_open_pool" title="${escapeAttr(t("dramaturgyEditor.character.openPoolTitle"))}">${iconLabel("edit", escapeHtml(t("dramaturgyEditor.character.openPool")))}</button>`
      );
      const assignButton = bar.querySelector("#dch_assign");
      if (assignButton) {
        assignButton.addEventListener("click", () => this.assignCharacter(bar.querySelector("#dch_assign_character").value));
      }
      bar.querySelector("#dch_open_pool").addEventListener("click", () => this.openCharacterEditor(null));
      this.renderCharacterDetail(body.querySelector("#de-character-detail"), castKeys);
    }

    renderCharacterDetail(detail, castKeys) {
      const key = this.selectedCharacterKey;
      if (!key || !this.registeredCharacterKeys().includes(key)) {
        detail.innerHTML = `<p class="field-hint">${escapeHtml(t("dramaturgyEditor.character.hint"))}</p>`;
        return;
      }
      const character = (this.content.characters || []).find((c) => c.key === key);
      const hasCast = castKeys.has(key);
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(this.characterName(key))}</div>
        <div class="panel-form panel-form--wide">
          <div class="panel-readonly-id">Key: ${escapeHtml(key)}</div>
          ${character ? "" : `<div class="field-hint field-warning">${escapeHtml(t("dramaturgyEditor.character.missing"))}</div>`}
          <div class="field-hint">${escapeHtml(hasCast ? t("dramaturgyEditor.character.castHint") : t("dramaturgyEditor.character.notCastHint"))}</div>
          <div class="panel-actions">
            ${character ? `<button type="button" class="btn" id="dch_open_editor" title="${escapeAttr(t("dramaturgyEditor.cast.openEditorTitle"))}">${iconLabel("edit", escapeHtml(t("dramaturgyEditor.cast.openEditor")))}</button>` : ""}
            <button type="button" class="btn" id="dch_unassign" ${hasCast ? "disabled" : ""} title="${escapeAttr(hasCast ? t("dramaturgyEditor.character.unassignBlocked") : t("dramaturgyEditor.character.unassignTitle"))}">${iconLabel("link_off", escapeHtml(t("dramaturgyEditor.character.unassign")))}</button>
          </div>
        </div>
      `;
      const openButton = detail.querySelector("#dch_open_editor");
      if (openButton) openButton.addEventListener("click", () => this.openCharacterEditor(key));
      detail.querySelector("#dch_unassign").addEventListener("click", () => this.unassignCharacter(key));
    }

    // 人物の参照の一覧は部分YAMLで丸ごと置き換わるので、登録後の一覧をすべて送る
    async assignCharacter(characterKey) {
      if (!characterKey) return;
      const refs = [...this.registeredCharacterKeys(), characterKey].map((ref) => ({ ref }));
      try {
        await this.editDramaturgy({ characters: refs });
        this.selectedCharacterKey = characterKey;
        this.renderBody();
        showToast(t("dramaturgyEditor.character.assigned", { name: this.characterName(characterKey) }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // 登録を外す(人物そのものはCharacter Poolに残る)。配役があれば断る(先にCastsタブで配役を消す)
    async unassignCharacter(characterKey) {
      const name = this.characterName(characterKey);
      if ((this.dramaturgy.casts || []).some((c) => c.character.ref === characterKey)) {
        showToast(t("dramaturgyEditor.character.unassignBlocked"), "error");
        return;
      }
      if (!confirm(t("dramaturgyEditor.character.confirmUnassign", { name }))) return;
      const refs = this.registeredCharacterKeys()
        .filter((key) => key !== characterKey)
        .map((ref) => ({ ref }));
      try {
        await this.editDramaturgy({ characters: refs });
        this.selectedCharacterKey = null;
        this.renderBody();
        showToast(t("dramaturgyEditor.character.unassigned", { name }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Casts(配役と演者の声)
    // -------------------------------------------------------------------

    characterName(key) {
      const character = (this.content.characters || []).find((c) => c.key === key);
      return character ? character.name : key;
    }

    // 配役を演じる演者(Actor。いなければnull)
    actorOf(cast) {
      const actors = ((this.dramaturgy.agents || {}).actors || []);
      return actors.find((a) => a.cast && a.cast.ref === cast.key) || null;
    }

    // 配役の言語が言語の一覧にあるか(空は「作品の言語」なので正しい)
    isKnownLanguage(code) {
      return !code || this.languages.some((l) => l.code === code);
    }

    // 配役の声を選ぶ言語(配役の言語、無いか一覧に無いコードなら作品の言語)
    castLanguage(cast) {
      const own = this.isKnownLanguage(cast.language) ? cast.language : "";
      return own || this.dramaturgy.output_language || this.dramaturgy.input_language || "";
    }

    // 言語の声の一覧(一度取ったものは覚えておく。失敗なら{error})
    async voiceList(language) {
      if (!this.voiceLists[language]) {
        const query = language ? `?language=${encodeURIComponent(language)}` : "";
        this.voiceLists[language] = apiFetch(`/projects/${this.projectId}/voices${query}`).catch((e) => ({
          error: e && e.message ? e.message : String(e),
        }));
      }
      return this.voiceLists[language];
    }

    renderCastsTab(body) {
      body.innerHTML = `
        <div class="panel-master-detail">
          <div class="panel-master" id="de-cast-master"></div>
          <div class="panel-detail" id="de-cast-detail"></div>
        </div>
      `;
      const { list, bar } = masterWithBar(body.querySelector("#de-cast-master"));
      const casts = this.dramaturgy.casts || [];
      if (casts.length === 0) list.innerHTML = `<div class="panel-master-empty">(No Casts)</div>`;
      const billingLabel = Object.fromEntries(castBillings());
      for (const cast of casts) {
        const actor = this.actorOf(cast);
        const item = document.createElement("div");
        item.className = "panel-master-item" + (cast.id === this.selectedCastId ? " selected" : "");
        const facts = [cast.billing ? billingLabel[cast.billing] : null, actor && actor.voice_name ? t("dramaturgyEditor.cast.voiceValue", { voice: actor.voice_name }) : t("dramaturgyEditor.cast.voiceNotSet")];
        item.innerHTML =
          `<div class="item-alias">${escapeHtml(this.characterName(cast.character.ref))}</div>` +
          `<div class="item-name">${escapeHtml(facts.filter(Boolean).join(" · "))}</div>`;
        item.addEventListener("click", () => {
          this.selectedCastId = cast.id;
          this.renderBody();
        });
        list.appendChild(item);
      }
      // 配役の無い登場人物から、配役を足す
      const castKeys = new Set(casts.map((c) => c.character.ref));
      const candidates = (this.dramaturgy.characters || []).map((r) => r.ref).filter((key) => !castKeys.has(key));
      bar.innerHTML = candidates.length
        ? `<select id="dc_add_character" title="${escapeAttr(t("dramaturgyEditor.cast.addCharacterTitle"))}">${candidates
            .map((key) => `<option value="${escapeAttr(key)}">${escapeHtml(this.characterName(key))}</option>`)
            .join("")}</select><button type="button" class="btn btn-icon" id="dc_add" ${iconOnlyAttrs(t("dramaturgyEditor.cast.add"))}>${iconSvg("add")}</button>`
        : `<div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.allCast"))}</div>`;
      // 人物そのもの(名前・特徴・経歴等)はCharacter Editorで直す。配役を選んでいれば、その人物を選んだ状態で開く。
      // AI Editorに埋め込んだとき(Castingの工程)は出さない(人物はAI EditorのCharactersの工程で直す)
      if (!this.embedded) {
        bar.insertAdjacentHTML(
          "beforeend",
          `<button type="button" class="btn" id="dc_open_character_editor" title="${escapeAttr(t("dramaturgyEditor.cast.openEditorTitle"))}">${iconLabel("edit", escapeHtml(t("dramaturgyEditor.cast.openEditor")))}</button>`
        );
        bar.querySelector("#dc_open_character_editor").addEventListener("click", () => {
          const selected = casts.find((c) => c.id === this.selectedCastId);
          this.dispatchEvent(
            new CustomEvent("dramaturgy-editor-open-character-editor", {
              bubbles: true,
              detail: { characterKey: selected ? selected.character.ref : null },
            })
          );
        });
      }
      const addButton = bar.querySelector("#dc_add");
      if (addButton) addButton.addEventListener("click", () => this.addCast(bar.querySelector("#dc_add_character").value));
      this.renderCastDetail(body.querySelector("#de-cast-detail"));
    }

    renderCastDetail(detail) {
      const cast = (this.dramaturgy.casts || []).find((c) => c.id === this.selectedCastId);
      if (!cast) {
        detail.innerHTML = "";
        return;
      }
      const performance = cast.performance || {};
      const options = (pairs, current) =>
        pairs.map(([value, label]) => `<option value="${value}" ${(current || "") === value ? "selected" : ""}>${escapeHtml(label)}</option>`).join("");
      const name = this.characterName(cast.character.ref);
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(name)}</div>
        <div class="panel-form panel-form--wide">
          <div class="panel-readonly-id">ID: ${escapeHtml(cast.id)}</div>
          <div class="panel-form-row">
            <div class="field"><label for="dc_billing">${escapeHtml(t("dramaturgyEditor.cast.billing"))}</label><select id="dc_billing">${options(castBillings(), cast.billing)}</select>
              <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.billingHint"))}</div></div>
            <div class="field"><label for="dc_voice_gender">${escapeHtml(t("dramaturgyEditor.cast.voiceGender"))}</label><select id="dc_voice_gender">${options(castVoiceGenders(), cast.voice_gender)}</select>
              <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.voiceGenderHint"))}</div></div>
          </div>
          ${textField("dc_performance_title", escapeHtml(t("dramaturgyEditor.cast.performanceTitle")), performance.title || "", escapeHtml(t("dramaturgyEditor.cast.performanceTitleHint")))}
          <div class="field">
            <label for="dc_performance_description">${escapeHtml(t("dramaturgyEditor.cast.performanceDescription"))}</label>
            <textarea id="dc_performance_description" class="prose">${escapeHtml(performance.description || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.performanceDescriptionHint"))}</div>
          </div>
          <div class="panel-form-row">
            ${textField("dc_pace", escapeHtml(t("dramaturgyEditor.pace")), performance.pace || "", escapeHtml(t("dramaturgyEditor.cast.paceHint")))}
            <div class="field">
              <label for="dc_language">${escapeHtml(t("dramaturgyEditor.language"))}</label>
              <select id="dc_language">${this.languageOptions(cast.language || "", { empty: t("dramaturgyEditor.cast.workLanguage") })}</select>
              <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.languageHint"))}</div>
              ${this.isKnownLanguage(cast.language) ? "" : `<div class="field-hint field-warning">${escapeHtml(t("dramaturgyEditor.cast.unknownLanguage", { language: cast.language }))}</div>`}
            </div>
            ${textField("dc_accent", escapeHtml(t("dramaturgyEditor.cast.accent")), cast.accent || "", escapeHtml(t("dramaturgyEditor.cast.accentHint")))}
          </div>
          <div class="panel-section-title">${escapeHtml(t("dramaturgyEditor.cast.actor"))}</div>
          <div id="dc_voice"><p class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.loadingVoices"))}</p></div>
          <div class="panel-section-title">${escapeHtml(t("dramaturgyEditor.cast.voicesByLanguage"))}</div>
          <div id="dc_language_voices"><p class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.loadingVoices"))}</p></div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="dc_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn btn-danger" id="dc_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>
          </div>
          <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.saveHint"))}</div>
        </div>
      `;
      this.castVoiceForm = { castId: cast.id, voice: null, languages: null };
      detail.querySelector("#dc_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveCast(cast))
      );
      detail.querySelector("#dc_delete").addEventListener("click", () => this.deleteCast(cast));
      this.renderVoiceSection(detail.querySelector("#dc_voice"), cast);
      this.renderLanguageVoices(detail.querySelector("#dc_language_voices"), cast);
    }

    // 作品の言語(制作の言語・既定の音声の言語・どこかの台詞に訳文のある言語)。言語の一覧の順
    workLanguages() {
      const d = this.dramaturgy;
      const codes = new Set([d.input_language, d.output_language].filter(Boolean));
      for (const act of d.acts || []) {
        for (const scene of act.scenes || []) {
          for (const e of scene.elements || []) for (const t of e.translations || []) codes.add(t.language);
        }
      }
      const rank = new Map(this.languages.map((l, i) => [l.code, i]));
      return [...codes].sort((a, b) => (rank.get(a) ?? 999) - (rank.get(b) ?? 999) || a.localeCompare(b));
    }

    // 言語ごとの声: 演者がその言語を読むときに、既定の声の代わりに使う声(Recording)。既定の声の言語(配役の言語)以外の、作品の言語と
    // 設定済みの言語を並べる。「(既定の声を使う)」はその言語の声を持たない
    // 足した言語(声をまだ保存していないもの)は、描き直しても消えないよう配役ごとに覚えておく
    async renderLanguageVoices(box, cast) {
      const actor = this.actorOf(cast);
      const current = new Map(((actor && actor.voices) || []).map((v) => [v.language, v]));
      const defaultLanguage = this.castLanguage(cast);
      const extra = this.addedVoiceLanguages[cast.id] || [];
      const languages = [...new Set([...this.workLanguages(), ...current.keys(), ...extra])].filter((code) => code !== defaultLanguage);
      // 描き直す前の選択(保存前に言語を足したとき、選んだ声を失わない)
      const picked = new Map(
        [...box.querySelectorAll("[data-lang-voice]")].map((input) => [input.dataset.langVoice, input.value.trim()])
      );
      const lists = await Promise.all(languages.map((code) => this.voiceList(code)));
      if (!box.isConnected) return;
      const voiceLabel = (v) => `${v.voice_id}(${[v.gender, v.pitch, v.accent].filter(Boolean).join(" · ")})`;
      const rows = languages
        .map((code, i) => {
          const result = lists[i];
          const selected = picked.has(code) ? picked.get(code) : current.has(code) ? current.get(code).voice_name : "";
          const voices = result.voices || [];
          const unknown = selected && !voices.some((v) => v.voice_id === selected);
          const control = result.error
            ? `<input type="text" data-lang-voice="${escapeAttr(code)}" value="${escapeAttr(selected)}" placeholder="${escapeAttr(t("dramaturgyEditor.cast.voiceIdPlaceholder"))}">`
            : `<select data-lang-voice="${escapeAttr(code)}">
                <option value="">${escapeHtml(t("dramaturgyEditor.cast.useDefaultVoice"))}</option>
                ${unknown ? `<option value="${escapeAttr(selected)}" selected>${escapeHtml(selected)}${escapeHtml(t("common.notInList"))}</option>` : ""}
                ${voices.map((v) => `<option value="${escapeAttr(v.voice_id)}" ${v.voice_id === selected ? "selected" : ""}>${escapeHtml(voiceLabel(v))}</option>`).join("")}
              </select>`;
          return `<div class="field"><label>${escapeHtml(this.languageLabel(code))}</label>${control}
            <div class="field-hint">${escapeHtml(result.error ? t("dramaturgyEditor.cast.voicesFailed", { error: result.error }) : t("dramaturgyEditor.cast.voiceCount", { count: voices.length }))}</div></div>`;
        })
        .join("");
      const addable = this.languages.filter((l) => l.code !== defaultLanguage && !languages.includes(l.code));
      box.innerHTML = `
        <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.languageVoicesHint", { language: this.languageLabel(defaultLanguage) || t("common.notSet") }))}</div>
        ${rows || `<p class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.noOtherLanguages"))}</p>`}
        <div class="panel-actions">
          <select id="dc_add_voice_language"><option value="">${escapeHtml(t("dramaturgyEditor.cast.addLanguage"))}</option>${addable
            .map((l) => `<option value="${escapeAttr(l.code)}">${escapeHtml(this.languageLabel(l.code))}</option>`)
            .join("")}</select>
        </div>`;
      if (this.castVoiceForm && this.castVoiceForm.castId === cast.id) this.castVoiceForm.languages = { box, languages, lists };
      box.querySelector("#dc_add_voice_language").addEventListener("change", (ev) => {
        if (!ev.target.value) return;
        if (UnsavedInput.dirty()) UnsavedInput.mark(); // 欄を作り直す(選んだ声は残る)
        this.addedVoiceLanguages[cast.id] = [...extra, ev.target.value];
        ev.target.disabled = true; // 声の一覧を取るまで、続けて足しても取りこぼさない
        this.renderLanguageVoices(box, cast);
      });
    }

    // 言語ごとの声の欄の値(一覧を丸ごと置き換える値)。欄がまだ読み込み中ならnull(声を変えない)。
    // 提供元・モデルは、声の一覧を取った音声合成の設定
    languageVoicesValue(cast) {
      const form = this.castVoiceForm && this.castVoiceForm.castId === cast.id ? this.castVoiceForm.languages : null;
      if (!form || !form.box.isConnected) return null;
      const { box, languages, lists } = form;
      const actor = this.actorOf(cast);
      const kept = new Map(((actor && actor.voices) || []).map((v) => [v.language, v]));
      const voices = [];
      languages.forEach((code, i) => {
        const input = box.querySelector(`[data-lang-voice="${CSS.escape(code)}"]`);
        const voiceName = input ? input.value.trim() : "";
        if (!voiceName) return;
        const list = lists[i];
        const before = kept.get(code);
        const voice = { language: code, voice_name: voiceName };
        if (!list.error) Object.assign(voice, { tts_provider: list.provider, tts_model: list.model });
        else if (before && before.voice_name === voiceName) Object.assign(voice, { tts_provider: before.tts_provider, tts_model: before.tts_model });
        voices.push(voice);
      });
      return voices;
    }

    // 演者の声: 音声合成の提供元の声の一覧(配役の言語)から選ぶ。一覧が取れなければ、声の識別子を直接入れる
    async renderVoiceSection(box, cast) {
      const language = this.castLanguage(cast);
      const result = await this.voiceList(language);
      if (!box.isConnected) return;
      const actor = this.actorOf(cast);
      const current = actor ? actor.voice_name || "" : "";
      const voices = result.voices || [];
      const voiceLabel = (v) => `${v.voice_id}(${[v.gender, v.pitch, v.accent].filter(Boolean).join(" · ")})`;
      const known = voices.some((v) => v.voice_id === current);
      const selector = result.error
        ? `${textField("dc_voice_name", escapeHtml(t("dramaturgyEditor.cast.voice")), current, escapeHtml(t("dramaturgyEditor.cast.voiceIdPlaceholder")))}<div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.voicesFailed", { error: result.error }))}</div>`
        : `<div class="field"><label for="dc_voice_name">${escapeHtml(t("dramaturgyEditor.cast.voice"))}</label><select id="dc_voice_name">
            <option value="">${escapeHtml(t("common.none"))}</option>
            ${!known && current ? `<option value="${escapeAttr(current)}" selected>${escapeHtml(current)}${escapeHtml(t("common.notInList"))}</option>` : ""}
            ${voices.map((v) => `<option value="${escapeAttr(v.voice_id)}" ${v.voice_id === current ? "selected" : ""}>${escapeHtml(voiceLabel(v))}</option>`).join("")}
          </select>
          <div class="field-hint">${escapeHtml(t("dramaturgyEditor.cast.voiceListHint", { provider: result.provider, model: result.model, language: language || t("dramaturgyEditor.cast.allLanguages"), count: voices.length }))}</div></div>
          <div class="field-hint" id="dc_voice_description"></div>`;
      box.innerHTML = `
        ${selector}
        <div class="panel-readonly-id">${actor ? `${escapeHtml(t("dramaturgyEditor.cast.actorName", { name: actor.name }))}${actor.tts_provider ? ` · ${escapeHtml(actor.tts_provider)} · ${escapeHtml(actor.tts_model || "")}` : ""}` : escapeHtml(t("dramaturgyEditor.cast.noActor"))}</div>
      `;
      if (this.castVoiceForm && this.castVoiceForm.castId === cast.id) this.castVoiceForm.voice = { box, result };
      const input = box.querySelector("#dc_voice_name");
      const describe = () => {
        const target = box.querySelector("#dc_voice_description");
        const voice = voices.find((v) => v.voice_id === input.value);
        if (target) target.textContent = voice ? [voice.persona, voice.description].filter(Boolean).join(" — ") : "";
      };
      input.addEventListener("change", describe);
      describe();
    }

    async addCast(characterKey) {
      if (!characterKey) return;
      try {
        await this.editDramaturgy({ casts: [{ character: { ref: characterKey } }] });
        const added = (this.dramaturgy.casts || []).find((c) => c.character.ref === characterKey);
        this.selectedCastId = added ? added.id : null;
        this.renderBody();
        showToast(t("dramaturgyEditor.cast.added", { name: this.characterName(characterKey) }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // 演者の既定の声の欄の値({voice_name, tts_provider?, tts_model?})。欄がまだ読み込み中ならnull(声を変えない)。
    // 提供元・モデルは、声の一覧を取った音声合成の設定
    actorVoiceValue(cast) {
      const form = this.castVoiceForm && this.castVoiceForm.castId === cast.id ? this.castVoiceForm.voice : null;
      if (!form || !form.box.isConnected) return null;
      const input = form.box.querySelector("#dc_voice_name");
      const voiceName = input ? input.value.trim() : "";
      return {
        voice_name: voiceName || null,
        ...(voiceName && !form.result.error ? { tts_provider: form.result.provider, tts_model: form.result.model } : {}),
      };
    }

    // 配役・演者の既定の声・言語ごとの声を、まとめて下書きに保存する(演者がいなければ、声を選んだときだけ作る)
    async saveCast(cast) {
      const detail = this.querySelector("#de-cast-detail");
      const value = (id) => detail.querySelector(`#${id}`).value.trim() || null; // nullはその属性を消す
      const patch = {
        casts: [
          {
            id: cast.id,
            billing: value("dc_billing"),
            voice_gender: value("dc_voice_gender"),
            performance: {
              title: value("dc_performance_title"),
              description: value("dc_performance_description"),
              pace: value("dc_pace"),
            },
            language: value("dc_language"),
            accent: value("dc_accent"),
          },
        ],
      };
      const actor = this.actorOf(cast);
      const fields = { ...(this.actorVoiceValue(cast) || {}) };
      const voices = this.languageVoicesValue(cast);
      if (voices !== null) fields.voices = voices; // 声の一覧は丸ごと置き換える
      if (actor) {
        if (Object.keys(fields).length) patch.agents = { actors: [{ id: actor.id, ...fields }] };
      } else if (fields.voice_name || (fields.voices && fields.voices.length)) {
        if (!fields.voice_name) delete fields.voice_name;
        patch.agents = { actors: [{ name: t("dramaturgyEditor.cast.actorDefaultName", { name: this.characterName(cast.character.ref) }), cast: { ref: cast.key }, ...fields }] };
      }
      try {
        await this.editDramaturgy(patch);
        // 声を保存した言語は演者の声として出るので、足した言語の覚えから外す(声を選ばなかった言語は残す)
        const saved = new Set((voices || []).map((v) => v.language));
        const rest = (this.addedVoiceLanguages[cast.id] || []).filter((code) => !saved.has(code));
        if (rest.length) this.addedVoiceLanguages[cast.id] = rest;
        else delete this.addedVoiceLanguages[cast.id];
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // 配役と、その演者・シーンごとの話す割合を消す(台詞が配役を使っていれば、参照切れとして断られる)
    async deleteCast(cast) {
      const name = this.characterName(cast.character.ref);
      if (!confirm(t("dramaturgyEditor.cast.confirmDelete", { name }))) return;
      const actor = this.actorOf(cast);
      const acts = this.acts()
        .map((act) => ({
          id: act.id,
          scenes: (act.scenes || [])
            .filter((scene) => (scene.speech_shares || []).some((s) => s.cast.ref === cast.key))
            .map((scene) => ({ id: scene.id, speech_shares: scene.speech_shares.filter((s) => s.cast.ref !== cast.key) })),
        }))
        .filter((act) => act.scenes.length);
      try {
        await this.editDramaturgy({
          casts: [{ id: cast.id, delete: true }],
          ...(acts.length ? { acts } : {}),
          ...(actor ? { agents: { actors: [{ id: actor.id, delete: true }] } } : {}),
        });
        this.selectedCastId = null;
        this.renderBody();
        showToast(t("dramaturgyEditor.cast.deleted", { name }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Locations(場所と移動)
    // -------------------------------------------------------------------

    // 作品が参照する場所・移動(下書きの中身の最上位の一覧から、参照のkeyで引く)
    dramaturgyLocations() {
      const byKey = new Map((this.content.locations || []).map((l) => [l.key, l]));
      return (this.dramaturgy.locations || []).map((r) => byKey.get(r.ref)).filter(Boolean);
    }

    dramaturgySiteFlows() {
      const byKey = new Map((this.content.site_flows || []).map((f) => [f.key, f]));
      return (this.dramaturgy.site_flows || []).map((r) => byKey.get(r.ref)).filter(Boolean);
    }

    // すべての幕のシーンを、幕・シーンの順に({act, scene})
    sceneEntries() {
      return this.acts().flatMap((act) =>
        [...(act.scenes || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((scene) => ({ act, scene }))
      );
    }

    // この作品のシーンが使っている場所のkey
    usedLocationKeys() {
      return new Set(this.sceneEntries().map(({ scene }) => scene.location && scene.location.ref).filter(Boolean));
    }

    // 作品の場所を、移動(SiteFlow)を辿った順に並べる(siteFlowOrderedLocations)
    siteFlowOrder() {
      return siteFlowOrderedLocations(this.dramaturgyLocations(), this.dramaturgySiteFlows());
    }

    renderLocationsTab(body) {
      const acts = this.acts();
      const actOptions = acts
        .map((a) => `<option value="${escapeAttr(a.id)}">${escapeHtml(sceneActLabel(a))}</option>`)
        .join("");
      body.innerHTML = `
        <div class="panel-form-row">
          <div class="field">
            <label>${escapeHtml(t("dramaturgyEditor.location.importMap"))}</label>
            <div class="panel-form-row">
              <input type="file" id="dl_map_file" accept=".kml,.kmz,.gpkg,.xml" hidden>
              <button type="button" class="btn" id="dl_import">${iconLabel("import", escapeHtml(t("dramaturgyEditor.location.importButton")))}</button>
              <button type="button" class="btn" id="dl_import_work" title="${escapeAttr(t("locationImport.buttonTitle"))}">${iconLabel("import", escapeHtml(t("locationImport.button")))}</button>
            </div>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.location.importHint"))}</div>
          </div>
        </div>
        <div class="panel-master-detail panel-master-detail--fill">
          <div class="panel-master" id="de-location-master"></div>
          <div class="panel-detail" id="de-location-detail"></div>
        </div>
      `;
      const fileInput = body.querySelector("#dl_map_file");
      body.querySelector("#dl_import").addEventListener("click", () => fileInput.click());
      fileInput.addEventListener("change", () => {
        const file = fileInput.files[0];
        fileInput.value = "";
        if (file) this.withButtonBusy(body.querySelector("#dl_import"), t("dramaturgyEditor.importing"), () => this.importMap(file));
      });
      body.querySelector("#dl_import_work").addEventListener("click", () => {
        if (!UnsavedInput.confirmLeave()) return; // 取り込んだ後に描き直す
        LocationImport.openChooser({ content: this.content, dramaturgy: this.dramaturgy, apply: (patch) => this.importLocations(patch) });
      });
      // 一覧はその中だけでスクロールし、下にMake Scenes(幕を選ぶ)と、選んだ場所の削除の行を固定で置く(Scenesタブ・地図の画面と同じ方式)
      const { list, bar } = masterWithBar(body.querySelector("#de-location-master"));
      const locations = this.dramaturgyLocations();
      const used = this.usedLocationKeys();
      const selectedLocation = locations.find((l) => l.id === this.selectedLocationId) || null;
      bar.innerHTML =
        (acts.length
          ? `<select id="dl_act" title="${escapeAttr(t("location.bulkActTitle"))}">${actOptions}</select>
          <button type="button" class="btn" id="dl_generate"
            title="${escapeAttr(t("dramaturgyEditor.location.makeScenesTitle"))}">${iconLabel("add", escapeHtml(t("location.makeScenes")))}</button>`
          : `<div class="field-hint">${escapeHtml(t("dramaturgyEditor.location.needActs"))}</div>`) +
        `<button type="button" class="btn btn-icon" id="dl_delete" ${selectedLocation ? "" : "disabled"}
          ${iconOnlyAttrs(t("dramaturgyEditor.location.deleteTitle"))}>${iconSvg("delete")}</button>`;
      if (acts.length) {
        bar.querySelector("#dl_generate").addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("dramaturgyEditor.generating"), () => this.generateScenes(bar.querySelector("#dl_act").value))
        );
      }
      if (selectedLocation) {
        bar.querySelector("#dl_delete").addEventListener("click", (ev) =>
          this.withButtonBusy(ev.currentTarget, t("location.deleting"), () => this.deleteLocation(selectedLocation))
        );
      }
      if (locations.length === 0) {
        list.innerHTML = `<div class="panel-master-empty">(No Locations)</div>`;
      }
      for (const location of locations) {
        const item = document.createElement("div");
        item.className = "panel-master-item" + (location.id === this.selectedLocationId ? " selected" : "");
        item.innerHTML =
          `<div class="item-alias">${escapeHtml(location.name)}</div>` +
          `<div class="item-name">${escapeHtml(wktKind(location.geometry) || t("location.noShape"))}${used.has(location.key) ? ` · ${escapeHtml(t("dramaturgyEditor.location.hasScenes"))}` : ""}</div>`;
        item.addEventListener("click", () => {
          this.selectedLocationId = location.id;
          this.renderBody();
        });
        list.appendChild(item);
      }
      this.renderLocationDetail(body.querySelector("#de-location-detail"));
    }

    renderLocationDetail(detail) {
      const location = this.dramaturgyLocations().find((l) => l.id === this.selectedLocationId);
      if (!location) {
        const count = this.dramaturgySiteFlows().length;
        detail.innerHTML = `<p class="placeholder">${escapeHtml(t("dramaturgyEditor.location.choose"))}${t("common.sentenceSeparator")}${
          this.dramaturgyLocations().length === 0
            ? escapeHtml(t("dramaturgyEditor.location.none"))
            : escapeHtml(t("dramaturgyEditor.location.flowCount", { count }))
        }</p>`;
        return;
      }
      const names = new Map((this.content.locations || []).map((l) => [l.key, l.name]));
      const flows = this.dramaturgySiteFlows().filter(
        (f) => f.origin.ref === location.key || f.destination.ref === location.key
      );
      const flowRows = flows
        .map(
          (f) => `
          <tr data-id="${escapeAttr(f.id)}">
            <td>${escapeHtml(f.name || "")}</td>
            <td>${escapeHtml(names.get(f.origin.ref) || f.origin.ref)} → ${escapeHtml(names.get(f.destination.ref) || f.destination.ref)}</td>
            <td><select class="dl-flow-direction">${siteFlowDirections().map(
              ([value, label]) => `<option value="${value}" ${(f.direction || "") === value ? "selected" : ""}>${escapeHtml(label)}</option>`
            ).join("")}</select></td>
          </tr>`
        )
        .join("");
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(location.name)}</div>
        <div class="panel-form panel-form--wide">
          <div class="panel-readonly-id">ID: ${escapeHtml(location.id)}</div>
          <div class="field-hint">${escapeHtml(t("location.sharedHint"))}</div>
          ${textField("dl_name", escapeHtml(t("character.field.name")), location.name || "")}
          ${textField("dl_address", escapeHtml(t("location.field.address")), location.address || "")}
          <div class="field">
            <label for="dl_instruction">${escapeHtml(t("location.field.instruction"))}</label>
            <textarea id="dl_instruction" class="prose">${escapeHtml(location.instruction || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("location.field.instructionHint"))}</div>
          </div>
          <div class="field">
            <label for="dl_description">${escapeHtml(t("character.field.description"))}</label>
            <textarea id="dl_description" class="prose">${escapeHtml(location.description || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("location.field.descriptionHint"))}</div>
          </div>
          <div class="field">
            <label>${escapeHtml(t("dramaturgyEditor.location.geometry"))}</label>
            <textarea readonly class="textarea-capped">${escapeHtml(location.geometry || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.location.geometryHint"))}</div>
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="dl_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
          </div>
        </div>
        <div class="panel-section-title">${escapeHtml(t("location.siteFlows"))}</div>
        <div class="panel-form panel-form--wide">
          ${
            flows.length
              ? `<div class="data-table-wrap"><table class="data-table">
                  <thead><tr><th>${escapeHtml(t("location.field.name"))}</th><th>${escapeHtml(t("location.originDestination"))}</th><th>${escapeHtml(t("location.flow"))}</th></tr></thead>
                  <tbody>${flowRows}</tbody>
                </table></div>
                <div class="panel-actions panel-actions--sticky"><button type="button" class="btn" id="dl_save_flows">${iconLabel("save", escapeHtml(t("dramaturgyEditor.location.saveFlows")))}</button></div>`
              : `<p class="field-hint">${escapeHtml(t("dramaturgyEditor.location.noFlows"))}</p>`
          }
        </div>
      `;
      detail.querySelector("#dl_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveLocation(location))
      );
      const saveFlows = detail.querySelector("#dl_save_flows");
      if (saveFlows) {
        saveFlows.addEventListener("click", (ev) => this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveFlowDirections()));
      }
    }

    // 地図(KML・KMZ・GeoPackage)を、この作品に取り込む(下書きに入る。補助情報のDatasetはすぐに保存される)
    async importMap(file) {
      try {
        const result = await importMapFile(this.projectId, this.draft.draftId, this.dramaturgyId, file);
        this.draft.noteChange();
        await this.reloadContent();
        if (result.auxiliary_file_id) {
          this.dispatchEvent(new CustomEvent("dramaturgy-editor-datasets-changed", { bubbles: true }));
        }
      } catch (e) {
        showApiError(e);
      }
    }

    // 他の作品の場所・移動の複製を下書きに入れる(入ったらtrue)
    async importLocations(patch) {
      try {
        await this.draft.edit(patch);
        await this.reloadContent();
        showToast(t("locationImport.done", { locations: patch.locations.length, flows: patch.site_flows.length }), "ok");
        return true;
      } catch (e) {
        showApiError(e);
        return false;
      }
    }

    // 場所はプロジェクトの要素なので、最上位のlocationsに部分YAMLを重ねる
    async saveLocation(location) {
      const detail = this.querySelector("#de-location-detail");
      const name = detail.querySelector("#dl_name").value.trim();
      fieldError(detail, "dl_name", "");
      if (!name) {
        fieldError(detail, "dl_name", t("common.validation.required"));
        return;
      }
      const value = (id) => detail.querySelector(`#${id}`).value.trim() || null;
      try {
        await this.draft.edit({
          locations: [
            {
              id: location.id,
              name,
              address: value("dl_address"),
              instruction: value("dl_instruction"),
              description: value("dl_description"),
            },
          ],
        });
        await this.reloadContent();
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async saveFlowDirections() {
      const rows = [...this.querySelectorAll("#de-location-detail tr[data-id]")];
      const siteFlows = rows.map((row) => ({
        id: row.dataset.id,
        direction: row.querySelector(".dl-flow-direction").value || null,
      }));
      try {
        await this.draft.edit({ site_flows: siteFlows });
        await this.reloadContent();
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // 場所を作品から外す。シーンが使っている場所は外さない(先にシーンを削除する)。その場所に出入りする移動の参照も外す。
    // 外した後にどこからも参照されない場所(他の作品の場所・シーン・状況・移動の参照が無い)は、プロジェクトからも消す
    // (その場所に出入りする移動も、どこからも参照されなければ一緒に消す)。1回の部分YAMLで下書きに入れる
    async deleteLocation(location) {
      if (this.usedLocationKeys().has(location.key)) {
        showToast(t("dramaturgyEditor.location.deleteHasScenes", { name: location.name }), "warn");
        return;
      }
      const key = location.key;
      const touching = (f) => f.origin && f.destination && (f.origin.ref === key || f.destination.ref === key);
      const touchingFlows = (this.content.site_flows || []).filter(touching);
      const flowKeys = new Set(touchingFlows.map((f) => f.key));
      const locationRefs = (this.dramaturgy.locations || []).filter((r) => r.ref !== key);
      const flowRefs = (this.dramaturgy.site_flows || []).filter((r) => !flowKeys.has(r.ref));
      // 外した後の中身で、場所・移動への参照が残るかを見る(この場所に出入りする移動の端点は、移動が残るときだけ数える)
      const after = {
        ...this.content,
        dramaturgies: (this.content.dramaturgies || []).map((d) =>
          d.id === this.dramaturgyId ? { ...d, locations: locationRefs, site_flows: flowRefs } : d
        ),
      };
      const flowsReferenced = [...flowKeys].some((k) => countModelRefs(after, k) > 0);
      const removeFromProject =
        !flowsReferenced && countModelRefs({ ...after, site_flows: (after.site_flows || []).filter((f) => !touching(f)) }, key) === 0;
      if (
        !confirm(
          (removeFromProject
            ? t("dramaturgyEditor.location.confirmDeleteProject", { name: location.name })
            : t("dramaturgyEditor.location.confirmDelete", { name: location.name })) +
            (flowRefs.length < (this.dramaturgy.site_flows || []).length
              ? t("common.sentenceSeparator") +
                t("dramaturgyEditor.location.deleteFlows", { count: (this.dramaturgy.site_flows || []).length - flowRefs.length })
              : "") +
            t("common.sentenceSeparator") +
            t("aiBuild.batch.continue")
        )
      ) {
        return;
      }
      const patch = { dramaturgies: [{ id: this.dramaturgyId, locations: locationRefs, site_flows: flowRefs }] };
      if (removeFromProject) {
        patch.locations = [{ id: location.id, delete: true }];
        if (touchingFlows.length) patch.site_flows = touchingFlows.map((f) => ({ id: f.id, delete: true }));
      }
      try {
        await this.draft.edit(patch);
        this.selectedLocationId = null;
        await this.reloadContent();
        showToast(
          removeFromProject
            ? t("dramaturgyEditor.location.deletedProject", { name: location.name })
            : t("dramaturgyEditor.location.deleted", { name: location.name }),
          "ok"
        );
      } catch (e) {
        showApiError(e);
      }
    }

    // シーンの無い場所から、幕actIdの末尾にシーンを作る(移動を辿った順。題=場所の名前、場所=その場所)
    async generateScenes(actId) {
      const act = this.acts().find((a) => a.id === actId);
      if (!act) return;
      const used = this.usedLocationKeys();
      const targets = this.siteFlowOrder().filter((l) => !used.has(l.key));
      if (targets.length === 0) {
        showToast(t("location.noUnusedLocations"), "info");
        return;
      }
      const skipped = this.dramaturgyLocations().length - targets.length;
      const actLabel = t("common.act", { act: (act.order ?? 0) + 1 });
      if (
        !confirm(
          t("dramaturgyEditor.location.confirmMakeScenes", { act: actLabel, count: targets.length }) +
            (skipped ? t("common.sentenceSeparator") + t("dramaturgyEditor.location.skipUsed", { count: skipped }) : "") +
            t("common.sentenceSeparator") +
            t("aiBuild.batch.continue")
        )
      ) {
        return;
      }
      const scenes = act.scenes || [];
      const start = scenes.length === 0 ? 0 : Math.max(...scenes.map((s) => s.order ?? 0)) + 1;
      try {
        await this.editDramaturgy({
          acts: [
            {
              id: act.id,
              scenes: targets.map((l, i) => ({ order: start + i, title: l.name, location: { ref: l.key } })),
            },
          ],
        });
        showToast(`${t("location.scenesMade", { act: actLabel, count: targets.length })} ${t("location.confirmHint")}`, "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Scenes
    // -------------------------------------------------------------------

    renderScenesTab(body) {
      body.innerHTML = `
        <div class="script-csv-bar"><button type="button" class="btn btn-primary" id="ds_save_all">${iconLabel("save", escapeHtml(t("aiBuild.saveAll")))}</button>${ScriptCsv.buttonsHtml(!this.sceneEntries().length)}
          ${ScriptCsv.buttonsHtml(!this.sceneEntries().length, "direction")}${ScriptCsv.pdfButtonHtml(!this.sceneEntries().length)}
          <button type="button" class="btn" id="ds_reset" title="${escapeAttr(t("sceneReset.buttonTitle"))}"
            ${SceneReset.KINDS.some((kind) => SceneReset.hasAny(kind, this.dramaturgy)) ? "" : "disabled"}>${iconLabel("reset", escapeHtml(t("sceneReset.button")))}</button>
          <span class="field-hint">${escapeHtml(t("dramaturgyEditor.scene.csvHint"))}</span></div>
        <div class="panel-master-detail panel-master-detail--fill">
          <div class="panel-master" id="de-scene-master"></div>
          <div class="panel-detail" id="de-scene-detail"></div>
        </div>
      `;
      for (const kind of ["script", "direction"]) {
        ScriptCsv.wire(body, {
          projectId: this.projectId,
          draft: this.draft,
          dramaturgy: this.dramaturgy,
          kind,
          onApplied: () => this.reloadContent(),
        });
      }
      ScriptCsv.wirePdf(body, { draft: this.draft, dramaturgy: this.dramaturgy });
      body.querySelector("#ds_reset").addEventListener("click", () =>
        SceneReset.openChooser({ draft: this.draft, dramaturgy: this.dramaturgy, onDone: () => this.reloadContent() })
      );
      const saveAll = body.querySelector("#ds_save_all");
      const showSaveAll = () => {
        const count = SceneEdits.count(this.dramaturgyId);
        saveAll.disabled = !count;
        setButtonLabel(saveAll, count ? `${t("aiBuild.saveAll")} (${count})` : t("aiBuild.saveAll"));
      };
      this.updateSaveAll = showSaveAll;
      saveAll.title = t("aiBuild.saveAllTitle");
      saveAll.addEventListener("click", () => this.withButtonBusy(saveAll, t("common.saving"), () => this.saveSceneEdits()));
      body.firstElementChild.nextElementSibling.addEventListener("input", showSaveAll); // 台詞の入力(覚えた後に届く)
      body.firstElementChild.nextElementSibling.addEventListener("click", showSaveAll); // 行の削除・Revert
      showSaveAll();
      // 一覧はその中だけでスクロールし、下にAdd Scene・Move Up・Move Downの行を固定で置く
      const master = body.querySelector("#de-scene-master");
      const { list } = masterWithBar(master, "de-scene");
      const entries = this.sceneEntries();
      if (entries.length === 0) list.innerHTML = `<div class="panel-master-empty">(No Scenes)</div>`;
      const names = new Map((this.content.locations || []).map((l) => [l.key, l.name]));
      for (const { act, scene } of entries) {
        const item = document.createElement("div");
        // あらすじ(Plotの節のSynopsis)がまだ無いシーンは薄いピンクにする(Make Scenesで作った直後のシーン等。書き足す所が分かるように)
        const noSynopsis = !(scene.synopsis || "").trim();
        item.className =
          "panel-master-item" + (noSynopsis ? " item-incomplete" : "") + (scene.id === this.selectedSceneId ? " selected" : "");
        if (noSynopsis) item.title = t("location.noSynopsis");
        const place = scene.location ? names.get(scene.location.ref) : null;
        item.innerHTML =
          `<div class="item-alias">${escapeHtml(scene.title || t("common.untitled"))}</div>` +
          `<div class="item-name">${escapeHtml(t("common.actScene", { act: (act.order ?? 0) + 1, scene: (scene.order ?? 0) + 1 }))}${place ? ` · ${escapeHtml(place)}` : ""}</div>`;
        item.addEventListener("click", () => {
          this.selectedSceneId = scene.id;
          this.sceneAdding = false;
          this.renderBody();
        });
        list.appendChild(item);
      }

      const selected = entries.find(({ scene }) => scene.id === this.selectedSceneId);
      const bar = master.querySelector("#de-scene-bar");
      bar.innerHTML = `
        <button type="button" class="btn btn-icon" id="ds_add" ${iconOnlyAttrs(t("dramaturgyEditor.scene.addTitle"))}>${iconSvg("add")}</button>
        ${sceneMoveButtonsHtml("ds", selected ? selected.act : null, selected ? selected.scene : null)}`;
      bar.querySelector("#ds_add").addEventListener("click", () => {
        if (this.acts().length === 0) {
          showToast(t("dramaturgyEditor.scene.needActs"), "warn");
          return;
        }
        this.sceneAdding = true;
        this.renderSceneDetail(body.querySelector("#de-scene-detail"));
      });
      if (selected) {
        wireSceneMoveButtons(bar, "ds", selected.act, selected.scene, (actId, index) => this.moveScene(selected.scene.id, actId, index));
      }
      this.renderSceneDetail(body.querySelector("#de-scene-detail"));
      // 描き直してもスクロールの位置を保ち、選んだシーンが見えなければ見える所まで送る
      // (右の詳細を描いた後に行う。一覧の高さが決まる前に送ると、選んだ行がはみ出す)
      list.scrollTop = this.sceneListScroll || 0;
      const selectedItem = list.querySelector(".panel-master-item.selected");
      if (selectedItem) selectedItem.scrollIntoView({ block: "nearest" });
      this.sceneListScroll = list.scrollTop;
      list.addEventListener("scroll", () => (this.sceneListScroll = list.scrollTop));
    }

    renderSceneDetail(detail) {
      if (this.sceneAdding && this.acts().length) {
        this.renderSceneAddForm(detail);
        return;
      }
      const entry = this.sceneEntries().find(({ scene }) => scene.id === this.selectedSceneId);
      if (!entry) {
        detail.innerHTML = "";
        return;
      }
      const { act, scene } = entry;
      const subTabs = [
        ["plot", t("dramaturgyEditor.sceneTab.general")],
        ["script", t("dramaturgyEditor.sceneTab.script")],
        ["direction", t("dramaturgyEditor.sceneTab.direction")],
        ["translation", t("dramaturgyEditor.sceneTab.translation")],
      ];
      detail.innerHTML = `
        <div class="ds-head">
          <div class="panel-section-title">${escapeHtml(t("common.actScene", { act: (act.order ?? 0) + 1, scene: (scene.order ?? 0) + 1 }))}${scene.title ? ` ${escapeHtml(scene.title)}` : ""}</div>
          <div class="ds-subtabs">${subTabs
            .map(([key, label]) => `<button type="button" class="panel-tab${this.sceneDetailTab === key ? " active" : ""}" data-scene-tab="${key}">${label}</button>`)
            .join("")}</div>
        </div>
        <div id="ds-sub"></div>`;
      detail.querySelectorAll("[data-scene-tab]").forEach((btn) =>
        btn.addEventListener("click", () => {
          this.sceneDetailTab = btn.dataset.sceneTab;
          this.renderSceneDetail(detail);
        })
      );
      const sub = detail.querySelector("#ds-sub");
      if (this.sceneDetailTab === "script") this.renderScriptEditor(sub, entry);
      else if (this.sceneDetailTab === "direction") this.renderDirectionEditor(sub, entry);
      else if (this.sceneDetailTab === "translation") this.renderTranslationEditor(sub, entry);
      else this.renderScenePlot(sub, entry);
    }

    // Scenesタブの詳細のPlot(題・あらすじ・場所)
    renderScenePlot(detail, entry) {
      const { act, scene } = entry;
      const current = scene.location ? scene.location.ref : "";
      const locations = this.dramaturgyLocations();
      // 作品で使っていない場所を参照しているシーンも、その場所を選択肢に残す
      const options = [{ key: "", name: t("common.none") }, ...locations];
      if (current && !locations.some((l) => l.key === current)) {
        const other = (this.content.locations || []).find((l) => l.key === current);
        options.push({ key: current, name: `${other ? other.name : current} ${t("location.notUsedInWork")}` });
      }
      detail.innerHTML = `
        <div class="panel-form">
          <div class="panel-readonly-id">ID: ${escapeHtml(scene.id)}</div>
          ${textField("ds_title", escapeHtml(t("common.field.title")), scene.title || "")}
          <div class="field">
            <label for="ds_synopsis">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="ds_synopsis">${escapeHtml(scene.synopsis || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("location.sceneSynopsisHint"))}</div>
          </div>
          ${SceneDuration.fieldHtml("ds_duration", scene.expected_minutes)}
          ${this.speechShareHtml("ds_share", scene)}
          <div class="field">
            <label for="ds_location">${escapeHtml(t("location.location"))}</label>
            <select id="ds_location">${options
              .map((o) => `<option value="${escapeAttr(o.key)}" ${o.key === current ? "selected" : ""}>${escapeHtml(o.name)}</option>`)
              .join("")}</select>
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="ds_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn btn-danger" id="ds_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>
          </div>
        </div>
        ${sceneOrderSectionHtml("ds")}
      `;
      SceneDuration.wire(detail);
      SpeechShare.wire(detail);
      detail.querySelector("#ds_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveScene(act, scene))
      );
      detail.querySelector("#ds_delete").addEventListener("click", () => this.deleteScene(act, scene));
      wireSceneOrderSection(detail, "ds", this.acts(), act, scene, (actId, index) => this.moveScene(scene.id, actId, index));
    }

    // シーンを、幕actIdの並びの位置index(そのシーンを除いた並びでの添字)へ動かす(1回の直接編集。sceneMovePatch)
    async moveScene(sceneId, actId, index) {
      const plan = sceneMovePatch(this.acts(), sceneId, actId, index);
      if (!plan) {
        showToast(t("location.positionUnchanged"), "info");
        return;
      }
      const target = this.acts().find((a) => a.id === actId);
      try {
        await this.editDramaturgy({ acts: plan.acts });
        showToast(`${t("location.moved", { act: this.actLabel(target), scene: plan.order + 1 })} ${t("location.confirmHint")}`, "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async saveScene(act, scene) {
      const detail = this.querySelector("#de-scene-detail");
      const value = (id) => detail.querySelector(`#${id}`).value.trim() || null;
      const location = detail.querySelector("#ds_location").value;
      const minutes = SceneDuration.read(detail, "ds_duration");
      if (minutes === undefined) return;
      const shares = SpeechShare.read(detail, "ds_share");
      if (shares === undefined) return;
      try {
        await this.editDramaturgy({
          acts: [
            {
              id: act.id,
              scenes: [
                {
                  id: scene.id,
                  title: value("ds_title"),
                  synopsis: value("ds_synopsis"),
                  expected_minutes: minutes,
                  speech_shares: this.speechSharePatch(shares),
                  location: location ? { ref: location } : null,
                },
              ],
            },
          ],
        });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    wireSceneInsertFields(container, prefix, act, index) {
      return wireSceneInsertFields(container, prefix, this.acts(), act, index);
    }

    actLabel(act) {
      return sceneActLabel(act);
    }

    // シーンの挿入の既定の位置: 選んでいるシーンの後(無ければ最後の幕の末尾)
    defaultSceneInsertPosition() {
      const acts = this.acts();
      const selected = this.sceneEntries().find(({ scene }) => scene.id === this.selectedSceneId);
      if (selected) {
        const index = orderedScenes(selected.act).findIndex((s) => s.id === selected.scene.id);
        return { act: selected.act, index: index + 1 };
      }
      const last = acts[acts.length - 1];
      return { act: last, index: orderedScenes(last).length };
    }

    // Scenesタブの右の欄: シーンの挿入のフォーム(幕・位置・題・あらすじ・場所)
    renderSceneAddForm(detail) {
      const locations = this.dramaturgyLocations();
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(t("dramaturgyEditor.scene.add"))}</div>
        <div class="panel-form">
          <div class="field">
            <label for="dsa_act">${escapeHtml(t("scene.act"))}</label>
            <select id="dsa_act"></select>
          </div>
          <div class="field">
            <label for="dsa_position">${escapeHtml(t("scene.position"))}</label>
            <select id="dsa_position"></select>
            <div class="field-hint">${escapeHtml(t("scene.insertAtHint"))}</div>
          </div>
          ${textField("dsa_title", escapeHtml(t("common.field.title")), "")}
          <div class="field">
            <label for="dsa_synopsis">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="dsa_synopsis"></textarea>
          </div>
          ${SceneDuration.fieldHtml("dsa_duration", null)}
          <div class="field">
            <label for="dsa_location">${escapeHtml(t("location.location"))}</label>
            <select id="dsa_location"><option value="">(None)</option>${locations
              .map((l) => `<option value="${escapeAttr(l.key)}">${escapeHtml(l.name)}</option>`)
              .join("")}</select>
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="dsa_add">${iconLabel("add", escapeHtml(t("dramaturgyEditor.scene.add")))}</button>
            <button type="button" class="btn" id="dsa_cancel">${escapeHtml(t("common.button.cancel"))}</button>
          </div>
        </div>
      `;
      const { act, index } = this.defaultSceneInsertPosition();
      const position = this.wireSceneInsertFields(detail, "dsa", act, index);
      SceneDuration.wire(detail);
      detail.querySelector("#dsa_add").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("location.adding"), async () => {
          const value = (id) => detail.querySelector(`#${id}`).value.trim() || null;
          const location = detail.querySelector("#dsa_location").value;
          const minutes = SceneDuration.read(detail, "dsa_duration");
          if (minutes === undefined) return;
          const { act: target, index: at } = position();
          const added = await this.insertScene(target, at, {
            title: value("dsa_title"),
            synopsis: value("dsa_synopsis"),
            expected_minutes: minutes,
            location: location ? { ref: location } : null,
          });
          if (added) {
            this.sceneAdding = false;
            this.selectedSceneId = added.id;
            this.sceneDetailTab = "plot";
            this.renderBody();
          }
        })
      );
      detail.querySelector("#dsa_cancel").addEventListener("click", () => {
        UnsavedInput.clear();
        this.sceneAdding = false;
        this.renderSceneDetail(detail);
      });
    }

    // 幕actの並びの位置indexにシーンを挿入する(後ろのシーンのorderをずらす。1回の直接編集)。
    // extraActsは同じ直接編集で送る、ほかの幕の部分YAML(入力中の題・あらすじ等)。足したシーン(失敗ならnull)を返す
    async insertScene(act, index, fields, extraActs = []) {
      const { patch, order } = sceneInsertPatch(act, index, fields);
      try {
        await this.editDramaturgy({ acts: [...extraActs, patch] });
      } catch (e) {
        showApiError(e);
        return null;
      }
      const updated = this.acts().find((a) => a.id === act.id);
      const added = updated ? (updated.scenes || []).find((s) => (s.order ?? 0) === order) : null;
      const shifted = orderedScenes(updated).length - 1 - order;
      showToast(
        t("location.inserted", { act: this.actLabel(act), scene: order + 1 }) +
          (shifted > 0 ? t("common.sentenceSeparator") + t("location.shifted", { count: shifted }) : "") +
          t("common.sentenceSeparator") +
          t("mapImport.confirmHint"),
        "ok"
      );
      return added || null;
    }

    // シーンを消し、同じ幕の残りのシーンのorderを0から詰め直す(1回の直接編集で)。
    async deleteScene(act, scene) {
      const label = `${t("common.actScene", { act: (act.order ?? 0) + 1, scene: (scene.order ?? 0) + 1 })}${scene.title ? ` ${scene.title}` : ""}`;
      if (!confirm(t("location.confirmDeleteScene", { scene: label }))) return;
      try {
        await this.editDramaturgy({ acts: [sceneDeletePatch(act, scene.id)] });
        this.selectedSceneId = null;
        this.renderBody();
        showToast(`${t("location.sceneDeleted", { scene: label })} ${t("location.confirmHint")}`, "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // -------------------------------------------------------------------
    // Acts
    // -------------------------------------------------------------------

    renderActsTab(body) {
      body.innerHTML = `
        <div class="panel-master-detail">
          <div class="panel-master" id="de-act-master"></div>
          <div class="panel-detail" id="de-act-detail"></div>
        </div>
      `;
      const { list, bar } = masterWithBar(body.querySelector("#de-act-master"));
      const acts = this.acts();
      if (acts.length === 0) {
        list.innerHTML = `<div class="panel-master-empty">(No Acts)</div>`;
      }
      for (const act of acts) {
        const item = document.createElement("div");
        item.className = "panel-master-item" + (act.id === this.selectedActId ? " selected" : "");
        item.innerHTML =
          `<div class="item-alias">${escapeHtml(t("common.act", { act: (act.order ?? 0) + 1 }))}</div>` +
          `<div class="item-name">${escapeHtml(act.title || t("common.untitled"))} · ${escapeHtml(t("dramaturgyEditor.act.sceneCount", { count: (act.scenes || []).length }))}</div>`;
        item.addEventListener("click", () => {
          this.selectedActId = act.id;
          this.renderBody();
        });
        list.appendChild(item);
      }
      bar.innerHTML = `<button type="button" class="btn btn-icon" id="da_add" ${iconOnlyAttrs(t("dramaturgyEditor.act.add"))}>${iconSvg("add")}</button>`;
      bar.querySelector("#da_add").addEventListener("click", () => this.addAct());
      this.renderActDetail(body.querySelector("#de-act-detail"));
    }

    renderActDetail(detail) {
      const act = this.acts().find((a) => a.id === this.selectedActId);
      if (!act) {
        detail.innerHTML = "";
        return;
      }
      detail.innerHTML = `
        <div class="panel-section-title">${escapeHtml(t("common.act", { act: (act.order ?? 0) + 1 }))}</div>
        <div class="panel-form">
          <div class="panel-readonly-id">ID: ${escapeHtml(act.id)} · ${escapeHtml(t("dramaturgyEditor.act.sceneCount", { count: (act.scenes || []).length }))}</div>
          ${textField("da_title", escapeHtml(t("common.field.title")), act.title || "")}
          <div class="field">
            <label for="da_synopsis">${escapeHtml(t("common.field.synopsis"))}</label>
            <textarea id="da_synopsis">${escapeHtml(act.synopsis || "")}</textarea>
            <div class="field-hint">${escapeHtml(t("dramaturgyEditor.act.synopsisHint"))}</div>
          </div>
          <div class="panel-actions panel-actions--sticky">
            <button type="button" class="btn btn-primary" id="da_save">${iconLabel("save", escapeHtml(t("common.button.save")))}</button>
            <button type="button" class="btn btn-danger" id="da_delete">${iconLabel("delete", escapeHtml(t("common.button.delete")))}</button>
          </div>
        </div>
      `;
      detail.querySelector("#da_save").addEventListener("click", (ev) =>
        this.withButtonBusy(ev.currentTarget, t("common.saving"), () => this.saveAct(act))
      );
      detail.querySelector("#da_delete").addEventListener("click", () => this.deleteAct(act));
    }

    async addAct() {
      const acts = this.acts();
      const order = acts.length === 0 ? 0 : Math.max(...acts.map((a) => a.order ?? 0)) + 1;
      try {
        await this.editDramaturgy({ acts: [{ order }] });
        const added = this.acts().find((a) => (a.order ?? 0) === order);
        this.selectedActId = added ? added.id : null;
        this.renderBody();
        showToast(t("dramaturgyEditor.act.added", { act: t("common.act", { act: order + 1 }) }), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    async saveAct(act) {
      const detail = this.querySelector("#de-act-detail");
      const value = (id) => detail.querySelector(`#${id}`).value.trim() || null;
      try {
        await this.editDramaturgy({ acts: [{ id: act.id, title: value("da_title"), synopsis: value("da_synopsis") }] });
        showToast(t("draft.savedToDraft"), "ok");
      } catch (e) {
        showApiError(e);
      }
    }

    // 幕を消し、残りの幕のorderを0から詰め直す(1回の直接編集で)。
    async deleteAct(act) {
      const sceneCount = (act.scenes || []).length;
      const label = sceneActLabel(act);
      if (!confirm(t("dramaturgyEditor.act.confirmDelete", { act: label }) + (sceneCount > 0 ? t("common.sentenceSeparator") + t("dramaturgyEditor.act.alsoScenes", { count: sceneCount }) : ""))) {
        return;
      }
      const remaining = this.acts().filter((a) => a.id !== act.id);
      const patchActs = [{ id: act.id, delete: true }];
      remaining.forEach((a, i) => {
        if ((a.order ?? 0) !== i) patchActs.push({ id: a.id, order: i });
      });
      try {
        await this.editDramaturgy({ acts: patchActs });
        this.selectedActId = null;
        this.renderBody();
        showToast(`${t("location.sceneDeleted", { scene: label })} ${t("location.confirmHint")}`, "ok");
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
