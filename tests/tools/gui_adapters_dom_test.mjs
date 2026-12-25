import assert from "node:assert/strict";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

function setInput(env, input, value) {
  input.value = value;
  input.dispatchEvent(new env.window.Event("input", { bubbles: true }));
  input.dispatchEvent(new env.window.Event("change", { bubbles: true }));
}

function adapterRows(env) {
  return Array.from(env.window.document.querySelectorAll("#adapter-rows [data-adapter-row]"));
}

test("text adapters add, browse, edit, reorder, remove, restore, and survive model changes", async (t) => {
  const env = await setup(t);
  const { createSettingsForm, sameSettings } = await env.use("settings-form.js");
  const { initFilePicker } = await env.use("file-picker.js");
  const { settings, families, modes } = env.initial;
  let edits = 0;
  const form = createSettingsForm(settings, families, modes, () => { edits += 1; });

  assert.equal(env.$("text-adapters-card").open, false);
  assert.equal(env.$("adapters-summary").textContent, "Off");
  assert.equal(env.$("lora_init_without_apply").disabled, true);
  assert.equal(env.$("lora_init_without_apply").checked, false);
  assert.equal(env.$("text-adapters-card").querySelectorAll("p.hint").length, 1);
  assert.equal(env.$("text-adapters-card").querySelector("p.hint").textContent,
    "Adapters must match your base model. Gufo checks compatibility when loading.");

  const beforeAdd = edits;
  env.$("add-adapter").click();
  assert.ok(edits > beforeAdd);
  let rows = adapterRows(env);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].querySelector(".adapter-index").textContent, "#0");
  const firstPath = rows[0].querySelector('[data-adapter-field="path"]');
  const firstScale = rows[0].querySelector('[data-adapter-field="scale"]');
  const firstKind = rows[0].querySelector('[data-adapter-field="kind"]');
  assert.equal(firstScale.value, "1");
  assert.equal(firstScale.step, "any");
  assert.equal(firstScale.type, "number");
  assert.equal(firstKind.value, "lora");
  const firstBrowse = rows[0].querySelector("[data-browse]");
  assert.ok(firstPath.id);
  assert.equal(firstBrowse.dataset.browse, firstPath.id);
  assert.equal(firstBrowse.dataset.kind, "gguf");
  assert.equal(env.$("adapters-summary").textContent, "1 configured");
  assert.equal(env.$("lora_init_without_apply").disabled, false);

  env.window.fetch = async (url) => {
    assert.match(url, /kind=gguf/);
    return {
      ok: true,
      json: async () => ({ path: "C:\\models", parent: "C:\\", roots: ["C:\\"], entries: [
        { name: "style.gguf", path: "C:\\models\\style.gguf", directory: false, shards: 1 },
      ] }),
    };
  };
  initFilePicker("C:\\");
  firstBrowse.click();
  await tick();
  env.$("picker-entries").querySelector("button").click();
  assert.equal(firstPath.value, "C:\\models\\style.gguf");
  assert.equal(rows[0].querySelector(".adapter-filename").textContent, "style.gguf");
  setInput(env, firstPath, "C:\\models\\other,file.gguf");
  assert.equal(rows[0].querySelector(".adapter-filename").textContent, "other,file.gguf");
  assert.equal(form.values().lora_adapters[0].path, "C:\\models\\other,file.gguf");

  env.$("add-adapter").click();
  rows = adapterRows(env);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].querySelector(".adapter-index").textContent, "#1");
  const secondPath = rows[1].querySelector('[data-adapter-field="path"]');
  const secondScale = rows[1].querySelector('[data-adapter-field="scale"]');
  const secondKind = rows[1].querySelector('[data-adapter-field="kind"]');
  assert.notEqual(secondPath.id, firstPath.id);
  setInput(env, secondPath, "C:/models/direction.gguf");
  setInput(env, secondScale, "0.5");
  setInput(env, secondKind, "steering_addition");
  assert.equal(env.$("adapters-summary").textContent, "2 configured");
  env.$("lora_init_without_apply").click();
  assert.equal(env.$("lora_init_without_apply").checked, true);
  assert.equal(env.$("adapters-summary").textContent, "2 configured · start inactive");
  assert.deepEqual(JSON.parse(JSON.stringify(form.values().lora_adapters)), [
    { path: "C:\\models\\other,file.gguf", scale: 1, kind: "lora" },
    { path: "C:/models/direction.gguf", scale: 0.5, kind: "steering_addition" },
  ]);
  assert.equal(form.values().lora_init_without_apply, true);

  // Structural buttons trigger the edit callback and renumber rows in DOM order.
  const beforeMove = edits;
  rows[1].querySelector('[data-adapter-action="up"]').click();
  assert.ok(edits > beforeMove);
  rows = adapterRows(env);
  assert.equal(rows[0].querySelector(".adapter-index").textContent, "#0");
  assert.equal(rows[0].querySelector('[data-adapter-field="path"]').value, "C:/models/direction.gguf");
  assert.equal(rows[1].querySelector(".adapter-index").textContent, "#1");
  assert.equal(form.values().lora_adapters[0].kind, "steering_addition");
  rows[0].querySelector('[data-adapter-action="down"]').click();
  rows = adapterRows(env);
  assert.equal(rows[0].querySelector('[data-adapter-field="path"]').value, "C:\\models\\other,file.gguf");
  rows[0].querySelector('[data-adapter-action="remove"]').click();
  rows = adapterRows(env);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].querySelector(".adapter-index").textContent, "#0");
  assert.equal(form.values().lora_adapters.length, 1);
  rows[0].querySelector('[data-adapter-action="remove"]').click();
  assert.equal(adapterRows(env).length, 0);
  assert.equal(env.$("lora_init_without_apply").disabled, true);
  assert.equal(env.$("lora_init_without_apply").checked, true);
  assert.equal(env.$("adapters-summary").textContent, "Off");
  assert.equal(form.values().lora_init_without_apply, true);

  const restored = {
    ...settings,
    model: "C:\\models\\main.gguf",
    lora_adapters: [
      { path: "C:\\models\\a.gguf", scale: -2, kind: "lora" },
      { path: "C:\\models\\b.gguf", scale: 0.25, kind: "steering_ablation" },
    ],
    lora_init_without_apply: true,
  };
  form.apply(restored);
  rows = adapterRows(env);
  assert.equal(rows.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(form.values().lora_adapters)), restored.lora_adapters);
  assert.equal(rows[0].querySelector('[data-adapter-field="scale"]').value, "-2");
  assert.equal(rows[0].querySelector(".adapter-index").textContent, "#0");
  assert.equal(env.$("lora_init_without_apply").checked, true);
  assert.equal(env.$("lora_init_without_apply").disabled, false);
  assert.equal(env.$("adapters-summary").textContent, "2 configured · start inactive");

  edit(env, "model", "C:\\models\\different.gguf");
  assert.deepEqual(JSON.parse(JSON.stringify(form.values().lora_adapters)), restored.lora_adapters);
  edit(env, "model_family", "qwen38_27b");
  assert.deepEqual(JSON.parse(JSON.stringify(form.values().lora_adapters)), restored.lora_adapters);
  assert.equal(env.$("adapters-summary").textContent, "2 configured · start inactive");

  form.apply(settings);
  assert.equal(adapterRows(env).length, 0);
  assert.equal(env.$("adapters-summary").textContent, "Off");
  assert.equal(env.$("lora_init_without_apply").disabled, true);

  assert.equal(sameSettings(
    { lora_adapters: [{ path: "a", scale: 1, kind: "lora" }], provider_options: { "--a": 1 } },
    { lora_adapters: [{ path: "a", scale: 1, kind: "lora" }], provider_options: { "--a": 1 } },
  ), true);
  assert.equal(sameSettings(
    { lora_adapters: [{ path: "a" }, { path: "b" }] },
    { lora_adapters: [{ path: "b" }, { path: "a" }] },
  ), false);
  assert.equal(sameSettings({ provider_options: { "--a": 1 } }, { provider_options: { "--a": 2 } }), false);
});

test("text adapter edits track dirty state without mutating the saved preset", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { createPresets } = await env.use("presets.js");
  const rows = [
    { path: "C:\\models\\style.gguf", scale: 1, kind: "lora" },
    { path: "C:\\models\\direction.gguf", scale: 0.5, kind: "steering_addition" },
  ];
  env.initial.saved = true;
  env.initial.settings = { ...env.initial.settings, lora_adapters: rows };
  env.initial.document.launcher = {
    executable: env.initial.settings.executable, models_dir: env.initial.settings.models_dir,
    host: env.initial.settings.host, port: env.initial.settings.port,
  };
  env.initial.document.presets[0].settings = Object.fromEntries(
    Object.entries(env.initial.settings).filter(([key]) => !["executable", "models_dir", "host", "port"].includes(key)),
  );
  const savedRows = structuredClone(rows);
  let presets;
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes,
    () => presets?.render());
  presets = createPresets(env.initial, form, async (callback) => { await callback(); }, () => presets.render());
  presets.render();
  assert.equal(presets.dirty(), false);
  assert.equal(env.$("saved-state").textContent, "Preset saved");
  const firstScale = adapterRows(env)[0].querySelector('[data-adapter-field="scale"]');
  setInput(env, firstScale, "0.75");
  assert.equal(presets.dirty(), true);
  assert.equal(env.$("saved-state").textContent, "Unsaved changes");
  assert.deepEqual(env.initial.document.presets[0].settings.lora_adapters, savedRows);
  assert.notEqual(form.values().lora_adapters[0], env.initial.document.presets[0].settings.lora_adapters[0]);
  setInput(env, firstScale, "1");
  assert.equal(presets.dirty(), false);
  assert.equal(env.$("saved-state").textContent, "Preset saved");
  adapterRows(env)[0].querySelector('[data-adapter-action="down"]').click();
  assert.equal(presets.dirty(), true);
  adapterRows(env)[1].querySelector('[data-adapter-action="up"]').click();
  assert.equal(presets.dirty(), false);
  assert.deepEqual(env.initial.document.presets[0].settings.lora_adapters, savedRows);
});

test("text adapter warnings stay in the closed summary and legacy extension flags can be removed", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { setLanguage } = await env.use("i18n.js");
  const { settings, families, modes } = env.initial;
  const extensionInfo = {
    available: true, error: "", extensions: [], excluded: [], providers: [], options: [], draft_options: {},
    adapter_flags: ["--lora", "--lora-init-without-apply"],
  };
  const form = createSettingsForm(settings, families, modes, () => {}, extensionInfo);
  const card = env.$("text-adapters-card");
  assert.equal(card.open, false);
  env.$("add-adapter").click();
  assert.equal(env.$("adapters-capability-warning").hidden, true);
  const scale = adapterRows(env)[0].querySelector('[data-adapter-field="scale"]');
  setInput(env, scale, "2");
  assert.equal(env.$("adapters-capability-warning").hidden, false);
  assert.match(env.$("adapters-capability-warning").textContent, /--lora-scaled/);
  assert.doesNotMatch(env.$("adapters-capability-warning").textContent, /--steering/);
  assert.ok(env.$("adapters-capability-warning").closest("summary"));
  assert.equal(card.open, false);
  setInput(env, adapterRows(env)[0].querySelector('[data-adapter-field="kind"]'), "steering_addition");
  assert.match(env.$("adapters-capability-warning").textContent, /--steering-addition/);
  assert.doesNotMatch(env.$("adapters-capability-warning").textContent, /--lora-scaled/);
  setInput(env, scale, "1");
  setInput(env, adapterRows(env)[0].querySelector('[data-adapter-field="kind"]'), "steering_ablation");
  assert.match(env.$("adapters-capability-warning").textContent, /--steering-ablation/);
  assert.doesNotMatch(env.$("adapters-capability-warning").textContent, /--steering-addition/);

  form.setExtensions({ ...extensionInfo, adapter_flags: null });
  assert.match(env.$("adapters-capability-warning").textContent, /unverified/);
  form.setExtensions({ ...extensionInfo, available: false });
  assert.match(env.$("adapters-capability-warning").textContent, /unverified/);
  form.setExtensions(extensionInfo);
  form.apply({ ...settings, lora_adapters: [{ path: "C:\\a.gguf", scale: 1, kind: "lora" }] });
  assert.equal(env.$("adapters-capability-warning").hidden, true);

  const legacy = {
    ...settings,
    lora_adapters: [],
    provider_options: { "--lora": "old.gguf", "--lora-init-without-apply": true },
  };
  form.apply(legacy);
  assert.equal(env.$("adapters-warning").hidden, false);
  assert.match(env.$("adapters-warning").textContent, /Configured in Extension options/);
  assert.match(env.$("adapters-legacy-note").textContent, /Configured in Extension options/);
  assert.match(env.$("adapters-legacy-note").textContent, /Remove/);
  const list = env.$("extension-options-list");
  const booleanInput = list.querySelector('[data-provider-option="--lora-init-without-apply"]');
  assert.equal(booleanInput.type, "checkbox");
  assert.equal(booleanInput.checked, true);
  const booleanRemove = booleanInput.closest(".ext-option").querySelector(".ext-remove");
  assert.ok(booleanRemove);
  booleanRemove.click();
  assert.equal(form.values().provider_options["--lora-init-without-apply"], undefined);
  assert.equal(form.values().provider_options["--lora"], "old.gguf");
  const textRow = list.querySelector('[data-provider-option="--lora"]').closest(".ext-option");
  textRow.querySelector(".ext-remove").click();
  assert.deepEqual({ ...form.values().provider_options }, {});
  assert.equal(env.$("adapters-warning").hidden, true);

  form.apply({ ...settings, lora_adapters: [], provider_options: { "--lora": "old.gguf" } });
  env.$("add-adapter").click();
  assert.equal(env.$("adapters-warning").hidden, false);
  assert.match(env.$("adapters-warning").textContent, /--lora/);
  assert.ok(env.$("adapters-warning").closest("summary"));
  setLanguage("zh-CN");
  assert.equal(card.querySelector("summary [data-i18n='Text adapters']").textContent, "文本适配器");
  assert.equal(env.$("adapters-summary").textContent, "已配置 1 个");
  assert.match(env.$("adapters-warning").textContent, /冲突/);
  setLanguage("en");
  assert.match(env.$("adapters-warning").textContent, /conflict/);
});

test("invalid adapter rows identify row and field and open the collapsed card during start and save", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { setLanguage } = await env.use("i18n.js");
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => {});
  const card = env.$("text-adapters-card");
  env.$("add-adapter").click();
  const rows = adapterRows(env);
  const pathInput = rows[0].querySelector('[data-adapter-field="path"]');
  const scaleInput = rows[0].querySelector('[data-adapter-field="scale"]');

  card.open = false;
  assert.throws(() => form.valid(), (error) => {
    assert.equal(error.message, "{field}: enter a value.");
    assert.equal(error.i18nValues.field.template, "Text adapter #{index} path");
    assert.equal(error.i18nValues.field.params.index, 0);
    return true;
  });
  assert.equal(card.open, true);

  setInput(env, pathInput, "C:\\models\\style.gguf");
  setInput(env, scaleInput, "");
  card.open = false;
  assert.throws(() => form.valid(), (error) => {
    assert.equal(error.i18nValues.field.template, "Text adapter #{index} scale");
    assert.equal(error.i18nValues.field.params.index, 0);
    return true;
  });
  assert.equal(card.open, true);

  card.open = false;
  scaleInput.dispatchEvent(new env.window.Event("invalid"));
  assert.equal(card.open, true);

  assert.equal(adapterRows(env).length, 1);
});

test("saving a collapsed invalid adapter row through the app surfaces its row and field", async (t) => {
  const env = await setup(t);
  const { setLanguage } = await env.use("i18n.js");
  env.window.fetch = async (url) => {
    const response = url === "/api/settings" ? structuredClone(env.initial)
      : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
      : url === "/api/preview" ? { command: "gufo" }
      : assert.fail(`Unexpected request ${url}`);
    return { ok: true, json: async () => response };
  };
  await env.use("app.js");
  await tick();
  env.$("add-adapter").click();
  const card = env.$("text-adapters-card");
  card.open = false;
  env.$("save-button").click();
  await tick();
  assert.equal(card.open, true);
  assert.match(env.$("notice").textContent, /Text adapter #0 path: enter a value/);
  setLanguage("zh-CN");
  assert.match(env.$("notice").textContent, /文本适配器 #0 路径：请填写此项/);
  setLanguage("en");
  assert.match(env.$("notice").textContent, /Text adapter #0 path: enter a value/);
});

test("text adapter structural edits flow through the preview request", async (t) => {
  const env = await setup(t);
  const requests = [];
  env.window.fetch = async (url, options) => {
    requests.push([url, options?.body ? JSON.parse(options.body) : null]);
    const response = url === "/api/settings" ? structuredClone(env.initial)
      : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
      : url === "/api/preview" ? { command: "gufo" }
      : assert.fail(`Unexpected request ${url}`);
    return { ok: true, json: async () => response };
  };
  await env.use("app.js");
  await tick();
  env.$("add-adapter").click();
  await new Promise((resolve) => setTimeout(resolve, 320));
  let preview = requests.filter(([url]) => url === "/api/preview").at(-1);
  assert.equal(preview[1].lora_adapters.length, 1);
  assert.deepEqual(preview[1].lora_adapters[0], { path: "", scale: 1, kind: "lora" });
  const before = requests.filter(([url]) => url === "/api/preview").length;
  adapterRows(env)[0].querySelector('[data-adapter-action="remove"]').click();
  await new Promise((resolve) => setTimeout(resolve, 320));
  preview = requests.filter(([url]) => url === "/api/preview").at(-1);
  assert.equal(requests.filter(([url]) => url === "/api/preview").length, before + 1);
  assert.deepEqual(preview[1].lora_adapters, []);
});
