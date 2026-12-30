import assert from "node:assert/strict";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

test("restoring a preset keeps sidecars; changing its model keeps related selections", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm(settings, families, modes, () => {});
  const values = { ...settings, model_family: "qwen38_flash_next", model: "C:\\main.gguf",
    mtp_model: "C:\\draft.gguf", mmproj: "C:\\mmproj.gguf", speculative: "mtp", temperature: 0.42 };
  form.apply(values);
  assert.equal(form.values().mtp_model, values.mtp_model);
  assert.equal(form.values().mmproj, values.mmproj);
  assert.equal(env.$("draft_tokens"), null);
  // Switching to a family without the current mode drops that mode and its draft,
  // but keeps unrelated settings such as the projector.
  edit(env, "model_family", "qwen38_27b");
  assert.equal(form.values().speculative, "off");
  assert.equal(form.values().mtp_model, "");
  assert.equal(form.values().mmproj, values.mmproj);
  assert.equal(form.values().temperature, 0.42);
  assert.deepEqual(Array.from(env.$("speculative").options, (option) => option.value), ["off", "dflash2"]);
  form.apply(values);
  // Switching main model within the same family keeps the drafter, projector,
  // and speculative mode: quantizations of a family share them.
  edit(env, "model", "C:\\different.gguf");
  assert.equal(form.values().mtp_model, values.mtp_model);
  assert.equal(form.values().mmproj, values.mmproj);
  assert.equal(form.values().speculative, "mtp");
});

test("family switch drops drafts for unsupported modes, including inactive ones", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm(settings, families, modes, () => {});

  // An inactive draft for a mode the new family does not support.
  form.apply({ ...settings, model_family: "qwen38_flash_next", model: "C:\\main.gguf",
    mtp_model: "C:\\draft.gguf", speculative: "off" });
  edit(env, "model_family", "qwen38_27b");
  assert.equal(form.values().mtp_model, "");
  assert.equal(form.values().speculative, "off");

  // Supported-but-inactive drafts survive; only unsupported ones drop.
  form.apply({ ...settings, model_family: "qwen4_35b_a3b", model: "C:\\main.gguf",
    mtp_model: "C:\\mtp.gguf", dflash_model: "C:\\dflash.gguf", speculative: "mtp" });
  edit(env, "model_family", "qwen38_27b");
  assert.equal(form.values().speculative, "off");
  assert.equal(form.values().mtp_model, "");
  assert.equal(form.values().dflash_model, "C:\\dflash.gguf");
});

test("thinking budget survives preset switches and thinking toggles", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm(settings, families, modes, () => {});
  const flash = { ...settings, model_family: "qwen38_flash_next", max_tokens: 8192,
    reasoning_budget: 4096, speculative: "mtp" };
  form.apply(flash);
  assert.equal(form.values().reasoning_budget, 4096);
  assert.equal(form.values().max_tokens, 8192);
  edit(env, "think", "off");
  assert.equal(env.$("reasoning_budget").disabled, true);
  assert.equal(form.values().reasoning_budget, 4096);
  edit(env, "think", "on");
  assert.equal(env.$("reasoning_budget").disabled, false);
  form.apply(settings);
  assert.equal(form.values().reasoning_budget, -1);
  form.apply(flash);
  assert.equal(form.values().speculative, "mtp");
  assert.equal(form.values().reasoning_budget, 4096);
});

test("reasoning preservation and disk caching restore independently of thinking", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm(settings, families, modes, () => {});
  assert.equal(env.$("preserve_thinking").value, "auto");
  assert.equal(env.$("cache_disk").checked, false);
  assert.equal(env.$("disk-cache-options").disabled, true);
  edit(env, "think", "off");
  assert.equal(env.$("preserve_thinking").disabled, false);
  edit(env, "preserve_thinking", "off");
  env.$("cache_disk").click();
  assert.equal(form.values().preserve_thinking, "off");
  assert.equal(form.values().cache_disk, true);
  assert.equal(env.$("disk-cache-options").disabled, false);
  edit(env, "cache_disk_dir", "");
  assert.throws(() => form.valid());
  edit(env, "cache_disk_dir", "C:\\cache folder");
  edit(env, "cache_disk_staging_gib", "8");
  const cached = form.values();
  form.apply(settings);
  assert.equal(env.$("disk-cache-options").disabled, true);
  assert.equal(env.$("preserve_thinking").value, "auto");
  form.apply(cached);
  assert.equal(form.values().cache_disk_staging_gib, 8);
  assert.equal(env.$("preserve_thinking").value, "off");
  assert.equal(env.$("disk-cache-options").disabled, false);
});

test("file picker selection keeps related selections when changing the main model", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { initFilePicker } = await env.use("file-picker.js");
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => {});
  form.apply({ ...env.initial.settings, model: "C:\\old.gguf", mtp_model: "C:\\old-mtp.gguf", speculative: "mtp" });
  env.window.fetch = async () => ({ ok: true, json: async () => ({ path: "C:\\", parent: "C:\\", roots: ["C:\\"],
    entries: [{ name: "new.gguf", path: "C:\\new.gguf", directory: false, shards: 1 }] }) });
  initFilePicker("C:\\");
  env.window.document.querySelector('[data-browse="model"]').click(); await tick();
  env.$("picker-entries").querySelector("button").click();
  assert.equal(form.values().model, "C:\\new.gguf");
  assert.equal(form.values().mtp_model, "C:\\old-mtp.gguf");
  assert.equal(form.values().speculative, "mtp");
  assert.equal(env.$("file-dialog").open, false);
});

test("main model picker uses the updated Models folder after restoring settings", async (t) => {
  const env = await setup(t);
  const oldFolder = "C:\\old-models";
  const newFolder = "D:\\new-models";
  const oldModel = `${oldFolder}\\old.gguf`;
  const newModel = `${newFolder}\\new.gguf`;
  env.initial.saved = true;
  env.initial.document.launcher.models_dir = env.initial.settings.models_dir = oldFolder;
  env.initial.document.presets[0].settings.model = env.initial.settings.model = oldModel;
  env.window.fetch = async (url) => {
    let response;
    if (url.startsWith("/api/browse?")) {
      const { searchParams } = new URL(url, "http://localhost");
      const path = searchParams.get("path");
      const entries = path === newFolder && ["gguf", "model"].includes(searchParams.get("kind"))
        ? [{ name: "new.gguf", path: newModel, directory: false, shards: 1 }]
        : [];
      response = { path, parent: path, roots: [oldFolder], entries };
    } else {
      response = url === "/api/settings" ? env.initial
        : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
        : url === "/api/preview" ? { command: "gufo" }
        : assert.fail(`Unexpected request ${url}`);
    }
    return { ok: true, json: async () => response };
  };
  const browse = (id) => env.window.document.querySelector(`[data-browse="${id}"]`).click();

  await env.use("app.js"); await tick();
  assert.equal(env.$("models_dir").value, oldFolder);
  assert.equal(env.$("model").value, oldModel);
  browse("models_dir"); await tick();
  env.$("picker-path").value = newFolder;
  env.$("picker-go").click(); await tick();
  env.$("select-folder").click();
  assert.equal(env.$("models_dir").value, newFolder);
  assert.equal(env.$("model").value, oldModel);
  assert.equal(env.$("saved-state").textContent, "Unsaved changes");

  browse("model"); await tick();
  assert.equal(env.$("picker-path").value, newFolder);
  env.$("picker-entries").querySelector("button").click();
  assert.equal(env.$("model").value, newModel);
});

test("generic family selects safetensors checkpoint folders without changing GGUF families", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { initFilePicker } = await env.use("file-picker.js");
  const { setLanguage, t: translate } = await env.use("i18n.js");
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => {});

  assert.equal(env.$("model-format").textContent, "GGUF / safetensors");
  assert.equal(env.window.document.querySelector('[data-browse="model"]').dataset.kind, "model");
  assert.match(env.$("model").placeholder, /safetensors checkpoint folder/);
  assert.equal(env.window.document.querySelector('[data-browse="dflash_model"]').dataset.kind, "model");
  edit(env, "speculative", "dflash2");
  assert.match(env.$("dflash_model").placeholder, /GGUF or checkpoint folder/);
  assert.match(env.$("speculative-hint").textContent, /draft file or checkpoint folder/);

  edit(env, "model_family", "qwen4_35b_a3b");
  assert.equal(env.$("model-format").textContent, "GGUF");
  assert.equal(env.window.document.querySelector('[data-browse="model"]').dataset.kind, "gguf");
  assert.equal(env.window.document.querySelector('[data-browse="dflash_model"]').dataset.kind, "gguf");
  assert.equal(env.$("model").placeholder, "Choose a model or its first shard");
  assert.equal(env.$("speculative-hint").textContent, "Match the draft file to your main model.");
  edit(env, "model_family", "generic");
  edit(env, "speculative", "dflash2");

  const modelsDir = "D:\\models";
  const checkpoint = "D:\\models\\Checkpoint-INT4";
  const assistant = "E:\\drafts\\Checkpoint-INT4-assistant";
  edit(env, "models_dir", modelsDir);
  const browsed = [];
  env.window.fetch = async (url) => {
    const { searchParams } = new URL(url, "http://localhost");
    const reqPath = searchParams.get("path");
    assert.equal(searchParams.get("kind"), "model");
    browsed.push(reqPath);
    if (reqPath === assistant) {
      return { ok: true, json: async () => ({
        path: assistant, parent: "E:\\drafts", roots: ["E:\\"],
        entries: [{ name: "model.safetensors", path: `${assistant}\\model.safetensors`, directory: false, shards: 1 }],
      }) };
    }
    return { ok: true, json: async () => ({
      path: checkpoint, parent: modelsDir, roots: ["D:\\"],
      entries: [
        { name: "assistant.safetensors", path: `${checkpoint}\\assistant.safetensors`, directory: true, shards: 1 },
        { name: "main.gguf", path: `${modelsDir}\\main.gguf`, directory: false, shards: 1 },
        { name: "model-00001-of-00004.safetensors", path: `${checkpoint}\\model-00001-of-00004.safetensors`, directory: false, shards: 4 },
      ],
    }) };
  };
  initFilePicker("D:\\");
  env.window.document.querySelector('[data-browse="model"]').click(); await tick();
  assert.equal(browsed.at(-1), modelsDir);
  assert.equal(env.$("select-folder").hidden, false);
  assert.match(env.$("picker-hint").textContent, /select their checkpoint folder/);
  const previewRows = env.$("picker-entries").querySelectorAll(".file-preview");
  assert.equal(previewRows.length, 1);
  assert.match(previewRows[0].textContent, /SAFE/);
  assert.match(previewRows[0].textContent, /4 shards/);
  const dirButton = env.$("picker-entries").querySelector("button");
  assert.ok(dirButton);
  assert.match(dirButton.textContent, /DIR/);
  assert.match(dirButton.textContent, /assistant\.safetensors/);

  env.$("select-folder").click();
  assert.equal(form.values().model, checkpoint);
  assert.equal(env.$("model-filename").textContent, "Checkpoint-INT4");

  // Reopening the DFlash2 picker starts at the existing draft folder rather than models_dir.
  edit(env, "speculative", "dflash2");
  edit(env, "dflash_model", assistant);
  env.window.document.querySelector('[data-browse="dflash_model"]').click(); await tick();
  assert.equal(browsed.at(-1), assistant);
  env.$("select-folder").click();
  assert.equal(form.values().dflash_model, assistant);
  assert.equal(env.$("dflash_model-filename").textContent, "Checkpoint-INT4-assistant");

  // Chinese localization covers dynamic placeholders, aria-labels, hints, and server errors.
  setLanguage("zh-CN");
  assert.equal(env.$("model").placeholder, "选择 GGUF 文件或 safetensors 检查点目录");
  assert.equal(env.window.document.querySelector('[data-browse="model"]').getAttribute("aria-label"), "选择主模型或检查点目录");
  assert.equal(env.$("dflash_model").placeholder, "匹配的 DFlash2 草稿模型 GGUF 文件或检查点目录");
  assert.equal(env.$("speculative-hint").textContent, "请选择与主模型匹配的草稿文件或检查点目录。");
  assert.equal(translate("{label}: invalid config.json.", { label: "Model" }), "主模型：config.json 无效。");
  assert.equal(translate("{label}: missing safetensors shard {name}.", {
    label: "DFlash2 draft", name: "model-00002-of-00002.safetensors",
  }), "DFlash2 草稿模型：缺少 safetensors 分片 model-00002-of-00002.safetensors。");
  assert.equal(translate("{label}: invalid safetensors shard name in the index.", { label: "Model" }),
    "主模型：索引中的 safetensors 分片名称无效。");
});

test("RAM snapshot cap stays editable without disk caching and follows form settings", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => {});
  assert.equal(env.$("disk-cache-options").disabled, true);
  assert.equal(env.$("cache_ram_gib").matches(":disabled"), false);
  edit(env, "cache_ram_gib", "2");
  assert.equal(form.values().cache_ram_gib, 2);
  assert.equal(form.valid(), true);
  form.apply({ ...env.initial.settings, cache_ram_gib: 4 });
  assert.equal(env.$("cache_ram_gib").value, "4");
  edit(env, "cache_ram_gib", "-1");
  assert.throws(() => form.valid());
});


test("DSpark, reasoning levels and RAM off survive form restoration", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm(settings, families, modes, () => {});
  const values = { ...settings, model_family: "deepseek_v4_flash", speculative: "dspark",
    dspark_model: "C:/models/support.gguf", reasoning_effort: "max", cache_ram_off: true, cache_ram_gib: 8 };
  form.apply(values);
  assert.equal(env.window.document.querySelector('[data-speculative-file="dspark_model"]').hidden, false);
  assert.equal(form.values().dspark_model, values.dspark_model);
  assert.equal(env.$("dspark_model-filename").textContent, "support.gguf");
  assert.equal(env.$("reasoning_effort").value, "max");
  assert.equal(env.$("cache_ram_gib").disabled, true);
  assert.equal(form.values().cache_ram_gib, 8);
  env.$("cache_ram_off").click();
  assert.equal(env.$("cache_ram_gib").disabled, false);
  // Switching main model within the same family keeps the support model.
  edit(env, "model", "C:/models/other.gguf");
  assert.equal(form.values().dspark_model, values.dspark_model);
  assert.equal(form.values().speculative, "dspark");
  form.apply(values);
  // Switching to a family without DSpark drops the mode and its support model.
  edit(env, "model_family", "qwen38_27b");
  assert.equal(form.values().speculative, "off");
  assert.equal(form.values().dspark_model, "");
});

test("DeepSeek V4.1 Flash shows 1214 guidance, projector hint, thinking hint, and Chinese translations", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { setLanguage } = await env.use("i18n.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm({ ...settings, speculative: "mtp" }, families, modes, () => {});

  edit(env, "model_family", "deepseek_v4_flash");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "DeepSeek V4.1 Flash");
  assert.deepEqual(Array.from(env.$("speculative").options, ({ value }) => value), ["off", "dspark"]);
  assert.equal(form.values().speculative, "off");
  assert.match(env.$("family-hint").textContent, /DeepSeek-V4\.1-Flash-1214-UD-IQ2_XXS-00001-of-00006\.gguf/);
  assert.match(env.$("family-hint").textContent, /DeepSeek-V4\.1-Flash-1214-UD-Q2_K_XL-00001-of-00007\.gguf/);
  assert.match(env.$("family-hint").textContent, /DeepSeek-V4\.1-Flash-1214-DSpark-draft-Q2K-Q4K\.gguf/);
  assert.doesNotMatch(env.$("family-hint").textContent, /Text only/);
  assert.match(env.$("mmproj-hint").textContent, /mmproj-BF16\.gguf/);
  assert.match(env.$("mmproj-hint").textContent, /DeepSeek V4\.1 Flash/);
  assert.match(env.$("thinking-hint").textContent, /high effort/);
  assert.equal(env.$("think").querySelector('[value="off"]').textContent, "Off");

  setLanguage("zh-CN");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "DeepSeek V4.1 Flash");
  assert.match(env.$("family-hint").textContent, /第一个分片/);
  assert.match(env.$("family-hint").textContent, /DeepSeek-V4\.1-Flash-1214-UD-Q2_K_XL-00001-of-00007\.gguf/);
  assert.match(env.$("mmproj-hint").textContent, /要接收图像/);
  assert.match(env.$("thinking-hint").textContent, /高思考强度/);
  setLanguage("en");

  edit(env, "model_family", "generic");
  assert.match(env.$("mmproj-hint").textContent, /auto-detect/);
  assert.match(env.$("thinking-hint").textContent, /model default/);
});

test("Inkling 2 Mini offers both draft modes, projector guidance and opt-in defaults", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm({ ...settings, speculative: "mtp" }, families, modes, () => {});

  edit(env, "model_family", "inkling_2_mini");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "Inkling 2 Mini");
  assert.deepEqual(Array.from(env.$("speculative").options, ({ value }) => value), ["off", "dflash2", "dspark"]);
  assert.equal(form.values().speculative, "off");
  assert.equal(form.values().context, settings.context);
  assert.match(env.$("mmproj-hint").textContent, /mmproj-BF16\.gguf/);
  assert.equal(env.$("think").querySelector('[value="off"]').textContent, "Lowest effort");

  const dflash = "Inkling-2-Mini-DFlash2-Q4_K_M.gguf";
  const dspark = "dspark-Inkling-2-Mini-Q8_0.gguf";
  const dflashField = env.$("dflash_model").closest("[data-speculative-file]");
  const dsparkField = env.$("dspark_model").closest("[data-speculative-file]");
  assert.ok(env.$("family-hint").textContent.includes(dflash));
  edit(env, "speculative", "dflash2");
  assert.equal(dflashField.hidden, false);
  assert.equal(dsparkField.hidden, true);
  edit(env, "dflash_model", `C:/models/${dflash}`);
  assert.equal(form.values().dflash_model, `C:/models/${dflash}`);

  form.apply({ ...settings, model_family: "inkling_2_mini", speculative: "dspark", dspark_model: `C:/models/${dspark}` });
  assert.equal(dsparkField.hidden, false);
  assert.equal(dflashField.hidden, true);
  env.$("family-defaults").click();
  const values = form.values();
  for (const [key, value] of Object.entries(families.inkling_2_mini.defaults)) {
    assert.equal(values[key], value, key);
  }
  assert.equal(values.speculative, "dspark");
  assert.equal(values.dspark_model, `C:/models/${dspark}`);

  edit(env, "model_family", "generic");
  assert.match(env.$("mmproj-hint").textContent, /auto-detect/);
  assert.equal(env.$("think").querySelector('[value="off"]').textContent, "Off");
});

test("Muse Glimmer 1.5 supports safetensors or GGUF, DFlash2, provider warning, defaults, and Chinese translations", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { setLanguage } = await env.use("i18n.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm(
    { ...settings, speculative: "mtp", temperature: 0.7, top_p: 1.0, top_k: 20, min_p: 0.05 },
    families,
    modes,
    () => {},
  );
  const warning = env.$("family-warning");
  const dflashGroup = env.$("dflash_model").closest("[data-speculative-file]");

  edit(env, "model_family", "muse_glimmer_1_5");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "Muse Glimmer 1.5");
  assert.deepEqual(Array.from(env.$("speculative").options, ({ value }) => value), ["off", "dflash2"]);
  assert.equal(form.values().speculative, "off");
  assert.equal(env.$("model-format").textContent, "GGUF / safetensors");
  assert.equal(env.window.document.querySelector('[data-browse="model"]').dataset.kind, "model");
  assert.equal(env.window.document.querySelector('[data-browse="dflash_model"]').dataset.kind, "model");
  assert.match(env.$("family-hint").textContent, /Muse-Glimmer-1\.5-30B-INT4/);
  assert.match(env.$("family-hint").textContent, /Muse-Glimmer-1\.5-30B-INT4-assistant/);
  assert.match(env.$("mmproj-hint").textContent, /INT4 checkpoint folder/);
  assert.match(env.$("thinking-hint").textContent, /xhigh/);
  assert.equal(env.$("think").querySelector('[value="off"]').textContent, "Off");
  assert.equal(env.$("family-defaults").hidden, false);

  edit(env, "speculative", "dflash2");
  assert.equal(dflashGroup.hidden, false);
  assert.match(env.$("dflash_model").placeholder, /GGUF or checkpoint folder/);
  assert.match(env.$("speculative-hint").textContent, /draft file or checkpoint folder/);
  edit(env, "dflash_model", "D:\\models\\Muse-Glimmer-1.5-30B-INT4-assistant");

  assert.equal(form.values().top_k, 20);
  env.$("family-defaults").click();
  const values = form.values();
  for (const [key, value] of Object.entries(families.muse_glimmer_1_5.defaults)) {
    assert.equal(values[key], value, key);
  }
  assert.equal(values.temperature, 1.0);
  assert.equal(values.top_p, 0.95);
  assert.equal(values.top_k, 64);
  assert.equal(values.min_p, 0.0);
  assert.equal(values.think, "auto");
  assert.equal(values.reasoning_effort, "auto");
  assert.equal(values.served_model_name, "muse-glimmer-1.5");
  assert.equal(values.speculative, "dflash2");
  assert.equal(values.dflash_model, "D:\\models\\Muse-Glimmer-1.5-30B-INT4-assistant");

  assert.equal(warning.hidden, true);
  form.setExtensions({ available: true, providers: [] });
  assert.equal(warning.hidden, false);
  assert.match(warning.textContent, /muse-glimmer/);

  setLanguage("zh-CN");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "Muse Glimmer 1.5");
  assert.match(env.$("family-hint").textContent, /muse_glimmer 扩展/);
  assert.match(env.$("mmproj-hint").textContent, /内置视觉权重/);
  assert.match(env.$("thinking-hint").textContent, /xhigh 思考强度/);
  assert.match(warning.textContent, /muse-glimmer/);
  setLanguage("en");

  form.setExtensions({ available: true, providers: [{ id: "muse-glimmer", available: true }] });
  assert.equal(warning.hidden, true);
});

test("NemoChonk Nano uses a separate MTP file, projector guidance, and reports missing engine support", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { setLanguage } = await env.use("i18n.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm({ ...settings, model_family: "qwen4_35b_a3b", speculative: "mtp",
    mmproj: "C:/models/mmproj.gguf" }, families, modes, () => {});
  const warning = env.$("family-warning");
  const mtp = env.$("mtp_model").closest("[data-speculative-file]");
  edit(env, "model_family", "nemochonk_nano");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "NemoChonk Nano 95B-A7B");
  assert.deepEqual(Array.from(env.$("speculative").options, ({ value }) => value), ["off", "mtp"]);
  assert.match(env.$("family-hint").textContent, /UD-Q4_K_XL-00001-of-00002\.gguf/);
  assert.doesNotMatch(env.$("family-hint").textContent, /Text only/);
  assert.equal(env.$("projector-options").hidden, false);
  assert.match(env.$("mmproj-hint").textContent, /mmproj-BF16\.gguf/);
  assert.match(env.$("mmproj-hint").textContent, /NemoChonk Nano 95B-A7B/);
  assert.equal(form.values().mmproj, "C:/models/mmproj.gguf");
  assert.equal(env.$("think").querySelector('[value="off"]').textContent, "Lowest effort");
  assert.match(env.$("thinking-hint").textContent, /low, high and max/);
  assert.equal(mtp.hidden, false);
  assert.equal(mtp.querySelector("[data-speculative-optional]").hidden, true);
  const sidecar = "mtp-NemoChonk-Nano-95B-A7B-Preview-Q8_0.gguf";
  assert.ok(env.$("speculative-hint").textContent.includes(sidecar));
  edit(env, "mtp_model", `C:/models/${sidecar}`);
  edit(env, "mmproj", "C:/models/mmproj-BF16.gguf");
  assert.equal(form.values().min_p, settings.min_p);
  env.$("family-defaults").click();
  assert.equal(form.values().min_p, 0.005);
  assert.equal(form.values().served_model_name, "nemochonk-nano-95b-a7b-q4");
  assert.equal(form.values().mtp_model, `C:/models/${sidecar}`);
  assert.equal(form.values().mmproj, "C:/models/mmproj-BF16.gguf");
  assert.equal(warning.hidden, true);
  form.setExtensions({ available: true, providers: [] });
  assert.equal(warning.hidden, false);
  assert.match(warning.textContent, /nemochonk-nano/);
  setLanguage("zh-CN");
  assert.match(env.$("family-hint").textContent, /两个 Unsloth UD-Q4_K_XL 分片/);
  assert.doesNotMatch(env.$("family-hint").textContent, /仅支持文本/);
  assert.match(env.$("mmproj-hint").textContent, /要接收图像/);
  assert.match(env.$("mmproj-hint").textContent, /NemoChonk Nano 95B-A7B/);
  assert.match(env.$("speculative-hint").textContent, /需要选择/);
  assert.match(warning.textContent, /所选/);
  setLanguage("en");
  form.setExtensions({ available: true, providers: [{ id: "nemochonk-nano", available: true }] });
  assert.equal(warning.hidden, true);
  edit(env, "model_family", "qwen4_35b_a3b");
  assert.equal(env.$("projector-options").hidden, false);
  assert.equal(form.values().mmproj, "C:/models/mmproj-BF16.gguf");
  assert.equal(mtp.querySelector("[data-speculative-optional]").hidden, false);
});

test("Qwen4 35B-A3B offers DFlash2 and optional MTP, projector guidance and defaults", async (t) => {
  const env = await setup(t);
  const { createSettingsForm } = await env.use("settings-form.js");
  const { setLanguage } = await env.use("i18n.js");
  const { settings, families, modes } = env.initial;
  const form = createSettingsForm({ ...settings, speculative: "mtp", temperature: 0.7, top_p: 1.0, top_k: 0, min_p: 0.1 }, families, modes, () => {});

  const mtpGroup = env.$("mtp_model").closest("[data-speculative-file]");
  const mtpOptional = mtpGroup.querySelector("[data-speculative-optional]");
  const dflashGroup = env.$("dflash_model").closest("[data-speculative-file]");

  edit(env, "model_family", "qwen4_35b_a3b");
  assert.equal(env.$("model_family").selectedOptions[0].textContent, "Qwen4 35B-A3B");
  assert.deepEqual(Array.from(env.$("speculative").options, ({ value }) => value), ["off", "dflash2", "mtp"]);
  assert.equal(form.values().speculative, "mtp");
  assert.equal(mtpGroup.hidden, false);
  assert.equal(dflashGroup.hidden, true);
  assert.equal(mtpOptional.hidden, false);
  assert.match(env.$("mtp_model").placeholder, /built-in MTP head/);
  assert.match(env.$("speculative-hint").textContent, /built-in head/);
  assert.match(env.$("mmproj-hint").textContent, /mmproj-BF16\.gguf/);
  assert.match(env.$("family-hint").textContent, /converted DFlash2 GGUF/);
  assert.match(env.$("family-hint").textContent, /own head/);
  assert.match(env.$("thinking-hint").textContent, /low, high and xhigh/);
  assert.equal(env.$("think").querySelector('[value="off"]').textContent, "Off");

  setLanguage("zh-CN");
  assert.equal(env.$("mtp_model").placeholder, "留空以使用模型自带的 MTP 头");
  assert.match(env.$("speculative-hint").textContent, /模型自带/);
  assert.match(env.$("family-hint").textContent, /RadixArk/);
  assert.equal(env.$("dflash_model").placeholder, "匹配的 DFlash2 草稿模型 GGUF 文件");
  setLanguage("en");
  assert.match(env.$("mtp_model").placeholder, /built-in MTP head/);

  edit(env, "speculative", "dflash2");
  assert.equal(dflashGroup.hidden, false);
  assert.equal(mtpGroup.hidden, true);
  assert.equal(env.$("speculative-hint").textContent, "Match the draft file to your main model.");
  edit(env, "dflash_model", "C:\\models\\Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf");
  assert.equal(env.$("dflash_model-filename").textContent, "Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf");
  // The draft picker lists GGUF files; Gufo's loader cannot read safetensors checkpoints.
  assert.equal(env.window.document.querySelector('[data-browse="dflash_model"]').dataset.kind, "gguf");

  env.$("family-defaults").click();
  const values = form.values();
  for (const [key, value] of Object.entries(families.qwen4_35b_a3b.defaults)) {
    assert.equal(values[key], value, key);
  }
  assert.equal(values.speculative, "dflash2");
  assert.equal(values.dflash_model, "C:\\models\\Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf");
  assert.equal(values.served_model_name, "qwen4-35b-a3b-q4");
  assert.equal(values.think, "auto");
  assert.equal(values.temperature, 1.0);
  assert.equal(values.top_p, 0.95);
  assert.equal(values.top_k, 20);
  assert.equal(values.min_p, 0.0);

  edit(env, "speculative", "mtp");
  edit(env, "model_family", "qwen38_flash_next");
  assert.equal(mtpOptional.hidden, true);
  assert.equal(env.$("mtp_model").placeholder, "Matching shared Q8_0 sidecar");
  assert.equal(env.$("speculative-hint").textContent, "Match the draft file to your main model.");

  edit(env, "model_family", "generic");
  assert.equal(mtpOptional.hidden, false);
  assert.match(env.$("mtp_model").placeholder, /built-in MTP head/);
  assert.match(env.$("speculative-hint").textContent, /built-in head/);
  assert.match(env.$("mmproj-hint").textContent, /auto-detect/);
  assert.match(env.$("thinking-hint").textContent, /model default/);
});

test("models folder picker shows GGUF files for reference, falls back from dead paths, and resolves typed paths", async (t) => {
  const env = await setup(t);
  const { initFilePicker } = await env.use("file-picker.js");
  const home = "C:\\Users\\tester";
  const missing = "Z:\\unplugged\\models";
  const leaf = "D:\\models\\Qwen4";
  const browsed = [];

  env.$("models_dir").value = missing;
  env.window.fetch = async (url) => {
    const { searchParams } = new URL(url, "http://localhost");
    const reqPath = searchParams.get("path");
    const kind = searchParams.get("kind");
    browsed.push([reqPath, kind]);
    if (reqPath === missing || reqPath === "Z:\\unplugged") {
      return { ok: false, status: 400, json: async () => ({ error: "Choose an existing folder using its full path." }) };
    }
    if (reqPath === home) {
      return {
        ok: true,
        json: async () => ({
          path: home,
          parent: "C:\\Users",
          roots: [home, "C:\\", "D:\\"],
          entries: [{ name: "Qwen4", path: leaf, directory: true, shards: 1 }],
        }),
      };
    }
    if (reqPath === leaf || reqPath === `"${leaf}"`) {
      return {
        ok: true,
        json: async () => ({
          path: leaf,
          parent: "D:\\models",
          roots: [home, "C:\\", "D:\\"],
          entries: [{ name: "Qwen4-00001-of-00002.gguf", path: `${leaf}\\Qwen4-00001-of-00002.gguf`, directory: false, shards: 2 }],
        }),
      };
    }
    assert.fail(`Unexpected browse request: ${url}`);
  };

  initFilePicker(home);
  env.window.document.querySelector('[data-browse="models_dir"]').click();
  await tick(); await tick(); await tick();

  // Falls back from the unplugged path to home and queries GGUF + folder entries.
  assert.deepEqual(browsed[0], [missing, "gguf"]);
  assert.equal(env.$("picker-path").value, home);
  assert.equal(env.$("picker-title").textContent, "Choose models folder");
  assert.equal(env.$("select-folder").hidden, false);

  // Navigating into a leaf folder that only has GGUF files shows them instead of "No matching files or folders."
  env.$("picker-entries").querySelector("button").click(); await tick();
  assert.equal(env.$("picker-path").value, leaf);
  assert.doesNotMatch(env.$("picker-entries").textContent, /No matching files or folders/);
  assert.match(env.$("picker-entries").textContent, /Qwen4-00001-of-00002\.gguf/);
  assert.match(env.$("picker-entries").textContent, /2 shards/);
  assert.equal(env.$("picker-entries").querySelector("button"), null);
  const previewRow = env.$("picker-entries").querySelector(".file-preview");
  assert.ok(previewRow);
  previewRow.click();
  assert.equal(env.$("file-dialog").open, true);

  // Clicking Use this folder with an edited (and quoted) path resolves it before selecting.
  env.$("picker-path").value = `"${leaf}"`;
  env.$("select-folder").click(); await tick();
  assert.equal(env.$("models_dir").value, leaf);
  assert.equal(env.$("file-dialog").open, false);
});
