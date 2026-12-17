"use strict";
/*
 * <ai-build-panel> — Edit > AI Editor が開く、生成AIと相談しながら作品を作るパネル(docs/architecture.md 10節。
 * QIDMのBuild Domain from Referencesと同じ構成)。Treeで選んだ作品が対象。
 * - 左側: 参照する資料(Dataset)と、チャット。チャットは右側で開いている工程(タブ)に結び付き、相談相手のエージェントと
 *   タスクは工程で決まる(サーバーの対応表 GET .../ai-build/steps)。モードは「対話」と「ワンショット下書き」
 * - 右側: 工程のタブ(まだ用意していない工程は選べない)と、その工程の内容(Proposalは企画書のフォーム、Characters・Groups・
 *   Relationshipsは人物パネルの該当タブ、Synopsis・ScenesはDramaturgy Editorの埋め込み専用の表示(作品と幕のあらすじ・
 *   すべてのシーンの題とあらすじ。会話と送信の対象は上で選んだシーン)、Script・Direction(シーンごとの工程)は上でシーンを選び、そのシーンの台詞・演出付きの原稿
 *   (Dramaturgy Editorの埋め込み専用のscript・direction)、
 *   Casting(配役と声)はDramaturgy EditorのCastsタブを埋め込む。どれも直接直してSaveできる)
 * - シーンごとの工程(steps[].per_scene)は、会話・送信・Clearを選んだシーンに結び付ける
 * - シーンごとの工程のチャットは、Send to Current Scene(選んだシーン)とSend to All Scenes(作ってあるシーンすべてに1シーンずつ。
 *   作られていないシーンは飛ばし、提案は反映せずに集める)
 * - 生成AIの処理(AiBuildJob)は、別の画面に移っても続く。進み具合と停止は上の帯に出て、その間は下書きをロックする(ai_job.js)
 * - Draft All Scenes(Scenes・Script)・Draft All Directions(Direction): まだ書いていないシーンを順に、1シーンずつワンショットで書かせて、できるごとに下書きへ
 *   反映する(Scriptでは、次のシーンに前の台詞の終わりを渡すため)。
 * - Save All(Script・Direction): Saveしていない入力を、すべてのシーンまとめて下書きに保存する(入力はシーン・タブを切り替えても残る。
 *   scene_edits.js)。Scenes・Scriptには、シーンと台詞のCSV、Directionには演出付きの原稿のCSVの書き出し・取り込みも置く(script_csv.js)
 * - 生成AIの提案は会話の中に出し、Applyで編集用の下書きに重ねる(Undoで戻す)。確定はヘッダーのSave Version
 * 編集用の下書きは、Dramaturgy Editor・人物パネルと共通(editor_draft.jsのEditorDraft)。
 * t/apiFetch/showToast/showApiError/escapeHtml/escapeAttr/EditorDraft/ProposalForm/ScriptCsv/SceneEdits/proposalFieldLabelをグローバル利用する。
 */

function aiBuildModes() {
  return [
    ["dialogue", t("aiBuild.mode.dialogue"), t("aiBuild.mode.dialogueHint")],
    ["one_shot", t("aiBuild.mode.oneShot"), t("aiBuild.mode.oneShotHint")],
  ];
}
// 人物パネル(character_editor_panel.js)のタブをそのまま右側に埋め込む工程(工程のkey=人物パネルのタブ)
const AI_BUILD_WORLD_STEPS = ["characters", "groups", "relationships"];
// Dramaturgy Editorのタブを右側に埋め込む工程(工程のkey → Dramaturgy Editorのタブ)
const AI_BUILD_DRAMATURGY_TABS = {
  synopsis: "synopsis",
  scenes: "scene_synopsis",
  casting: "casts",
  script: "script",
  direction: "direction",
  translation: "translation",
};
// ワンショット下書きの案内(工程ごと。無い工程はaiBuildModesの案内)
function aiBuildOneShotHint(step) {
  const updateOnly = t("aiBuild.oneShot.updateOnly");
  const hints = {
    characters: updateOnly,
    groups: updateOnly,
    relationships: updateOnly,
    synopsis: t("aiBuild.oneShot.synopsis"),
    scenes: t("aiBuild.oneShot.scenes"),
    casting: updateOnly,
    script: t("aiBuild.oneShot.script"),
    direction: t("aiBuild.oneShot.direction"),
    translation: t("aiBuild.oneShot.translation"),
  };
  return hints[step];
}
// Draft All Scenesのある工程。どちらも、書いてあるシーンは上書きしない
// (画面の言語で変わる文を含むので、使うときに作る。無い工程はundefined)
function aiBuildBatchStep(step) {
  const steps = {
    scenes: {
      noun: t("aiBuild.batch.scenesNoun"),
      button: t("aiBuild.batch.scenesButton"),
      target: (scene) => !(scene.synopsis || "").trim(),
      notice: () => "",
    },
    script: {
      noun: t("aiBuild.batch.scriptNoun"),
      button: t("aiBuild.batch.scriptButton"),
      target: (scene) => !SceneEdits.lines(scene).length && !(scene.elements || []).length,
      // 始める前に知らせること(対象のシーンの一覧から)
      notice: (targets) => {
        const count = targets.filter(({ scene }) => !scene.synopsis).length;
        return count ? t("aiBuild.batch.scriptNotice", { count }) : "";
      },
    },
    direction: {
      noun: t("aiBuild.batch.directionNoun"),
      button: t("aiBuild.batch.directionButton"),
      target: (scene) => SceneEdits.lines(scene).length > 0 && !SceneEdits.dialogues(scene).size,
      notice: () => t("aiBuild.batch.directionNotice"),
    },
    // 訳文: 選んだ言語の訳文の無い台詞があるシーン(ctx.languageは訳す言語)
    translation: {
      noun: t("aiBuild.batch.translationNoun"),
      button: t("aiBuild.batch.translationButton"),
      target: (scene, ctx) => {
        const dialogues = SceneEdits.dialogues(scene);
        const lines = SceneEdits.lines(scene);
        return lines.length > 0 && lines.some((line) => !aiBuildTranslationOf(dialogues.get(line.key), ctx.language));
      },
      notice: (targets, ctx) => t("aiBuild.batch.translationNotice", { language: ctx.language }),
    },
  };
  return steps[step];
}
// Send to All Scenes の対象(今の工程で、もう作ってあるシーン。作られていないシーンは飛ばす。language=訳す言語)
function aiBuildSendAllTarget(step, scene, language) {
  if (step === "scenes") return !!(scene.synopsis || "").trim();
  const lines = SceneEdits.lines(scene);
  if (step === "script") return lines.length > 0 || (scene.elements || []).length > 0;
  if (step === "direction") return SceneEdits.dialogues(scene).size > 0;
  if (step === "translation") {
    const dialogues = SceneEdits.dialogues(scene);
    return !!language && lines.some((line) => aiBuildTranslationOf(dialogues.get(line.key), language));
  }
  return false;
}
// 原稿(演出付きの台詞)の、その言語の訳文(無ければ空文字)
function aiBuildTranslationOf(dialogue, language) {
  const found = ((dialogue && dialogue.translations) || []).find((x) => x.language === language);
  return found ? found.text : "";
}
// Draft All Scenes: 続けてこの数だけ失敗したら止める(利用の上限・接続先の不調等、次も失敗する見込みが高い)
const AI_BUILD_BATCH_MAX_FAILURES = 3;
function aiBuildStatusLabel(status) {
  const labels = { pending: t("aiBuild.status.pending"), applied: t("aiBuild.status.applied"), undone: t("aiBuild.status.undone") };
  return labels[status] || "";
}

// ---------------------------------------------------------------------------
// AI Editorの生成AIの処理(1回の送信・Send to All Scenes・一括の下書き)。パネルから切り離して走らせ(ai_job.jsのAiJob。別の画面に
// 移っても続く)、結果を作品ごとに持つ(AI Editorを開き直しても出す。ページを閉じるまで)
// ---------------------------------------------------------------------------
const AiBuildJob = {
  results: new Map(), // `${projectId}:${dramaturgyId}` → 直前のSend to All Scenesの結果(Closeまで)
  drafts: new Map(), // 同じkey → 直前の一括の下書きの結果
  unsent: new Map(), // 同じkey → 送れなかった指示・書きかけの指示(入力欄に戻す)
  latest: new Map(), // 同じkey → 直前に処理した所({step, language, sceneId, seen})。開き直したときに、その工程・シーンを開く

  key(projectId, dramaturgyId) {
    return `${projectId}:${dramaturgyId}`;
  },

  // 処理を始める(始められなければnull)。specは、projectId・dramaturgyId・title・draftId・step・language・mode・text・references
  begin(spec, { label, total = 1, sceneId = null }) {
    const job = AiJob.begin({ projectId: spec.projectId, dramaturgyId: spec.dramaturgyId, title: spec.title, icon: "ai_all", label, total });
    if (job) this.latest.set(this.key(spec.projectId, spec.dramaturgyId), { step: spec.step, language: spec.language, sceneId, seen: false });
    return job;
  },

  // 生成AIに1回送り、返事(AiBuildMessageInfo)を受け取る
  send(job, spec, sceneId) {
    return AiJob.call(job, () =>
      apiFetch(`/projects/${spec.projectId}/ai-build/${spec.step}/messages`, {
        method: "POST",
        bodyObj: {
          draft_id: spec.draftId,
          dramaturgy_id: spec.dramaturgyId,
          ...(sceneId ? { scene_id: sceneId } : {}),
          ...(spec.language ? { language: spec.language } : {}),
          mode: spec.mode,
          text: spec.text,
          reference_file_ids: spec.references,
        },
        job,
      })
    );
  },

  // 終わったことを知らせる。この作品のAI Editorを出していなければ、開けば確かめられることを添える
  finish(job, spec, { changed = false, message = "", kind = "ok" } = {}) {
    const panel = openedPanel("ai-build-panel");
    const shown = !!panel && panel.projectId === spec.projectId && panel.dramaturgyId === spec.dramaturgyId;
    if (message) {
      showToast(shown || kind === "error" ? message : `${spec.title ? `${spec.title}: ` : ""}${message}${t("common.sentenceSeparator")} ${t("aiBuild.sendAll.openToReview")}`, kind);
    }
    AiJob.end(job, { changed });
  },

  // 次も失敗する見込みが高い失敗(設定の誤り・接続の失敗・1日の上限・続けての失敗)か
  hopeless(e, failuresInRow) {
    return (e.status !== 502 && e.status !== 429) || e.limit === "rpd" || failuresInRow >= AI_BUILD_BATCH_MAX_FAILURES;
  },

  // 1回の送信。失敗した発言は記録されないので、指示を入力欄に戻す
  async runSend(spec, { label, sceneId }) {
    const job = this.begin(spec, { label, sceneId });
    if (!job) return false;
    this.send(job, spec, sceneId).then(
      () => this.finish(job, spec, { message: t("aiBuild.replied") }),
      (e) => {
        this.unsent.set(this.key(spec.projectId, spec.dramaturgyId), spec.text);
        this.finish(job, spec, { message: e.detail || e.message || String(e), kind: "error" });
      }
    );
    return true;
  },

  // Send to All Scenes: targets({sceneId, label})に1シーンずつ送り、提案を集める(下書きは変えない)。失敗したシーンは飛ばす
  async runSendAll(spec, { skipped, targets }) {
    const job = this.begin(spec, {
      total: targets.length,
      label: (j) => t("aiBuild.sendAll.working", { index: j.index + 1, total: j.total, scene: j.scene }),
    });
    if (!job) return;
    const key = this.key(spec.projectId, spec.dramaturgyId);
    const result = { step: spec.step, language: spec.language, text: spec.text, total: targets.length, skipped, done: 0, stopped: false, running: true, items: [], failures: [] };
    this.results.set(key, result);
    let failuresInRow = 0;
    for (const [i, target] of targets.entries()) {
      if (job.stop) {
        result.stopped = true;
        break;
      }
      AiJob.step(job, i, target.label);
      try {
        result.items.push({ label: target.label, sceneId: target.sceneId, message: await this.send(job, spec, target.sceneId) });
        result.done += 1;
        failuresInRow = 0;
      } catch (e) {
        result.failures.push(`${target.label}: ${e.detail || e.message}`);
        failuresInRow += 1;
        if (this.hopeless(e, failuresInRow)) {
          result.stopped = i + 1 < targets.length;
          break;
        }
      }
    }
    result.running = false;
    if (!result.done && result.failures.length) this.unsent.set(key, spec.text);
    const count = result.items.filter((i) => i.message.proposal).length;
    this.finish(job, spec, {
      message: result.stopped ? t("aiBuild.sendAll.stopped", { done: result.done, total: result.total, count }) : t("aiBuild.sendAll.result", { total: result.total, count }),
      kind: result.failures.length || result.stopped ? "warn" : "ok",
    });
  },

  // 一括の下書き: targetsを順に、1シーンずつワンショットで書かせて、できるごとに下書きに反映する(1シーンに1回の呼び出しなので、応答の
  // 長さの上限はシーンごと)。失敗したシーンは飛ばす
  async runDraftAll(spec, { noun, targets }) {
    const job = this.begin(spec, {
      total: targets.length,
      label: (j) => t("aiBuild.batch.working", { noun, index: j.index + 1, total: j.total, scene: j.scene }),
    });
    if (!job) return;
    const key = this.key(spec.projectId, spec.dramaturgyId);
    const result = { step: spec.step, done: 0, total: targets.length, stopped: false, failures: [], warnings: [] };
    this.drafts.delete(key);
    let failuresInRow = 0;
    for (const [i, target] of targets.entries()) {
      if (job.stop) {
        result.stopped = true;
        break;
      }
      AiJob.step(job, i, target.label);
      try {
        const reply = await this.send(job, spec, target.sceneId);
        result.warnings.push(...(reply.warnings || []).map((w) => `${target.label}: ${w}`));
        if (!reply.proposal) throw new ApiError(502, t("aiBuild.batch.nothingToApply", { noun }));
        await apiFetch(`/projects/${spec.projectId}/ai-build/messages/${reply.id}/apply`, {
          method: "POST",
          bodyObj: { draft_id: spec.draftId },
          job,
        });
        result.done += 1;
        failuresInRow = 0;
      } catch (e) {
        result.failures.push(`${target.label}: ${e.detail || e.message}`);
        failuresInRow += 1;
        if (this.hopeless(e, failuresInRow)) {
          result.stopped = i + 1 < targets.length;
          break;
        }
      }
    }
    this.drafts.set(key, result);
    this.finish(job, spec, {
      changed: result.done > 0,
      message: t("aiBuild.batch.saved", { done: result.done, total: result.total, noun }),
      kind: result.failures.length || result.stopped ? "warn" : "ok",
    });
  },
};

customElements.define(
  "ai-build-panel",
  class extends HTMLElement {
    constructor() {
      super();
      this.projectId = null;
      this.dramaturgyId = null;
      this.draft = null; // 編集用の下書き(EditorDraft)
      this.dramaturgy = null; // 下書きの中の作品(DramaturgySpecの対応表)
      this.steps = []; // AiBuildStepInfo[]
      this.activeStep = "proposal";
      this.mode = "dialogue";
      this.datasets = []; // DatasetSummary[](参照できる資料の候補)
      this.selectedRefs = new Set(); // 選んだ資料のfile_id
      this.messages = []; // 今の工程(シーンごとの工程では今のシーン)の会話(AiBuildMessageInfo[])
      this.sceneId = null; // シーンごとの工程で選んだシーン
      this.translationLanguage = null; // 言語ごとの工程(Translation)で訳す言語(右側の欄で選ぶ)
      this.sendAllResult = null; // Send to All Scenesの結果({step, language, mode, text, total, skipped, done, stopped, items: [{label, message}], failures})
      this.busy = null; // 反映・保存を待つ間の説明(null=待っていない。生成AIの処理はAiJobが持つ)
      this.chatInput = "";
      this.batchResult = null; // 直前のDraft All Scenesの結果({step, done, total, stopped, failures, warnings})
      this.onJobChanged = () => this.jobChanged();
      this.onJobFinished = (ev) => this.jobFinished(ev.detail);
    }

    disconnectedCallback() {
      document.removeEventListener("ai-job-changed", this.onJobChanged);
      document.removeEventListener("ai-job-finished", this.onJobFinished);
      if (this.dramaturgyId && this.chatInput.trim()) AiBuildJob.unsent.set(this.key(), this.chatInput); // 書きかけの指示を残す
    }

    connectedCallback() {
      document.addEventListener("ai-job-changed", this.onJobChanged);
      document.addEventListener("ai-job-finished", this.onJobFinished);
      this.innerHTML = `
        <div class="panel-header" id="ab-header"></div>
        <div class="panel-body ab-body" id="ab-body"><p class="placeholder">${escapeHtml(t("common.loading"))}</p></div>
      `;
    }

    async load(projectId, dramaturgyId) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = new EditorDraft(projectId);
      const running = AiJob.current;
      try {
        if (!(await this.draft.ensure())) {
          this.dispatchEvent(new CustomEvent("ai-build-closed", { bubbles: true }));
          return;
        }
        const [steps, datasets] = await Promise.all([
          apiFetch(`/projects/${projectId}/ai-build/steps`),
          apiFetch(`/projects/${projectId}/datasets`),
        ]);
        this.steps = steps.steps || [];
        this.datasets = datasets.datasets || [];
        const first = this.steps.find((s) => s.available);
        this.activeStep = first ? first.key : null;
        // 実行中か、まだ見ていない結果があれば、その工程を開く
        const last = AiBuildJob.latest.get(this.key());
        if (last && !last.seen) {
          this.activeStep = last.step;
          if (last.language) this.translationLanguage = last.language;
          if (last.sceneId) this.sceneId = last.sceneId;
        }
        await this.reloadContent();
        await this.reloadMessages();
        if (running && AiJob.current !== running) {
          // 読む間に処理が終わった
          await this.draft.refresh();
          await this.reloadContent();
          await this.reloadMessages();
        }
      } catch (e) {
        showApiError(e);
      }
      this.takeResults();
      this.render();
    }

    async reloadContent() {
      const content = await this.draft.content();
      this.dramaturgy = (content.dramaturgies || []).find((d) => d.id === this.dramaturgyId) || null;
    }

    // 作品のすべてのシーン({act, scene, label})。幕・シーンの順
    sceneEntries() {
      const acts = [...((this.dramaturgy && this.dramaturgy.acts) || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      return acts.flatMap((act, a) =>
        [...(act.scenes || [])]
          .sort((x, y) => (x.order ?? 0) - (y.order ?? 0))
          .map((scene, i) => ({ act, scene, label: `${t("common.actScene", { act: a + 1, scene: i + 1 })}${scene.title ? ` ${scene.title}` : ""}` }))
      );
    }

    // 会話を読む・消すときの条件(シーンごとの工程では、選んだシーン)
    messageParams() {
      const params = new URLSearchParams({ dramaturgy_id: this.dramaturgyId });
      if (this.perScene() && this.sceneId) params.set("scene_id", this.sceneId);
      if (this.perLanguage() && this.translationLanguage) params.set("language", this.translationLanguage);
      return params;
    }

    perLanguage() {
      const step = this.step();
      return !!(step && step.per_language);
    }

    // 訳す言語の既定: 作品のOutput Language(制作の言語と違えば)。右側の欄で選び直せる
    defaultTranslationLanguage() {
      const d = this.dramaturgy || {};
      return d.output_language && d.output_language !== d.input_language ? d.output_language : null;
    }

    perScene() {
      const step = this.step();
      return !!(step && step.per_scene);
    }

    // 右側に埋め込んだDramaturgy Editor(無い工程はnull)
    embeddedEditor() {
      return this.querySelector("#ab-view > dramaturgy-editor-panel");
    }

    // 右側の、Saveしていない入力のあるシーンの数。Scenesの題・あらすじの入力は描き直すと消える(SceneEditsは覚えない)ので、
    // 右側の欄を直接数える
    unsavedCount() {
      if (this.activeStep !== "scenes") return SceneEdits.count(this.dramaturgyId);
      const editor = this.embeddedEditor();
      return editor ? editor.unsavedSynopsisCount() : 0;
    }

    // SceneEditsで未保存の入力を引くときの工程の名前(訳文は言語ごと)
    editStep() {
      return this.activeStep === "translation" ? SceneEdits.translationStep(this.translationLanguage) : this.activeStep;
    }

    // 未保存の入力があれば、先に保存するよう知らせてtrueを返す
    blockedByUnsaved() {
      const count = this.unsavedCount();
      if (!count && UnsavedInput.dirty()) {
        showToast(t("aiBuild.unsavedViewFirst"), "error");
        return true;
      }
      if (!count) return false;
      const message = this.activeStep === "scenes" ? t("aiBuild.unsavedSynopsisFirst", { count }) : t("scriptCsv.unsavedFirst", { count });
      showToast(message, "error");
      return true;
    }

    // Scenesの工程で、右側でシーンを挿入した後: シーンの選択を作り直す(最初のシーンなら、それを選んで会話も読む)
    async refreshSceneSelect() {
      const box = this.querySelector(".ab-scene-select");
      const ids = [...(box ? box.querySelectorAll("option") : [])].map((o) => o.value);
      if (!box || ids.join() === this.sceneEntries().map((e) => e.scene.id).join()) return;
      if (!this.sceneEntries().some((e) => e.scene.id === this.sceneId)) await this.reloadMessages();
      box.replaceWith(this.sceneSelect());
      this.refreshChat();
    }

    async reloadMessages() {
      if (!this.activeStep) return;
      if (this.perScene()) {
        const entries = this.sceneEntries();
        if (!entries.some((e) => e.scene.id === this.sceneId)) this.sceneId = entries.length ? entries[0].scene.id : null;
        if (!this.sceneId) {
          this.messages = [];
          return;
        }
      }
      if (this.perLanguage()) {
        this.translationLanguage = this.translationLanguage || this.defaultTranslationLanguage();
        if (!this.translationLanguage) {
          this.messages = [];
          return;
        }
      }
      const params = this.messageParams();
      const result = await apiFetch(`/projects/${this.projectId}/ai-build/${this.activeStep}/messages?${params}`);
      this.messages = result.messages || [];
    }

    step() {
      return this.steps.find((s) => s.key === this.activeStep) || null;
    }

    // 相談相手(作品のエージェントの名前。いなければ職能の名前。サーバーはプロジェクトの既定を使う)
    partnerLabel(step) {
      const agents = ((this.dramaturgy && this.dramaturgy.agents) || {})[`${step.role_name}s`] || [];
      return agents.length ? `${agents[0].name} (${step.role_name})` : t("aiBuild.projectDefaultAgent", { role: step.role_name });
    }

    // パネル全体を描く(作品の内容が変わったとき・工程を切り替えたとき)。右側のフォームも描き直すので、Saveしていない入力は消える
    render() {
      this.renderHeader();
      const body = this.querySelector("#ab-body");
      if (!this.dramaturgy) {
        body.innerHTML = `<p class="placeholder">${escapeHtml(t("aiBuild.dramaturgyMissing"))}</p>`;
        return;
      }
      body.innerHTML = `
        <div class="ab-layout">
          <div class="ab-left" id="ab-left"></div>
          <div class="splitter" id="ab-splitter"></div>
          <div class="ab-right">
            <div class="panel-tabs" id="ab-tabs"></div>
            <div class="ab-view" id="ab-view"></div>
          </div>
        </div>`;
      attachSplitter(body.querySelector("#ab-splitter"), "--ab-left", (left, width) => `${((left / width) * 100).toFixed(1)}%`);
      this.renderView(body.querySelector("#ab-view"));
      UnsavedInput.clear();
      this.refreshChat();
    }

    // 左側(資料・チャット)とヘッダー・タブだけを描き直す(右側のフォームの入力は保つ)
    refreshChat() {
      this.renderHeader();
      const left = this.querySelector("#ab-left");
      if (!left) return;
      const busy = !!this.busy;
      const step = this.perScene() && !this.sceneId ? null : this.step(); // シーンが無ければ送れない
      this.querySelector("#ab-tabs").innerHTML = this.steps
        .map(
          (s) =>
            `<button type="button" class="panel-tab${s.key === this.activeStep ? " active" : ""}" data-step="${escapeAttr(s.key)}"
              ${s.available && !busy ? "" : "disabled"} title="${s.available ? "" : escapeAttr(t("aiBuild.notReady"))}">${escapeHtml(s.label)}</button>`
        )
        .join("");
      const modes = aiBuildModes().map(
        ([key, label]) =>
          `<label class="ab-mode"><input type="radio" name="ab_mode" value="${key}" ${this.mode === key ? "checked" : ""} ${busy ? "disabled" : ""}> ${escapeHtml(label)}</label>`
      ).join("");
      const modeHint =
        (this.mode === "one_shot" && aiBuildOneShotHint(this.activeStep)) ||
        (aiBuildModes().find(([key]) => key === this.mode) || [])[2] ||
        "";
      const placeholder = this.mode === "one_shot" ? t("aiBuild.placeholder.oneShot") : t("aiBuild.placeholder.dialogue");
      left.innerHTML = `
        <div class="ab-refs">
          <div class="panel-section-title mt-0">${escapeHtml(t("aiBuild.references"))}</div>
          <div class="ab-ref-list">${this.referenceListHtml()}</div>
        </div>
        <div class="ab-chat">
          <div class="panel-section-title mt-0">${escapeHtml(t("aiBuild.chat"))}</div>
          <div class="ab-modes">${modes}</div>
          <div class="field-hint">${escapeHtml(modeHint)}</div>
          ${step ? `<div class="field-hint">${escapeHtml(t("aiBuild.partner"))} <b>${escapeHtml(this.partnerLabel(step))}</b> · ${escapeHtml(t("aiBuild.task", { task: step.task_code }))} · ${escapeHtml(t("aiBuild.step", { step: step.label }))}</div>` : ""}
          <div class="ab-messages" id="ab-messages">${this.messagesHtml()}</div>
          ${busy ? `<div class="field-hint ab-busy">${escapeHtml(this.busy)}</div>` : ""}
          <textarea id="ab_input" rows="3" placeholder="${escapeAttr(placeholder)}" ${busy || !step ? "disabled" : ""}>${escapeHtml(this.chatInput)}</textarea>
          <div class="panel-actions">
            <button type="button" class="btn" id="ab_clear" ${busy || !step ? "disabled" : ""}>${iconLabel("clear", escapeHtml(t("aiBuild.clear")))}</button>
            <button type="button" class="btn btn-primary" id="ab_send" ${busy || !step ? "disabled" : ""}
              title="${escapeAttr(this.perScene() ? t("aiBuild.sendCurrentTitle") : "")}">${iconLabel("send", escapeHtml(this.perScene() ? t("aiBuild.sendCurrent") : t("aiBuild.send")))}</button>
            ${this.perScene() ? this.sendAllButtonHtml(busy || !step) : ""}
          </div>
        </div>`;
      this.wire(this);
      this.drawSceneTools();
      const list = left.querySelector("#ab-messages");
      list.scrollTop = list.scrollHeight;
    }

    renderHeader() {
      const header = this.querySelector("#ab-header");
      const title = this.dramaturgy ? this.dramaturgy.title : "";
      header.innerHTML = `
        <div class="panel-header-row">
          <span class="panel-header-title">${escapeHtml(t("aiBuild.title", { title }))}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft ? this.draft.versionLabel() : "")}</span>
            <button type="button" class="${this.draft ? this.draft.versionButtonClass() : "btn"}" id="ab_save_version" ${this.busy ? "disabled" : ""}>${iconLabel("version", escapeHtml(t("common.button.saveVersion")))}</button>
          </div>
        </div>
      `;
      header.querySelector("#ab_save_version").addEventListener("click", () => this.saveVersion());
    }

    referenceListHtml() {
      if (!this.datasets.length) {
        return `<p class="field-hint">${escapeHtml(t("aiBuild.noReferences"))}</p>`;
      }
      return this.datasets
        .map(
          (d) => `
        <label class="ab-ref">
          <input type="checkbox" data-ref="${escapeAttr(d.file_id)}" ${this.selectedRefs.has(d.file_id) ? "checked" : ""} ${this.busy ? "disabled" : ""}>
          <span>${escapeHtml(d.filename)}</span>
        </label>`
        )
        .join("");
    }

    // 右側: 今の工程の内容(Proposalは企画書のフォーム、人物の工程は人物パネルの該当タブを埋め込む)
    renderView(view) {
      const dramaturgyTab = AI_BUILD_DRAMATURGY_TABS[this.activeStep];
      view.classList.toggle("ab-view--embed", !!dramaturgyTab || AI_BUILD_WORLD_STEPS.includes(this.activeStep));
      if (["scenes", "script", "direction", "translation"].includes(this.activeStep)) {
        const tools = document.createElement("div");
        tools.className = "ab-scene-tools";
        tools.id = "ab-scene-tools";
        view.appendChild(tools); // 中身はdrawSceneTools(チャットの更新のたびに描き直す)
      }
      if (this.perScene()) view.appendChild(this.sceneSelect());
      if (dramaturgyTab) {
        const panel = document.createElement("dramaturgy-editor-panel");
        panel.addEventListener("dramaturgy-editor-edited", async () => {
          this.renderHeader(); // 未確定の変更の数
          try {
            await this.reloadContent(); // シーンの一覧(題)に使う作品の中身
            if (this.activeStep === "scenes") await this.refreshSceneSelect();
            this.drawSceneTools(); // まだ書いていないシーンの数
          } catch (e) {
            showApiError(e);
          }
        });
        panel.addEventListener("scene-edits-changed", () => this.drawSceneTools()); // 未保存のシーンの数
        // Translation: 右側の欄で選んだ言語に、会話と一括処理を合わせる
        panel.addEventListener("translation-language-changed", async (ev) => {
          if (ev.detail.language === this.translationLanguage) return;
          this.translationLanguage = ev.detail.language || null;
          try {
            await this.reloadMessages();
          } catch (e) {
            showApiError(e);
          }
          this.refreshChat();
          this.drawSceneTools();
        });
        if (this.activeStep === "translation") panel.translationLanguage = this.translationLanguage || "";
        view.appendChild(panel);
        panel.loadEmbedded(this.projectId, this.dramaturgyId, this.draft, dramaturgyTab, this.sceneId);
        return;
      }
      if (AI_BUILD_WORLD_STEPS.includes(this.activeStep)) {
        const panel = document.createElement("character-editor-panel");
        panel.addEventListener("character-editor-edited", async () => {
          this.renderHeader(); // 未確定の変更の数
          try {
            await this.reloadContent(); // 相談相手等の表示に使う作品の中身
          } catch (e) {
            showApiError(e);
          }
        });
        view.appendChild(panel);
        panel.loadEmbedded(this.projectId, this.draft, this.activeStep);
        return;
      }
      if (this.activeStep === "proposal") {
        new ProposalForm(view, {
          onSave: async (values) => {
            try {
              await this.draft.edit({ dramaturgies: [{ id: this.dramaturgyId, proposal: values }] });
              await this.reloadContent();
              showToast(t("draft.savedToDraft"), "ok");
              this.render();
            } catch (e) {
              showApiError(e);
            }
          },
        }).render(this.dramaturgy.proposal);
        return;
      }
      view.innerHTML = `<p class="placeholder">${escapeHtml(t("aiBuild.stepNotReady"))}</p>`;
    }

    // 全シーンへの操作(Script・DirectionのDraft All Scenes/DirectionsとSave All、CSV)と、一括の下書きの結果
    drawSceneTools() {
      const entries = this.sceneEntries();
      const sceneSelect = this.querySelector("#ab_scene");
      if (sceneSelect) {
        sceneSelect.disabled = !!this.busy;
        const labels = new Map(entries.map((e) => [e.scene.id, e.label]));
        for (const option of sceneSelect.options) {
          const label = labels.get(option.value) || option.textContent;
          option.textContent = SceneEdits.has(this.editStep(), option.value) ? `● ${label} ${t("aiBuild.unsavedMark")}` : label;
        }
      }
      const sendAll = this.querySelector("#ab_send_all"); // 対象のシーンの数は、右側で作ったり消したりすると変わる
      if (sendAll) sendAll.outerHTML = this.sendAllButtonHtml(!!this.busy || (this.perScene() && !this.sceneId));
      const sendAllButton = this.querySelector("#ab_send_all");
      if (sendAllButton) sendAllButton.addEventListener("click", () => this.sendToAllScenes());
      const tools = this.querySelector("#ab-scene-tools");
      if (!tools) return;
      const batchStep = aiBuildBatchStep(this.activeStep);
      const csvKind = this.activeStep === "direction" ? "direction" : "script"; // Directionは演出付きの原稿、ほかは題・あらすじと台詞
      const withCsv = this.activeStep !== "translation";
      const resettable = SceneReset.KINDS.includes(this.activeStep); // Script・Direction・Translation
      const targets = this.batchTargets().length;
      const ownSave = this.activeStep === "scenes"; // 右側の1つのSaveがすべてのシーンを保存するので、Save Allは置かない
      const unsaved = ownSave ? 0 : this.unsavedCount();
      const r = this.batchResult && this.batchResult.step === this.activeStep ? this.batchResult : null;
      const list = (title, items) =>
        items.length ? `<div>${escapeHtml(title)}</div><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : "";
      const batchButtons = () => `<button type="button" class="btn btn-primary" id="ab_batch" ${targets && !this.busy ? "" : "disabled"}
              title="${escapeAttr(t("aiBuild.batch.title", { noun: batchStep.noun }))}">${iconLabel("ai_all", escapeHtml(batchStep.button))}</button>
            ${ownSave ? "" : `<button type="button" class="btn btn-primary" id="ab_save_all" ${unsaved && !this.busy ? "" : "disabled"}
              title="${escapeAttr(t("aiBuild.saveAllTitle"))}">${iconLabel("save", escapeHtml(`${t("aiBuild.saveAll")}${unsaved ? ` (${unsaved})` : ""}`))}</button>`}`;
      tools.innerHTML = `
        ${batchStep ? batchButtons() : ""}
        ${withCsv ? ScriptCsv.buttonsHtml(!entries.length || !!this.busy, csvKind) : ""}
        ${resettable ? `<button type="button" class="btn" id="ab_reset" title="${escapeAttr(t("sceneReset.stepTitle", { kind: SceneReset.kindLabel(this.activeStep) }))}"
            ${!this.busy && SceneReset.hasAny(this.activeStep, this.dramaturgy) ? "" : "disabled"}>${iconLabel("reset", escapeHtml(t("sceneReset.stepButton", { kind: SceneReset.kindLabel(this.activeStep) })))}</button>` : ""}
        ${this.activeStep === "script" ? ScriptCsv.pdfButtonHtml(!entries.length || !!this.busy) : ""}
        ${
          batchStep
            ? `<span class="field-hint">${this.perLanguage() ? `${escapeHtml(t("aiBuild.translationLanguage", { language: this.translationLanguage || "-" }))} · ` : ""}${escapeHtml(t("aiBuild.batch.status", { noun: batchStep.noun, targets, total: entries.length }))}${ownSave ? "" : " ·"}
                ${ownSave ? "" : unsaved ? `<b class="ab-unsaved">${escapeHtml(t("aiBuild.unsavedScenes", { count: unsaved }))}</b>` : escapeHtml(t("aiBuild.allSaved"))}</span>`
            : ""
        }
        ${
          r
            ? `<div class="ab-batch-result"><b>${escapeHtml(r.stopped ? t("aiBuild.batch.stoppedResult", { done: r.done, total: r.total }) : t("aiBuild.batch.finishedResult", { done: r.done, total: r.total }))}</b>
                <button type="button" class="btn" id="ab_batch_close">${escapeHtml(t("common.button.close"))}</button>
                ${list(t("aiBuild.batch.failures", { button: aiBuildBatchStep(r.step).button }), r.failures)}${list(t("reconcile.warnings"), r.warnings)}</div>`
            : ""
        }
        ${this.sendAllResultHtml()}`;
      this.wireSendAllResult(tools);
      if (withCsv) ScriptCsv.wire(tools, {
        projectId: this.projectId,
        draft: this.draft,
        dramaturgy: this.dramaturgy,
        kind: csvKind,
        onApplied: async () => {
          await this.reloadContent();
          this.render();
        },
      });
      if (this.activeStep === "script") ScriptCsv.wirePdf(tools, { draft: this.draft, dramaturgy: this.dramaturgy });
      const reset = tools.querySelector("#ab_reset");
      if (reset) {
        reset.addEventListener("click", async () => {
          if (!(await SceneReset.run(this.activeStep, { draft: this.draft, dramaturgy: this.dramaturgy }))) return;
          try {
            await this.reloadContent();
          } catch (e) {
            showApiError(e);
          }
          this.batchResult = null;
          AiBuildJob.drafts.delete(this.key());
          this.render();
        });
      }
      const start = tools.querySelector("#ab_batch");
      if (start) start.addEventListener("click", () => this.draftAllScenes());
      const saveAll = tools.querySelector("#ab_save_all");
      if (saveAll) saveAll.addEventListener("click", () => this.saveAll());
      const close = tools.querySelector("#ab_batch_close");
      if (close) {
        close.addEventListener("click", () => {
          this.batchResult = null;
          AiBuildJob.drafts.delete(this.key());
          this.drawSceneTools();
        });
      }
    }

    // -------------------------------------------------------------------
    // Send to All Scenes(シーンごとの工程): 左の入力欄の1つの指示を、今の工程で作ってあるすべてのシーンに順に送る
    // (作られていないシーンは飛ばす)。提案は反映せずに集め、確かめてからシーンごとか、まとめて反映する
    // -------------------------------------------------------------------

    sendAllTargets() {
      const language = this.perLanguage() ? this.translationLanguage : null;
      if (this.perLanguage() && !language) return [];
      return this.sceneEntries().filter(({ scene }) => aiBuildSendAllTarget(this.activeStep, scene, language));
    }

    sendAllButtonHtml(disabled) {
      const count = this.sendAllTargets().length;
      return `<button type="button" class="btn btn-primary" id="ab_send_all" ${count && !disabled ? "" : "disabled"}
        title="${escapeAttr(t("aiBuild.sendAll.title"))}">${iconLabel("ai_all", escapeHtml(`${t("aiBuild.sendAll.button")} (${count})`))}</button>`;
    }

    sendAllResultHtml() {
      const r = this.sendAllResult;
      if (!r || r.step !== this.activeStep || r.language !== (this.perLanguage() ? this.translationLanguage : null)) return "";
      const pending = r.items.filter((i) => i.message.proposal && i.message.proposal_status === "pending");
      const proposals = r.items.filter((i) => i.message.proposal).length;
      const rows = r.items
        .map((i) => {
          const m = i.message;
          const status = !m.proposal ? t("aiBuild.sendAll.noProposal") : aiBuildStatusLabel(m.proposal_status);
          const button =
            m.proposal && m.proposal_status === "pending"
              ? `<button type="button" class="btn" data-send-all-apply="${m.id}" ${this.busy ? "disabled" : ""}>${escapeHtml(t("common.button.apply"))}</button>`
              : "";
          const text = m.text ? `<div class="field-hint">${escapeHtml(m.text).replace(/\n/g, "<br>")}</div>` : "";
          return `<li><b>${escapeHtml(i.label)}</b> <span class="dataset-badge">${escapeHtml(status)}</span> ${button}${text}${m.proposal ? this.worldDetailsHtml(m.proposal) : ""}</li>`;
        })
        .join("");
      const failures = r.failures.length ? `<div>${escapeHtml(t("aiBuild.sendAll.failures"))}</div><ul>${r.failures.map((f) => `<li>${escapeHtml(f)}</li>`).join("")}</ul>` : "";
      const head = r.running
        ? t("aiBuild.sendAll.partial", { done: r.done, total: r.total, count: proposals })
        : r.stopped
          ? t("aiBuild.sendAll.stopped", { done: r.done, total: r.total, count: proposals })
          : t("aiBuild.sendAll.result", { total: r.total, count: proposals });
      const skipped = r.skipped ? ` · ${t("aiBuild.sendAll.skipped", { count: r.skipped })}` : "";
      return `<div class="ab-batch-result"><b>${escapeHtml(head)}</b>
        <div class="field-hint">${escapeHtml(t("aiBuild.sendAll.instruction", { text: r.text || t("aiBuild.noRequest") }))}${escapeHtml(skipped)}</div>
        ${pending.length ? `<button type="button" class="btn btn-primary" id="ab_send_all_apply" ${this.busy ? "disabled" : ""}>${escapeHtml(t("aiBuild.sendAll.applyAll", { count: pending.length }))}</button>` : ""}
        <button type="button" class="btn" id="ab_send_all_close" ${this.busy ? "disabled" : ""}>${escapeHtml(t("common.button.close"))}</button>
        <ul>${rows}</ul>${failures}</div>`;
    }

    wireSendAllResult(tools) {
      tools.querySelectorAll("[data-send-all-apply]").forEach((b) =>
        b.addEventListener("click", () => this.applySendAll([Number(b.dataset.sendAllApply)]))
      );
      const all = tools.querySelector("#ab_send_all_apply");
      if (all) {
        all.addEventListener("click", () =>
          this.applySendAll(this.sendAllResult.items.filter((i) => i.message.proposal && i.message.proposal_status === "pending").map((i) => i.message.id))
        );
      }
      const close = tools.querySelector("#ab_send_all_close");
      if (close) {
        close.addEventListener("click", () => {
          this.sendAllResult = null;
          AiBuildJob.results.delete(this.key());
          this.drawSceneTools();
        });
      }
    }

    async sendToAllScenes() {
      if (this.busy || AiJob.busy()) return;
      const text = this.chatInput.trim();
      const mode = this.mode;
      if (mode === "dialogue" && !text) {
        showToast(t("aiBuild.enterMessage"), "error");
        return;
      }
      if (this.blockedByUnsaved()) return;
      try {
        await this.reloadContent(); // 別の画面で書いた内容も含めて、今の下書きから対象を選ぶ
      } catch (e) {
        showApiError(e);
        return;
      }
      const step = this.activeStep;
      const stepLabel = this.step() ? this.step().label : step;
      const language = this.perLanguage() ? this.translationLanguage : null;
      const targets = this.sendAllTargets();
      const skipped = this.sceneEntries().length - targets.length;
      if (!targets.length) return;
      const message = [
        t("aiBuild.sendAll.confirm", { step: stepLabel, count: targets.length }),
        ...(language ? [t("aiBuild.translationLanguage", { language })] : []),
        ...(skipped ? [t("aiBuild.sendAll.skipped", { count: skipped })] : []),
        t("aiBuild.sendAll.mode", { mode: mode === "one_shot" ? t("aiBuild.mode.oneShot") : t("aiBuild.mode.dialogue") }),
        t("aiBuild.batch.request", { text: text || t("aiBuild.batch.noRequest") }),
        t("aiBuild.batch.references", { count: this.selectedRefs.size }),
        t("aiBuild.sendAll.collect"),
        t("aiBuild.batch.continue"),
      ].join("\n");
      if (!confirm(message)) return;
      // 送った指示は入力欄から消す(各シーンの会話に記録される)
      this.chatInput = "";
      AiBuildJob.runSendAll(this.jobSpec(mode, text), {
        skipped,
        targets: targets.map((entry) => ({ sceneId: entry.scene.id, label: entry.label })),
      });
    }

    key() {
      return AiBuildJob.key(this.projectId, this.dramaturgyId);
    }

    // 生成AIの処理が始まった・進んだ: 集まった提案を出す(進み具合と停止は、上の帯)
    jobChanged() {
      if (!this.dramaturgy || !AiJob.locks(this.projectId)) return;
      this.sendAllResult = AiBuildJob.results.get(this.key()) || null;
      this.drawSceneTools();
    }

    // 生成AIの処理が終わった: 返事と結果を出す。下書きが変わっていなければ、右側は描き直さない
    async jobFinished({ job, changed, owner }) {
      if (!this.dramaturgy || job.projectId !== this.projectId || (owner && this.contains(owner))) return;
      this.takeResults();
      try {
        if (changed) {
          await this.draft.refresh();
          await this.reloadContent();
        }
        await this.reloadMessages();
      } catch (e) {
        showApiError(e);
      }
      if (changed) this.render();
      else this.refreshChat();
    }

    // AiBuildJobが持つ、この作品の結果を画面に写す
    takeResults() {
      const key = this.key();
      this.sendAllResult = AiBuildJob.results.get(key) || null;
      this.batchResult = AiBuildJob.drafts.get(key) || null;
      const latest = AiBuildJob.latest.get(key);
      if (latest && !AiJob.locks(this.projectId)) latest.seen = true;
      if (AiBuildJob.unsent.has(key)) {
        this.chatInput = this.chatInput || AiBuildJob.unsent.get(key);
        AiBuildJob.unsent.delete(key);
      }
    }

    // 生成AIに送るものの、工程に共通の部分
    jobSpec(mode, text) {
      return {
        projectId: this.projectId,
        dramaturgyId: this.dramaturgyId,
        title: this.dramaturgy.title || "",
        draftId: this.draft.draftId,
        step: this.activeStep,
        language: this.perLanguage() ? this.translationLanguage : null,
        mode,
        text,
        references: [...this.selectedRefs],
      };
    }

    // Send to All Scenesで集めた提案を反映する(下書きに入る。Undoは各シーンの会話から)
    async applySendAll(messageIds) {
      if (this.busy || !messageIds.length) return;
      if (this.activeStep === "scenes" && this.blockedByUnsaved()) return; // 反映すると右側を描き直す
      if (!UnsavedInput.confirmLeave("tab")) return;
      this.busy = t("aiBuild.applying");
      this.refreshChat();
      let applied = 0;
      const refused = []; // 断られた提案(作った後にシーンの台詞が変わった等)。残りの反映は続ける
      for (const id of messageIds) {
        try {
          const message = await apiFetch(`/projects/${this.projectId}/ai-build/messages/${id}/apply`, {
            method: "POST",
            bodyObj: { draft_id: this.draft.draftId },
          });
          const item = this.sendAllResult.items.find((i) => i.message.id === id);
          if (item) item.message = message;
          this.draft.noteChange();
          applied += 1;
        } catch (e) {
          const item = this.sendAllResult.items.find((i) => i.message.id === id);
          refused.push(`${item ? `${item.label}: ` : ""}${e.detail || e.message}`);
          if (e.status !== 400) break;
        }
      }
      this.busy = null;
      try {
        await this.reloadContent();
        await this.reloadMessages();
      } catch (e) {
        showApiError(e);
      }
      this.render();
      const appliedText = applied ? t("aiBuild.sendAll.applied", { count: applied }) : "";
      if (refused.length) showToast([appliedText, ...refused].filter(Boolean).join("\n"), "error");
      else if (applied) showToast(appliedText, "ok");
    }

    // Saveしていない入力を、すべてのシーンまとめて下書きに保存する
    async saveAll() {
      if (this.busy) return;
      this.busy = t("aiBuild.savingToDraft");
      this.refreshChat();
      try {
        SceneEdits.notify(await SceneEdits.save(this.draft, this.dramaturgyId));
        await this.reloadContent();
      } catch (e) {
        showApiError(e);
      } finally {
        this.busy = null;
        this.render(); // 保存できなかった入力は覚えているので、描き直しても残る
      }
    }

    // Draft All Scenesの対象(今の工程で、まだ書いていないシーン)
    batchTargets() {
      const batchStep = aiBuildBatchStep(this.activeStep);
      if (batchStep && this.perLanguage() && !this.translationLanguage) return [];
      return batchStep ? this.sceneEntries().filter(({ scene }) => batchStep.target(scene, { language: this.translationLanguage })) : [];
    }

    // まだ書いていないシーンを順に書かせて下書きに反映する(AiBuildJob.runDraftAll)
    async draftAllScenes() {
      if (this.busy || AiJob.busy() || this.blockedByUnsaved()) return;
      const step = this.activeStep;
      const { noun, notice } = aiBuildBatchStep(step);
      try {
        await this.reloadContent(); // 別の画面で書いた台詞を上書きしないよう、今の下書きから選ぶ
      } catch (e) {
        showApiError(e);
        return;
      }
      const targets = this.batchTargets();
      if (this.busy || !targets.length) return;
      const note = notice(targets, { language: this.translationLanguage });
      const text = this.chatInput.trim();
      const message = [
        t("aiBuild.batch.confirm", { noun, count: targets.length }),
        t("aiBuild.batch.request", { text: text || t("aiBuild.batch.noRequest") }),
        t("aiBuild.batch.references", { count: this.selectedRefs.size }),
        ...(note ? [note] : []),
        t("aiBuild.batch.continue"),
      ].join("\n");
      if (!confirm(message)) return;
      AiBuildJob.runDraftAll(this.jobSpec("one_shot", text), {
        noun,
        targets: targets.map((entry) => ({ sceneId: entry.scene.id, label: entry.label })),
      });
    }

    // シーンごとの工程の、シーンの選択(切り替えると、そのシーンの会話と内容に描き直す)
    sceneSelect() {
      const box = document.createElement("div");
      box.className = "ab-scene-select";
      const entries = this.sceneEntries();
      box.innerHTML = entries.length
        ? `<label for="ab_scene">${escapeHtml(t("aiBuild.scene"))}</label>
           <select id="ab_scene" ${this.busy ? "disabled" : ""}>${entries
             .map((e) => `<option value="${escapeAttr(e.scene.id)}" ${e.scene.id === this.sceneId ? "selected" : ""}>${escapeHtml(e.label)}</option>`)
             .join("")}</select>`
        : `<span class="field-hint">${escapeHtml(t("aiBuild.noScenes"))}</span>`;
      const select = box.querySelector("#ab_scene");
      if (select) {
        select.addEventListener("change", async () => {
          // Scenesの工程は右側を描き直さないので、入力は残る
          if (this.activeStep !== "scenes" && !UnsavedInput.confirmLeave("tab")) {
            select.value = this.sceneId;
            return;
          }
          this.sceneId = select.value;
          try {
            await this.reloadMessages();
          } catch (e) {
            showApiError(e);
          }
          const editor = this.embeddedEditor();
          if (this.activeStep === "scenes" && editor) {
            // 右側はすべてのシーンの一覧なので、描き直さずに(未保存の入力を保って)選んだシーンを見せる
            editor.showSynopsisScene(this.sceneId);
            this.refreshChat();
            return;
          }
          this.render();
        });
      }
      return box;
    }

    messagesHtml() {
      const items = this.messages.map((m) => {
        const text = escapeHtml(m.text || "").replace(/\n/g, "<br>");
        const modeLabel = escapeHtml(m.mode === "one_shot" ? t("aiBuild.mode.oneShotBadge") : t("aiBuild.mode.dialogue"));
        if (m.role === "user") {
          return `<div class="ab-msg ab-msg--user"><span class="ab-badge">${modeLabel}</span>${text || `<span class="field-hint">${escapeHtml(t("aiBuild.noRequest"))}</span>`}</div>`;
        }
        const list = (title, arr) =>
          arr && arr.length ? `<div class="ab-msg-list"><b>${escapeHtml(title)}</b><ul>${arr.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>` : "";
        const evidence =
          m.evidence && m.evidence.length
            ? `<details><summary>${escapeHtml(t("aiBuild.evidence", { count: m.evidence.length }))}</summary>${m.evidence
                .map(
                  (e) => `<div class="ab-evidence"><span class="ab-evidence-target">${escapeHtml(e.target || "")}</span> ${escapeHtml(e.source || "")}
                    ${e.quote ? `<div class="ab-evidence-quote">“${escapeHtml(e.quote)}”</div>` : ""}</div>`
                )
                .join("")}</details>`
            : "";
        return `<div class="ab-msg ab-msg--assistant">
            ${text}
            ${this.proposalHtml(m)}${list(t("aiBuild.questions"), m.questions)}${list(t("reconcile.warnings"), m.warnings)}${evidence}
          </div>`;
      });
      return (
        items.join("") ||
        `<p class="field-hint">${escapeHtml(t("aiBuild.noMessages"))}</p>`
      );
    }

    // 提案(変わる項目だけを表示する)と、Apply・Undo
    proposalHtml(m) {
      if (!m.proposal) return "";
      const busy = this.busy ? "disabled" : "";
      const isProposal = m.step === "proposal";
      const fields = !isProposal
        ? (m.changed_fields || []).map((c) => `<li>${escapeHtml(c)}</li>`).join("") + this.worldDetailsHtml(m.proposal)
        : (m.changed_fields || [])
        .map((field) => {
          const label = proposalFieldLabel(field);
          const value = m.proposal[field];
          if (field === "characters") {
            const rows = (value || []).map((c) => `<li>${escapeHtml(c.name || t("common.noName"))}: ${escapeHtml(c.description || "")}</li>`).join("");
            return `<li><b>${escapeHtml(label)}</b>${rows ? `<ul>${rows}</ul>` : ` <span class="field-hint">${escapeHtml(t("aiBuild.cleared"))}</span>`}</li>`;
          }
          return `<li><b>${escapeHtml(label)}</b>: ${value ? escapeHtml(value).replace(/\n/g, "<br>") : `<span class="field-hint">${escapeHtml(t("aiBuild.cleared"))}</span>`}</li>`;
        })
        .join("");
      const button =
        m.proposal_status === "pending"
          ? `<button type="button" class="btn btn-primary" data-apply="${m.id}" ${busy}>${iconLabel("check", escapeHtml(t("common.button.apply")))}</button>`
          : m.proposal_status === "applied"
            ? `<button type="button" class="btn" data-undo="${m.id}" ${busy}>${iconLabel("undo", escapeHtml(t("aiBuild.undo")))}</button>`
            : "";
      return `<div class="ab-proposal">
          <div class="ab-proposal-head">${escapeHtml(t("aiBuild.proposal"))} <span class="dataset-badge">${escapeHtml(aiBuildStatusLabel(m.proposal_status))}</span>
            ${m.mode === "one_shot" && isProposal ? `<span class="field-hint">${escapeHtml(t("aiBuild.replaceAll"))}</span>` : ""} ${button}</div>
          <ul>${fields}</ul>
        </div>`;
    }

    // 人物の工程の提案の中身(折りたたみ)
    worldDetailsHtml(proposal) {
      const rows = [];
      for (const c of proposal.characters || []) {
        const facts = [c.gender, c.age, c.first_person && t("aiBuild.fact.firstPerson", { value: c.first_person }), c.tone && t("aiBuild.fact.tone", { value: c.tone })].filter(Boolean);
        const traits = (c.characteristics || [])
          .map((ch) => `${ch.item}: ${(ch.features || []).map((f) => (f.value ? `${f.item}=${f.value}` : f.item)).join("、")}`)
          .join(" / ");
        rows.push(`<li><b>${escapeHtml(c.name)}</b> ${escapeHtml(facts.join(" · "))}${traits ? `<div class="field-hint">${escapeHtml(traits)}</div>` : ""}</li>`);
      }
      for (const g of proposal.groups || []) {
        rows.push(`<li><b>${escapeHtml(g.name)}</b>${g.kind ? `(${escapeHtml(g.kind)})` : ""}: ${escapeHtml((g.members || []).join("、"))}</li>`);
      }
      for (const r of proposal.relationships || []) {
        const extra = [r.form_of_address && t("aiBuild.fact.formOfAddress", { value: r.form_of_address }), r.tone && t("aiBuild.fact.tone", { value: r.tone })].filter(Boolean).join(" · ");
        rows.push(`<li>${escapeHtml(r.source)} → ${escapeHtml(r.target)}: <b>${escapeHtml(r.label)}</b> ${escapeHtml(extra)}</li>`);
      }
      const billing = { lead: t("cast.billing.lead"), supporting: t("cast.billing.supporting"), minor: t("cast.billing.minor") };
      for (const c of proposal.casts || []) {
        const facts = [billing[c.billing] || c.billing, c.performance_title, c.voice_gender, c.language, c.accent, c.pace && t("aiBuild.fact.pace", { value: c.pace })].filter(Boolean);
        const voice = c.voice_id ? `<div>${escapeHtml(t("aiBuild.fact.voice", { value: c.voice_id }))}${c.voice_reason ? ` <span class="field-hint">${escapeHtml(c.voice_reason)}</span>` : ""}</div>` : "";
        rows.push(`<li><b>${escapeHtml(c.character)}</b> ${escapeHtml(facts.join(" · "))}${c.performance_description ? `<div class="field-hint">${escapeHtml(c.performance_description)}</div>` : ""}${voice}</li>`);
      }
      if (proposal.synopsis) {
        rows.push(`<li><b>${escapeHtml(t("reconcile.workSynopsis"))}</b><div>${escapeHtml(proposal.synopsis).replace(/\n/g, "<br>")}</div></li>`);
      }
      for (const a of proposal.acts || []) {
        const synopsis = a.synopsis ? `<div>${escapeHtml(a.synopsis).replace(/\n/g, "<br>")}</div>` : "";
        rows.push(`<li><b>${escapeHtml(t("common.act", { act: a.number }))}</b>${a.title ? `: ${escapeHtml(a.title)}` : ""}${synopsis}</li>`);
      }
      for (const sc of proposal.scenes || []) {
        const synopsis = sc.synopsis ? `<div>${escapeHtml(sc.synopsis).replace(/\n/g, "<br>")}</div>` : "";
        rows.push(`<li><b>${escapeHtml(t("common.actScene", { act: sc.act, scene: sc.scene }))}</b>${sc.title ? `: ${escapeHtml(sc.title)}` : ""}${synopsis}</li>`);
      }
      if ((proposal.dialogues || []).length) {
        const rows = proposal.dialogues
          .map((d) => {
            const facts = [d.action, d.style, d.emotion, d.pace, d.dynamics, d.pause_after && `pause: ${d.pause_after}`].filter(Boolean);
            return `<li><b>${escapeHtml(String(d.number))}.</b> ${escapeHtml(d.text || "")}${
              facts.length ? `<div class="field-hint">${escapeHtml(facts.join(" · "))}</div>` : ""
            }</li>`;
          })
          .join("");
        return `<details open><summary>${escapeHtml(t("aiBuild.proposedDirection"))}</summary><ul>${rows}</ul></details>`;
      }
      if (proposal.language && (proposal.lines || []).length) {
        const lines = proposal.lines
          .map((l) => `<li><b>${escapeHtml(String(l.number))}.</b> ${escapeHtml(l.translated_text)}<div class="field-hint">${escapeHtml(l.source || "")}</div></li>`)
          .join("");
        return `<details open><summary>${escapeHtml(t("aiBuild.proposedTranslation", { language: proposal.language }))}</summary><ul>${lines}</ul></details>`;
      }
      if ((proposal.lines || []).length) {
        const lines = proposal.lines.map((l) => `<li><b>${escapeHtml(l.speaker)}</b>: ${escapeHtml(l.text)}</li>`).join("");
        return `<details open><summary>${escapeHtml(t("aiBuild.proposedLines"))}</summary><ol>${lines}</ol></details>`;
      }
      return rows.length ? `<details><summary>${escapeHtml(t("aiBuild.proposalDetails"))}</summary><ul>${rows.join("")}</ul></details>` : "";
    }

    wire(body) {
      body.querySelectorAll(".panel-tab[data-step]").forEach((btn) =>
        btn.addEventListener("click", async () => {
          this.activeStep = btn.dataset.step;
          try {
            await this.reloadMessages();
          } catch (e) {
            showApiError(e);
          }
          this.render();
        })
      );
      body.querySelectorAll("input[name=ab_mode]").forEach((radio) =>
        radio.addEventListener("change", () => {
          this.chatInput = body.querySelector("#ab_input").value;
          this.mode = radio.value;
          this.refreshChat();
        })
      );
      body.querySelectorAll("input[data-ref]").forEach((box) =>
        box.addEventListener("change", () => {
          if (box.checked) this.selectedRefs.add(box.dataset.ref);
          else this.selectedRefs.delete(box.dataset.ref);
        })
      );
      const input = body.querySelector("#ab_input");
      input.addEventListener("input", () => (this.chatInput = input.value));
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && ev.ctrlKey) this.send();
      });
      body.querySelector("#ab_send").addEventListener("click", () => this.send());
      body.querySelector("#ab_clear").addEventListener("click", () => this.clear());
      body.querySelectorAll("[data-apply]").forEach((btn) =>
        btn.addEventListener("click", () => this.proposalAction(Number(btn.dataset.apply), "apply"))
      );
      body.querySelectorAll("[data-undo]").forEach((btn) =>
        btn.addEventListener("click", () => this.proposalAction(Number(btn.dataset.undo), "undo"))
      );
    }

    async send() {
      if (this.busy) return;
      const text = this.chatInput.trim();
      if (this.mode === "dialogue" && !text) {
        showToast(t("aiBuild.enterMessage"), "error");
        return;
      }
      if (this.blockedByUnsaved()) return;
      const stepLabel = this.step() ? this.step().label : "";
      this.chatInput = "";
      const started = await AiBuildJob.runSend(this.jobSpec(this.mode, text), {
        sceneId: this.perScene() ? this.sceneId : null,
        label: () => t("aiBuild.thinking", { step: stepLabel }),
      });
      if (!started) this.chatInput = text;
      this.refreshChat();
    }

    async clear() {
      const step = this.step();
      const scene = this.perScene() ? this.sceneEntries().find((e) => e.scene.id === this.sceneId) : null;
      const target = `${step ? step.label : ""}${scene ? ` (${scene.label})` : ""}`;
      if (!confirm(t("aiBuild.confirmClear", { target }))) return;
      try {
        const params = this.messageParams();
        await apiFetch(`/projects/${this.projectId}/ai-build/${this.activeStep}/messages?${params}`, { method: "DELETE" });
        await this.reloadMessages();
        this.refreshChat();
      } catch (e) {
        showApiError(e);
      }
    }

    async proposalAction(messageId, action) {
      if (this.busy) return;
      if (
        this.perScene() && SceneEdits.has(this.editStep(), this.sceneId)
          ? !confirm(t("aiBuild.confirmDiscardUnsaved"))
          : !UnsavedInput.confirmLeave("tab")
      ) {
        return;
      }
      let changed = false;
      this.busy = action === "apply" ? t("aiBuild.applying") : t("aiBuild.undoing");
      this.refreshChat();
      try {
        const message = await apiFetch(`/projects/${this.projectId}/ai-build/messages/${messageId}/${action}`, {
          method: "POST",
          bodyObj: { draft_id: this.draft.draftId },
        });
        // Send to All Scenesの結果の一覧にも反映する(古いままだと「すべて反映」が反映済みの提案で断られて止まる)
        const collected = this.sendAllResult && this.sendAllResult.items.find((i) => i.message.id === messageId);
        if (collected) collected.message = message;
        changed = true;
        if (this.perScene()) SceneEdits.discard(this.editStep(), this.sceneId);
        this.draft.noteChange();
        await this.reloadContent();
        await this.reloadMessages();
        showToast(
          action === "apply" ? t("aiBuild.applied") : t("aiBuild.undone"),
          "ok"
        );
      } catch (e) {
        showApiError(e);
      } finally {
        this.busy = null;
        if (changed) this.render();
        else this.refreshChat(); // 断られたら、右側の入力を残す
      }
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
        this.dispatchEvent(new CustomEvent("ai-build-saved", { bubbles: true }));
        await this.reloadContent();
        this.render();
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
