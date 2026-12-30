import assert from "node:assert/strict";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

test("extension options render dynamically, track dirty state, preserve draft options on model change, and preserve unknown saved flags", async (t) => {
  const env = await setup(t);
  const { createSettingsForm, sameSettings } = await env.use("settings-form.js");
  const { initFilePicker } = await env.use("file-picker.js");
  const { setLanguage } = await env.use("i18n.js");
  const hy4Extensions = {
    available: true,
    error: "",
    extensions: [
      { name: "qwen38", version: "0.3.29", builtin: true, installed: false, status: "ready" },
      { name: "hy4flash", version: "0.1.0", builtin: false, installed: true, status: "ready" },
      { name: "stale_ext", version: "0.1.0", builtin: false, installed: true, status: "needs update" },
    ],
    excluded: [],
    providers: [{ id: "hy4flash", extension: "hy4flash", available: true, reason: "" }],
    options: [
      { name: "--dfly-model", type: "path", help: "DFly2 drafter checkpoint", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "dfly" },
      { name: "--dfly-draft-tokens", type: "integer", help: "Most tokens DFly2 drafts per step", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "" },
      { name: "--enable-fast", type: "boolean", help: "Enable fast path", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "" },
    ],
    draft_options: { "--dfly-model": { provider: "hy4flash", extension: "hy4flash", mode: "dfly" } },
  };

  let edits = 0;
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => { edits++; }, hy4Extensions);
  assert.equal(env.$("extension-options-section").hidden, false);
  assert.match(env.$("extensions-summary").textContent, /2 loaded \(hy4flash\)/);
  assert.equal(env.$("extensions-warning").hidden, false);
  assert.match(env.$("extensions-warning").textContent, /stale_ext/);

  const dflyInput = env.window.document.querySelector('[data-provider-option="--dfly-model"]');
  const tokensInput = env.window.document.querySelector('[data-provider-option="--dfly-draft-tokens"]');
  const fastInput = env.window.document.querySelector('[data-provider-option="--enable-fast"]');
  assert.ok(dflyInput && tokensInput && fastInput);

  // Dynamic path browse button works via event delegation and enables Use this folder.
  env.window.fetch = async (url) => {
    assert.match(url, /kind=path/);
    return {
      ok: true,
      json: async () => ({
        path: "C:\\models\\dfly2",
        parent: "C:\\models",
        roots: ["C:\\"],
        entries: [{ name: "model-00148-of-00148.safetensors", path: "C:\\models\\dfly2\\model-00148-of-00148.safetensors", directory: false, shards: 1 }],
      }),
    };
  };
  initFilePicker("C:\\");
  env.window.document.querySelector(`[data-browse="${dflyInput.id}"]`).click(); await tick();
  assert.equal(env.$("select-folder").hidden, false);
  assert.match(env.$("picker-entries").textContent, /FILE/);
  env.$("select-folder").click();
  assert.equal(dflyInput.value, "C:\\models\\dfly2");

  tokensInput.value = "5";
  tokensInput.dispatchEvent(new env.window.Event("input", { bubbles: true }));
  fastInput.click();

  const saved = form.values();
  assert.deepEqual({ ...saved.provider_options }, {
    "--dfly-draft-tokens": 5,
    "--dfly-model": "C:\\models\\dfly2",
    "--enable-fast": true,
  });
  assert.equal(sameSettings(saved, env.initial.settings), false);
  assert.equal(sameSettings(saved, structuredClone(saved)), true);

  // Changing the main model keeps extension draft options (--dfly-model) and other options.
  edit(env, "model", "C:\\models\\another.gguf");
  assert.equal(form.values().provider_options["--dfly-model"], "C:\\models\\dfly2");
  assert.equal(form.values().provider_options["--dfly-draft-tokens"], 5);
  assert.equal(form.values().provider_options["--enable-fast"], true);

  // Switching to an executable without hy4flash preserves saved values as removable fallback rows.
  form.apply(saved);
  form.setExtensions({ available: true, error: "", extensions: [], excluded: [], providers: [], options: [], draft_options: {} });
  assert.equal(env.$("extension-options-section").hidden, false);
  assert.deepEqual({ ...form.values().provider_options }, { ...saved.provider_options });
  assert.ok(env.window.document.querySelector(".ext-unknown-tag"));

  // Language switching translates extension chrome without breaking raw flag names.
  setLanguage("zh-CN");
  assert.equal(env.$("refresh-extensions").textContent, "刷新");
  assert.equal(env.window.document.querySelector('[data-provider-option="--dfly-model"]').value, "C:\\models\\dfly2");
  setLanguage("en");

  // Removing an unknown flag updates values and triggers edit callback.
  const beforeEdits = edits;
  env.window.document.querySelector(".ext-remove").click();
  assert.ok(edits > beforeEdits);
  assert.equal(Object.keys(form.values().provider_options).length, 2);
});

test("DFly appears as a speculative drafter and preserves its path in presets", async (t) => {
  const env = await setup(t);
  const { createSettingsForm, sameSettings } = await env.use("settings-form.js");
  const hy4Extensions = {
    available: true,
    error: "",
    extensions: [{ name: "hy4flash", version: "0.6.0", builtin: false, installed: true, status: "ready" }],
    excluded: [],
    providers: [{ id: "hy4flash", extension: "hy4flash", available: true, reason: "", speculative: ["dfly"] }],
    options: [
      { name: "--dfly-model", type: "path", help: "DFly2 drafter", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "dfly" },
      { name: "--dfly-draft-tokens", type: "integer", help: "Draft tokens", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "" },
    ],
    draft_options: { "--dfly-model": { provider: "hy4flash", extension: "hy4flash", mode: "dfly" } },
  };
  const form = createSettingsForm(
    { ...env.initial.settings, model_family: "generic", speculative: "off", provider_options: {} },
    env.initial.families,
    env.initial.modes,
    () => {},
  );
  assert.equal(Array.from(env.$("speculative").options, (option) => option.value).includes("dfly"), false);
  form.setExtensions(hy4Extensions);
  assert.equal(Array.from(env.$("speculative").options, (option) => option.value).includes("dfly"), true);

  edit(env, "speculative", "dfly");
  assert.equal(env.window.document.querySelector('[data-speculative-file="dfly_model"]').hidden, false);
  assert.equal(env.window.document.querySelector('[data-provider-option="--dfly-model"]').closest(".ext-option").hidden, true);
  edit(env, "dfly_model", "C:\\models\\dfly2");
  let values = form.values();
  assert.equal(values.speculative, "dfly");
  assert.equal(values.dfly_model, "C:\\models\\dfly2");
  assert.equal(values.provider_options["--dfly-model"], undefined);
  form.apply(values);
  assert.equal(env.$("speculative").value, "dfly");
  assert.equal(env.$("dfly_model").value, "C:\\models\\dfly2");

  // Changing the main model keeps the active DFly draft and mode.
  edit(env, "model", "C:\\models\\another.gguf");
  assert.equal(env.$("speculative").value, "dfly");
  assert.equal(env.$("dfly_model").value, "C:\\models\\dfly2");
  assert.equal(form.values().provider_options["--dfly-model"], undefined);

  edit(env, "speculative", "off");
  values = form.values();
  assert.equal(values.dfly_model, "");
  assert.equal(values.provider_options["--dfly-model"], undefined);

  // Legacy presets stay untouched until DFly is explicitly selected.
  const legacySettings = {
    ...env.initial.settings,
    model_family: "generic",
    speculative: "off",
    dfly_model: "",
    provider_options: { "--dfly-model": "C:\\models\\legacy-dfly", "--dfly-draft-tokens": 5 },
  };
  form.apply(legacySettings);
  assert.equal(sameSettings(form.values(), legacySettings), true);
  assert.equal(env.$("speculative").value, "off");
  edit(env, "speculative", "dfly");
  assert.equal(env.$("dfly_model").value, "C:\\models\\legacy-dfly");
  values = form.values();
  assert.equal(values.dfly_model, "C:\\models\\legacy-dfly");
  assert.equal(values.provider_options["--dfly-model"], "C:\\models\\legacy-dfly");
  assert.equal(values.provider_options["--dfly-draft-tokens"], 5);

  // Switching to a family without DFly support clears the dedicated field and draft flags.
  edit(env, "model_family", "qwen38_27b");
  values = form.values();
  assert.equal(values.speculative, "off");
  assert.equal(values.dfly_model, "");
  assert.equal(values.provider_options["--dfly-model"], undefined);
  assert.equal(values.provider_options["--dfly-draft-tokens"], 5);
});

test("refreshing extensions updates dynamic provider options and command preview", async (t) => {
  const env = await setup(t);
  const requests = [];
  env.window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    requests.push([url, body]);
    const response = url === "/api/settings" ? structuredClone(env.initial)
      : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
      : url === "/api/preview" ? { command: `gufo ${JSON.stringify(body.provider_options)}` }
      : url === "/api/extensions" ? {
        available: true,
        error: "",
        extensions: [{ name: "hy4flash", version: "0.1.0", builtin: false, installed: true, status: "ready" }],
        excluded: [],
        providers: [{ id: "hy4flash", extension: "hy4flash", available: true, reason: "" }],
        options: [{ name: "--dfly-model", type: "path", help: "DFly2 drafter", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "dfly" }],
        draft_options: { "--dfly-model": { provider: "hy4flash", extension: "hy4flash", mode: "dfly" } },
      }
      : assert.fail(`Unexpected request ${url}`);
    return { ok: true, json: async () => response };
  };
  await env.use("app.js"); await tick();
  assert.equal(env.$("extension-options-section").hidden, true);
  env.$("refresh-extensions").click(); await tick();
  const extReq = requests.find(([url]) => url === "/api/extensions");
  assert.ok(extReq);
  assert.equal(extReq[1].refresh, true);
  assert.equal(env.$("extension-options-section").hidden, false);
  assert.ok(env.window.document.querySelector('[data-provider-option="--dfly-model"]'));
});

test("extensions manager dialog enforces trust confirmation for Git URLs and streams job updates", async (t) => {
  const env = await setup(t);
  const { createExtensionsDialog } = await env.use("extensions-dialog.js");
  const requests = [];
  let updatedInfo = null;
  let serverActive = false;

  env.window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    requests.push([url, body]);
    if (url === "/api/extensions/catalog") {
      return {
        ok: true,
        json: async () => ({
          available: true,
          registry_error: "",
          extensions: [
            { name: "qwen38", version: "0.3.29", builtin: true, installed: false, status: "ready" },
            { name: "lfm3", newest: "0.4.0", builtin: false, installed: false, description: "LFM3 model" },
            { name: "hy4flash", version: "0.1.0", builtin: false, installed: true, status: "needs update", sourceKind: "git", source: "https://github.com/franzmoca/hy4-gufo-extension", revision: "abc1234" },
          ],
        }),
      };
    }
    if (url === "/api/extensions/job") {
      return { ok: true, json: async () => ({ state: "idle", logs: [] }) };
    }
    if (url === "/api/extensions/install") {
      return {
        ok: true,
        json: async () => ({
          state: "succeeded",
          operation: "install",
          target: body.source,
          exit_code: 0,
          logs: ["Configuring...", "Installed"],
          extensions: { available: true, extensions: [], options: [{ name: "--dfly-model", type: "path", help: "DFly2", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "dfly" }], draft_options: {} },
        }),
      };
    }
    assert.fail(`Unexpected request ${url}`);
  };

  const dialog = createExtensionsDialog({
    getExecutable: () => "C:\\gufo\\gufo.exe",
    isServerActive: () => serverActive,
    onExtensionsUpdated: (info) => { updatedInfo = info; },
  });

  await dialog.open();
  assert.equal(env.$("extensions-dialog").open, true);
  assert.match(env.$("ext-catalog-list").textContent, /lfm3/);
  assert.match(env.$("ext-catalog-list").textContent, /Needs update/);

  // Git URL install opens the trust confirmation dialog first.
  const gitUrl = "https://github.com/franzmoca/hy4-gufo-extension@abc1234";
  env.$("ext-source-input").value = gitUrl;
  env.$("ext-install-button").click();
  assert.equal(env.$("extension-trust-dialog").open, true);
  assert.equal(env.$("extension-trust-source").textContent, gitUrl);
  env.$("extension-trust-dialog").querySelector("button[value='cancel']").click(); await tick();
  assert.equal(env.$("extension-trust-dialog").open, false);
  assert.equal(requests.filter(([url]) => url === "/api/extensions/install").length, 0);

  // Confirming trust sends confirmed: true and propagates refreshed extensions.
  env.$("ext-install-button").click();
  assert.equal(env.$("extension-trust-dialog").open, true);
  env.$("extension-trust-dialog").querySelector("button[value='confirm']").click(); await tick();
  assert.equal(env.$("extension-trust-dialog").open, false);
  const installCall = requests.find(([url]) => url === "/api/extensions/install");
  assert.ok(installCall);
  assert.equal(installCall[1].confirmed, true);
  assert.equal(installCall[1].source, gitUrl);
  assert.equal(env.$("ext-job-logs").textContent, "Configuring...\nInstalled");
  assert.ok(updatedInfo);

  // When server becomes active, extension action buttons disable and warning shows.
  serverActive = true;
  dialog.syncServerState();
  assert.equal(env.$("ext-server-warning").hidden, false);
  assert.equal(env.$("ext-install-button").disabled, true);
  assert.equal(env.$("ext-update-all").disabled, true);
});

test("extensions dialog reports the engine extension API and blocks builds without an SDK", async (t) => {
  const env = await setup(t);
  const { createExtensionsDialog } = await env.use("extensions-dialog.js");
  env.window.fetch = async (url) => {
    if (url === "/api/extensions/catalog") {
      return {
        ok: true,
        json: async () => ({
          available: true,
          registry_error: "",
          extensions: [{ name: "lfm3", newest: "0.4.0", builtin: false, installed: false }],
        }),
      };
    }
    if (url === "/api/extensions/job") return { ok: true, json: async () => ({ state: "idle", logs: [] }) };
    assert.fail(`Unexpected request ${url}`);
  };

  let info = { available: true, api_version: "0.3.35", sdk: { present: true, build_id: "build" }, extensions: [] };
  const dialog = createExtensionsDialog({
    getExecutable: () => "C:\\gufo\\gufo.exe",
    getExtensionInfo: () => info,
    isServerActive: () => false,
    onExtensionsUpdated: () => {},
  });
  await dialog.open();
  assert.equal(env.$("ext-api-status").hidden, false);
  assert.equal(env.$("ext-api-status").textContent, "Extension API 0.3.35");
  assert.equal(env.$("ext-sdk-warning").hidden, true);
  assert.equal(env.$("ext-install-button").disabled, false);
  assert.equal(env.$("ext-catalog-list").querySelector("button[data-ext-action]").disabled, false);

  // Without an SDK beside the engine, Gufo cannot build a module: say so and block the buttons.
  info = { available: true, api_version: "0.3.35", sdk: { present: false, build_id: "" }, extensions: [] };
  dialog.syncServerState();
  assert.equal(env.$("ext-sdk-warning").hidden, false);
  assert.equal(env.$("ext-install-button").disabled, true);
  assert.equal(env.$("ext-update-all").disabled, true);
  assert.equal(env.$("ext-catalog-list").querySelector("button[data-ext-action]").disabled, true);
});

test("closing extensions dialog cancels in-flight job polls and status polling re-enables Start and Setup when done", async (t) => {
  const env = await setup(t);
  let jobPolls = 0;
  let resolveInFlightPoll = null;
  let nextJobState = { state: "idle", logs: [] };
  let extensionsRunning = false;

  env.window.fetch = async (url) => {
    if (url === "/api/settings") return { ok: true, json: async () => structuredClone(env.initial) };
    if (url === "/api/status") {
      return { ok: true, json: async () => ({ state: "stopped", logs: [], pid: null, extensions_running: extensionsRunning }) };
    }
    if (url === "/api/preview") return { ok: true, json: async () => ({ command: "gufo" }) };
    if (url === "/api/extensions/catalog") {
      return {
        ok: true,
        json: async () => ({
          available: true,
          registry_error: "",
          extensions: [{ name: "lfm3", newest: "0.4.0", builtin: false, installed: false }],
        }),
      };
    }
    if (url === "/api/extensions/install") {
      extensionsRunning = true;
      nextJobState = { state: "running", operation: "install", target: "lfm3", logs: ["Building..."] };
      return { ok: true, json: async () => structuredClone(nextJobState) };
    }
    if (url === "/api/extensions/job") {
      jobPolls += 1;
      if (jobPolls === 2) {
        return new Promise((resolve) => {
          resolveInFlightPoll = () => resolve({
            ok: true,
            json: async () => ({ state: "running", operation: "install", target: "lfm3", logs: ["Stale after close"] }),
          });
        });
      }
      return { ok: true, json: async () => structuredClone(nextJobState) };
    }
    assert.fail(`Unexpected request ${url}`);
  };

  await env.use("app.js");
  await tick();
  assert.equal(env.$("start-button").disabled, false);
  assert.equal(env.$("setup-action-install").disabled, false);

  env.$("manage-extensions").click();
  await tick(); await tick();
  assert.equal(jobPolls, 1);

  env.$("ext-source-input").value = "lfm3";
  env.$("ext-install-button").click();
  await tick(); await tick();
  assert.equal(env.$("start-button").disabled, true);
  assert.equal(env.$("setup-action-install").disabled, true);
  assert.equal(env.$("setup-execute-button").disabled, true);

  // Wait for the 800ms poll to fire and remain in-flight, then close the modal before it resolves.
  await new Promise((resolve) => setTimeout(resolve, 900));
  assert.equal(jobPolls, 2);
  assert.ok(resolveInFlightPoll);
  env.$("extensions-dialog").close();

  // Resolving the stale in-flight response must not update logs or reschedule dialog polling.
  resolveInFlightPoll();
  await tick(); await tick();
  assert.equal(env.$("ext-job-logs").textContent, "Building...");
  assert.equal(env.$("start-button").disabled, true);
  assert.equal(env.$("setup-action-install").disabled, true);

  // Once the background extension task finishes on the server, the next /api/status poll
  // re-enables Start and Setup even while the extensions dialog remains closed.
  extensionsRunning = false;
  nextJobState = { state: "succeeded", operation: "install", target: "lfm3", exit_code: 0, logs: ["Installed"] };
  await new Promise((resolve) => setTimeout(resolve, 1150));
  assert.equal(jobPolls, 2);
  assert.equal(env.$("extensions-dialog").open, false);
  assert.equal(env.$("start-button").disabled, false);
  assert.equal(env.$("setup-action-install").disabled, false);
  assert.equal(env.$("setup-execute-button").disabled, false);
});

test("createPoller catches rejected polls cleanly and discards rejections after stop", async (t) => {
  const env = await setup(t);
  const { createPoller } = await env.use("poller.js");

  // Unhandled rejection safety when no onError is provided.
  let calls = 0;
  const silentPoller = createPoller({
    intervalMs: 20,
    poll: async () => {
      calls += 1;
      throw new Error("boom");
    },
    onValue: () => true,
  });
  await silentPoller.startNow();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(calls, 1);

  // Stopping cancels an in-flight rejection so onError is never invoked.
  let rejectInFlight;
  let errorsSeen = 0;
  const guardedPoller = createPoller({
    intervalMs: 20,
    poll: () => new Promise((_, reject) => { rejectInFlight = reject; }),
    onValue: () => true,
    onError: () => { errorsSeen += 1; return false; },
  });
  const pending = guardedPoller.startNow();
  guardedPoller.stop();
  rejectInFlight(new Error("late failure"));
  await pending;
  assert.equal(errorsSeen, 0);
});
