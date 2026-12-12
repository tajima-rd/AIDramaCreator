"use strict";
/*
 * 画面の言語(UIの多言語化。docs/architecture.md 8節「画面の言語」)。
 *
 * - 画面の文字列はコードに書かず、tにキー(例: report.section.basicInfo)を渡して引く。文は言語ごとの翻訳ファイル
 *   static/i18n/<言語>.json(i18nextのJSONと同じ形: 入れ子のキー、変数は{{name}}、数で変わる文は_one/_other)
 * - 言語の一覧はstatic/i18n/index.json。言語を足すには、翻訳ファイルを1つ置き、一覧に1行足す(コードは変えない)
 * - 訳の無いキーは既定の言語(英語)の文で出し、それも無ければキーをそのまま出す
 * - 返すのは素の文字列(HTMLに入れるときは、呼ぶ側でescapeHtmlする)
 * - キーは文字列のリテラルで書く(tests/core/test_console_i18n.pyが、使われているキーがすべての言語にあるかを調べるため。
 *   キーを組み立てない。種類ごとに変える文は、キーの対応表を書く)
 * - 選んだ言語はブラウザに覚える。既定はブラウザの言語(一覧に無ければ既定の言語)
 */

const UI_LANGUAGE_STORAGE_KEY = "aidc.uiLanguage";

const I18N = {
  language: "en",
  fallback: "en",
  languages: [], // [{code, name}](nameはその言語での名前)
  catalogs: {}, // 言語 → 翻訳(入れ子のオブジェクト)
};

async function loadCatalog(code) {
  if (I18N.catalogs[code]) return;
  const res = await fetch(`static/i18n/${code}.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(`翻訳ファイルを読めません: ${code}.json`);
  I18N.catalogs[code] = await res.json();
}

// 画面の言語を決めて、その翻訳を読む(画面を描く前に1回)
async function loadUiLanguage() {
  const index = await (await fetch("static/i18n/index.json", { cache: "no-cache" })).json();
  I18N.languages = index.languages || [];
  I18N.fallback = index.fallback || "en";
  const known = (code) => I18N.languages.some((l) => l.code === code);
  const saved = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
  const browser = (navigator.language || "").toLowerCase();
  const fromBrowser = I18N.languages.find((l) => browser === l.code || browser.startsWith(`${l.code}-`));
  const language = saved && known(saved) ? saved : fromBrowser ? fromBrowser.code : I18N.fallback;
  await loadCatalog(I18N.fallback);
  await loadCatalog(language);
  I18N.language = language;
  document.documentElement.lang = language;
}

// 画面の言語を変える(覚えておき、翻訳を読む。描き直しは呼ぶ側)
async function setUiLanguage(code) {
  await loadCatalog(code);
  I18N.language = code;
  localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, code);
  document.documentElement.lang = code;
}

function lookupMessage(catalog, key) {
  let node = catalog;
  for (const part of key.split(".")) {
    if (node === null || typeof node !== "object" || !(part in node)) return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

function findMessage(key) {
  for (const code of [I18N.language, I18N.fallback]) {
    const catalog = I18N.catalogs[code];
    if (catalog) {
      const message = lookupMessage(catalog, key);
      if (message !== undefined) return { message, code };
    }
  }
  return null;
}

// キーの文を、今の画面の言語で返す。paramsの値は{{name}}に入れる。params.countが数なら、_one・_other等の文を選ぶ
function t(key, params = {}) {
  let found = null;
  if (typeof params.count === "number") {
    const category = new Intl.PluralRules(I18N.language).select(params.count);
    found = findMessage(`${key}_${category}`) || findMessage(`${key}_other`);
  }
  found = found || findMessage(key);
  if (!found) return key;
  return found.message.replace(/\{\{\s*(\w+)\s*\}\}/g, (all, name) => (name in params ? String(params[name]) : all));
}

// 言語のコード(BCP 47)の、画面の言語での名前(ブラウザのIntl.DisplayNames。言語ごとの翻訳は要らない)。
// 中国語は国ではなく字体で呼ぶ(zh-CN→簡体字、zh-TW→繁体字)
const LANGUAGE_DISPLAY_CODES = { "zh-CN": "zh-Hans", "zh-TW": "zh-Hant" };
function languageDisplayName(code) {
  try {
    return new Intl.DisplayNames([I18N.language], { type: "language" }).of(LANGUAGE_DISPLAY_CODES[code] || code) || code;
  } catch (e) {
    return code;
  }
}

// 作品の言語の選択肢の表示: 画面の言語での名前・その言語での名前(同じなら1つ)とコード。
// 例: 画面が英語なら「Japanese · 日本語 (ja)」、日本語なら「日本語 (ja)」「英語 · English (en)」
function languageOptionLabel(code, nativeName) {
  const name = languageDisplayName(code);
  return !nativeName || name === nativeName ? `${name} (${code})` : `${name} · ${nativeName} (${code})`;
}
