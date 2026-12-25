// npm install --prefix build/gui-test-js --no-save --package-lock=false jsdom@26.1.0
// node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";
import "./gui_runtime_dom_test.mjs";

test("English is the initial language and Chinese static UI strings have translations", async (t) => {
  const env = await setup(t, null);
  const { initLanguage, setLanguage, locale } = await env.use("i18n.js");
  const { messages } = await env.use("locales/zh-CN.js");
  for (const element of env.window.document.querySelectorAll("*")) {
    for (const attribute of element.attributes) {
      if (attribute.name === "data-i18n" || attribute.name.startsWith("data-i18n-")) {
        assert.ok(Object.hasOwn(messages, attribute.value), `Untranslated string: ${attribute.value}`);
      }
    }
  }
  initLanguage();
  assert.equal(locale(), "en");
  assert.equal(env.window.document.documentElement.lang, "en");
  assert.equal(env.$("language-select").value, "en");
  setLanguage("zh-CN");
  assert.equal(locale(), "zh-CN");
  assert.equal(env.window.document.documentElement.lang, "zh-CN");
  assert.equal(env.$("files-heading").textContent, "模型文件");
  assert.equal(env.$("model").placeholder, "选择模型文件或第一个分片");
  assert.equal(env.$("language-select").getAttribute("aria-label"), "界面语言");
  setLanguage("en");
  assert.equal(env.window.document.title, "Gufo · Local launcher");
  assert.equal(env.window.localStorage.getItem("gufo.language"), "en");
});

test("saved language is restored and invalid or blocked storage falls back to English", async (t) => {
  for (const [saved, expected] of [["zh-CN", "zh-CN"], ["en", "en"], ["invalid", "en"]]) {
    const env = await setup(t, saved);
    const { initLanguage, locale } = await env.use("i18n.js");
    initLanguage();
    assert.equal(locale(), expected);
    assert.equal(env.$("language-select").value, expected);
  }
  const env = await setup(t, null);
  Object.defineProperty(env.window, "localStorage", { get() { throw new Error("Storage blocked"); } });
  const { initLanguage, setLanguage, locale } = await env.use("i18n.js");
  initLanguage();
  assert.equal(locale(), "en");
  setLanguage("zh-CN");
  assert.equal(env.$("files-heading").textContent, "模型文件");
  setLanguage("unsupported");
  assert.equal(locale(), "zh-CN");
  setLanguage("en");
  assert.equal(env.$("files-heading").textContent, "Model files");
});

test("translations preserve placeholders and unknown source messages", async (t) => {
  const env = await setup(t, "zh-CN");
  const { messages } = await env.use("locales/zh-CN.js");
  const { t: translate } = await env.use("i18n.js");
  for (const [source, translated] of Object.entries(messages)) {
    assert.deepEqual((translated.match(/\{\w+\}/g) || []).sort(),
      (source.match(/\{\w+\}/g) || []).sort(), source);
  }
  for (const message of ["Unknown engine error", "constructor", "toString", "__proto__"])
    assert.equal(translate(message), message);
});

test("Chinese launcher warnings translate structured templates and nested adapter errors", async (t) => {
  const env = await setup(t, "zh-CN");
  const { t: translate, setLanguage } = await env.use("i18n.js");
  assert.equal(
    translate("{field}: enter a finite 32-bit float.", {
      field: { template: "Text adapter #{index} scale", params: { index: 12 } },
    }),
    "文本适配器 #12 缩放：请输入 32 位有限浮点数。",
  );
  assert.equal(
    translate("{field}: enter a file path.", {
      field: { template: "Text adapter #{index} path", params: { index: 0 } },
    }),
    "文本适配器 #0 路径：请输入文件路径。",
  );
  assert.equal(
    translate("{label}: invalid adapter entry.", {
      label: { template: "Text adapter #{index}", params: { index: 1 } },
    }),
    "文本适配器 #1：适配器条目无效。",
  );
  assert.equal(
    translate("Cannot read saved settings at {path}: {detail}", {
      path: "C:/config.json",
      detail: { template: "Keep between 1 and {count} presets.", params: { count: 100 } },
    }),
    "无法读取配置文件 C:/config.json：请保留 1 到 100 个预设。",
  );
  setLanguage("en");
  assert.equal(
    translate("Cannot read saved settings at {path}: {detail}", {
      path: "C:/config.json",
      detail: { template: "Keep between 1 and {count} presets.", params: { count: 100 } },
    }),
    "Cannot read saved settings at C:/config.json: Keep between 1 and 100 presets.",
  );
});

test("structured backend error payloads propagate through api.js and switch languages live", async (t) => {
  const env = await setup(t, "zh-CN");
  const { setLanguage } = await env.use("i18n.js");
  const settingsPayload = {
    ...structuredClone(env.initial),
    warning: "Cannot read saved settings at C:/config.json: Keep between 1 and 100 presets.",
    warning_i18n: {
      template: "Cannot read saved settings at {path}: {detail}",
      params: {
        path: "C:/config.json",
        detail: { template: "Keep between 1 and {count} presets.", params: { count: 100 } },
      },
    },
  };
  let startMode = "port";
  env.window.fetch = async (url) => {
    if (url === "/api/settings") return { ok: true, json: async () => settingsPayload };
    if (url === "/api/status") {
      return {
        ok: true,
        json: async () => ({
          state: "failed",
          logs: [],
          pid: null,
          error: "Gufo exited with code 7. Check the process log below.",
          error_i18n: {
            template: "Gufo exited with code {code}. Check the process log below.",
            params: { code: 7 },
          },
        }),
      };
    }
    if (url === "/api/preview") {
      return {
        ok: false,
        status: 400,
        json: async () => ({
          error: "context: enter a whole number from 0 to 99.",
          template: "{field}: enter a whole number from {low} to {high}.",
          params: { field: "context", low: 0, high: 99 },
        }),
      };
    }
    if (url === "/api/start") {
      if (startMode === "plain500") return { ok: false, status: 502, json: async () => { throw new Error("html"); } };
      return {
        ok: false,
        status: 400,
        json: async () => ({
          error: "Port 8080 is already in use. Choose another port.",
          template: "Port {port} is already in use. Choose another port.",
          params: { port: 8080 },
        }),
      };
    }
    assert.fail(`Unexpected request ${url}`);
  };
  await env.use("app.js");
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 300));

  assert.equal(
    env.$("notice").textContent,
    "无法读取配置文件 C:/config.json：请保留 1 到 100 个预设。 当前显示默认设置，原配置文件未被修改。",
  );
  assert.equal(env.$("runtime-note").textContent, "Gufo 已退出，退出码为 7，请查看下方进程日志。");
  assert.equal(env.$("command").textContent, "上下文长度：请输入 0 到 99 之间的整数。");

  env.$("start-button").click();
  await tick();
  assert.equal(env.$("notice").textContent, "端口 8080 已被占用，请选择其他端口。");

  setLanguage("en");
  assert.equal(env.$("notice").textContent, "Port 8080 is already in use. Choose another port.");
  assert.equal(env.$("runtime-note").textContent, "Gufo exited with code 7. Check the process log below.");
  assert.equal(env.$("command").textContent, "context: enter a whole number from 0 to 99.");

  startMode = "plain500";
  setLanguage("zh-CN");
  env.$("start-button").click();
  await tick();
  assert.equal(env.$("notice").textContent, "请求失败（502）");
});

test("theme button labels follow both theme and language changes", async (t) => {
  const env = await setup(t);
  env.window.matchMedia = () => ({ matches: false, addEventListener() {} });
  env.window.eval(await readFile(new URL("../../tools/gui/static/theme.js", import.meta.url), "utf8"));
  env.window.document.dispatchEvent(new env.window.Event("DOMContentLoaded"));
  const { initLanguage, setLanguage } = await env.use("i18n.js");
  initLanguage();
  const toggle = env.$("theme-toggle");
  assert.equal(toggle.getAttribute("aria-label"), "Switch to the dark theme");
  setLanguage("zh-CN");
  assert.equal(toggle.getAttribute("aria-label"), "切换为深色主题");
  toggle.click();
  assert.equal(toggle.getAttribute("aria-pressed"), "true");
  assert.equal(toggle.getAttribute("aria-label"), "切换为浅色主题");
  setLanguage("en");
  assert.equal(toggle.getAttribute("aria-label"), "Switch to the light theme");
  toggle.click();
  assert.equal(toggle.getAttribute("aria-label"), "Switch to the dark theme");
});

test("validation notices switch languages without saving or losing invalid drafts", async (t) => {
  const env = await setup(t, "zh-CN");
  const requests = [];
  env.window.fetch = async (url) => {
    requests.push(url);
    const response = url === "/api/settings" ? structuredClone(env.initial)
      : url === "/api/status" ? { state: "stopped", logs: [], pid: null }
      : url === "/api/preview" ? { command: "gufo" }
      : assert.fail(`Unexpected request ${url}`);
    return { ok: true, json: async () => response };
  };
  await env.use("app.js"); await tick();
  const { setLanguage } = await env.use("i18n.js");
  edit(env, "context", "");
  env.$("save-button").click(); await tick();
  assert.equal(env.$("notice").textContent, "上下文长度（token）：请填写此项。");
  setLanguage("en");
  assert.equal(env.$("notice").textContent, "Context tokens: enter a value.");
  assert.equal(env.$("context").value, "");
  edit(env, "context", "32768");
  edit(env, "temperature", "3");
  env.$("save-button").click(); await tick();
  assert.equal(env.$("notice").textContent, "Temperature: enter a number from 0 to 2.");
  setLanguage("zh-CN");
  assert.equal(env.$("notice").textContent, "温度（Temperature）：请输入 0 到 2 之间的数值。");
  assert.equal(env.$("temperature").value, "3");
  assert.equal(env.$("saved-state").textContent, "有未保存的更改");
  assert.ok(requests.every((url) => ["/api/settings", "/api/status", "/api/preview"].includes(url)));
});

test("language switching preserves drafts, sidecars, pending choices, and literal user names", async (t) => {
  const env = await setup(t, "zh-CN");
  const { initLanguage, setLanguage } = await env.use("i18n.js");
  const { createSettingsForm } = await env.use("settings-form.js");
  const { createPresets } = await env.use("presets.js");
  initLanguage();
  const name = '中文预设 <img src=x> {name}';
  env.initial.document.presets[0].name = name;
  env.initial.document.presets.push({ ...env.initial.document.presets[0], id: "second", name: "第二个" });
  const form = createSettingsForm(env.initial.settings, env.initial.families, env.initial.modes, () => {});
  form.apply({ ...env.initial.settings, model_family: "qwen38_27b", speculative: "dflash2",
    model: "C:\\中文模型\\主模型.gguf", dflash_model: "C:\\中文模型\\草稿.gguf", temperature: 0.42 });
  const presets = createPresets(env.initial, form, () => {}, () => {});
  presets.render();
  edit(env, "preset-select", "second");
  presets.render();
  const before = JSON.stringify(form.values());
  setLanguage("en");
  setLanguage("zh-CN");
  assert.equal(JSON.stringify(form.values()), before);
  assert.equal(presets.dirty(), true);
  assert.equal(env.$("preset-select").value, "second");
  assert.equal(env.$("loaded-preset").textContent, `当前预设：${name}`);
  assert.equal(env.$("loaded-preset").querySelector("img"), null);
  assert.equal(env.$("speculative").options[0].text, "关闭");
});

test("Chinese errors, running state, and metrics retain data across language changes", async (t) => {
  const env = await setup(t, "zh-CN");
  const { t: translate, initLanguage, setLanguage } = await env.use("i18n.js");
  const { createRuntime } = await env.use("runtime.js");
  initLanguage();
  assert.equal(translate("{field}: enter a whole number from {low} to {high}.", { field: "context", low: 0, high: 99 }),
    "上下文长度：请输入 0 到 99 之间的整数。");
  assert.equal(translate("Port {port} is already in use. Choose another port.", { port: 8080 }),
    "端口 8080 已被占用，请选择其他端口。");
  assert.equal(translate("{label}: select an existing GGUF file.", { label: "Model" }),
    "主模型：请选择实际存在的 GGUF 文件。");
  assert.equal(translate("Unrecognized engine message: untouched"), "Unrecognized engine message: untouched");
  const runtime = createRuntime(() => {});
  runtime.render({ state: "ready", pid: 123, logs: ["raw engine log"], model_name: "中文-model",
    running: { preset_name: "中文预设", modified: true }, metrics: {
      prefill_tps: 100, generation_tps: 50, prompt_tokens_total: 24, generated_tokens_total: 12,
    } });
  assert.equal(env.$("running-preset").textContent, "运行中：中文预设（含未保存的更改）");
  assert.equal(env.$("status").textContent, "已就绪");
  assert.match(env.$("metrics-note").textContent, /当前引擎/);
  setLanguage("en");
  assert.equal(env.$("running-preset").textContent, "Running: 中文预设 (modified)");
  assert.equal(env.$("logs").textContent, "raw engine log");
});

test("a language switch does not remove file picker entries or translate file names", async (t) => {
  const env = await setup(t, "zh-CN");
  const { initLanguage, setLanguage } = await env.use("i18n.js");
  const { initFilePicker } = await env.use("file-picker.js");
  initLanguage();
  env.window.fetch = async () => ({ ok: true, json: async () => ({ path: "C:\\模型", parent: "C:\\",
    roots: ["C:\\用户"], entries: [{ name: "中文模型.gguf", path: "C:\\模型\\中文模型.gguf", directory: false, shards: 4 }] }) });
  initFilePicker("C:\\用户");
  env.window.document.querySelector('[data-browse="model"]').click(); await tick();
  setLanguage("en");
  assert.match(env.$("picker-entries").textContent, /中文模型.gguf/);
  assert.match(env.$("picker-entries").textContent, /4 shards/);
  setLanguage("zh-CN");
  assert.match(env.$("picker-entries").textContent, /4 个分片/);
});

test("restoring a preset keeps sidecars; changing its model clears them", async (t) => {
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
  edit(env, "model_family", "qwen38_27b");
  assert.equal(form.values().speculative, "off");
  assert.equal(form.values().temperature, 0.42);
  assert.deepEqual(Array.from(env.$("speculative").options, (option) => option.value), ["off", "dflash2"]);
  form.apply(values);
  edit(env, "model", "C:\\different.gguf");
  for (const key of ["mtp_model", "dflash_model", "mmproj"]) assert.equal(form.values()[key], "");
  assert.equal(form.values().speculative, "off");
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

test("file picker selection follows the same model-change rules", async (t) => {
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
  assert.equal(form.values().mtp_model, "");
  assert.equal(form.values().speculative, "off");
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
  edit(env, "model", "C:/models/other.gguf");
  assert.equal(form.values().dspark_model, "");
  assert.equal(form.values().speculative, "off");
  form.apply(values);
  edit(env, "model_family", "qwen38_27b");
  assert.equal(form.values().speculative, "off");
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

test("extension options render dynamically, track dirty state, clear draft options on model change, and preserve unknown saved flags", async (t) => {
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

  // Changing the main model clears extension draft_options (--dfly-model) while keeping other options.
  edit(env, "model", "C:\\models\\another.gguf");
  assert.equal(form.values().provider_options["--dfly-model"], undefined);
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

test("Launcher shows Install Gufo banner when executable is missing and switches to Setup with custom fork support", async (t) => {
  const env = await setup(t, "en");
  env.initial.setup = {
    executable_exists: false,
    default_executable: "C:\\gufo\\build\\windows-release\\gufo.exe",
    default_executable_exists: false,
    windows: true,
    job: { id: 0, state: "idle", action: "", phase: "", phase_label: "", running: false },
  };
  let savedOptions = {
    gufo_path: "",
    gufo_repo: "",
    gufo_branch: "",
    rocm: "",
    vcpkg: "",
    jobs: 4,
    extension_dirs: [],
  };
  let jobState = {
    id: 0, state: "idle", action: "", phase: "", phase_label: "",
    completed_phases: [], plan: null, planned_action: "", error: "",
    exit_code: null, elapsed_seconds: 0, log_path: "", built_executable: "",
    gui_update_changed: false, managed_restart: true, lines: [], next_cursor: 0, truncated: false,
  };
  let capturedPlanBody = null;
  let capturedExecuteBody = null;

  env.window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (url === "/api/settings") return { ok: true, json: async () => structuredClone(env.initial) };
    if (url === "/api/status") return { ok: true, json: async () => ({ state: "stopped", logs: [], pid: null }) };
    if (url === "/api/preview") return { ok: true, json: async () => ({ command: "gufo" }) };
    if (url === "/api/setup/status") {
      return {
        ok: true,
        json: async () => ({
          platform: { system: "Windows", machine: "AMD64", windows: true },
          defaults: { repository: "https://github.com/gufo-org/gufo.git", branch: "main", jobs: 4 },
          options: structuredClone(savedOptions),
          engine: {
            path: "C:\\Gufo-GUI\\gufo",
            exists: false,
            revision: "",
            branch: "",
            dirty: false,
            error: "",
            executable: "C:\\Gufo-GUI\\gufo\\build\\windows-release\\gufo.exe",
            executable_exists: false,
            repository: savedOptions.gufo_repo || "https://github.com/gufo-org/gufo.git",
            configured_branch: savedOptions.gufo_branch || "main",
            is_official: !savedOptions.gufo_repo,
          },
          gui_update: { eligible: true, revision: "abc1234", reason: "" },
          managed_restart: true,
          phases: { inspect: "Inspect machine and tools", build: "Compile engine", complete: "Finish" },
          phase_order: ["inspect", "build", "complete"],
          latest_log: "",
          job: structuredClone(jobState),
        }),
      };
    }
    if (url === "/api/setup/plan") {
      capturedPlanBody = body;
      jobState = {
        ...jobState,
        id: 1,
        state: "plan_ready",
        action: body.action,
        planned_action: body.action,
        plan: {
          schema: 1,
          gufoPath: "D:\\AI\\gufo-fork",
          repository: body.options.gufo_repo,
          branch: body.options.gufo_branch,
          is_official: false,
          jobs: body.options.jobs,
          packages: [{ name: "Git", action: "reuse", path: "git.exe" }],
          missing: [],
          requiresSudo: false,
        },
        lines: ["Inspecting machine..."],
        next_cursor: 1,
      };
      return { ok: true, json: async () => structuredClone(jobState) };
    }
    if (url === "/api/setup/execute") {
      capturedExecuteBody = body;
      jobState = {
        ...jobState,
        id: 2,
        state: "succeeded",
        action: body.action,
        phase: "complete",
        completed_phases: ["inspect", "build", "complete"],
        exit_code: 0,
        built_executable: "D:\\AI\\gufo-fork\\build\\windows-release\\gufo.exe",
        lines: ["Compiling...", "Complete"],
        next_cursor: 2,
      };
      return { ok: true, json: async () => structuredClone(jobState) };
    }
    if (url.startsWith("/api/setup/job")) {
      return { ok: true, json: async () => structuredClone(jobState) };
    }
    if (url === "/api/extensions") {
      return { ok: true, json: async () => ({ available: true, extensions: [], options: [], providers: [], excluded: [], draft_options: {} }) };
    }
    assert.fail(`Unexpected request ${url}`);
  };

  await env.use("app.js"); await tick();
  // Launcher stays active by default with the Install Gufo banner visible.
  assert.equal(env.$("launcher-view").hidden, false);
  assert.equal(env.$("setup-view").hidden, true);
  assert.equal(env.$("install-banner").hidden, false);

  // Clicking Install Gufo switches to Setup view and loads status.
  env.$("install-banner-button").click();
  await tick(); await tick();
  assert.equal(env.$("launcher-view").hidden, true);
  assert.equal(env.$("setup-view").hidden, false);

  // Enter custom fork repository and branch, then click Install Gufo.
  edit(env, "setup-gufo-repo", "https://github.com/alice/gufo-fork.git");
  edit(env, "setup-gufo-branch", "feat/custom");
  edit(env, "setup-jobs", "8");
  env.$("setup-action-install").click();
  await tick(); await tick();

  assert.equal(capturedPlanBody.action, "install");
  assert.equal(capturedPlanBody.options.gufo_repo, "https://github.com/alice/gufo-fork.git");
  assert.equal(capturedPlanBody.options.gufo_branch, "feat/custom");
  assert.equal(capturedPlanBody.options.jobs, 8);
  assert.equal(env.$("setup-review-card").hidden, false);
  assert.equal(env.$("setup-fork-warning").hidden, false);
  assert.match(env.$("setup-fork-warning").textContent, /alice\/gufo-fork\.git/);

  // Confirming Continue executes the plan and updates the launcher executable + hides the banner.
  env.$("setup-execute-button").click();
  await tick(); await tick(); await tick();
  assert.deepEqual(capturedExecuteBody, { action: "install", confirmed: true, elevation: "" });
  assert.equal(env.$("setup-complete-bar").hidden, false);
  assert.equal(env.$("executable").value, "D:\\AI\\gufo-fork\\build\\windows-release\\gufo.exe");
  assert.equal(env.$("install-banner").hidden, true);
});

test("?view=setup opens directly on Setup, polls cursor logs, progresses phases, and translates to zh-CN", async (t) => {
  const env = await setup(t, "en");
  env.window.history.replaceState(null, "", "/?view=setup");
  env.initial.setup = {
    executable_exists: false,
    default_executable: "C:\\gufo\\build\\windows-release\\gufo.exe",
    default_executable_exists: false,
    windows: true,
    job: { id: 0, state: "idle", action: "", phase: "", phase_label: "", running: false },
  };
  const pollUrls = [];
  let jobPolls = 0;
  let currentJob = {
    id: 0, state: "idle", action: "", phase: "", phase_label: "",
    completed_phases: [], plan: null, planned_action: "", error: "",
    exit_code: null, elapsed_seconds: 0, log_path: "", built_executable: "",
    gui_update_changed: false, managed_restart: true, lines: [], next_cursor: 0, truncated: false,
  };

  env.window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (url === "/api/settings") return { ok: true, json: async () => structuredClone(env.initial) };
    if (url === "/api/status") return { ok: true, json: async () => ({ state: "stopped", logs: [], pid: null }) };
    if (url === "/api/preview") return { ok: true, json: async () => ({ command: "gufo" }) };
    if (url === "/api/extensions") {
      return { ok: true, json: async () => ({ available: true, extensions: [], options: [], providers: [], excluded: [], draft_options: {} }) };
    }
    if (url === "/api/setup/status") {
      return {
        ok: true,
        json: async () => ({
          platform: { system: "Windows", machine: "AMD64", windows: true },
          defaults: { repository: "https://github.com/gufo-org/gufo.git", branch: "main", jobs: 4 },
          options: { gufo_path: "", gufo_repo: "", gufo_branch: "", rocm: "", vcpkg: "", jobs: 4, extension_dirs: [] },
          engine: {
            path: "C:\\Gufo-GUI\\gufo", exists: false, revision: "", branch: "", dirty: false, error: "",
            executable: "C:\\Gufo-GUI\\gufo\\build\\windows-release\\gufo.exe", executable_exists: false,
            repository: "https://github.com/gufo-org/gufo.git", configured_branch: "main", is_official: true,
          },
          gui_update: { eligible: true, revision: "abc1234", reason: "" },
          managed_restart: true,
          phases: {
            inspect: "Inspect machine and tools", tools: "Prepare build tools", source: "Prepare Gufo source",
            dependencies: "Prepare libraries and GPU runtime", build: "Compile engine",
            verify: "Verify executable and GPU", complete: "Finish",
          },
          phase_order: ["inspect", "tools", "source", "dependencies", "build", "verify", "complete"],
          latest_log: "",
          job: structuredClone(currentJob),
        }),
      };
    }
    if (url === "/api/setup/plan") {
      currentJob = {
        ...currentJob,
        id: 1, state: "plan_ready", action: body.action, planned_action: body.action,
        plan: {
          schema: 1, gufoPath: "C:\\Gufo-GUI\\gufo", repository: "https://github.com/gufo-org/gufo.git",
          branch: "main", is_official: true, jobs: 4, packages: [], missing: [], requiresSudo: false,
        },
        lines: ["Plan ready"], next_cursor: 1,
      };
      return { ok: true, json: async () => structuredClone(currentJob) };
    }
    if (url === "/api/setup/execute") {
      currentJob = {
        ...currentJob,
        id: 2, state: "running", action: body.action, phase: "source", phase_label: "Prepare Gufo source",
        completed_phases: ["inspect", "tools", "source"], elapsed_seconds: 2,
        lines: ["Cloning Gufo..."], next_cursor: 1,
      };
      return { ok: true, json: async () => structuredClone(currentJob) };
    }
    if (url.startsWith("/api/setup/job")) {
      pollUrls.push(url);
      if (url === "/api/setup/job?after=1") {
        jobPolls += 1;
        currentJob = {
          ...currentJob,
          id: 2, state: "running", phase: "build", phase_label: "Compile engine",
          completed_phases: ["inspect", "tools", "source", "build"], elapsed_seconds: 5,
          lines: ["Compiling engine..."], next_cursor: 2,
        };
      } else if (url === "/api/setup/job?after=2") {
        jobPolls += 1;
        currentJob = {
          ...currentJob,
          id: 2, state: "succeeded", phase: "complete", phase_label: "Finish",
          completed_phases: ["inspect", "tools", "source", "build", "verify", "complete"],
          exit_code: 0, elapsed_seconds: 9,
          built_executable: "C:\\Gufo-GUI\\gufo\\build\\windows-release\\gufo.exe",
          lines: ["Done."], next_cursor: 3,
        };
      } else if (url === "/api/setup/job?after=3") {
        return { ok: true, json: async () => ({ ...structuredClone(currentJob), lines: [] }) };
      }
      return { ok: true, json: async () => structuredClone(currentJob) };
    }
    assert.fail(`Unexpected request ${url}`);
  };

  await env.use("app.js"); await tick(); await tick();
  // ?view=setup opens directly on the Setup tab.
  assert.equal(env.$("launcher-view").hidden, true);
  assert.equal(env.$("setup-view").hidden, false);

  env.$("setup-action-install").click();
  await tick(); await tick();
  env.$("setup-execute-button").click();
  await tick(); await tick();

  // Initial execute response shows active "source" phase and first log line.
  assert.equal(env.$("setup-output").textContent, "Cloning Gufo...");
  assert.equal(env.$("setup-phases").querySelector("li.active")?.textContent, "●Prepare Gufo source");

  // Wait for two 600ms cursor polls (after=1 -> build active, after=2 -> succeeded).
  await new Promise((resolve) => setTimeout(resolve, 1450));
  assert.ok(pollUrls.includes("/api/setup/job?after=1"));
  assert.ok(pollUrls.includes("/api/setup/job?after=2"));
  assert.equal(jobPolls, 2);
  assert.equal(env.$("setup-output").textContent, "Cloning Gufo...\nCompiling engine...\nDone.");
  assert.equal(env.$("setup-phases").querySelectorAll("li.done").length, 7);
  assert.equal(env.$("setup-complete-bar").hidden, false);

  // Verify zh-CN translation on Setup view elements.
  const { setLanguage } = await env.use("i18n.js");
  setLanguage("zh-CN");
  assert.equal(env.$("nav-setup").textContent, "安装与更新");
  assert.equal(env.$("setup-complete-title").textContent, "安装已完成。");
});

test("Setup checks for Gufo-GUI updates, previews target revision, and translates to zh-CN", async (t) => {
  const env = await setup(t, "en");
  env.window.history.replaceState(null, "", "/?view=setup");
  let checkCount = 0;

  env.window.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (url === "/api/settings") return { ok: true, json: async () => structuredClone(env.initial) };
    if (url === "/api/status") return { ok: true, json: async () => ({ state: "stopped", logs: [], pid: null }) };
    if (url === "/api/preview") return { ok: true, json: async () => ({ command: "gufo" }) };
    if (url === "/api/setup/status") {
      return {
        ok: true,
        json: async () => ({
          platform: { system: "Windows", machine: "AMD64", windows: true },
          defaults: { repository: "https://github.com/gufo-org/gufo.git", branch: "main", jobs: 4 },
          options: { gufo_path: "", gufo_repo: "", gufo_branch: "", rocm: "", vcpkg: "", jobs: 4, extension_dirs: [] },
          engine: {
            path: "C:\\Gufo-GUI\\gufo", exists: true, revision: "1111111", branch: "main", dirty: false, error: "",
            executable: "C:\\Gufo-GUI\\gufo\\build\\windows-release\\gufo.exe", executable_exists: true,
            repository: "https://github.com/gufo-org/gufo.git", configured_branch: "main", is_official: true,
          },
          gui_update: { eligible: true, revision: "abc1234", reason: "" },
          managed_restart: true,
          phases: { inspect: "Inspect machine and tools", complete: "Finish" },
          phase_order: ["inspect", "complete"],
          latest_log: "",
          job: {
            id: 0, state: "idle", action: "", phase: "", phase_label: "",
            completed_phases: [], plan: null, planned_action: "", error: "",
            exit_code: null, elapsed_seconds: 0, log_path: "", built_executable: "",
            gui_update_changed: false, managed_restart: true, lines: [], next_cursor: 0, truncated: false,
          },
        }),
      };
    }
    if (url === "/api/setup/gui-check") {
      checkCount += 1;
      return {
        ok: true,
        json: async () => ({
          eligible: true,
          revision: "abc1234",
          remote_revision: "def5678",
          status: "update_available",
          update_available: true,
          up_to_date: false,
          ahead: false,
        }),
      };
    }
    if (url === "/api/setup/plan" && body?.action === "update-gui") {
      return {
        ok: true,
        json: async () => ({
          id: 1, state: "plan_ready", action: "update-gui", planned_action: "update-gui",
          phase: "", phase_label: "", completed_phases: [], error: "", exit_code: null,
          elapsed_seconds: 0, log_path: "", built_executable: "", gui_update_changed: false,
          managed_restart: true, lines: [], next_cursor: 0, truncated: false,
          plan: {
            schema: 1, action: "update-gui", revision: "abc1234", remoteRevision: "def5678",
            status: "update_available", updateAvailable: true, upToDate: false, ahead: false,
            checkError: "", repository: "https://github.com/thomas9120/Gufo-GUI.git",
            branch: "main", managedRestart: true,
          },
        }),
      };
    }
    if (url.startsWith("/api/setup/job")) {
      return {
        ok: true,
        json: async () => ({
          id: 0, state: "idle", action: "", phase: "", phase_label: "",
          completed_phases: [], plan: null, planned_action: "", error: "",
          exit_code: null, elapsed_seconds: 0, log_path: "", built_executable: "",
          gui_update_changed: false, managed_restart: true, lines: [], next_cursor: 0, truncated: false,
        }),
      };
    }
    assert.fail(`Unexpected request ${url}`);
  };

  await env.use("app.js"); await tick(); await tick();
  assert.equal(env.$("setup-gui-status-badge").hidden, true);

  env.$("setup-check-gui-update").click();
  await tick(); await tick();
  assert.equal(checkCount, 1);
  assert.equal(env.$("setup-gui-status-badge").hidden, false);
  assert.equal(env.$("setup-gui-status-badge").textContent, "Update available (def5678)");
  assert.match(env.$("setup-notice").textContent, /abc1234 → def5678/);

  env.$("setup-action-update-gui").click();
  await tick(); await tick();
  assert.equal(env.$("setup-review-card").hidden, false);
  assert.equal(env.$("setup-review-summary").textContent, "Fast-forward Gufo-GUI on main from abc1234 to def5678.");
  assert.match(env.$("setup-plan-meta").textContent, /Latest revision/);
  assert.match(env.$("setup-plan-meta").textContent, /def5678/);

  const { setLanguage } = await env.use("i18n.js");
  setLanguage("zh-CN");
  assert.equal(env.$("setup-check-gui-update").textContent, "检查界面更新");
  assert.equal(env.$("setup-gui-status-badge").textContent, "有可用更新（def5678）");
  assert.equal(env.$("setup-review-summary").textContent, "将 Gufo-GUI 的 main 分支从 abc1234 快进更新至 def5678。");
});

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

async function readStaticJsFiles() {
  const staticDir = new URL("../../tools/gui/static/", import.meta.url);
  const names = (await readdir(staticDir)).filter((name) => name.endsWith(".js")).sort();
  return Promise.all(names.map(async (name) => ({
    name,
    source: await readFile(new URL(name, staticDir), "utf8"),
  })));
}

function unescapeJsString(quote, body) {
  return body.replace(new RegExp(`\\\\${quote}`, "g"), quote).replace(/\\\\/g, "\\");
}

test("every literal $('id') in static JS exists in the rendered page", async (t) => {
  const env = await setup(t, null);
  const files = await readStaticJsFiles();
  const missing = [];
  let checked = 0;
  for (const { name, source } of files) {
    for (const match of source.matchAll(/(?<![.\w$])\$\(\s*(["'])([^"']+)\1\s*\)/g)) {
      checked += 1;
      const id = match[2];
      if (!env.$(id)) missing.push(`${name}: $("${id}")`);
    }
  }
  assert.ok(checked > 100, `Expected >100 static DOM ID references, found ${checked}`);
  assert.deepEqual(missing, [], `Static JS references missing DOM IDs:\n${missing.join("\n")}`);
});

test("every literal JS i18n string has a zh-CN translation", async (t) => {
  const env = await setup(t, null);
  const { messages } = await env.use("locales/zh-CN.js");
  const files = await readStaticJsFiles();
  const missing = [];
  let checked = 0;
  const directPatterns = [
    /(?<![.\w$])(?:t|notice|showNotice|option)\(\s*(["'])((?:\\.|(?!\1).)*)\1/g,
    /(?<![.\w$])text\(\s*(?:[^(),\n]|\([^()]*\))+,\s*(["'])((?:\\.|(?!\1).)*)\1/g,
    /(?:setAttribute\(\s*["']data-i18n[^"']*["']\s*,|dataset\.i18n\w*\s*=)\s*(["'])((?:\\.|(?!\1).)*)\1/g,
  ];
  const ternaryPattern =
    /(?<![.\w$])text\(\s*(?:[^(),\n]|\([^()]*\))+,\s*[^?,;\n]+\?\s*(["'])((?:\\.|(?!\1).)*)\1\s*:\s*(["'])((?:\\.|(?!\3).)*)\3/g;

  for (const { name, source } of files) {
    for (const pattern of directPatterns) {
      for (const match of source.matchAll(pattern)) {
        const key = unescapeJsString(match[1], match[2]);
        if (!key) continue;
        checked += 1;
        if (!Object.hasOwn(messages, key)) missing.push(`${name}: ${JSON.stringify(key)}`);
      }
    }
    for (const match of source.matchAll(ternaryPattern)) {
      for (const [quote, body] of [[match[1], match[2]], [match[3], match[4]]]) {
        const key = unescapeJsString(quote, body);
        if (!key) continue;
        checked += 1;
        if (!Object.hasOwn(messages, key)) missing.push(`${name}: ${JSON.stringify(key)}`);
      }
    }
  }
  for (const [modeId, spec] of Object.entries(env.initial.modes || {})) {
    for (const field of ["label", "field_label", "aria_label", "placeholder",
      "optional_placeholder", "safetensors_placeholder", "field_hint", "draft_hint"]) {
      const key = spec[field];
      if (!key) continue;
      checked += 1;
      if (!Object.hasOwn(messages, key)) missing.push(`modes.${modeId}.${field}: ${JSON.stringify(key)}`);
    }
  }
  assert.ok(checked >= 100, `Expected >=100 JS i18n literals, found ${checked}`);
  assert.deepEqual(missing, [], `Untranslated JS i18n literals:\n${missing.join("\n")}`);
});
