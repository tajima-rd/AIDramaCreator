"use strict";
/*
 * LocationImport — 同じプロジェクトの他の作品から、場所(と、その間の移動)を取り込む(Dramaturgy EditorのLocationsタブ)。
 * - 取り込みは複製(2026-12-17ユーザー決定): 中身を写した新しい場所・移動を作り、この作品が参照する。元の作品の場所とは別のものなので、
 *   片方を直しても、もう片方は変わらない
 * - 移動は、選んだ場所どうしをつなぐもの(元の作品が参照するもの)だけを一緒に複製する
 * - すでにこの作品にある場所(同じ場所を参照している、または名前と形が同じ)は選べない。名前だけが同じ場所は、初めは選ばない
 * - 編集用の下書きへの変更(Save Versionで確定)。補助情報のDatasetは取り込まない
 * t/showToast/openModal/closeModal/escapeHtml/escapeAttr/wktKindをグローバル利用する。
 */

const LocationImport = {
  // 作品が参照する要素(kindは"locations"・"site_flows")
  referenced(content, dramaturgy, kind) {
    const byKey = new Map((content[kind] || []).map((x) => [x.key, x]));
    return (dramaturgy[kind] || []).map((r) => byKey.get(r.ref)).filter(Boolean);
  },

  // 場所のある、他の作品
  sources(content, dramaturgyId) {
    return (content.dramaturgies || []).filter((d) => d.id !== dramaturgyId && this.referenced(content, d, "locations").length);
  },

  // この作品にあるか("same"=ある、"name"=名前だけが同じ場所がある、""=無い)
  existing(location, own) {
    const named = own.filter((l) => (l.name || "").trim() === (location.name || "").trim());
    if (own.some((l) => l.key === location.key) || named.some((l) => (l.geometry || "") === (location.geometry || ""))) return "same";
    return named.length ? "name" : "";
  },

  // 選んだ場所(keyのSet)どうしをつなぐ移動
  flowsBetween(content, source, keys) {
    return this.referenced(content, source, "site_flows").filter((f) => keys.has(f.origin.ref) && keys.has(f.destination.ref));
  },

  // 複製を作り、作品の参照の末尾に足す部分YAML(idは書かないので新しい識別子が付く。keyは今の中身と重ならないものを使う)
  patch(content, dramaturgy, source, keys) {
    const taken = new Set([...(content.locations || []), ...(content.site_flows || [])].map((x) => x.key));
    let number = 0;
    const newKey = () => {
      do number += 1;
      while (taken.has(`copied_${number}`));
      return `copied_${number}`;
    };
    const copy = ({ id, key, ...values }) => ({ ...values, key: newKey() });
    const copied = new Map();
    for (const l of this.referenced(content, source, "locations")) if (keys.has(l.key)) copied.set(l.key, copy(l));
    const flows = this.flowsBetween(content, source, keys).map((f) => ({
      ...copy(f),
      origin: { ref: copied.get(f.origin.ref).key },
      destination: { ref: copied.get(f.destination.ref).key },
    }));
    const refs = (items) => items.map((x) => ({ ref: x.key }));
    const locations = [...copied.values()];
    return {
      locations,
      site_flows: flows,
      dramaturgies: [
        {
          id: dramaturgy.id,
          locations: [...(dramaturgy.locations || []), ...refs(locations)],
          site_flows: [...(dramaturgy.site_flows || []), ...refs(flows)],
        },
      ],
    };
  },

  // 作品と場所を選んで取り込む。applyは部分YAMLを下書きに入れる処理(成功したらtrueを返す)
  openChooser({ content, dramaturgy, apply }) {
    const sources = this.sources(content, dramaturgy.id);
    if (!sources.length) {
      showToast(t("locationImport.noSources"), "info");
      return;
    }
    const own = this.referenced(content, dramaturgy, "locations");
    let source = sources[0];
    const box = document.getElementById("modal-box");
    const chosen = () => new Set([...box.querySelectorAll("[data-li-key]:checked")].map((el) => el.dataset.liKey));
    const importButton = () => box.querySelector("[data-btn-index='1']");
    const refresh = () => {
      const keys = chosen();
      box.querySelector("#li_count").textContent = t("locationImport.count", {
        locations: keys.size,
        flows: this.flowsBetween(content, source, keys).length,
      });
      importButton().disabled = keys.size === 0;
    };
    const renderList = () => {
      box.querySelector("#li_list").innerHTML = this.referenced(content, source, "locations")
        .map((l) => {
          const state = this.existing(l, own);
          const note = state === "same" ? t("locationImport.already") : state === "name" ? t("locationImport.sameName") : "";
          const facts = [wktKind(l.geometry) || t("location.noShape"), l.address, note].filter(Boolean).join(" · ");
          return `
            <label class="scene-reset-option${state === "same" ? " scene-reset-option--off" : ""}">
              <input type="checkbox" data-li-key="${escapeAttr(l.key)}" ${state === "same" ? "disabled" : state === "" ? "checked" : ""}>
              <span><b>${escapeHtml(l.name)}</b><span class="field-hint">${escapeHtml(facts)}</span></span>
            </label>`;
        })
        .join("");
      refresh();
    };
    openModal({
      title: escapeHtml(t("locationImport.title")),
      bodyHtml: `
        <div class="field">
          <label for="li_source">${escapeHtml(t("locationImport.source"))}</label>
          <select id="li_source">${sources
            .map((d) => `<option value="${escapeAttr(d.id)}">${escapeHtml(d.title || t("common.untitled"))}</option>`)
            .join("")}</select>
        </div>
        <p class="field-hint">${escapeHtml(t("locationImport.hint"))}</p>
        <div class="mi-bulk">
          <button type="button" class="btn" data-li-all="1">${escapeHtml(t("common.button.selectAll"))}</button>
          <button type="button" class="btn" data-li-all="">${escapeHtml(t("common.button.selectNone"))}</button>
        </div>
        <div class="scene-reset-options li-list" id="li_list"></div>
        <div class="field-hint" id="li_count"></div>`,
      onMount: () => {
        box.querySelector("#li_source").addEventListener("change", (ev) => {
          source = sources.find((d) => d.id === ev.target.value);
          renderList();
        });
        box.querySelector("#li_list").addEventListener("change", refresh);
        box.querySelectorAll("[data-li-all]").forEach((b) =>
          b.addEventListener("click", () => {
            box.querySelectorAll("[data-li-key]:not(:disabled)").forEach((el) => (el.checked = !!b.dataset.liAll));
            refresh();
          })
        );
        renderList();
      },
      buttons: [
        { label: escapeHtml(t("common.button.cancel")), onClick: () => closeModal() },
        {
          label: escapeHtml(t("common.button.import")),
          icon: "import",
          primary: true,
          onClick: async () => {
            const patch = this.patch(content, dramaturgy, source, chosen());
            importButton().disabled = true; // 2回押して2つ複製しないように
            if (await apply(patch)) closeModal();
            else importButton().disabled = false;
          },
        },
      ],
    });
  },
};
