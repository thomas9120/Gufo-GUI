import { text, errorTemplate, errorParams } from "./i18n.js";
import { $, api } from "./api.js";

function cleanPath(value) {
  let trimmed = (value || "").trim();
  if (trimmed.length >= 2 && trimmed[0] === trimmed.at(-1) && (trimmed[0] === '"' || trimmed[0] === "'")) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parentOf(value) {
  const cleaned = cleanPath(value);
  if (!cleaned) return "";
  const normalized = /^[a-z]:[\\/]*$/i.test(cleaned) || /^[\\/]+$/.test(cleaned)
    ? cleaned
    : cleaned.replace(/[\\/]+$/, "");
  let parent = normalized.replace(/[\\/][^\\/]*$/, "");
  if (/^[a-z]:$/i.test(parent)) parent += "\\";
  else if (!parent && normalized.startsWith("/")) parent = "/";
  return parent && parent !== normalized ? parent : "";
}

function uniquePaths(paths) {
  const result = [];
  for (const candidate of paths) {
    const cleaned = cleanPath(candidate);
    if (cleaned && !result.includes(cleaned)) result.push(cleaned);
  }
  return result;
}

export function initFilePicker(homeFolder) {
  let pickerTarget, pickerKind, listing, browseVersion = 0;

  async function browse(path, fallbacks = []) {
    const version = ++browseVersion;
    listing = null;
    $("picker-filter").value = "";
    text($("picker-error"), "");
    text($("picker-entries"), "Loading folder…");
    $("select-folder").disabled = true;
    try {
      const apiKind = pickerKind === "models_folder" ? "gguf" : pickerKind;
      const result = await api(`browse?${new URLSearchParams({ path, kind: apiKind })}`);
      if (version !== browseVersion) return false;
      listing = result;
      $("picker-path").value = listing.path;
      $("picker-roots").replaceChildren(...listing.roots.map((root, index) => {
        const button = document.createElement("button");
        button.type = "button"; if (index === 0) text(button, "Home"); else button.textContent = root;
        button.addEventListener("click", () => browse(root));
        return button;
      }));
      $("select-folder").disabled = false;
      renderFiles();
      return true;
    } catch (error) {
      if (version !== browseVersion) return false;
      const nextIndex = fallbacks.findIndex((candidate) => candidate && candidate !== path);
      if (nextIndex !== -1) return browse(fallbacks[nextIndex], fallbacks.slice(nextIndex + 1));
      listing = null;
      text($("picker-entries"), "");
      text($("picker-error"), errorTemplate(error), errorParams(error));
      return false;
    }
  }

  function choose(path) {
    const target = $(pickerTarget);
    if (!target) return $("file-dialog").close();
    target.value = path;
    target.dispatchEvent(new Event("change", { bubbles: true }));
    $("file-dialog").close();
  }

  function renderFiles() {
    if (!listing) return;
    const filter = $("picker-filter").value.toLocaleLowerCase();
    const entries = listing.entries.filter((entry) => entry.name.toLocaleLowerCase().includes(filter));
    delete $("picker-entries").dataset.i18n;
    $("picker-entries").replaceChildren(...entries.map((entry) => {
      const safetensorsFile = !entry.directory && pickerKind === "model" && entry.name.toLowerCase().endsWith(".safetensors");
      const previewOnly = !entry.directory && (pickerKind === "models_folder" || safetensorsFile);
      const row = document.createElement(previewOnly ? "div" : "button");
      if (previewOnly) row.className = "file-preview";
      else row.type = "button";
      const icon = document.createElement("span"); icon.className = "file-icon";
      text(icon, entry.directory ? "DIR"
        : safetensorsFile ? "SAFE"
        : pickerKind === "gguf" || pickerKind === "models_folder" || pickerKind === "model" ? "GGUF"
        : pickerKind === "executable" ? "EXE" : "FILE");
      const name = document.createElement("span"); name.textContent = entry.name;
      row.append(icon, name);
      if (!entry.directory && entry.shards > 1) {
        const shards = document.createElement("small"); text(shards, "{count} shards", { count: entry.shards });
        row.append(shards);
      }
      if (!previewOnly) {
        row.addEventListener("click", () => entry.directory ? browse(entry.path) : choose(entry.path));
      }
      return row;
    }));
    if (!entries.length) {
      const emptyMessage = filter ? "No matching files or folders."
        : pickerKind === "models_folder" ? "No GGUF files or subfolders in this folder."
        : pickerKind === "model" ? "No GGUF files, safetensors shards, or subfolders in this folder."
        : pickerKind === "folder" ? "No subfolders in this folder."
        : "No matching files or folders.";
      text($("picker-entries"), emptyMessage);
    }
  }

  document.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-browse]");
    if (!button) return;
    pickerTarget = button.dataset.browse; pickerKind = button.dataset.kind;
    const defaultTitle = pickerKind === "folder" || pickerKind === "models_folder" ? "Choose a folder"
      : pickerKind === "model" ? "Choose a model or checkpoint folder"
      : pickerKind === "path" ? "Choose a file or folder" : "Choose a file";
    text($("picker-title"), button.getAttribute("data-i18n-aria-label") || button.getAttribute("aria-label") || defaultTitle);
    const hint = $("picker-hint");
    if (hint) {
      text(hint, pickerKind === "models_folder"
        ? "GGUF files are shown for reference. Click Use this folder to select this folder."
        : pickerKind === "model"
          ? "GGUF files are selectable. Safetensors files are shown for reference; select their checkpoint folder."
          : pickerKind === "folder" ? "Open a folder and click Use this folder to select it."
          : "Split models appear once, using their first shard.");
    }
    $("select-folder").hidden = !["folder", "models_folder", "model", "path"].includes(pickerKind);
    $("picker-roots").replaceChildren();
    const homeButton = document.createElement("button");
    homeButton.type = "button"; text(homeButton, "Home");
    homeButton.addEventListener("click", () => browse(homeFolder));
    $("picker-roots").append(homeButton);
    $("file-dialog").showModal();
    const current = cleanPath($(pickerTarget)?.value || "");
    const parent = parentOf(current);
    const modelsDir = cleanPath($("models_dir").value || "");
    const candidates = pickerKind === "models_folder"
      ? uniquePaths([current, parent, homeFolder])
      : pickerKind === "model"
        ? uniquePaths(pickerTarget === "model"
          ? [modelsDir, current, parent, homeFolder]
          : [current, parent, modelsDir, homeFolder])
        : pickerKind === "folder" || pickerKind === "path"
          ? uniquePaths([current, parent, modelsDir, homeFolder])
          : pickerTarget === "model"
            ? uniquePaths([modelsDir, parent, homeFolder])
            : uniquePaths([parent, modelsDir, homeFolder]);
    browse(candidates[0] || "", candidates.slice(1));
  });
  $("close-picker").addEventListener("click", () => $("file-dialog").close());
  $("file-dialog").addEventListener("close", () => { ++browseVersion; });
  $("picker-filter").addEventListener("input", renderFiles);
  $("picker-up").addEventListener("click", () => { if (listing) browse(listing.parent); });
  $("picker-go").addEventListener("click", () => browse($("picker-path").value));
  $("picker-path").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); browse(event.target.value); } });
  $("select-folder").addEventListener("click", async () => {
    const typed = cleanPath($("picker-path").value);
    if (listing && (!typed || typed === listing.path)) {
      choose(listing.path);
      return;
    }
    if (typed && await browse(typed) && listing) choose(listing.path);
  });

}
