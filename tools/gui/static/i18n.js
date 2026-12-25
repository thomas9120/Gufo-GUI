import { messages } from "./locales/zh-CN.js";

const LANGUAGE_KEY = "gufo.language";
let language = "en";
try {
  const saved = localStorage.getItem(LANGUAGE_KEY);
  language = saved === "en" || saved === "zh-CN" ? saved : "en";
} catch { /* Keep the interface usable when storage is blocked. */ }

export function locale() { return language; }

function formatValue(name, value) {
  if (value && typeof value === "object" && typeof value.template === "string") {
    return t(value.template, value.params || {});
  }
  // Only semantic message/field arguments are translated, never names or paths.
  return ["field", "label", "detail", "state", "modified"].includes(name) ? t(String(value)) : String(value);
}

export function t(key, values = {}) {
  const translated = language === "zh-CN" && Object.hasOwn(messages, key) ? messages[key] : key;
  return translated.replace(/\{(\w+)\}/g, (match, name) => {
    const value = values[name];
    if (value === undefined) return match;
    return formatValue(name, value);
  });
}

export function errorTemplate(error) {
  return error?.i18nKey || error?.message || "";
}

export function errorParams(error) {
  return error?.i18nValues || {};
}

export function errorDetail(error) {
  return error?.i18nKey || error?.i18nValues
    ? { template: error.i18nKey || error.message, params: error.i18nValues || {} }
    : (error?.message || "");
}

// Status polling rerenders every second; rewriting unchanged text would clear
// the user's selection and re-announce live regions.
function setContent(element, value) {
  if (element.childElementCount || element.textContent !== value) element.textContent = value;
}

export function text(element, key, values = {}) {
  const serialized = JSON.stringify(values);
  if (element.dataset.i18n !== key) element.dataset.i18n = key;
  if (element.dataset.i18nValues !== serialized) element.dataset.i18nValues = serialized;
  setContent(element, t(key, values));
  return element;
}

export function rawText(element, value) {
  delete element.dataset.i18n;
  delete element.dataset.i18nValues;
  setContent(element, value);
}

export function option(label, value) { return text(new Option(label, value), label); }

function translatePage() {
  document.documentElement.lang = language;
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = t(element.dataset.i18n, JSON.parse(element.dataset.i18nValues || "{}"));
  });
  for (const attribute of ["aria-label", "placeholder", "title", "alt"]) {
    document.querySelectorAll(`[data-i18n-${attribute}]`).forEach((element) => {
      element.setAttribute(attribute, t(element.getAttribute(`data-i18n-${attribute}`)));
    });
  }
  const selector = document.getElementById("language-select");
  if (selector) selector.value = language;
}

export function setLanguage(value) {
  if (!["en", "zh-CN"].includes(value)) return;
  language = value;
  try { localStorage.setItem(LANGUAGE_KEY, value); } catch { /* Optional persistence. */ }
  translatePage();
  window.dispatchEvent(new Event("gufo-language-change"));
}

export function initLanguage() {
  translatePage();
  document.getElementById("language-select").addEventListener("change", (event) => setLanguage(event.target.value));
}
