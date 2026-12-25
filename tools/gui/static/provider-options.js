import { text, rawText } from "./i18n.js";
import { $ } from "./api.js";
import { adapterFlags } from "./adapter-options.js";

function emptyExtensions() {
  return {
    available: false, error: "", extensions: [], excluded: [], providers: [], options: [], draft_options: {},
  };
}

export function createProviderOptions({ element, initialExtensions, initialValues, onRemove }) {
  let extensionInfo = initialExtensions || emptyExtensions();
  let providerValues = { ...(initialValues || {}) };

  function read() {
    const result = {};
    const container = $("extension-options-list");
    if (!container) return { ...providerValues };
    const inputs = container.querySelectorAll("[data-provider-option]");
    for (const input of inputs) {
      const flag = input.dataset.providerOption;
      const kind = input.dataset.providerType;
      if (kind === "boolean") {
        if (input.checked) result[flag] = true;
      } else if (kind === "integer" || kind === "number") {
        const raw = input.value.trim();
        if (raw === "") continue;
        const parsed = input.valueAsNumber;
        if (Number.isFinite(parsed)) result[flag] = kind === "integer" && Number.isInteger(parsed) ? parsed : parsed;
        else result[flag] = raw;
      } else {
        const raw = input.value.trim();
        if (raw !== "") result[flag] = raw;
      }
    }
    return Object.fromEntries(Object.keys(result).sort().map((key) => [key, result[key]]));
  }

  function draftModes() {
    const result = new Map();
    for (const [flag, meta] of Object.entries(extensionInfo?.draft_options || {})) {
      if (meta && typeof meta.mode === "string") result.set(meta.mode, flag);
    }
    return result;
  }

  function clearDraftFlagsForMode(mode) {
    for (const [flag, meta] of Object.entries(extensionInfo?.draft_options || {})) {
      if (meta?.mode !== mode) continue;
      delete providerValues[flag];
      const input = element.querySelector(`[data-provider-option="${flag}"]`);
      if (input) {
        if (input.type === "checkbox") input.checked = false;
        else input.value = "";
      }
    }
  }

  function clearAllDraftInputs() {
    for (const flag of Object.keys(extensionInfo?.draft_options || {})) {
      const input = element.querySelector(`[data-provider-option="${flag}"]`);
      if (input) {
        if (input.type === "checkbox") input.checked = false;
        else input.value = "";
      }
    }
  }

  function renderSummary() {
    const summary = $("extensions-summary");
    const warning = $("extensions-warning");
    if (!summary || !warning) return;
    if (!extensionInfo || !extensionInfo.available) {
      text(summary, "Extensions: unavailable");
      summary.title = extensionInfo?.error || "";
      warning.hidden = true;
      return;
    }
    const all = extensionInfo.extensions || [];
    const loaded = all.filter((item) => item.status === "ready");
    const extra = loaded.filter((item) => item.installed || !item.builtin).map((item) => item.name);
    if (extra.length) {
      text(summary, "Extensions: {count} loaded ({names})", { count: loaded.length, names: extra.join(", ") });
    } else {
      text(summary, "Extensions: {count} loaded", { count: loaded.length });
    }
    summary.title = loaded.map((item) => `${item.name}${item.version ? ` ${item.version}` : ""}`).join(", ");
    const outdated = all.filter((item) => item.status === "needs update").map((item) => item.name);
    if (outdated.length) {
      text(warning, "Extension modules need update after rebuilding Gufo: {names}. Run gufo extension update.", {
        names: outdated.join(", "),
      });
      warning.hidden = false;
    } else {
      warning.hidden = true;
    }
  }

  function appendOptionBadges(container, opt) {
    const owners = opt.extensions?.length ? opt.extensions : opt.providers;
    if (owners?.length) {
      const badge = document.createElement("span");
      badge.className = "tag ext-provider-tag";
      badge.textContent = owners.join(", ");
      container.append(badge);
    }
    if (opt.unknown) {
      const badge = document.createElement("span");
      badge.className = "tag ext-unknown-tag";
      text(badge, "Unavailable");
      container.append(badge);
    }
  }

  function removeOptionButton(opt) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "quiet ext-remove";
    text(remove, "Remove");
    remove.addEventListener("click", () => {
      delete providerValues[opt.name];
      render();
      onRemove();
    });
    return remove;
  }

  function render() {
    const section = $("extension-options-section");
    const list = $("extension-options-list");
    if (!section || !list) return;
    const known = (extensionInfo?.options || []).filter((opt) => !adapterFlags.has(opt.name));
    const knownFlags = new Set(known.map((opt) => opt.name));
    const unknownFlags = Object.keys(providerValues).filter((flag) => !knownFlags.has(flag)).sort();
    const items = [
      ...known.map((opt) => ({ ...opt, unknown: false })),
      ...unknownFlags.map((flag) => ({
        name: flag,
        type: typeof providerValues[flag] === "boolean" ? "boolean"
          : typeof providerValues[flag] === "number"
            ? (Number.isInteger(providerValues[flag]) ? "integer" : "number") : "string",
        help: "",
        providers: [],
        extensions: [],
        draft_mode: "",
        unknown: true,
      })),
    ];

    section.hidden = items.length === 0;
    const nodes = items.map((opt, index) => {
      const row = document.createElement("div");
      row.className = "ext-option";
      if (opt.draft_mode) row.dataset.extensionDraft = opt.draft_mode;
      const inputId = `provider-opt-${index}`;
      const saved = providerValues[opt.name];

      if (opt.type === "boolean") {
        const label = document.createElement("label");
        label.className = "check-label";
        const input = document.createElement("input");
        input.type = "checkbox";
        input.id = inputId;
        input.dataset.providerOption = opt.name;
        input.dataset.providerType = "boolean";
        input.checked = saved === true;
        const code = document.createElement("code");
        code.textContent = opt.name;
        label.append(input, code);
        appendOptionBadges(label, opt);
        if (opt.unknown) {
          const head = document.createElement("div");
          head.className = "ext-option-head";
          head.append(label);
          head.append(removeOptionButton(opt));
          row.append(head);
        } else {
          row.append(label);
        }
      } else {
        const head = document.createElement("div");
        head.className = "ext-option-head";
        const label = document.createElement("label");
        label.htmlFor = inputId;
        const code = document.createElement("code");
        code.textContent = opt.name;
        label.append(code);
        appendOptionBadges(label, opt);
        head.append(label);
        if (opt.unknown) head.append(removeOptionButton(opt));
        row.append(head);

        const input = document.createElement("input");
        input.id = inputId;
        input.dataset.providerOption = opt.name;
        input.dataset.providerType = opt.type;
        if (opt.type === "integer" || opt.type === "number") {
          input.type = "number";
          input.step = opt.type === "integer" ? "1" : "any";
          input.value = saved === undefined || saved === null ? "" : String(saved);
        } else {
          input.type = "text";
          input.spellcheck = false;
          input.value = saved === undefined || saved === null ? "" : String(saved);
        }

        if (opt.type === "path") {
          const pathRow = document.createElement("div");
          pathRow.className = "path-row";
          const browse = document.createElement("button");
          browse.type = "button";
          browse.dataset.browse = inputId;
          browse.dataset.kind = "path";
          browse.setAttribute("aria-label", opt.name);
          text(browse, "Choose");
          pathRow.append(input, browse);
          row.append(pathRow);
          const preview = document.createElement("p");
          preview.id = `${inputId}-filename`;
          preview.className = "selected-file";
          row.append(preview);
        } else {
          row.append(input);
        }
      }

      if (opt.help) {
        const hint = document.createElement("p");
        hint.className = "hint";
        rawText(hint, opt.help);
        row.append(hint);
      } else if (opt.unknown && adapterFlags.has(opt.name)) {
        const hint = document.createElement("p");
        hint.className = "hint";
        text(hint, "Configured in Extension options. Remove this flag before switching to adapter rows.");
        row.append(hint);
      } else if (opt.unknown) {
        const hint = document.createElement("p");
        hint.className = "hint";
        text(hint, "Saved on this preset, but not reported by the selected Gufo executable.");
        row.append(hint);
      }
      return row;
    });
    list.replaceChildren(...nodes);
  }

  function updateVisibility(activeMode) {
    for (const row of element.querySelectorAll("[data-extension-draft]")) {
      row.hidden = activeMode === row.dataset.extensionDraft;
    }
    const section = $("extension-options-section");
    const list = $("extension-options-list");
    if (section && list) {
      section.hidden = !Array.from(list.children).some((row) => !row.hidden);
    }
  }

  function updatePathPreviews() {
    for (const input of element.querySelectorAll('[data-provider-type="path"]')) {
      input.title = input.value;
      const preview = $(`${input.id}-filename`);
      if (preview) preview.textContent = input.value.split(/[\\/]/).pop();
    }
  }

  return {
    getInfo() { return extensionInfo; },
    setInfo(info) { extensionInfo = info || emptyExtensions(); },
    getValues() { return providerValues; },
    setValues(values) { providerValues = { ...(values || {}) }; },
    read,
    syncValues() {
      providerValues = read();
      return providerValues;
    },
    draftModes,
    clearDraftFlagsForMode,
    clearAllDraftInputs,
    renderSummary,
    render,
    updateVisibility,
    updatePathPreviews,
  };
}
