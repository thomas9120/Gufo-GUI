import { t, text, rawText, option } from "./i18n.js";
import { $ } from "./api.js";
import { adapterFlags, adapterKinds, inactiveFlag, legacyAdapterFlags } from "./adapter-options.js";

function sameValue(left, right) {
  if (left === right) return true;
  if (typeof left === "number" && typeof right === "number") {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length && left.every((item, index) => sameValue(item, right[index]));
  }
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(right, key) && sameValue(left[key], right[key]));
}

export function sameSettings(left, right) {
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => sameValue(left[key], right[key]));
}

export function createSettingsForm(initial, families, modes, onEdit, initialExtensions = null) {
  const element = $("settings-form");
  const scalarKeys = Object.keys(initial).filter((key) => key !== "provider_options" && key !== "lora_adapters");
  let previousModel = initial.model;
  let previousFamily = initial.model_family;
  let previousMode = initial.speculative;
  let extensionInfo = initialExtensions || {
    available: false, error: "", extensions: [], excluded: [], providers: [], options: [], draft_options: {},
  };
  let providerValues = { ...(initial.provider_options || {}) };
  let adapterInputSequence = 0;

  $("model_family").replaceChildren(...Object.entries(families).map(([id, family]) => option(family.label, id)));

  function adapterRowElements() {
    const container = $("adapter-rows");
    return container ? Array.from(container.querySelectorAll("[data-adapter-row]")) : [];
  }

  function readAdapterRows() {
    return adapterRowElements().map((row) => {
      const pathInput = row.querySelector('[data-adapter-field="path"]');
      const scaleInput = row.querySelector('[data-adapter-field="scale"]');
      const kindSelect = row.querySelector('[data-adapter-field="kind"]');
      return {
        path: pathInput ? pathInput.value : "",
        scale: scaleInput ? scaleInput.valueAsNumber : NaN,
        kind: kindSelect ? kindSelect.value : "lora",
      };
    });
  }

  function renumberAdapterRows() {
    adapterRowElements().forEach((row, index) => {
      const badge = row.querySelector(".adapter-index");
      if (badge) rawText(badge, `#${index}`);
    });
  }

  function createAdapterRow(entry, index) {
    const row = document.createElement("div");
    row.className = "adapter-row";
    row.dataset.adapterRow = "";

    const badge = document.createElement("span");
    badge.className = "adapter-index";
    rawText(badge, `#${index}`);

    const kind = document.createElement("select");
    kind.className = "adapter-kind";
    kind.dataset.adapterField = "kind";
    kind.setAttribute("data-i18n-aria-label", "Adapter kind");
    kind.setAttribute("aria-label", t("Adapter kind"));
    kind.replaceChildren(...Object.entries(adapterKinds).map(([value, spec]) => option(spec.label, value)));
    kind.value = Object.hasOwn(adapterKinds, entry.kind) ? entry.kind : "lora";

    const inputId = `adapter-path-${++adapterInputSequence}`;
    const pathGroup = document.createElement("div");
    pathGroup.className = "adapter-path";
    const pathRow = document.createElement("div");
    pathRow.className = "path-row";
    const pathInput = document.createElement("input");
    pathInput.type = "text";
    pathInput.id = inputId;
    pathInput.spellcheck = false;
    pathInput.required = true;
    pathInput.dataset.adapterField = "path";
    pathInput.setAttribute("data-i18n-aria-label", "Adapter path");
    pathInput.setAttribute("aria-label", t("Adapter path"));
    pathInput.value = entry.path == null ? "" : String(entry.path);
    const browse = document.createElement("button");
    browse.type = "button";
    browse.dataset.browse = inputId;
    browse.dataset.kind = "gguf";
    browse.setAttribute("data-i18n-aria-label", "Choose text adapter");
    browse.setAttribute("aria-label", t("Choose text adapter"));
    text(browse, "Choose");
    pathRow.append(pathInput, browse);
    const filename = document.createElement("p");
    filename.className = "selected-file adapter-filename";
    pathGroup.append(pathRow, filename);

    const scaleInput = document.createElement("input");
    scaleInput.type = "number";
    scaleInput.step = "any";
    scaleInput.required = true;
    scaleInput.className = "adapter-scale";
    scaleInput.dataset.adapterField = "scale";
    scaleInput.setAttribute("data-i18n-aria-label", "Adapter scale");
    scaleInput.setAttribute("aria-label", t("Adapter scale"));
    scaleInput.value = entry.scale == null ? "1" : String(entry.scale);

    const actions = document.createElement("div");
    actions.className = "adapter-actions";
    const up = document.createElement("button");
    up.type = "button";
    up.dataset.adapterAction = "up";
    up.setAttribute("data-i18n-aria-label", "Move adapter up");
    up.setAttribute("aria-label", t("Move adapter up"));
    rawText(up, "↑");
    const down = document.createElement("button");
    down.type = "button";
    down.dataset.adapterAction = "down";
    down.setAttribute("data-i18n-aria-label", "Move adapter down");
    down.setAttribute("aria-label", t("Move adapter down"));
    rawText(down, "↓");
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.adapterAction = "remove";
    text(remove, "Remove");
    actions.append(up, down, remove);

    row.append(badge, kind, pathGroup, scaleInput, actions);
    return row;
  }

  function renderAdapterRows(entries) {
    const container = $("adapter-rows");
    if (!container) return;
    const list = Array.isArray(entries) ? entries : [];
    container.replaceChildren(...list.map((entry, index) => {
      const safe = entry && typeof entry === "object" ? entry : {};
      return createAdapterRow(safe, index);
    }));
    renumberAdapterRows();
  }

  function adapterStatus(rows) {
    const legacyFlags = legacyAdapterFlags(providerValues);
    const required = new Set();
    for (const row of rows) {
      const spec = adapterKinds[row.kind];
      required.add(row.scale === 1 && spec.unit ? spec.unit : spec.scaled);
    }
    if (rows.length && $("lora_init_without_apply")?.checked) required.add(inactiveFlag);
    for (const flag of legacyFlags) required.add(flag);
    return { legacyFlags, required: Array.from(required) };
  }

  function renderAdapterSummary(rows) {
    const summary = $("adapters-summary");
    const warning = $("adapters-warning");
    const capability = $("adapters-capability-warning");
    const legacyNote = $("adapters-legacy-note");
    if (!summary) return;
    const count = rows.length;
    if (count === 0) {
      text(summary, "Off");
    } else if ($("lora_init_without_apply")?.checked) {
      text(summary, "{count} configured · start inactive", { count });
    } else {
      text(summary, "{count} configured", { count });
    }
    const { legacyFlags, required } = adapterStatus(rows);
    if (warning) {
      if (legacyFlags.length && count > 0) {
        text(warning, "Adapter rows conflict with legacy flags in Extension options: {flags}. Remove those flags before previewing or launching.", {
          flags: legacyFlags.join(", "),
        });
        warning.hidden = false;
      } else if (legacyFlags.length) {
        text(warning, "Configured in Extension options: remove those flags before switching to adapter rows.");
        warning.hidden = false;
      } else {
        text(warning, "");
        warning.hidden = true;
      }
    }
    if (capability) {
      let key = "";
      let values = {};
      if (required.length) {
        if (!extensionInfo?.available || !Array.isArray(extensionInfo?.adapter_flags)) {
          key = "Adapter support is unverified because this Gufo executable could not be inspected.";
        } else {
          const missing = required.filter((flag) => !extensionInfo.adapter_flags.includes(flag));
          if (missing.length) {
            key = "Selected Gufo executable does not advertise: {flags}. Update Gufo to use these text adapters.";
            values = { flags: missing.join(", ") };
          }
        }
      }
      if (key) {
        text(capability, key, values);
        capability.hidden = false;
      } else {
        text(capability, "");
        capability.hidden = true;
      }
    }
    if (legacyNote) {
      if (legacyFlags.length) {
        text(legacyNote, "Configured in Extension options: {flags}. Remove those flags from Extension options before switching to adapter rows.", {
          flags: legacyFlags.join(", "),
        });
        legacyNote.hidden = false;
      } else {
        text(legacyNote, "");
        legacyNote.hidden = true;
      }
    }
  }

  function readProviderOptions() {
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

  function values() {
    const data = Object.fromEntries(scalarKeys.map((key) => {
      const input = $(key);
      return [key, input.type === "checkbox" ? input.checked : input.type === "number" ? input.valueAsNumber : input.value];
    }));
    data.lora_adapters = readAdapterRows();
    data.provider_options = readProviderOptions();
    return data;
  }

  function choices(id, entries, value) {
    $(id).replaceChildren(...entries.map(([key, label]) => option(label, key)));
    $(id).value = value;
  }

  function extensionDraftModes() {
    const result = new Map();
    for (const [flag, meta] of Object.entries(extensionInfo?.draft_options || {})) {
      if (meta && typeof meta.mode === "string") result.set(meta.mode, flag);
    }
    return result;
  }

  function clearExtensionDraft(mode) {
    const spec = modes[mode];
    if (!spec?.draft_flag) return;
    if (spec.file_field) $(spec.file_field).value = "";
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

  function refreshSpeculativeChoices(selected, family = families[$("model_family").value]) {
    const available = extensionDraftModes();
    const ids = family.speculative.filter((id) => {
      const spec = modes[id];
      return !spec?.draft_flag || available.has(id) || id === selected;
    });
    choices("speculative", ids.map((id) => [id, modes[id]?.label || id]), selected);
  }

  function migrateDraftSettings(settings) {
    const result = { ...settings, provider_options: { ...(settings.provider_options || {}) } };
    for (const [mode, flag] of extensionDraftModes()) {
      const value = result.provider_options[flag];
      const field = modes[mode]?.file_field;
      if (!value || !modes[mode]?.draft_flag || !field) continue;
      if (result.speculative === mode && !result[field]) result[field] = value;
    }
    return result;
  }

  function renderExtensionSummary() {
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

  function renderProviderOptions() {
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

  function removeOptionButton(opt) {
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "quiet ext-remove";
    text(remove, "Remove");
    remove.addEventListener("click", () => {
      delete providerValues[opt.name];
      renderProviderOptions();
      update();
      onEdit();
    });
    return remove;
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

  function update() {
    const family = families[$("model_family").value];
    const mode = $("speculative").value;
    const optionalDraftModes = family.optional_draft_modes || [];
    const safetensors = (family.weight_formats || ["gguf"]).includes("safetensors");
    const safetensorsDraftModes = safetensors ? (family.safetensors_draft_modes || []) : [];
    const modelPickerKind = safetensors ? "model" : "gguf";
    rawText($("model-format"), safetensors ? "GGUF / safetensors" : "GGUF");
    const modelBrowse = element.querySelector('[data-browse="model"]');
    modelBrowse.dataset.kind = modelPickerKind;
    const modelPlaceholder = safetensors
      ? "Choose a GGUF or safetensors checkpoint folder"
      : "Choose a model or its first shard";
    $("model").dataset.i18nPlaceholder = modelPlaceholder;
    $("model").placeholder = t(modelPlaceholder);
    const modelAriaLabel = safetensors ? "Choose main model or checkpoint folder" : "Choose main model";
    modelBrowse.dataset.i18nAriaLabel = modelAriaLabel;
    modelBrowse.setAttribute("aria-label", t(modelAriaLabel));
    for (const [id, spec] of Object.entries(modes)) {
      if (spec.file_field) {
        const group = document.querySelector(`[data-speculative-file="${spec.file_field}"]`);
        group.hidden = mode !== id;
        const optional = optionalDraftModes.includes(id);
        const badge = group.querySelector("[data-speculative-optional]");
        if (badge) badge.hidden = !optional;
        const draftAllowsSafetensors = safetensorsDraftModes.includes(id);
        group.querySelector("[data-browse]").dataset.kind = spec.path_kind || (draftAllowsSafetensors ? "model" : "gguf");
        if (spec.file_field === "dfly_model") {
          const placeholderKey = "DFly2 or DFly2.1 file or checkpoint folder";
          const input = $(spec.file_field);
          input.dataset.i18nPlaceholder = placeholderKey;
          input.placeholder = t(placeholderKey);
        }
        if (spec.file_field === "dflash_model") {
          const placeholderKey = draftAllowsSafetensors
            ? "Matching DFlash2 draft GGUF or checkpoint folder"
            : "Matching DFlash2 draft GGUF";
          const input = $(spec.file_field);
          input.dataset.i18nPlaceholder = placeholderKey;
          input.placeholder = t(placeholderKey);
        }
        if (spec.file_field === "mtp_model") {
          const placeholderKey = optional
            ? "Leave blank to use the model's built-in MTP head"
            : "Matching shared Q8_0 sidecar";
          const input = $(spec.file_field);
          input.dataset.i18nPlaceholder = placeholderKey;
          input.placeholder = t(placeholderKey);
        }
      }
      if (spec.options_id) {
        $(spec.options_id).hidden = mode !== id;
        $(spec.options_id).disabled = mode !== id;
      }
    }
    for (const row of element.querySelectorAll("[data-extension-draft]")) {
      row.hidden = mode === row.dataset.extensionDraft;
    }
    const extensionSection = $("extension-options-section");
    const extensionList = $("extension-options-list");
    if (extensionSection && extensionList) {
      extensionSection.hidden = !Array.from(extensionList.children).some((row) => !row.hidden);
    }
    const draftHint = optionalDraftModes.includes(mode)
      ? "Leave the draft file blank to use the model's built-in head, or select a matching GGUF."
      : safetensorsDraftModes.includes(mode)
        ? "Match the draft file or checkpoint folder to your main model."
        : "Match the draft file to your main model.";
    text($("speculative-hint"), modes[mode]?.draft_hint || family.draft_hints?.[mode] || draftHint);
    $("reasoning_effort").disabled = $("think").value === "off";
    $("reasoning_budget").disabled = $("think").value === "off";
    $("cache_ram_gib").disabled = $("cache_ram_off").checked;
    $("disk-cache-options").disabled = !$("cache_disk").checked;
    text($("family-hint"), family.hint);
    const warning = $("family-warning");
    warning.hidden = !family.provider || !extensionInfo.available
      || extensionInfo.providers?.some((provider) => provider.id === family.provider && provider.available);
    if (!warning.hidden) {
      text(warning, "The {provider} provider is unavailable in the selected Gufo build.", {
        provider: family.provider,
      });
    }
    $("projector-options").hidden = !!family.text_only;
    text($("mmproj-hint"), family.projector_hint || "Leave blank for Gufo to auto-detect a compatible projector.");
    text($("think").querySelector('[value="off"]'), family.thinking_off_label || "Off");
    text($("thinking-hint"), family.thinking_hint || "Auto uses the model default. Clients can override the level per request. The level is ignored while Thinking is Off.");
    $("family-defaults").hidden = !Object.keys(family.defaults).length;
    for (const key of ["model", "mtp_model", "dflash_model", "dfly_model", "dspark_model", "mmproj"]) {
      $(key).title = $(key).value;
      const trimmed = $(key).value.replace(/[\\/]+$/, "");
      $(`${key}-filename`).textContent = trimmed.split(/[\\/]/).pop() || $(key).value;
    }
    for (const input of element.querySelectorAll('[data-provider-type="path"]')) {
      input.title = input.value;
      const preview = $(`${input.id}-filename`);
      if (preview) preview.textContent = input.value.split(/[\\/]/).pop();
    }
    const rows = adapterRowElements();
    for (const row of rows) {
      const input = row.querySelector('[data-adapter-field="path"]');
      const preview = row.querySelector(".adapter-filename");
      if (input && preview) {
        input.title = input.value;
        preview.title = input.value;
        const trimmed = input.value.replace(/[\\/]+$/, "");
        preview.textContent = trimmed.split(/[\\/]/).pop() || input.value;
      }
    }
    const inactive = $("lora_init_without_apply");
    if (inactive) inactive.disabled = rows.length === 0;
    renderAdapterSummary(rows.map((row) => {
      const kind = row.querySelector('[data-adapter-field="kind"]')?.value || "lora";
      const scaleInput = row.querySelector('[data-adapter-field="scale"]');
      const scale = scaleInput ? (scaleInput.value === "" ? NaN : scaleInput.valueAsNumber) : NaN;
      return { kind, scale };
    }));
  }

  function apply(settings) {
    settings = migrateDraftSettings(settings);
    const family = families[settings.model_family];
    refreshSpeculativeChoices(settings.speculative, family);
    choices("reasoning_effort", family.reasoning_effort.map((id) => [id, id === "auto" ? "Auto (model default)" : id]), settings.reasoning_effort);
    for (const key of scalarKeys) {
      if ($(key).type === "checkbox") $(key).checked = settings[key];
      else $(key).value = settings[key];
    }
    renderAdapterRows(settings.lora_adapters || []);
    providerValues = { ...(settings.provider_options || {}) };
    renderProviderOptions();
    previousModel = settings.model;
    previousFamily = settings.model_family;
    previousMode = $("speculative").value;
    update();
  }

  function setExtensions(info) {
    providerValues = readProviderOptions();
    extensionInfo = info || {
      available: false, error: "", extensions: [], excluded: [], providers: [], options: [], draft_options: {},
    };
    const current = values();
    current.provider_options = providerValues;
    const migrated = migrateDraftSettings(current);
    $("dfly_model").value = migrated.dfly_model;
    refreshSpeculativeChoices(migrated.speculative, families[$("model_family").value]);
    renderExtensionSummary();
    renderProviderOptions();
    previousMode = $("speculative").value;
    update();
  }

  function edited() {
    const nextMode = $("speculative").value;
    const nextSpec = modes[nextMode];
    if (nextSpec?.draft_flag && previousMode !== nextMode && !$(nextSpec.file_field).value) {
      const flag = extensionDraftModes().get(nextMode);
      const input = flag ? element.querySelector(`[data-provider-option="${flag}"]`) : null;
      if (input?.value) $(nextSpec.file_field).value = input.value;
    }
    if (previousMode !== nextMode) clearExtensionDraft(previousMode);
    if ($("model").value !== previousModel) {
      for (const key of ["mtp_model", "dflash_model", "dfly_model", "dspark_model", "mmproj"]) $(key).value = "";
      $("speculative").value = "off";
      const draftFlags = Object.keys(extensionInfo?.draft_options || {});
      for (const flag of draftFlags) {
        const input = element.querySelector(`[data-provider-option="${flag}"]`);
        if (input) {
          if (input.type === "checkbox") input.checked = false;
          else input.value = "";
        }
      }
      previousModel = $("model").value;
    }
    providerValues = readProviderOptions();
    if ($("model_family").value !== previousFamily) {
      const settings = values();
      const family = families[settings.model_family];
      if (!family.speculative.includes(settings.speculative)) {
        const spec = modes[settings.speculative];
        if (spec?.draft_flag && spec.file_field) settings[spec.file_field] = "";
        for (const [flag, meta] of Object.entries(extensionInfo?.draft_options || {})) {
          if (meta?.mode === settings.speculative) delete settings.provider_options[flag];
        }
        settings.speculative = "off";
      }
      if (!family.reasoning_effort.includes(settings.reasoning_effort)) settings.reasoning_effort = "auto";
      apply(settings);
    }
    update();
    previousMode = $("speculative").value;
    onEdit();
  }

  element.addEventListener("input", edited);
  element.addEventListener("change", edited);
  element.addEventListener("invalid", (event) => {
    const details = event.target?.closest?.("details");
    if (details) details.open = true;
  }, true);

  function structureEdited() {
    renumberAdapterRows();
    edited();
  }

  $("add-adapter")?.addEventListener("click", () => {
    const container = $("adapter-rows");
    if (!container) return;
    const row = createAdapterRow({ path: "", scale: 1, kind: "lora" }, adapterRowElements().length);
    container.append(row);
    structureEdited();
  });
  $("adapter-rows")?.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-adapter-action]");
    if (!button) return;
    const row = button.closest("[data-adapter-row]");
    if (!row) return;
    const action = button.dataset.adapterAction;
    if (action === "up" && row.previousElementSibling) {
      row.parentNode.insertBefore(row, row.previousElementSibling);
    } else if (action === "down" && row.nextElementSibling) {
      row.parentNode.insertBefore(row.nextElementSibling, row);
    } else if (action === "remove") {
      row.remove();
    } else {
      return;
    }
    structureEdited();
  });

  $("family-defaults").addEventListener("click", () => {
    apply({ ...values(), ...families[$("model_family").value].defaults });
    onEdit();
  });
  renderExtensionSummary();
  apply(initial);
  return { values, apply, setExtensions, valid() {
    if (element.checkValidity()) return true;
    const input = element.querySelector("input:invalid, select:invalid");
    const label = input.labels?.[0];
    const row = input.closest?.("[data-adapter-row]");
    let field;
    if (row) {
      const index = adapterRowElements().indexOf(row);
      field = `Text adapter #${index} ${input.dataset.adapterField || "value"}`;
    } else {
      field = input.dataset.providerOption
        || label?.dataset.i18n || label?.querySelector("[data-i18n]")?.dataset.i18n || input.id;
    }
    const message = input.validity.valueMissing ? "{field}: enter a value."
      : input.validity.badInput ? "{field}: enter a valid number."
        : input.validity.rangeUnderflow || input.validity.rangeOverflow
          ? "{field}: enter a number from {low} to {high}."
          : "{field}: enter a valid value.";
    // Keep the source message so an existing notice follows language changes.
    throw Object.assign(new Error(message), { i18nValues: { field, low: input.min, high: input.max } });
  } };
}
