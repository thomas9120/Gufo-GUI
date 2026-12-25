import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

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
  for (const [familyId, family] of Object.entries(env.initial.families || {})) {
    for (const field of ["label", "hint", "projector_hint", "thinking_hint", "thinking_off_label"]) {
      const key = family[field];
      if (!key) continue;
      checked += 1;
      if (!Object.hasOwn(messages, key)) missing.push(`families.${familyId}.${field}: ${JSON.stringify(key)}`);
    }
    for (const [modeId, key] of Object.entries(family.draft_hints || {})) {
      if (!key) continue;
      checked += 1;
      if (!Object.hasOwn(messages, key)) missing.push(`families.${familyId}.draft_hints.${modeId}: ${JSON.stringify(key)}`);
    }
  }
  assert.ok(checked >= 100, `Expected >=100 JS i18n literals, found ${checked}`);
  assert.deepEqual(missing, [], `Untranslated JS i18n literals:\n${missing.join("\n")}`);
});
