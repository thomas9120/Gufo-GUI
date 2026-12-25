import assert from "node:assert/strict";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

test("preset switching supports cancel, discard, and save without starting the server", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { createPresets } = await env.use("presets.js");
  const { settings, families, modes } = env.initial;
  const document = env.initial.document;
  document.presets.push({ id: "second", name: "Second", settings: {
    ...document.presets[0].settings, context: 65536, model: "C:\\second.gguf",
    speculative: "mtp", mtp_model: "C:\\sidecar.gguf", mmproj: "C:\\projector.gguf",
  } });
  let presets;
  const form = createSettingsForm(settings, families, modes, () => presets?.render());
  const requests = [];
  env.window.fetch = async (url, options) => {
    requests.push([url, JSON.parse(options.body)]);
    const body = requests.at(-1)[1];
    assert.equal(url, "/api/presets");
    assert.equal(body.action, "save");
    document.presets[0].settings = { ...document.presets[0].settings, context: body.settings.context };
    document.revision++;
    return { ok: true, json: async () => ({ document: structuredClone(document) }) };
  };
  const errors = [];
  const action = async (fn) => { try { await fn(); } catch (error) { errors.push(error); } };
  presets = createPresets(env.initial, form, action, () => presets.render());
  presets.render();
  edit(env, "context", "8192");
  edit(env, "preset-select", "second");
  presets.render(); // Runtime refreshes must preserve the pending choice.
  assert.equal(env.$("preset-select").value, "second");
  assert.equal(presets.id, "default");
  assert.equal(form.values().context, 8192);
  assert.equal(env.$("unsaved-dialog").open, false);
  env.$("load-preset").click();
  assert.equal(env.$("unsaved-dialog").open, true);
  env.$("unsaved-dialog").close("cancel"); await tick();
  assert.equal(presets.id, "default");
  assert.equal(form.values().context, 8192);
  assert.equal(env.$("preset-select").value, "second");
  env.$("load-preset").click();
  env.$("unsaved-dialog").close("discard"); await tick();
  assert.equal(presets.id, "second");
  assert.equal(env.$("loaded-preset").textContent, "Loaded preset: Second");
  assert.equal(form.values().mtp_model, "C:\\sidecar.gguf");
  assert.equal(form.values().mmproj, "C:\\projector.gguf");
  assert.equal(presets.dirty(), false);
  edit(env, "preset-select", "default");
  env.$("load-preset").click(); await tick();
  edit(env, "context", "16384");
  edit(env, "preset-select", "second");
  env.$("load-preset").click();
  env.$("unsaved-dialog").close("save"); await tick();
  assert.equal(presets.id, "second");
  assert.equal(requests.length, 1);
  assert.equal(requests[0][1].id, "default");
  assert.equal(requests[0][1].settings.context, 16384);
  assert.equal(env.$("preset-select").value, "second");
  assert.deepEqual(errors, []);
});

test("runtime display reports the launch snapshot independently of form edits", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const runtime = createRuntime(() => {});
  edit(env, "host", "192.168.1.10");
  runtime.render({ state: "stopped", logs: [] });
  assert.equal(env.$("api-url").textContent, "http://192.168.1.10:8080/v1");
  edit(env, "host", "0.0.0.0");
  runtime.render({ state: "stopped", logs: [] });
  assert.equal(env.$("api-url").textContent, "http://127.0.0.1:8080/v1");
  const state = { state: "ready", pid: 123, logs: [], base_url: "http://127.0.0.1:8080/v1", model_name: "gufo",
    running: { preset_name: "Flash 32K", modified: true, settings: env.initial.settings } };
  runtime.render(state);
  edit(env, "host", "192.168.1.20");
  runtime.render(state);
  assert.equal(env.$("api-url").textContent, state.base_url);
  edit(env, "context", "65536");
  assert.equal(env.$("running-preset").textContent, "Running: Flash 32K (modified)");
  runtime.render({ ...state, state: "stopped", pid: null });
  assert.equal(env.$("running-preset").textContent, "Last launch: Flash 32K (modified)");
});

test("save as, rename, failed save, and delete keep the correct draft", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { createPresets } = await env.use("presets.js");
  const { settings, families, modes } = env.initial;
  let document = structuredClone(env.initial.document);
  let failSave = false, presets;
  const form = createSettingsForm(settings, families, modes, () => presets?.render());
  const errors = [];
  const action = async (fn) => { try { await fn(); } catch (error) { errors.push(error.message); } };
  env.window.fetch = async (url, options) => {
    assert.equal(url, "/api/presets");
    const body = JSON.parse(options.body);
    if (failSave) return { ok: false, json: async () => ({ error: "disk full" }) };
    if (body.action === "create") {
      const values = { ...body.settings };
      for (const key of ["executable", "models_dir", "port"]) delete values[key];
      document.presets.push({ id: "copy", name: body.name, settings: values });
      document.selected_preset = "copy";
    } else if (body.action === "rename") {
      document.presets[1].name = body.name;
    } else if (body.action === "delete") {
      document.presets.pop(); document.selected_preset = "default";
    } else assert.fail(`Unexpected action ${body.action}`);
    document.revision++;
    return { ok: true, json: async () => ({ document: structuredClone(document) }) };
  };
  presets = createPresets(env.initial, form, action, () => presets.render());
  presets.render();
  edit(env, "context", "8192");
  env.$("save-as-preset").click();
  env.$("preset-name").value = "Copy";
  env.$("preset-name-dialog").close("save"); await tick();
  assert.equal(presets.id, "copy");
  assert.equal(presets.dirty(), false);
  edit(env, "context", "16384");
  env.$("rename-preset").click();
  env.$("preset-name").value = "Renamed";
  env.$("preset-name-dialog").close("save"); await tick();
  assert.equal(form.values().context, 16384);
  assert.equal(presets.dirty(), true);
  assert.equal(env.$("preset-select").selectedOptions[0].textContent, "Renamed");
  failSave = true;
  env.$("save-button").click(); await tick();
  assert.equal(presets.dirty(), true);
  assert.equal(form.values().context, 16384);
  assert.deepEqual(errors, ["disk full"]);
  failSave = false;
  env.$("delete-preset").click();
  env.$("unsaved-dialog").close("discard"); await tick();
  env.$("delete-dialog").close("delete"); await tick();
  assert.equal(presets.id, "default");
  assert.equal(env.$("delete-preset").disabled, true);
  assert.equal(form.values().context, settings.context);
});


test("application initializes and previews edits without launching or saving", async (t) => {
  const env = await setup(t);
  env.initial.document.presets.push({ id: "second", name: "Second", settings: {
    ...env.initial.document.presets[0].settings, context: 65536,
  } });
  const requests = [];
  env.window.fetch = async (url, options) => {
    requests.push(url);
    const response = url === "/api/settings" ? structuredClone(env.initial)
      : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
      : url === "/api/preview" ? { command: `gufo --context ${JSON.parse(options.body).context}` }
      : assert.fail(`Unexpected request ${url}`);
    return { ok: true, json: async () => response };
  };
  await env.use("app.js"); await tick();
  assert.equal(env.$("notice").textContent, "");
  assert.equal(env.$("settings-form").inert, false);
  assert.equal(env.$("start-button").disabled, false);
  assert.equal(env.$("preset-select").selectedOptions[0].textContent, "Default");
  edit(env, "context", "8192");
  edit(env, "preset-select", "second");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(env.$("preset-select").value, "second");
  assert.equal(env.$("loaded-preset").textContent, "Loaded preset: Default");
  assert.equal(env.$("command").textContent, "gufo --context 8192");
  assert.equal(env.$("saved-state").textContent, "Unsaved changes");
  env.$("load-preset").click();
  assert.equal(env.$("unsaved-dialog").open, true);
  env.$("unsaved-dialog").close("discard"); await tick();
  assert.equal(env.$("settings-form").inert, false);
  assert.equal(env.$("preset-select").value, "second");
  assert.equal(env.$("loaded-preset").textContent, "Loaded preset: Second");
  assert.equal(env.$("context").value, "65536");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(env.$("command").textContent, "gufo --context 65536");
  assert.deepEqual([...new Set(requests)].sort(), ["/api/preview", "/api/settings", "/api/status"]);
});

test("Clear all resets form fields and extension options to defaults without saving presets", async (t) => {
  const env = await setup(t);
  const requests = [];
  const customSettings = {
    ...env.initial.defaults,
    model_family: "qwen4_35b_a3b",
    models_dir: "D:\\models\\Qwen4",
    model: "D:\\models\\Qwen4\\qwen4.gguf",
    speculative: "dflash2",
    dflash_model: "D:\\models\\Qwen4-DFlash2",
    mmproj: "D:\\models\\Qwen4\\mmproj-BF16.gguf",
    context: 131072,
    max_tokens: 4096,
    reasoning_budget: 2048,
    think: "auto",
    reasoning_effort: "high",
    preserve_thinking: "on",
    cache_ram_gib: 16,
    cache_ram_off: true,
    cache_disk: true,
    cache_disk_gib: 32,
    host: "0.0.0.0",
    port: 9090,
    served_model_name: "custom-qwen4",
    temperature: 0.6,
    provider_options: { "--dfly-draft-tokens": 5 },
  };
  env.initial.saved = true;
  env.initial.settings = customSettings;
  env.initial.document.launcher = {
    executable: customSettings.executable,
    models_dir: customSettings.models_dir,
    host: customSettings.host,
    port: customSettings.port,
  };
  env.initial.document.presets[0].settings = Object.fromEntries(
    Object.entries(customSettings).filter(([key]) => !["executable", "models_dir", "host", "port"].includes(key)),
  );
  env.initial.extensions = {
    available: true,
    error: "",
    extensions: [{ name: "hy4flash", version: "0.1.0", builtin: false, installed: true, status: "ready" }],
    excluded: [],
    providers: [{ id: "hy4flash", extension: "hy4flash", available: true, reason: "" }],
    options: [{ name: "--dfly-draft-tokens", type: "integer", help: "Draft tokens", providers: ["hy4flash"], extensions: ["hy4flash"], draft_mode: "" }],
    draft_options: {},
  };

  env.window.fetch = async (url, options) => {
    requests.push(url);
    const response = url === "/api/settings" ? structuredClone(env.initial)
      : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
      : url === "/api/preview" ? { command: `gufo --model ${JSON.parse(options.body).model}` }
      : assert.fail(`Unexpected request ${url}`);
    return { ok: true, json: async () => response };
  };

  await env.use("app.js"); await tick();
  assert.equal(env.$("clear-settings").disabled, false);
  assert.equal(env.$("model").value, customSettings.model);
  assert.equal(env.$("context").value, "131072");
  assert.equal(env.window.document.querySelector('[data-provider-option="--dfly-draft-tokens"]').value, "5");

  env.$("clear-settings").click();
  await new Promise((resolve) => setTimeout(resolve, 300));

  assert.equal(env.$("model_family").value, env.initial.defaults.model_family);
  assert.equal(env.$("models_dir").value, env.initial.defaults.models_dir);
  assert.equal(env.$("model").value, "");
  assert.equal(env.$("dflash_model").value, "");
  assert.equal(env.$("mmproj").value, "");
  assert.equal(env.$("speculative").value, "off");
  assert.equal(env.$("context").value, String(env.initial.defaults.context));
  assert.equal(env.$("host").value, env.initial.defaults.host);
  assert.equal(env.$("port").value, String(env.initial.defaults.port));
  assert.equal(env.$("cache_ram_off").checked, false);
  assert.equal(env.$("cache_disk").checked, false);
  assert.equal(env.$("served_model_name").value, env.initial.defaults.served_model_name);
  assert.equal(env.window.document.querySelector('[data-provider-option="--dfly-draft-tokens"]').value, "");
  assert.equal(env.$("saved-state").textContent, "Unsaved changes");
  assert.match(env.$("notice").textContent, /Settings cleared to defaults/);
  assert.ok(requests.every((url) => ["/api/settings", "/api/status", "/api/preview"].includes(url)));

  const { setLanguage } = await env.use("i18n.js");
  setLanguage("zh-CN");
  assert.equal(env.$("clear-settings").textContent, "全部清除");
  assert.match(env.$("notice").textContent, /设置已恢复为默认值/);
});

test("oversized UTF-8 requests show the operation and limit before the transport can reject them", async (t) => {
  const env = await setup(t);
  const { api } = await env.use("api.js");
  const sent = [];
  env.window.fetch = async (url, options) => {
    sent.push(url);
    return { ok: true, json: async () => ({ bytes: Buffer.byteLength(options.body) }) };
  };
  for (const [path, operation] of [["preview", "Preview"], ["start", "Start"], ["presets", "Save"]]) {
    await assert.rejects(api(path, { path: "你".repeat(12000) }),
      { status: 413, message: `${operation} request is too large. The limit is 32 KiB (32768 bytes).` });
  }
  const message = "Preset import request is too large. The limit is 1 MiB (1048576 bytes).";
  for (const count of [400000, 800000]) {
    await assert.rejects(api("presets/import", { data: "你".repeat(count) }), { status: 413, message });
  }
  assert.deepEqual(sent, []);
  const exact = await api("presets/import", { data: "a".repeat(1048576 - '{"data":""}'.length) });
  assert.equal(exact.bytes, 1048576);
  assert.deepEqual(sent, ["/api/presets/import"]);
});

test("backup export displays the server's size warning and still downloads", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { createPresets } = await env.use("presets.js");
  env.initial.saved = true;
  const backup = { format: "gufo-presets", version: 1, presets: [{ name: "Default", settings: {} }] };
  let warning = "This backup is too large to import in one request (over 1 MiB).";
  env.window.fetch = async (url) => {
    assert.equal(url, "/api/presets/export");
    const headers = new Headers();
    if (warning) headers.set("X-Gufo-Export-Warning", warning);
    return { ok: true, headers, json: async () => backup };
  };
  let downloads = 0;
  env.window.URL.createObjectURL = () => "blob:backup";
  env.window.URL.revokeObjectURL = () => {};
  env.window.HTMLAnchorElement.prototype.click = function () { downloads += 1; };
  const errors = [];
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => {});
  const action = async (callback) => { try { await callback(); } catch (error) { errors.push(error); } };
  createPresets(env.initial, form, action, () => {});

  env.$("export-presets").click();
  await tick(); await tick();
  assert.equal(downloads, 1);
  assert.match(env.$("notice").textContent, /too large to import/);
  assert.equal(env.$("notice").classList.contains("success"), false);
  assert.deepEqual(errors, []);

  warning = "";
  env.$("export-presets").click();
  await tick(); await tick();
  assert.equal(downloads, 2);
  assert.equal(env.$("notice").textContent, "Presets backed up: 1. Unsaved form edits are not included.");
  assert.equal(env.$("notice").classList.contains("success"), true);
});
