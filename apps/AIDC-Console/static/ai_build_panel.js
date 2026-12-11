"use strict";
/*
 * <ai-build-panel> — Edit > AI Editor が開く、生成AIと相談しながら作品を作るパネル(docs/architecture.md 10節。
 * QIDMのBuild Domain from Referencesと同じ構成)。Treeで選んだ作品が対象。
 * - 左側: 参照する資料(Dataset)と、チャット。チャットは右側で開いている工程(タブ)に結び付き、相談相手のエージェントと
 *   タスクは工程で決まる(サーバーの対応表 GET .../ai-build/steps)。モードは「対話」と「ワンショット下書き」
 * - 右側: 工程のタブ(まだ用意していない工程は選べない)と、その工程の内容(Proposalは企画書のフォーム、Characters・Groups・
 *   Relationshipsは人物パネルの該当タブ、Synopsis・ScenesはDramaturgy Editorの埋め込み専用の表示(作品と幕のあらすじ・
 *   シーンの題とあらすじ)、Script・Direction(シーンごとの工程)は上でシーンを選び、そのシーンの台詞・演出付きの原稿
 *   (Dramaturgy Editorの埋め込み専用のscript・direction)、
 *   Casting(配役と声)はDramaturgy EditorのCastsタブを埋め込む。どれも直接直してSaveできる)
 * - シーンごとの工程(steps[].per_scene)は、会話・送信・Clearを選んだシーンに結び付ける
 * - Draft All Scenes(Script)・Draft All Directions(Direction): まだ書いていないシーンを順に、1シーンずつワンショットで書かせて、できるごとに下書きへ
 *   反映する(Scriptでは、次のシーンに前の台詞の終わりを渡すため)。
 * - Save All(Script・Direction): Saveしていない入力を、すべてのシーンまとめて下書きに保存する(入力はシーン・タブを切り替えても残る。
 *   scene_edits.js)。Scenes・Scriptには、シーンと台詞のCSV、Directionには演出付きの原稿のCSVの書き出し・取り込みも置く(script_csv.js)
 * - 生成AIの提案は会話の中に出し、Applyで編集用の下書きに重ねる(Undoで戻す)。確定はヘッダーのSave Version
 * 編集用の下書きは、Dramaturgy Editor・人物パネルと共通(editor_draft.jsのEditorDraft)。
 * apiFetch/showToast/showApiError/escapeHtml/escapeAttr/EditorDraft/ProposalForm/ScriptCsv/SceneEdits/PROPOSAL_FIELD_LABELSをグローバル利用する。
 */

const AI_BUILD_MODES = [
  ["dialogue", "Dialogue", "相談しながら、必要なときだけ変える項目を提案します"],
  ["one_shot", "One-shot Draft", "要望・資料・今の内容から、工程の内容を丸ごと提案します(Applyすると丸ごと置き換わります)"],
];
// 人物パネル(character_editor_panel.js)のタブをそのまま右側に埋め込む工程(工程のkey=人物パネルのタブ)
const AI_BUILD_WORLD_STEPS = ["characters", "groups", "relationships"];
// Dramaturgy Editorのタブを右側に埋め込む工程(工程のkey → Dramaturgy Editorのタブ)
const AI_BUILD_DRAMATURGY_TABS = {
  synopsis: "synopsis",
  scenes: "scene_synopsis",
  casting: "casts",
  script: "script",
  direction: "direction",
};
// ワンショット下書きの案内(工程ごと。無い工程はAI_BUILD_MODESの案内)
const AI_BUILD_UPDATE_ONLY_HINT = "要望・資料・今の内容から、この工程の内容を1回で提案します(追加と更新だけで、削除はしません)";
const AI_BUILD_ONE_SHOT_HINTS = {
  characters: AI_BUILD_UPDATE_ONLY_HINT,
  groups: AI_BUILD_UPDATE_ONLY_HINT,
  relationships: AI_BUILD_UPDATE_ONLY_HINT,
  synopsis: "要望・資料・今の内容から、作品と今ある幕のあらすじを1回で提案します(幕は増やしも減らしもしません)",
  scenes: "要望・資料・今の内容から、今あるシーンの題・あらすじを1回で提案します(シーンは増やしも減らしもしません)",
  casting: AI_BUILD_UPDATE_ONLY_HINT,
  script: "要望・資料・今の内容から、選んだシーンの台詞の全体を1回で提案します(Applyすると台詞が丸ごと置き換わります)",
  direction: "要望・資料・今の内容から、選んだシーンのすべての台詞の演出を1回で提案します(台詞の文言は変えません。訳文はScenesタブのTranslationで作ります)",
};
// Draft All Scenesのある工程。どちらも、書いてあるシーンは上書きしない
const AI_BUILD_BATCH_STEPS = {
  script: {
    noun: "台詞",
    button: "Draft All Scenes",
    target: (scene) => !SceneEdits.lines(scene).length && !(scene.elements || []).length,
    // 始める前に知らせること(対象のシーンの一覧から)
    notice: (targets) => {
      const count = targets.filter(({ scene }) => !scene.synopsis).length;
      return count ? `あらすじの無いシーンが${count}あります(Scenesの工程で先に書くことをお勧めします)。` : "";
    },
  },
  direction: {
    noun: "演出",
    button: "Draft All Directions",
    target: (scene) => SceneEdits.lines(scene).length > 0 && !SceneEdits.dialogues(scene).size,
    notice: () => "演出を付けたシーンの台詞は、Scriptの工程の生成AIでは書き換えられなくなります(手で直すか、Clear Directionで演出を消せます)。",
  },
};
// Draft All Scenes: 続けてこの数だけ失敗したら止める(利用の上限・接続先の不調等、次も失敗する見込みが高い)
const AI_BUILD_BATCH_MAX_FAILURES = 3;
const AI_BUILD_STATUS_LABELS = { pending: "未反映", applied: "反映済み", undone: "取り消し済み" };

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
      this.busy = null; // 生成AIの応答待ち等の説明(null=待っていない)
      this.chatInput = "";
      this.batch = null; // Draft All Scenesの進行中の状態({stop})
      this.batchResult = null; // 直前のDraft All Scenesの結果({step, done, total, stopped, failures, warnings})
    }

    connectedCallback() {
      this.innerHTML = `
        <div class="panel-header" id="ab-header"></div>
        <div class="panel-body ab-body" id="ab-body"><p class="placeholder">読み込んでいます…</p></div>
      `;
    }

    async load(projectId, dramaturgyId) {
      this.projectId = projectId;
      this.dramaturgyId = dramaturgyId;
      this.draft = new EditorDraft(projectId);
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
        await this.reloadContent();
        await this.reloadMessages();
      } catch (e) {
        showApiError(e);
      }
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
          .map((scene, i) => ({ act, scene, label: `Act ${a + 1} · Scene ${i + 1}${scene.title ? ` ${scene.title}` : ""}` }))
      );
    }

    // 会話を読む・消すときの条件(シーンごとの工程では、選んだシーン)
    messageParams() {
      const params = new URLSearchParams({ dramaturgy_id: this.dramaturgyId });
      if (this.perScene() && this.sceneId) params.set("scene_id", this.sceneId);
      return params;
    }

    perScene() {
      const step = this.step();
      return !!(step && step.per_scene);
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
      return agents.length ? `${agents[0].name}(${step.role_name})` : `${step.role_name}(プロジェクトの既定)`;
    }

    // パネル全体を描く(作品の内容が変わったとき・工程を切り替えたとき)。右側のフォームも描き直すので、Saveしていない入力は消える
    render() {
      this.renderHeader();
      const body = this.querySelector("#ab-body");
      if (!this.dramaturgy) {
        body.innerHTML = `<p class="placeholder">作品が見つかりません(下書きで削除された可能性があります)。</p>`;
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
              ${s.available && !busy ? "" : "disabled"} title="${s.available ? "" : "準備中"}">${escapeHtml(s.label)}</button>`
        )
        .join("");
      const modes = AI_BUILD_MODES.map(
        ([key, label]) =>
          `<label class="ab-mode"><input type="radio" name="ab_mode" value="${key}" ${this.mode === key ? "checked" : ""} ${busy ? "disabled" : ""}> ${label}</label>`
      ).join("");
      const modeHint =
        (this.mode === "one_shot" && AI_BUILD_ONE_SHOT_HINTS[this.activeStep]) ||
        (AI_BUILD_MODES.find(([key]) => key === this.mode) || [])[2] ||
        "";
      const placeholder =
        this.mode === "one_shot" ? "要望(任意。空でも、今の内容と資料から作ります)" : "相談・質問・指示(Ctrl+Enterで送信)";
      left.innerHTML = `
        <div class="ab-refs">
          <div class="panel-section-title mt-0">References</div>
          <div class="ab-ref-list">${this.referenceListHtml()}</div>
        </div>
        <div class="ab-chat">
          <div class="panel-section-title mt-0">Chat</div>
          <div class="ab-modes">${modes}</div>
          <div class="field-hint">${escapeHtml(modeHint)}</div>
          ${step ? `<div class="field-hint">相談相手: <b>${escapeHtml(this.partnerLabel(step))}</b> · タスク: ${escapeHtml(step.task_code)} · 工程: ${escapeHtml(step.label)}</div>` : ""}
          <div class="ab-messages" id="ab-messages">${this.messagesHtml()}</div>
          ${busy ? `<div class="field-hint ab-busy">${escapeHtml(this.busy)}</div>` : ""}
          <textarea id="ab_input" rows="3" placeholder="${escapeAttr(placeholder)}" ${busy || !step ? "disabled" : ""}>${escapeHtml(this.chatInput)}</textarea>
          <div class="panel-actions">
            <button type="button" class="btn" id="ab_clear" ${busy || !step ? "disabled" : ""}>${iconLabel("clear", "Clear")}</button>
            <button type="button" class="btn btn-primary" id="ab_send" ${busy || !step ? "disabled" : ""}>${iconLabel("send", "Send")}</button>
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
          <span class="panel-header-title">AI Editor — ${escapeHtml(title)}</span>
          <div class="panel-header-actions">
            <span class="panel-header-version">${escapeHtml(this.draft ? this.draft.versionLabel() : "")}</span>
            <button type="button" class="${this.draft ? this.draft.versionButtonClass() : "btn"}" id="ab_save_version" ${this.busy ? "disabled" : ""}>${iconLabel("version", "Save Version")}</button>
          </div>
        </div>
      `;
      header.querySelector("#ab_save_version").addEventListener("click", () => this.saveVersion());
    }

    referenceListHtml() {
      if (!this.datasets.length) {
        return `<p class="field-hint">資料がありません(Project OverviewのDatasetタブで追加できます)。</p>`;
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
      if (["scenes", "script", "direction"].includes(this.activeStep)) {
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
            this.drawSceneTools(); // まだ書いていないシーンの数
          } catch (e) {
            showApiError(e);
          }
        });
        panel.addEventListener("scene-edits-changed", () => this.drawSceneTools()); // 未保存のシーンの数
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
              showToast("下書きに保存しました(Save Versionで確定)", "ok");
              this.render();
            } catch (e) {
              showApiError(e);
            }
          },
        }).render(this.dramaturgy.proposal);
        return;
      }
      view.innerHTML = `<p class="placeholder">この工程はまだ用意していません。</p>`;
    }

    // 全シーンへの操作(Script・DirectionのDraft All Scenes/DirectionsとSave All、CSV)と、一括の下書きの結果
    drawSceneTools() {
      const entries = this.sceneEntries();
      const sceneSelect = this.querySelector("#ab_scene");
      if (sceneSelect) {
        sceneSelect.disabled = !!this.busy; // 生成の途中でシーンを切り替えさせない
        const labels = new Map(entries.map((e) => [e.scene.id, e.label]));
        for (const option of sceneSelect.options) {
          const label = labels.get(option.value) || option.textContent;
          option.textContent = SceneEdits.has(this.activeStep, option.value) ? `● ${label}(未保存)` : label;
        }
      }
      const tools = this.querySelector("#ab-scene-tools");
      if (!tools) return;
      const batchStep = AI_BUILD_BATCH_STEPS[this.activeStep];
      const csvKind = this.activeStep === "direction" ? "direction" : "script"; // Directionは演出付きの原稿、ほかは題・あらすじと台詞
      const targets = this.batchTargets().length;
      const unsaved = SceneEdits.count(this.dramaturgyId);
      const r = this.batchResult && this.batchResult.step === this.activeStep ? this.batchResult : null;
      const list = (title, items) =>
        items.length ? `<div>${title}</div><ul>${items.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul>` : "";
      const batchButtons = () =>
        this.batch
          ? `<button type="button" class="btn" id="ab_batch_stop" ${this.batch.stop ? "disabled" : ""}>${iconLabel("stop", "Stop")}</button>`
          : `<button type="button" class="btn btn-primary" id="ab_batch" ${targets && !this.busy ? "" : "disabled"}
              title="${batchStep.noun}の無いシーンを、1シーンずつ順に書いて下書きに保存します(左の入力欄の要望と、選んだ資料を使います)">${iconLabel("ai_all", batchStep.button)}</button>
            <button type="button" class="btn btn-primary" id="ab_save_all" ${unsaved && !this.busy ? "" : "disabled"}
              title="Saveしていない台詞・演出の入力を、すべてのシーンまとめて下書きに保存します">${iconLabel("save", `Save All${unsaved ? ` (${unsaved})` : ""}`)}</button>`;
      tools.innerHTML = `
        ${batchStep ? batchButtons() : ""}
        ${ScriptCsv.buttonsHtml(!entries.length || !!this.busy, csvKind)}
        ${this.activeStep === "script" ? ScriptCsv.pdfButtonHtml(!entries.length || !!this.busy) : ""}
        ${
          batchStep
            ? `<span class="field-hint">${batchStep.noun}の無いシーン: ${targets}/${entries.length} ·
                ${unsaved ? `<b class="ab-unsaved">未保存: ${unsaved}シーン</b>` : "すべて下書きに保存済み"}</span>`
            : ""
        }
        ${
          r
            ? `<div class="ab-batch-result"><b>${r.stopped ? "途中で止めました" : "終わりました"}: ${r.done}/${r.total}シーンを下書きに保存しました(シーンごとのSaveは要りません)</b>
                ${list(`書けなかったシーン(もう一度${AI_BUILD_BATCH_STEPS[r.step].button}を押すと、残りを書きます)`, r.failures)}${list("注意", r.warnings)}</div>`
            : ""
        }`;
      ScriptCsv.wire(tools, {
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
      const start = tools.querySelector("#ab_batch");
      if (start) start.addEventListener("click", () => this.draftAllScenes());
      const saveAll = tools.querySelector("#ab_save_all");
      if (saveAll) saveAll.addEventListener("click", () => this.saveAll());
      const stop = tools.querySelector("#ab_batch_stop");
      if (stop) {
        stop.addEventListener("click", () => {
          this.batch.stop = true;
          this.busy = "今のシーンが終わったら止めます…";
          this.refreshChat();
        });
      }
    }

    // Saveしていない入力を、すべてのシーンまとめて下書きに保存する
    async saveAll() {
      if (this.busy) return;
      this.busy = "下書きに保存しています…";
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
      const batchStep = AI_BUILD_BATCH_STEPS[this.activeStep];
      return batchStep ? this.sceneEntries().filter(({ scene }) => batchStep.target(scene)) : [];
    }

    // まだ書いていないシーンを順に、1シーンずつワンショットで書かせて下書きに反映する(1シーンに1回の呼び出しなので、応答の長さの
    // 上限はシーンごと)。失敗したシーンは飛ばす。設定の誤り(400等)・接続の失敗・続けての失敗では止める
    async draftAllScenes() {
      if (this.busy) return;
      const unsaved = SceneEdits.count(this.dramaturgyId);
      if (unsaved) {
        showToast(`Saveしていない入力が${unsaved}シーンにあります。先にSave Allで保存してください`, "error");
        return;
      }
      const step = this.activeStep;
      const { noun, notice } = AI_BUILD_BATCH_STEPS[step];
      try {
        await this.reloadContent(); // 別の画面で書いた台詞を上書きしないよう、今の下書きから選ぶ
      } catch (e) {
        showApiError(e);
        return;
      }
      const targets = this.batchTargets();
      if (this.busy || !targets.length) return;
      const note = notice(targets);
      const text = this.chatInput.trim();
      const message =
        `${noun}の無い${targets.length}シーンを順に書き、できるごとに下書きへ保存します(生成AIを${targets.length}回呼び、課金を伴うことがあります)。\n` +
        `要望: ${text || "(なし。左の入力欄に書くと、全シーンに使います)"}\n参照する資料: ${this.selectedRefs.size}件` +
        (note ? `\n${note}` : "") +
        "\nよろしいですか?";
      if (!confirm(message)) return;
      const batch = (this.batch = { stop: false });
      const result = { step, done: 0, total: targets.length, stopped: false, failures: [], warnings: [] };
      this.batchResult = null;
      const references = [...this.selectedRefs];
      const view = this.querySelector("#ab-view > dramaturgy-editor-panel");
      if (view) view.inert = true; // 反映の途中の下書きに、古い内容をSaveさせない
      let failuresInRow = 0;
      for (const [i, entry] of targets.entries()) {
        if (batch.stop || !this.isConnected) {
          result.stopped = true;
          break;
        }
        const working = `${noun}を書いています… ${i + 1}/${targets.length}: ${entry.label}`;
        this.busy = working;
        this.refreshChat();
        try {
          // 生成AIの上限(429)なら待って同じシーンを送り直す(失敗の数には数えない)
          const reply = await withRateLimitRetry(
            () =>
              apiFetch(`/projects/${this.projectId}/ai-build/${step}/messages`, {
                method: "POST",
                bodyObj: {
                  draft_id: this.draft.draftId,
                  dramaturgy_id: this.dramaturgyId,
                  scene_id: entry.scene.id,
                  mode: "one_shot",
                  text,
                  reference_file_ids: references,
                },
              }),
            (left) => {
              this.busy = `${working}(生成AIの上限のため待っています… あと${left}秒)`;
              this.refreshChat();
            },
            () => batch.stop || !this.isConnected
          );
          this.busy = working;
          if (!this.isConnected) return; // 別のパネルに移った(提案は会話に残り、後からApplyできる)
          result.warnings.push(...(reply.warnings || []).map((w) => `${entry.label}: ${w}`));
          if (!reply.proposal) throw new ApiError(502, `反映できる${noun}がありませんでした`);
          await apiFetch(`/projects/${this.projectId}/ai-build/messages/${reply.id}/apply`, {
            method: "POST",
            bodyObj: { draft_id: this.draft.draftId },
          });
          this.draft.noteChange();
          result.done += 1;
          failuresInRow = 0;
        } catch (e) {
          result.failures.push(`${entry.label}: ${e.detail || e.message}`);
          failuresInRow += 1;
          if ((e.status !== 502 && e.status !== 429) || e.limit === "rpd" || failuresInRow >= AI_BUILD_BATCH_MAX_FAILURES) {
            result.stopped = i + 1 < targets.length;
            break;
          }
        }
      }
      this.batch = null;
      this.busy = null;
      if (!this.isConnected) return;
      this.batchResult = result;
      try {
        await this.reloadContent();
        await this.reloadMessages();
      } catch (e) {
        showApiError(e);
      }
      this.render();
      showToast(`${result.done}/${result.total}シーンの${noun}を下書きに保存しました(Save Versionで確定)`, result.failures.length ? "warn" : "ok");
    }

    // シーンごとの工程の、シーンの選択(切り替えると、そのシーンの会話と内容に描き直す)
    sceneSelect() {
      const box = document.createElement("div");
      box.className = "ab-scene-select";
      const entries = this.sceneEntries();
      box.innerHTML = entries.length
        ? `<label for="ab_scene">Scene</label>
           <select id="ab_scene" ${this.busy ? "disabled" : ""}>${entries
             .map((e) => `<option value="${escapeAttr(e.scene.id)}" ${e.scene.id === this.sceneId ? "selected" : ""}>${escapeHtml(e.label)}</option>`)
             .join("")}</select>`
        : `<span class="field-hint">シーンがありません(Scenesの工程のInsert Scene・Dramaturgy EditorのScenesタブ・LocationsタブのMake Scenesで作れます)。</span>`;
      const select = box.querySelector("#ab_scene");
      if (select) {
        select.addEventListener("change", async () => {
          this.sceneId = select.value;
          try {
            await this.reloadMessages();
          } catch (e) {
            showApiError(e);
          }
          this.render();
        });
      }
      return box;
    }

    messagesHtml() {
      const items = this.messages.map((m) => {
        const text = escapeHtml(m.text || "").replace(/\n/g, "<br>");
        const modeLabel = m.mode === "one_shot" ? "One-shot" : "Dialogue";
        if (m.role === "user") {
          return `<div class="ab-msg ab-msg--user"><span class="ab-badge">${modeLabel}</span>${text || `<span class="field-hint">(要望なし)</span>`}</div>`;
        }
        const list = (title, arr) =>
          arr && arr.length ? `<div class="ab-msg-list"><b>${title}</b><ul>${arr.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul></div>` : "";
        const evidence =
          m.evidence && m.evidence.length
            ? `<details><summary>Evidence (${m.evidence.length})</summary>${m.evidence
                .map(
                  (e) => `<div class="ab-evidence"><span class="ab-evidence-target">${escapeHtml(e.target || "")}</span> ${escapeHtml(e.source || "")}
                    ${e.quote ? `<div class="ab-evidence-quote">“${escapeHtml(e.quote)}”</div>` : ""}</div>`
                )
                .join("")}</details>`
            : "";
        return `<div class="ab-msg ab-msg--assistant">
            ${text}
            ${this.proposalHtml(m)}${list("確認したいこと", m.questions)}${list("注意", m.warnings)}${evidence}
          </div>`;
      });
      return (
        items.join("") ||
        `<p class="field-hint">この工程の会話はまだありません。「Dialogue」で相談するか、「One-shot Draft」で下書きを作らせてください。</p>`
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
          const label = PROPOSAL_FIELD_LABELS[field] || field;
          const value = m.proposal[field];
          if (field === "characters") {
            const rows = (value || []).map((c) => `<li>${escapeHtml(c.name || "(No Name)")}: ${escapeHtml(c.description || "")}</li>`).join("");
            return `<li><b>${label}</b>${rows ? `<ul>${rows}</ul>` : ` <span class="field-hint">(空にする)</span>`}</li>`;
          }
          return `<li><b>${label}</b>: ${value ? escapeHtml(value).replace(/\n/g, "<br>") : `<span class="field-hint">(空にする)</span>`}</li>`;
        })
        .join("");
      const button =
        m.proposal_status === "pending"
          ? `<button type="button" class="btn btn-primary" data-apply="${m.id}" ${busy}>${iconLabel("check", "Apply")}</button>`
          : m.proposal_status === "applied"
            ? `<button type="button" class="btn" data-undo="${m.id}" ${busy}>${iconLabel("undo", "Undo")}</button>`
            : "";
      return `<div class="ab-proposal">
          <div class="ab-proposal-head">Proposal <span class="dataset-badge">${AI_BUILD_STATUS_LABELS[m.proposal_status] || ""}</span>
            ${m.mode === "one_shot" && isProposal ? `<span class="field-hint">丸ごと置き換え</span>` : ""} ${button}</div>
          <ul>${fields}</ul>
        </div>`;
    }

    // 人物の工程の提案の中身(折りたたみ)
    worldDetailsHtml(proposal) {
      const rows = [];
      for (const c of proposal.characters || []) {
        const facts = [c.gender, c.age, c.first_person && `一人称: ${c.first_person}`, c.tone && `口調: ${c.tone}`].filter(Boolean);
        const traits = (c.characteristics || [])
          .map((ch) => `${ch.item}: ${(ch.features || []).map((f) => (f.value ? `${f.item}=${f.value}` : f.item)).join("、")}`)
          .join(" / ");
        rows.push(`<li><b>${escapeHtml(c.name)}</b> ${escapeHtml(facts.join("・"))}${traits ? `<div class="field-hint">${escapeHtml(traits)}</div>` : ""}</li>`);
      }
      for (const g of proposal.groups || []) {
        rows.push(`<li><b>${escapeHtml(g.name)}</b>${g.kind ? `(${escapeHtml(g.kind)})` : ""}: ${escapeHtml((g.members || []).join("、"))}</li>`);
      }
      for (const r of proposal.relationships || []) {
        const extra = [r.form_of_address && `呼び方: ${r.form_of_address}`, r.tone && `口調: ${r.tone}`].filter(Boolean).join("・");
        rows.push(`<li>${escapeHtml(r.source)} → ${escapeHtml(r.target)}: <b>${escapeHtml(r.label)}</b> ${escapeHtml(extra)}</li>`);
      }
      const billing = { lead: "主役", supporting: "脇役", minor: "端役" };
      for (const c of proposal.casts || []) {
        const facts = [billing[c.billing] || c.billing, c.performance_title, c.voice_gender, c.language, c.accent, c.pace && `速さ: ${c.pace}`].filter(Boolean);
        const voice = c.voice_id ? `<div>声: ${escapeHtml(c.voice_id)}${c.voice_reason ? ` <span class="field-hint">${escapeHtml(c.voice_reason)}</span>` : ""}</div>` : "";
        rows.push(`<li><b>${escapeHtml(c.character)}</b> ${escapeHtml(facts.join("・"))}${c.performance_description ? `<div class="field-hint">${escapeHtml(c.performance_description)}</div>` : ""}${voice}</li>`);
      }
      if (proposal.synopsis) {
        rows.push(`<li><b>作品全体のあらすじ</b><div>${escapeHtml(proposal.synopsis).replace(/\n/g, "<br>")}</div></li>`);
      }
      for (const a of proposal.acts || []) {
        const synopsis = a.synopsis ? `<div>${escapeHtml(a.synopsis).replace(/\n/g, "<br>")}</div>` : "";
        rows.push(`<li><b>第${escapeHtml(String(a.number))}幕</b>${a.title ? `: ${escapeHtml(a.title)}` : ""}${synopsis}</li>`);
      }
      for (const sc of proposal.scenes || []) {
        const synopsis = sc.synopsis ? `<div>${escapeHtml(sc.synopsis).replace(/\n/g, "<br>")}</div>` : "";
        rows.push(`<li><b>第${escapeHtml(String(sc.act))}幕のシーン${escapeHtml(String(sc.scene))}</b>${sc.title ? `: ${escapeHtml(sc.title)}` : ""}${synopsis}</li>`);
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
        return `<details open><summary>提案の原稿</summary><ul>${rows}</ul></details>`;
      }
      if ((proposal.lines || []).length) {
        const lines = proposal.lines.map((l) => `<li><b>${escapeHtml(l.speaker)}</b>: ${escapeHtml(l.text)}</li>`).join("");
        return `<details open><summary>提案の台詞</summary><ol>${lines}</ol></details>`;
      }
      return rows.length ? `<details><summary>提案の中身</summary><ul>${rows.join("")}</ul></details>` : "";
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
        showToast("発言を入力してください", "error");
        return;
      }
      this.busy = "生成AIが考えています…(手元の生成AIでは数分かかることがあります)";
      this.refreshChat();
      try {
        await apiFetch(`/projects/${this.projectId}/ai-build/${this.activeStep}/messages`, {
          method: "POST",
          bodyObj: {
            draft_id: this.draft.draftId,
            dramaturgy_id: this.dramaturgyId,
            ...(this.perScene() ? { scene_id: this.sceneId } : {}),
            mode: this.mode,
            text,
            reference_file_ids: [...this.selectedRefs],
          },
        });
        this.chatInput = "";
        await this.reloadMessages();
      } catch (e) {
        showApiError(e); // 失敗した発言は記録されないので、入力はそのまま残す
      } finally {
        this.busy = null;
        this.refreshChat();
      }
    }

    async clear() {
      const step = this.step();
      const scene = this.perScene() ? this.sceneEntries().find((e) => e.scene.id === this.sceneId) : null;
      const target = `${step ? step.label : ""}${scene ? `(${scene.label})` : ""}`;
      if (!confirm(`${target}の会話を消します。よろしいですか?(作品の内容は変わりません)`)) return;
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
        this.perScene() &&
        SceneEdits.has(this.activeStep, this.sceneId) &&
        !confirm("このシーンには、右側にSaveしていない入力があります。続けると、その入力は消えます。よろしいですか?")
      ) {
        return;
      }
      if (this.perScene()) SceneEdits.discard(this.activeStep, this.sceneId);
      this.busy = action === "apply" ? "提案を下書きに反映しています…" : "提案を取り消しています…";
      this.refreshChat();
      try {
        await apiFetch(`/projects/${this.projectId}/ai-build/messages/${messageId}/${action}`, {
          method: "POST",
          bodyObj: { draft_id: this.draft.draftId },
        });
        this.draft.noteChange();
        await this.reloadContent();
        await this.reloadMessages();
        showToast(
          action === "apply" ? "提案を下書きに反映しました(Save Versionで確定)" : "提案を取り消しました",
          "ok"
        );
      } catch (e) {
        showApiError(e);
      } finally {
        this.busy = null;
        this.render();
      }
    }

    async saveVersion() {
      try {
        if (!(await SceneEdits.beforeVersion(this.draft, this.dramaturgyId))) return;
        const version = await this.draft.confirm();
        if (version === null) {
          showToast(`確定する変更はありません(${this.draft.versionLabel()}のまま)`, "info");
          return;
        }
        showToast(`版 v${version} として確定しました`, "ok");
        this.dispatchEvent(new CustomEvent("ai-build-saved", { bubbles: true }));
        await this.reloadContent();
        this.render();
      } catch (e) {
        showApiError(e);
      }
    }
  }
);
