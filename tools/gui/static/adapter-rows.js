import { t, text, rawText, option } from "./i18n.js";
import { $ } from "./api.js";
import { adapterKinds, inactiveFlag, legacyAdapterFlags } from "./adapter-options.js";

export function createAdapterRows({ getProviderValues, getExtensionInfo, onStructureChange }) {
  let adapterInputSequence = 0;

  function rowElements() {
    const container = $("adapter-rows");
    return container ? Array.from(container.querySelectorAll("[data-adapter-row]")) : [];
  }

  function read() {
    return rowElements().map((row) => {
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

  function renumber() {
    rowElements().forEach((row, index) => {
      const badge = row.querySelector(".adapter-index");
      if (badge) rawText(badge, `#${index}`);
    });
  }

  function createRow(entry, index) {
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

  function render(entries) {
    const container = $("adapter-rows");
    if (!container) return;
    const list = Array.isArray(entries) ? entries : [];
    container.replaceChildren(...list.map((entry, index) => {
      const safe = entry && typeof entry === "object" ? entry : {};
      return createRow(safe, index);
    }));
    renumber();
  }

  function status(rows) {
    const legacyFlags = legacyAdapterFlags(getProviderValues());
    const required = new Set();
    for (const row of rows) {
      const spec = adapterKinds[row.kind];
      required.add(row.scale === 1 && spec.unit ? spec.unit : spec.scaled);
    }
    if (rows.length && $("lora_init_without_apply")?.checked) required.add(inactiveFlag);
    for (const flag of legacyFlags) required.add(flag);
    return { legacyFlags, required: Array.from(required) };
  }

  function renderSummary(rows) {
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
    const { legacyFlags, required } = status(rows);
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
    const extensionInfo = getExtensionInfo();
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

  function update() {
    const rows = rowElements();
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
    renderSummary(rows.map((row) => {
      const kind = row.querySelector('[data-adapter-field="kind"]')?.value || "lora";
      const scaleInput = row.querySelector('[data-adapter-field="scale"]');
      const scale = scaleInput ? (scaleInput.value === "" ? NaN : scaleInput.valueAsNumber) : NaN;
      return { kind, scale };
    }));
  }

  function structureEdited() {
    renumber();
    onStructureChange();
  }

  $("add-adapter")?.addEventListener("click", () => {
    const container = $("adapter-rows");
    if (!container) return;
    const row = createRow({ path: "", scale: 1, kind: "lora" }, rowElements().length);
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

  return {
    read,
    render,
    update,
    rowIndex(row) {
      return rowElements().indexOf(row);
    },
  };
}
