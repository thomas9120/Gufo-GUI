import { t, text, rawText, option } from "./i18n.js";
import { $ } from "./api.js";
import { createAdapterRows } from "./adapter-rows.js";
import { createProviderOptions } from "./provider-options.js";

const ADAPTER_FIELD_TEMPLATES = {
  path: "Text adapter #{index} path",
  scale: "Text adapter #{index} scale",
  kind: "Text adapter #{index} kind",
};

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
  const speculativeFileFields = Object.values(modes).map((spec) => spec.file_field).filter(Boolean);
  let previousFamily = initial.model_family;
  let previousMode = initial.speculative;

  $("model_family").replaceChildren(...Object.entries(families).map(([id, family]) => option(family.label, id)));

  const providerOptions = createProviderOptions({
    element,
    initialExtensions,
    initialValues: initial.provider_options,
    onRemove() {
      update();
      onEdit();
    },
  });

  const adapterRows = createAdapterRows({
    getProviderValues: () => providerOptions.getValues(),
    getExtensionInfo: () => providerOptions.getInfo(),
    onStructureChange: () => edited(),
  });

  function values() {
    const data = Object.fromEntries(scalarKeys.map((key) => {
      const input = $(key);
      return [key, input.type === "checkbox" ? input.checked : input.type === "number" ? input.valueAsNumber : input.value];
    }));
    data.lora_adapters = adapterRows.read();
    data.provider_options = providerOptions.read();
    return data;
  }

  function choices(id, entries, value) {
    $(id).replaceChildren(...entries.map(([key, label]) => option(label, key)));
    $(id).value = value;
  }

  function clearExtensionDraft(mode) {
    const spec = modes[mode];
    if (!spec?.draft_flag) return;
    if (spec.file_field) $(spec.file_field).value = "";
    providerOptions.clearDraftFlagsForMode(mode);
  }

  function refreshSpeculativeChoices(selected, family = families[$("model_family").value]) {
    const available = providerOptions.draftModes();
    const ids = family.speculative.filter((id) => {
      const spec = modes[id];
      return !spec?.draft_flag || available.has(id) || id === selected;
    });
    choices("speculative", ids.map((id) => [id, modes[id]?.label || id]), selected);
  }

  function migrateDraftSettings(settings) {
    const result = { ...settings, provider_options: { ...(settings.provider_options || {}) } };
    for (const [mode, flag] of providerOptions.draftModes()) {
      const value = result.provider_options[flag];
      const field = modes[mode]?.file_field;
      if (!value || !modes[mode]?.draft_flag || !field) continue;
      if (result.speculative === mode && !result[field]) result[field] = value;
    }
    return result;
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
        group.querySelector("[data-browse]").dataset.kind = draftAllowsSafetensors ? "model" : (spec.path_kind || "gguf");
        const placeholderKey = (optional && spec.optional_placeholder)
          || (draftAllowsSafetensors && spec.safetensors_placeholder)
          || spec.placeholder
          || "";
        if (placeholderKey) {
          const input = $(spec.file_field);
          input.dataset.i18nPlaceholder = placeholderKey;
          input.placeholder = t(placeholderKey);
        }
      }
    }
    providerOptions.updateVisibility(mode);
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
    const extensionInfo = providerOptions.getInfo();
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
    for (const key of ["model", ...speculativeFileFields, "mmproj"]) {
      $(key).title = $(key).value;
      const trimmed = $(key).value.replace(/[\\/]+$/, "");
      $(`${key}-filename`).textContent = trimmed.split(/[\\/]/).pop() || $(key).value;
    }
    providerOptions.updatePathPreviews();
    adapterRows.update();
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
    adapterRows.render(settings.lora_adapters || []);
    providerOptions.setValues(settings.provider_options);
    providerOptions.render();
    previousFamily = settings.model_family;
    previousMode = $("speculative").value;
    update();
  }

  function setExtensions(info) {
    const savedValues = providerOptions.syncValues();
    providerOptions.setInfo(info);
    const current = values();
    current.provider_options = savedValues;
    const migrated = migrateDraftSettings(current);
    for (const spec of Object.values(modes)) {
      if (spec.draft_flag && spec.file_field) $(spec.file_field).value = migrated[spec.file_field];
    }
    refreshSpeculativeChoices(migrated.speculative, families[$("model_family").value]);
    providerOptions.renderSummary();
    providerOptions.render();
    previousMode = $("speculative").value;
    update();
  }

  function edited() {
    const nextMode = $("speculative").value;
    const nextSpec = modes[nextMode];
    if (nextSpec?.draft_flag && previousMode !== nextMode && !$(nextSpec.file_field).value) {
      const flag = providerOptions.draftModes().get(nextMode);
      const input = flag ? element.querySelector(`[data-provider-option="${flag}"]`) : null;
      if (input?.value) $(nextSpec.file_field).value = input.value;
    }
    if (previousMode !== nextMode) clearExtensionDraft(previousMode);
    // Changing the main model keeps the draft, projector, and speculative mode:
    // quantizations of a family share them, and a family change below already
    // drops modes the new family does not support.
    providerOptions.syncValues();
    if ($("model_family").value !== previousFamily) {
      const settings = values();
      const family = families[settings.model_family];
      // Drop drafts the new family cannot use, whether or not the mode is
      // active: hidden fields for inactive modes would otherwise linger
      // in saved presets. Supported-but-inactive drafts are kept.
      for (const [mode, spec] of Object.entries(modes)) {
        if (family.speculative.includes(mode) || !spec?.file_field) continue;
        settings[spec.file_field] = "";
        for (const [flag, meta] of Object.entries(providerOptions.getInfo()?.draft_options || {})) {
          if (meta?.mode === mode) delete settings.provider_options[flag];
        }
      }
      if (!family.speculative.includes(settings.speculative)) settings.speculative = "off";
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

  $("family-defaults").addEventListener("click", () => {
    apply({ ...values(), ...families[$("model_family").value].defaults });
    onEdit();
  });

  providerOptions.renderSummary();
  apply(initial);
  return { values, apply, setExtensions, valid() {
    if (element.checkValidity()) return true;
    const input = element.querySelector("input:invalid, select:invalid");
    const label = input.labels?.[0];
    const row = input.closest?.("[data-adapter-row]");
    let field;
    if (row) {
      const index = adapterRows.rowIndex(row);
      field = {
        template: ADAPTER_FIELD_TEMPLATES[input.dataset.adapterField] || "Text adapter #{index} value",
        params: { index },
      };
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
