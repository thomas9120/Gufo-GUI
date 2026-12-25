import { text, rawText, t, initLanguage, errorTemplate, errorParams, errorDetail } from "./i18n.js";
import { $, api, notice } from "./api.js";
import { createSettingsForm, sameSettings } from "./settings-form.js";
import { createPresets } from "./presets.js";
import { initFilePicker } from "./file-picker.js";
import { createRuntime } from "./runtime.js";
import { createLiveAdapters } from "./live-adapters.js";
import { confirmBusyAction } from "./busy-actions.js";
import { createExtensionsDialog } from "./extensions-dialog.js";
import { createSetupView } from "./setup.js";
import { ask } from "./dialogs.js";

initLanguage();

let form, presets, extensionsDialog, setupView, defaultSettings, busy = false, closed = false;
let currentView = "launcher", executableExists = true;
let previewTimer, previewVersion = 0, copiedTimer;
let extensionsTimer, extensionsVersion = 0, inspectedExecutable = null, extensionInfo = null;
const liveAdapters = createLiveAdapters({ action: (callback) => action(callback) });
const runtime = createRuntime(onRuntimeChange, liveAdapters);

function isServerActive() {
  const state = runtime.state;
  return state.pid != null || ["loading", "ready", "stopping"].includes(state.state);
}

function isSetupRunning() {
  return Boolean(setupView?.isRunning());
}

function isExtensionRunning() {
  return Boolean(extensionsDialog?.isRunning());
}

function syncStartButton() {
  $("start-button").disabled = !form || busy || isServerActive() || isSetupRunning() || isExtensionRunning() || closed;
}

function onRuntimeChange(state) {
  if (typeof state?.extensions_running === "boolean") {
    extensionsDialog?.syncExternalRunning(state.extensions_running);
  }
  updateControls();
}

function setView(view) {
  currentView = view === "setup" ? "setup" : "launcher";
  const isSetup = currentView === "setup";
  $("launcher-view").hidden = isSetup;
  $("setup-view").hidden = !isSetup;
  $("nav-launcher").classList.toggle("active", !isSetup);
  $("nav-setup").classList.toggle("active", isSetup);
  if (isSetup) {
    $("nav-setup").setAttribute("aria-current", "page");
    $("nav-launcher").removeAttribute("aria-current");
    setupView?.open();
  } else {
    $("nav-launcher").setAttribute("aria-current", "page");
    $("nav-setup").removeAttribute("aria-current");
  }
  updateControls();
}

function updateInstallBanner() {
  const banner = $("install-banner");
  if (!banner) return;
  banner.hidden = executableExists || isSetupRunning();
}

function updateSetupPill() {
  const pill = $("setup-running-pill");
  if (!pill) return;
  const setupRunning = isSetupRunning();
  pill.hidden = !setupRunning || currentView === "setup";
  if (!pill.hidden) {
    const phase = setupView.phaseLabel();
    text(pill, phase ? "Setup · {detail}" : "Setup running…", phase ? { detail: phase } : {});
  }
}

function updateControls() {
  const state = runtime.state;
  const active = isServerActive();
  $("settings-form").inert = !form || busy || closed;
  $("clear-settings").disabled = !form || busy || closed;
  syncStartButton();
  $("stop-button").disabled = busy || !active || state.state === "stopping" || closed;
  $("exit-button").disabled = busy || closed;
  presets?.render();
  extensionsDialog?.syncServerState();
  setupView?.syncServerState();
  liveAdapters.sync({ busy, closed });
  updateInstallBanner();
  updateSetupPill();
  const different = active && state.running && form && !sameSettings(form.values(), state.running.settings);
  text($("next-launch-note"), different
    ? "These settings differ from the running server. Changes apply to the next launch."
    : "Changes apply to the next launch.");
}

async function preview(version) {
  try {
    const result = await api("preview", form.values());
    if (version === previewVersion) rawText($("command"), result.command);
  } catch (error) {
    if (version === previewVersion) text($("command"), errorTemplate(error), errorParams(error));
  }
}

async function inspectExtensions(executable, refresh = false) {
  const version = ++extensionsVersion;
  try {
    const info = await api("extensions", { executable, refresh });
    if (version !== extensionsVersion || !form) return;
    inspectedExecutable = executable;
    extensionInfo = info;
    if (info?.available) executableExists = true;
    form.setExtensions(info);
    updateControls();
    const pv = ++previewVersion;
    preview(pv);
  } catch (error) {
    if (version === extensionsVersion && refresh) notice(errorTemplate(error), false, errorParams(error));
  }
}

function edited() {
  updateControls();
  clearTimeout(previewTimer);
  const version = ++previewVersion;
  previewTimer = setTimeout(() => preview(version), 250);
  if (form) {
    const currentExe = form.values().executable;
    if (inspectedExecutable !== null && currentExe !== inspectedExecutable) {
      clearTimeout(extensionsTimer);
      extensionsTimer = setTimeout(() => inspectExtensions(currentExe, false), 400);
    }
  }
}

async function action(callback) {
  if (busy || closed) return;
  // The form is inert while busy, which drops focus from its buttons and
  // from dialogs that return focus to them.
  const focused = document.activeElement;
  busy = true; updateControls(); notice("");
  try { return await callback(); }
  catch (error) { notice(errorTemplate(error), false, errorParams(error)); }
  finally {
    busy = false; updateControls();
    if ((!document.activeElement || document.activeElement === document.body) && focused?.isConnected) {
      focused.focus({ preventScroll: true });
    }
  }
}

$("settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  action(async () => runtime.render(await api("start", { settings: form.values(), preset_id: presets.id })));
});
$("clear-settings").addEventListener("click", () => {
  if (!form || !defaultSettings || busy || closed) return;
  form.apply(defaultSettings);
  edited();
  notice("Settings cleared to defaults. Saved presets and the running server are unchanged.", true);
});
$("stop-button").addEventListener("click", () => action(async () => {
  if (await confirmBusyAction(runtime.state, "stop")) runtime.render(await api("stop", {}));
}));
$("exit-button").addEventListener("click", () => action(async () => {
  if (setupView?.isRunning()) {
    const choice = await ask($("setup-cancel-dialog"));
    if (choice !== "confirm") return;
  }
  if (!await confirmBusyAction(runtime.state, "exit")) return;
  await api("exit", {});
  closed = true;
  extensionsDialog?.dispose();
  setupView?.dispose();
  runtime.close();
  notice("Launcher closed. Saved presets will be restored next time.", true);
}));
$("nav-launcher")?.addEventListener("click", () => setView("launcher"));
$("nav-setup")?.addEventListener("click", () => setView("setup"));
$("install-banner-button")?.addEventListener("click", () => setView("setup"));
$("setup-running-pill")?.addEventListener("click", () => setView("setup"));
$("copy-url").addEventListener("click", () => action(async () => {
  await navigator.clipboard.writeText($("api-url").textContent);
  notice("API address copied.", true);
  // The notice is at the top of the page, usually out of view from here.
  text($("copy-url"), "Copied");
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => text($("copy-url"), "Copy"), 1500);
}));
$("refresh-extensions")?.addEventListener("click", () => {
  if (!form || busy || closed) return;
  inspectExtensions(form.values().executable, true);
});
window.addEventListener("beforeunload", (event) => {
  if (!closed && presets?.dirty()) { event.preventDefault(); event.returnValue = ""; }
});

updateControls();
(async () => {
  try {
    const result = await api("settings");
    defaultSettings = result.defaults || result.settings;
    if (result.setup) {
      executableExists = Boolean(result.setup.executable_exists || result.setup.default_executable_exists);
    }
    inspectedExecutable = result.settings.executable;
    extensionInfo = result.extensions;
    form = createSettingsForm(result.settings, result.families, result.modes, edited, result.extensions);
    presets = createPresets(result, form, action, edited);
    extensionsDialog = createExtensionsDialog({
      getExecutable: () => form.values().executable,
      getExtensionInfo: () => extensionInfo,
      isServerActive: () => isServerActive() || isSetupRunning(),
      onExtensionsUpdated: (info) => {
        inspectedExecutable = form.values().executable;
        extensionInfo = info;
        form.setExtensions(info);
        edited();
      },
      onStateChange: updateControls,
    });
    setupView = createSetupView({
      isServerActive,
      isExtensionRunning,
      onStateChange: () => {
        updateInstallBanner();
        updateSetupPill();
        syncStartButton();
        extensionsDialog?.syncServerState();
      },
      onGoToLauncher: () => setView("launcher"),
      onEngineBuilt: (builtExecutable) => {
        if (builtExecutable) {
          executableExists = true;
          if (defaultSettings) defaultSettings = { ...defaultSettings, executable: builtExecutable };
          const currentExe = form.values().executable;
          if (!currentExe || currentExe !== builtExecutable) {
            $("executable").value = builtExecutable;
            $("executable").dispatchEvent(new Event("change", { bubbles: true }));
          }
          inspectExtensions(builtExecutable, true);
          notice(t("Gufo engine built at {path}.", { path: builtExecutable }), true);
        }
        updateInstallBanner();
      },
    });
    setupView.seedSummary(result.setup);
    initFilePicker(result.home);
    text($("settings-location"), "Settings · {path}", { path: result.path });
    edited();
    if (result.warning) {
      notice("{detail} Defaults are shown; your saved file has not been changed.", false, {
        detail: result.warning_i18n || result.warning,
      });
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get("view") === "setup") setView("setup");
    runtime.poll();
  } catch (error) { notice("Could not load settings. {detail}", false, { detail: errorDetail(error) }); }
})();
