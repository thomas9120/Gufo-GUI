import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

test("engine identity uses reported props and clears missing or stale capabilities", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const { setLanguage } = await env.use("i18n.js");
  const runtime = createRuntime(() => {});
  edit(env, "model", "C:/models/next.gguf");
  edit(env, "context", "32768");
  const ready = { state: "ready", pid: 123, logs: [], model_name: "gufo", props: {
    model_path: "C:/models/<loaded>&.gguf", build_info: "actual-revision-dirty",
    default_generation_settings: { n_ctx: 8192 }, modalities: { vision: true },
  } };
  runtime.render(ready);
  assert.equal(env.$("loaded-model-path").textContent, ready.props.model_path);
  assert.equal(env.$("loaded-model-path").children.length, 0);
  assert.equal(env.$("build-revision").textContent, "actual-revision-dirty");
  assert.equal(env.$("effective-context").textContent, "8,192");
  assert.equal(env.$("vision-chip").textContent, "Vision: on");
  assert.ok(env.$("vision-chip").classList.contains("ready"));
  setLanguage("zh-CN");
  assert.equal(env.$("vision-chip").textContent, "视觉：开启");
  assert.equal(env.$("loaded-model-path").textContent, ready.props.model_path);
  setLanguage("en");
  runtime.render({ ...ready, props: { modalities: { vision: false } } });
  assert.equal(env.$("vision-chip").textContent, "Vision: off");
  assert.equal(env.$("build-revision").textContent, "—");
  assert.equal(env.$("effective-context").textContent, "—");
  for (const props of [null, {}, { model_path: 42, build_info: {},
    default_generation_settings: { n_ctx: 0 }, modalities: { vision: "true" } }]) {
    runtime.render({ ...ready, props });
    assert.equal(env.$("loaded-model-path").textContent, "—");
    assert.equal(env.$("vision-chip").textContent, "Vision: —");
  }
  for (const state of ["loading", "stopping", "stopped", "failed"]) {
    runtime.render({ ...ready, state });
    assert.equal(env.$("build-revision").textContent, "—");
    assert.equal(env.$("vision-chip").textContent, "Vision: —");
  }
  runtime.render(ready);
  env.window.fetch = async () => { throw new Error("offline"); };
  await runtime.poll();
  assert.equal(env.$("vision-chip").textContent, "Vision: —");
  assert.equal(runtime.state.props, null);
  runtime.render(ready);
  runtime.close();
  assert.equal(env.$("loaded-model-path").textContent, "—");
});

test("busy confirmation handles queued work, escape, repeated openings, and language changes", async (t) => {
  const env = await setup(t);
  const { confirmBusyAction } = await env.use("busy-actions.js");
  const { setLanguage } = await env.use("i18n.js");
  const state = { state: "ready", metrics: { requests_processing: 1, requests_deferred: 2 } };
  const pending = confirmBusyAction(state, "stop");
  assert.equal(env.$("busy-dialog").open, true);
  assert.equal(env.$("busy-processing").textContent, "1 request is generating.");
  assert.equal(env.$("busy-queued").textContent, "2 requests are queued.");
  assert.ok(env.$("busy-dialog").querySelector('[value="cancel"]').autofocus);
  setLanguage("zh-CN");
  assert.equal(env.$("busy-processing").textContent, "1 个请求正在生成。");
  assert.equal(env.$("busy-confirm").textContent, "仍要停止");
  // Escape closes a native dialog without replacing its default returnValue.
  env.$("busy-dialog").close();
  assert.equal(await pending, false);
  setLanguage("en");
  const queued = confirmBusyAction({ ...state, metrics: { requests_processing: 0, requests_deferred: 1 } }, "exit");
  assert.equal(env.$("busy-processing").hidden, true);
  assert.equal(env.$("busy-queued").textContent, "1 request is queued.");
  assert.equal(env.$("busy-title").textContent, "Exit launcher anyway?");
  env.$("busy-dialog").close("confirm");
  assert.equal(await queued, true);
  const again = confirmBusyAction(state, "stop");
  env.$("busy-dialog").close();
  assert.equal(await again, false);
  for (const idle of [{ state: "stopped", metrics: state.metrics }, { state: "ready", metrics: null },
    { state: "ready", metrics: { requests_processing: 0, requests_deferred: 0 } },
    { state: "ready", metrics: { prefill_tps: 800 } }]) {
    assert.equal(await confirmBusyAction(idle, "stop"), true);
    assert.equal(env.$("busy-dialog").open, false);
  }
});

test("Stop and Exit send no destructive request until confirmed and idle actions proceed directly", async (t) => {
  for (const action of ["stop", "exit"]) {
    await t.test(action, async (t) => {
      const env = await setup(t);
      const requests = [];
      const state = { state: "ready", pid: 123, logs: [],
        metrics: { requests_processing: 1, requests_deferred: 0 } };
      env.window.fetch = async (url) => {
        requests.push(url);
        const response = url === "/api/settings" ? structuredClone(env.initial)
          : url === "/api/status" ? state : url === "/api/preview" ? { command: "gufo" }
          : url === "/api/stop" ? { state: "stopped", pid: null, logs: [] }
          : url === "/api/exit" ? { stopped: true } : assert.fail(`Unexpected request ${url}`);
        return { ok: true, json: async () => response };
      };
      await env.use("app.js"); await tick();
      env.$(`${action}-button`).click(); await tick();
      env.$(`${action}-button`).click(); await tick();
      assert.equal(env.$("busy-dialog").open, true);
      assert.equal(requests.includes(`/api/${action}`), false);
      env.$("busy-dialog").close("cancel"); await tick();
      assert.equal(requests.includes(`/api/${action}`), false);
      assert.equal(env.$(`${action}-button`).disabled, false);
      env.$(`${action}-button`).click(); await tick();
      env.$("busy-dialog").close("confirm"); await tick();
      assert.equal(requests.filter((url) => url === `/api/${action}`).length, 1);
      if (action === "stop") {
        env.$("exit-button").click(); await tick();
        assert.equal(env.$("busy-dialog").open, false);
        assert.equal(requests.filter((url) => url === "/api/exit").length, 1);
      }
      assert.equal(env.$("status").textContent, "Launcher closed");
    });
  }
});

test("performance distinguishes live rates, completed speeds, legacy engines, and disconnects", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const runtime = createRuntime(() => {});
  const metrics = { prefill_tps: 800, generation_tps: 25.5, prompt_tokens_total: 100,
    generated_tokens_total: 20, requests_processing: 1, requests_deferred: 2,
    live_prefill_tps: 0, live_generation_tps: 19.5 };
  const ready = { state: "ready", logs: [], pid: 123, metrics };
  runtime.render(ready);
  assert.equal(env.$("live-prefill-speed").textContent, "0.0");
  assert.equal(env.$("live-generation-speed").textContent, "19.5");
  assert.equal(env.$("prefill-speed").textContent, "800.0");
  assert.equal(env.$("generation-speed").textContent, "25.5");
  assert.equal(env.$("prompt-total").textContent, "100");
  assert.equal(env.$("requests-processing").textContent, "1");
  assert.equal(env.$("requests-deferred").textContent, "2");
  assert.match(env.$("metrics-detail").textContent, /exclude cached tokens/);
  runtime.render({ ...ready, metrics: { ...metrics, prompt_seconds_total: 0.125 } });
  assert.match(env.$("metrics-detail").textContent, /wall time between polls/);
  assert.equal(env.$("live-prefill-speed").textContent, "0.0");
  runtime.render({ ...ready, metrics: { ...metrics, prompt_seconds_total: 0, live_prefill_tps: 1200.5 } });
  assert.equal(env.$("live-prefill-speed").textContent, "1,200.5");
  runtime.render({ ...ready, metrics: { ...metrics, prompt_tokens_total: 0,
    generated_tokens_total: 0, requests_processing: 0, requests_deferred: 2 } });
  assert.match(env.$("metrics-note").textContent, /Live totals/);
  runtime.render({ ...ready, metrics: { ...metrics, live_prefill_tps: null, live_generation_tps: null } });
  assert.equal(env.$("live-generation-speed").textContent, "—");
  assert.equal(env.$("generation-speed").textContent, "25.5");
  runtime.render({ ...ready, metrics: { ...metrics, requests_processing: 0, requests_deferred: 0,
    live_prefill_tps: 0, live_generation_tps: 0 } });
  assert.equal(env.$("live-generation-speed").textContent, "—");
  assert.equal(env.$("live-prefill-speed").textContent, "—");
  assert.equal(env.$("generation-speed").textContent, "25.5");
  assert.equal(env.$("prompt-total").textContent, "100");
  assert.equal(env.$("requests-processing").textContent, "0");
  runtime.render({ ...ready, metrics: { prefill_tps: 800, generation_tps: 25.5,
    prompt_tokens_total: 100, generated_tokens_total: 20 } });
  assert.equal(env.$("requests-processing").textContent, "—");
  assert.equal(env.$("live-generation-speed").textContent, "—");
  assert.equal(env.$("generation-speed").textContent, "25.5");
  assert.match(env.$("metrics-note").textContent, /Update the Gufo executable/);
  assert.match(env.$("metrics-detail").textContent, /includes cached prompt tokens/);
  runtime.render({ ...ready, metrics: null });
  assert.match(env.$("metrics-note").textContent, /Retrying/);
  for (const state of ["loading", "stopped", "disconnected"]) {
    runtime.render({ ...ready, state });
    for (const id of ["live-prefill-speed", "live-generation-speed", "prefill-speed", "generation-speed",
      "prompt-total", "generated-total", "requests-processing", "requests-deferred"])
      assert.equal(env.$(id).textContent, "—");
  }
});

function response(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function errorResponse(status, message) {
  return response({ error: message }, status);
}

function readyState(pid, settings) {
  return {
    state: "ready", pid, logs: [], model_name: "gufo", metrics: null, props: null,
    running: { preset_name: "Live adapters", modified: false, settings },
  };
}

async function flush() {
  await tick(); await tick(); await tick();
}

async function clickAction(env, actions, element) {
  element.click();
  await flush();
  await Promise.allSettled(actions.splice(0));
  await flush();
}

function livePanel(env, use) {
  const errors = [];
  const actions = [];
  const action = (callback) => {
    const promise = Promise.resolve().then(callback).catch((error) => { errors.push(error); });
    actions.push(promise);
    return promise;
  };
  return { errors, actions, action };
}

test("active adapters fetch once per ready PID, include legacy file flags, and leave routine polls untouched", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const { createLiveAdapters } = await env.use("live-adapters.js");
  const requests = [];
  const listings = {
    101: [
      { id: 0, path: "C:\\models\\my-style.gguf", scale: 1, task_name: "ignored", prompt_prefix: "ignored" },
      { id: 1, path: "C:\\models\\direction.gguf", scale: 0.5, steering: "addition" },
      { id: 2, path: "C:\\models\\zero.gguf", scale: 0, steering: "ablation" },
    ],
  };
  env.window.fetch = async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET" });
    if (url.startsWith("/api/lora-adapters?")) {
      const pid = Number(new URL(url, "http://localhost").searchParams.get("pid"));
      return response({ pid, adapters: listings[pid] || [] });
    }
    assert.fail(`Unexpected request ${url}`);
  };
  const panel = createLiveAdapters({ action: (callback) => callback() });
  const runtime = createRuntime(() => {}, panel);
  const base = env.initial.settings;
  const withRows = {
    ...base, lora_adapters: [{ path: "C:\\models\\my-style.gguf", scale: 1, kind: "lora" }],
    provider_options: {},
  };
  runtime.render(readyState(101, withRows));
  await flush();
  assert.deepEqual(requests.map((item) => item.url), ["/api/lora-adapters?pid=101"]);
  assert.equal(env.$("live-adapters").hidden, false);
  let rows = env.window.document.querySelectorAll(".live-adapter-row");
  assert.equal(rows.length, 3);
  assert.equal(rows[0].querySelector(".adapter-index").textContent, "#0");
  assert.equal(rows[0].querySelector(".live-adapter-filename").textContent, "my-style.gguf");
  assert.equal(rows[0].querySelector(".live-adapter-filename").title,
    "C:\\models\\my-style.gguf");
  assert.equal(rows[0].querySelector(".live-adapter-kind").textContent, "LoRA");
  assert.equal(rows[1].querySelector(".live-adapter-kind").textContent, "Addition");
  assert.equal(rows[2].querySelector(".live-adapter-kind").textContent, "Ablation");
  assert.equal(rows[2].querySelector(".live-adapter-scale").value, "0");
  assert.equal(env.$("live-adapters").textContent.includes("task_name"), false);

  const scaleInput = rows[0].querySelector(".live-adapter-scale");
  scaleInput.focus();
  scaleInput.value = "0.25";
  scaleInput.dispatchEvent(new env.window.Event("input", { bubbles: true }));
  runtime.render(readyState(101, withRows));
  await flush();
  runtime.render(readyState(101, withRows));
  await flush();
  assert.equal(requests.length, 1);
  rows = env.window.document.querySelectorAll(".live-adapter-row");
  assert.equal(rows[0].querySelector(".live-adapter-scale"), scaleInput);
  assert.equal(scaleInput.value, "0.25");
  assert.equal(env.window.document.activeElement, scaleInput);

  // A launch with no adapter files skips requests and hides the panel.
  runtime.render(readyState(102, { ...base, lora_adapters: [], provider_options: {} }));
  await flush();
  assert.equal(env.$("live-adapters").hidden, true);
  assert.equal(env.window.document.querySelectorAll(".live-adapter-row").length, 0);
  assert.equal(requests.length, 1);

  // Legacy file flags trigger the one fetch for that PID.
  listings[103] = [{ id: 0, path: "C:\\models\\legacy.gguf", scale: 0.5 }];
  runtime.render(readyState(103, {
    ...base, lora_adapters: [], provider_options: { "--lora-scaled": "C:\\models\\legacy.gguf:0.5" },
  }));
  await flush();
  assert.equal(requests.at(-1).url, "/api/lora-adapters?pid=103");
  assert.equal(env.$("live-adapters").hidden, false);
  assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, "legacy.gguf");

  // --lora-init-without-apply alone registers no adapter file.
  runtime.render(readyState(104, {
    ...base, lora_adapters: [], provider_options: { "--lora-init-without-apply": true },
  }));
  await flush();
  assert.equal(requests.at(-1).url, "/api/lora-adapters?pid=103");
  assert.equal(env.$("live-adapters").hidden, true);

  // Steering files trigger discovery even at scale zero.
  runtime.render(readyState(105, { ...base, provider_options: { "--steering-ablation": "direction.gguf:0" } }));
  await flush();
  assert.equal(requests.at(-1).url, "/api/lora-adapters?pid=105");
});

test("narrow screens keep the live adapter kind visible alongside the scale", async (t) => {
  const env = await setup(t);
  const { createLiveAdapters } = await env.use("live-adapters.js");
  const { document } = env.window;
  const style = document.createElement("style");
  const css = await readFile(new URL("../../tools/gui/static/style.css", import.meta.url), "utf8");
  // jsdom recognizes screen media but does not evaluate viewport widths.
  style.textContent = css.replace(/@media \(max-width: (\d+)px\)/g,
    (_, max) => Number(max) >= 375 ? "@media screen" : "@media print");
  document.head.append(style);
  const adapters = [{ id: 0, path: "direction.gguf", steering: "ablation", scale: 0 }];
  env.window.fetch = async () => response({ pid: 55, adapters });
  const panel = createLiveAdapters({ action: (callback) => callback() });
  panel.onStatus(readyState(55, { lora_adapters: adapters }));
  await flush();
  const kind = document.querySelector(".live-adapter-kind");
  assert.equal(kind.textContent, "Ablation");
  assert.notEqual(env.window.getComputedStyle(kind).display, "none");
  assert.notEqual(env.window.getComputedStyle(document.querySelector(".live-adapter-scale")).display, "none");
});

test("active adapters apply the complete list, preserve failed edits, reset with [], and confirm refresh", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const { createLiveAdapters } = await env.use("live-adapters.js");
  const serverRows = [
    { id: 0, path: "C:\\models\\style.gguf", scale: 1 },
    { id: 1, path: "C:\\models\\direction.gguf", scale: 0.5, steering: "addition" },
  ];
  const calls = [];
  let failGet = null;
  let failPost = null;
  env.window.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    if (url.startsWith("/api/lora-adapters?") && method === "GET") {
      calls.push(["GET", null]);
      if (failGet) return errorResponse(failGet.status, failGet.message);
      return response({ pid: 55, adapters: serverRows.map((row) => ({ ...row })) });
    }
    if (url === "/api/lora-adapters" && method === "POST") {
      const body = JSON.parse(options.body);
      calls.push(["POST", body]);
      if (failPost) return errorResponse(failPost.status, failPost.message);
      if (body.adapters.length === 0) {
        for (const row of serverRows) row.scale = 0;
      } else {
        for (const update of body.adapters) {
          const row = serverRows.find((item) => item.id === update.id);
          if (row) row.scale = update.scale;
        }
      }
      return response({ success: true });
    }
    assert.fail(`Unexpected request ${url}`);
  };
  const panelState = livePanel(env);
  const panel = createLiveAdapters({ action: panelState.action });
  const runtime = createRuntime(() => {}, panel);
  const settings = {
    ...env.initial.settings,
    lora_adapters: [
      { path: serverRows[0].path, scale: 1, kind: "lora" },
      { path: serverRows[1].path, scale: 0.5, kind: "steering_addition" },
    ],
  };
  runtime.render(readyState(55, settings));
  await flush();
  assert.deepEqual(calls, [["GET", null]]);
  const scaleInputs = () => Array.from(env.window.document.querySelectorAll(".live-adapter-scale"));
  assert.equal(scaleInputs().length, 2);

  // Edit only #0, apply sends the complete list with both current defaults.
  scaleInputs()[0].value = "0.25";
  await clickAction(env, panelState.actions, env.$("apply-adapters"));
  assert.deepEqual(calls.map((entry) => entry[0]), ["GET", "POST", "GET"]);
  assert.deepEqual(calls[1][1], {
    pid: 55, adapters: [{ id: 0, scale: 0.25 }, { id: 1, scale: 0.5 }],
  });
  assert.equal(scaleInputs()[0].value, "0.25");
  assert.equal(scaleInputs()[1].value, "0.5");
  assert.match(env.$("notice").textContent, /applied for future requests/);
  assert.equal(env.$("notice").classList.contains("success"), true);

  // A failed write preserves the pending edit and does not reload.
  scaleInputs()[0].value = "0.75";
  failPost = { status: 400, message: "Gufo rejected scale 0.75" };
  await clickAction(env, panelState.actions, env.$("apply-adapters"));
  assert.equal(calls.at(-1)[0], "POST");
  assert.equal(calls.filter((entry) => entry[0] === "GET").length, 2);
  assert.equal(panelState.errors.at(-1).message, "Gufo rejected scale 0.75");
  assert.equal(scaleInputs()[0].value, "0.75");
  failPost = null;

  // A successful write followed by a failed reload keeps the posted rows and offers Refresh.
  scaleInputs()[0].value = "0.8";
  failGet = { status: 503, message: "Gufo busy" };
  await clickAction(env, panelState.actions, env.$("apply-adapters"));
  assert.equal(calls.filter((entry) => entry[0] === "POST").length, 3);
  assert.equal(calls.at(-1)[0], "GET");
  assert.match(panelState.errors.at(-1).message, /Scales applied, but the active adapter list could not be refreshed/);
  assert.equal(panelState.errors.at(-1).i18nValues.detail, "Gufo busy");
  assert.match(env.$("live-adapters-status").textContent,
    /Scales applied, but the active adapter list could not be refreshed: Gufo busy/);
  assert.equal(scaleInputs()[0].value, "0.8");
  assert.equal(env.$("apply-adapters").disabled, false);
  assert.equal(env.$("refresh-adapters").disabled, false);
  failGet = null;
  const postsBeforeRefresh = calls.filter((entry) => entry[0] === "POST").length;
  const getsBeforeRefresh = calls.filter((entry) => entry[0] === "GET").length;
  await clickAction(env, panelState.actions, env.$("refresh-adapters"));
  assert.equal(env.$("adapters-refresh-dialog").open, false);
  assert.equal(calls.filter((entry) => entry[0] === "POST").length, postsBeforeRefresh);
  assert.equal(calls.filter((entry) => entry[0] === "GET").length, getsBeforeRefresh + 1);
  assert.equal(scaleInputs()[0].value, "0.8");

  // Reset posts an explicit empty array and reloads zeros.
  await clickAction(env, panelState.actions, env.$("reset-adapters"));
  assert.deepEqual(calls.at(-2)[1], { pid: 55, adapters: [] });
  assert.equal(calls.at(-1)[0], "GET");
  assert.equal(scaleInputs()[0].value, "0");
  assert.equal(scaleInputs()[1].value, "0");
  assert.match(env.$("notice").textContent, /reset to stock \(0\)/);

  // Refresh confirms before discarding unsaved edits and then loads external changes.
  scaleInputs()[1].value = "0.9";
  serverRows[1].scale = 0.3;
  env.$("refresh-adapters").click();
  await flush();
  assert.equal(env.$("adapters-refresh-dialog").open, true);
  const getsWhileDialog = calls.filter((entry) => entry[0] === "GET").length;
  assert.equal(getsWhileDialog, getsBeforeRefresh + 2);
  env.$("adapters-refresh-dialog").close("cancel");
  await Promise.allSettled(panelState.actions.splice(0));
  assert.equal(calls.filter((entry) => entry[0] === "GET").length, getsWhileDialog);
  assert.equal(scaleInputs()[1].value, "0.9");
  env.$("refresh-adapters").click();
  await flush();
  assert.equal(env.$("adapters-refresh-dialog").open, true);
  env.$("adapters-refresh-dialog").close("discard");
  await Promise.allSettled(panelState.actions.splice(0));
  await flush();
  assert.equal(calls.filter((entry) => entry[0] === "GET").length, getsWhileDialog + 1);
  assert.equal(scaleInputs()[1].value, "0.3");
});

test("active adapter failures hide on 404/empty and offer manual refresh without automatic retries", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const { createLiveAdapters } = await env.use("live-adapters.js");
  let mode = "fail";
  let gets = 0;
  const listings = [{
    id: 0, path: "C:\\models\\style.gguf", scale: 1,
  }];
  env.window.fetch = async (url) => {
    assert.match(url, /^\/api\/lora-adapters\?pid=/);
    gets += 1;
    const pid = Number(new URL(url, "http://localhost").searchParams.get("pid"));
    if (mode === "fail") return errorResponse(503, "temporary read failure");
    if (mode === "404") return errorResponse(404, "not found");
    if (mode === "empty") return response({ pid, adapters: [] });
    return response({ pid, adapters: listings });
  };
  const panelState = livePanel(env);
  const panel = createLiveAdapters({ action: panelState.action });
  const runtime = createRuntime(() => {}, panel);
  const settings = {
    ...env.initial.settings,
    lora_adapters: [{ path: "C:\\models\\style.gguf", scale: 1, kind: "lora" }],
  };
  runtime.render(readyState(19, settings));
  await flush();
  assert.equal(gets, 1);
  assert.equal(env.$("live-adapters").hidden, false);
  assert.match(env.$("live-adapters-status").textContent, /Could not load active adapters: temporary read failure/);
  assert.equal(env.$("apply-adapters").disabled, true);
  assert.equal(env.$("reset-adapters").disabled, true);
  assert.equal(env.$("refresh-adapters").disabled, false);
  runtime.render(readyState(19, settings));
  await flush();
  runtime.render(readyState(19, settings));
  await flush();
  assert.equal(gets, 1);

  mode = "ok";
  await clickAction(env, panelState.actions, env.$("refresh-adapters"));
  assert.equal(gets, 2);
  assert.equal(env.window.document.querySelectorAll(".live-adapter-row").length, 1);
  assert.equal(env.$("live-adapters-status").textContent, "");
  assert.equal(env.$("apply-adapters").disabled, false);

  mode = "404";
  runtime.render(readyState(20, settings));
  await flush();
  assert.equal(gets, 3);
  assert.equal(env.$("live-adapters").hidden, true);
  assert.equal(env.window.document.querySelectorAll(".live-adapter-row").length, 0);
  runtime.render(readyState(20, settings));
  await flush();
  assert.equal(gets, 3);

  mode = "empty";
  runtime.render(readyState(21, settings));
  await flush();
  assert.equal(gets, 4);
  assert.equal(env.$("live-adapters").hidden, true);
  runtime.render(readyState(21, settings));
  await flush();
  assert.equal(gets, 4);
});

test("a refresh confirmation cannot follow a stopped or replaced server", async (t) => {
  const env = await setup(t);
  const { createLiveAdapters } = await env.use("live-adapters.js");
  const state = livePanel(env);
  const panel = createLiveAdapters({ action: state.action });
  const adapters = [{ id: 0, path: "old.gguf", scale: 1 }];
  const requests = [];
  env.window.fetch = async (url) => {
    requests.push(url);
    return response({ pid: Number(new URL(url, "http://localhost").searchParams.get("pid")), adapters });
  };

  for (const [pid, next] of [[11, { state: "stopped" }], [12, readyState(13, { lora_adapters: [] })]]) {
    panel.onStatus(readyState(pid, { lora_adapters: adapters }));
    await flush();
    env.window.document.querySelector(".live-adapter-scale").value = "0.3";
    env.$("refresh-adapters").click();
    await flush();
    assert.equal(env.$("adapters-refresh-dialog").open, true);
    env.$("adapters-refresh-dialog").close("discard");
    // Status can change after the dialog closes but before the action resumes.
    panel.onStatus(next);
    await Promise.all(state.actions.splice(0));
    assert.deepEqual(requests.splice(0), [`/api/lora-adapters?pid=${pid}`]);
    assert.equal(env.$("live-adapters").hidden, true);
    assert.deepEqual(state.errors, []);
  }

  panel.onStatus(readyState(14, { lora_adapters: adapters }));
  await flush();
  env.window.document.querySelector(".live-adapter-scale").value = "0.5";
  env.$("refresh-adapters").click();
  await flush();
  panel.onStatus({ state: "failed" });
  assert.equal(env.$("adapters-refresh-dialog").open, false);
  await Promise.all(state.actions);
  assert.deepEqual(requests, ["/api/lora-adapters?pid=14"]);
});

test("late Apply and Reset failures never report errors for the replacement process", async (t) => {
  const env = await setup(t);
  const { createLiveAdapters } = await env.use("live-adapters.js");
  const state = livePanel(env);
  const panel = createLiveAdapters({ action: state.action });
  const settings = { lora_adapters: [{ path: "file.gguf", scale: 1 }] };
  let finishWrite;
  env.window.fetch = async (url, options) => {
    if (options.method === "POST") return new Promise((resolve) => { finishWrite = resolve; });
    const pid = Number(new URL(url, "http://localhost").searchParams.get("pid"));
    return response({ pid, adapters: [{ id: 0, path: `${pid}.gguf`, scale: 1 }] });
  };
  let pid = 20;
  panel.onStatus(readyState(pid, settings));
  await flush();
  for (const button of ["apply-adapters", "reset-adapters"]) {
    finishWrite = null;
    env.$(button).click();
    await flush();
    panel.onStatus(readyState(++pid, settings));
    await flush();
    finishWrite(errorResponse(409, "old process exited"));
    await Promise.all(state.actions.splice(0));
    assert.deepEqual(state.errors, []);
    assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, `${pid}.gguf`);
    assert.equal(env.$("live-adapters-status").textContent, "");
  }
});

test("active adapter lifecycle clears on stop or PID change, ignores late responses, and disables writes while disconnected", async (t) => {
  const env = await setup(t);
  const { createRuntime } = await env.use("runtime.js");
  const { createLiveAdapters } = await env.use("live-adapters.js");
  const requests = [];
  let resolve70;
  let resolve73;
  let deferredPost;
  const listings = {
    71: [{ id: 0, path: "C:\\models\\new.gguf", scale: 0.2 }],
    72: [{ id: 0, path: "C:\\models\\restarted.gguf", scale: 0.4 }],
    74: [{ id: 0, path: "C:\\models\\newest.gguf", scale: 0.6 }],
  };
  env.window.fetch = async (url, options = {}) => {
    requests.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
    if (url === "/api/lora-adapters" && options.method === "POST") {
      const body = JSON.parse(options.body);
      if (body.pid === 72 && deferredPost) return deferredPost.promise;
      return response({ success: true });
    }
    const pid = Number(new URL(url, "http://localhost").searchParams.get("pid"));
    if (pid === 70) return new Promise((resolve) => { resolve70 = resolve; });
    if (pid === 73) return new Promise((resolve) => { resolve73 = resolve; });
    return response({ pid, adapters: listings[pid] || [] });
  };
  const panelState = livePanel(env);
  const panel = createLiveAdapters({ action: panelState.action });
  const runtime = createRuntime(() => {}, panel);
  const rows = [{ path: "C:\\models\\old.gguf", scale: 1, kind: "lora" }];
  const settings = { ...env.initial.settings, lora_adapters: rows };

  // A late GET from PID 70 must not replace PID 71's rows.
  runtime.render(readyState(70, settings));
  await flush();
  runtime.render(readyState(71, settings));
  await flush();
  assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, "new.gguf");
  resolve70(response({ pid: 70, adapters: [{ id: 0, path: "C:\\models\\old.gguf", scale: 1 }] }));
  await flush();
  assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, "new.gguf");

  // Stop clears rows and edits; the same PID is not fetched again, a new PID restarts with a new file at ID 0.
  const input = env.window.document.querySelector(".live-adapter-scale");
  input.value = "0.9";
  runtime.render({ state: "stopped", pid: null, logs: [], running: undefined });
  await flush();
  assert.equal(env.$("live-adapters").hidden, true);
  assert.equal(env.window.document.querySelectorAll(".live-adapter-row").length, 0);
  runtime.render(readyState(70, settings));
  await flush();
  assert.equal(requests.filter((item) => item.url.includes("pid=70")).length, 1);
  assert.equal(env.$("live-adapters").hidden, true);
  runtime.render(readyState(72, settings));
  await flush();
  assert.equal(env.$("live-adapters").hidden, false);
  assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, "restarted.gguf");

  // Disconnecting disables writes but preserves local rows/edits; re-verification re-enables without another GET.
  const current = () => env.window.document.querySelector(".live-adapter-scale");
  current().value = "0.7";
  const getsBefore = requests.filter((item) => item.method === "GET").length;
  runtime.render({ ...readyState(72, settings), state: "disconnected" });
  await flush();
  assert.equal(env.$("apply-adapters").disabled, true);
  assert.equal(env.$("reset-adapters").disabled, true);
  assert.equal(current().value, "0.7");
  runtime.render(readyState(72, settings));
  await flush();
  assert.equal(env.$("apply-adapters").disabled, false);
  assert.equal(env.$("reset-adapters").disabled, false);
  assert.equal(current().value, "0.7");
  assert.equal(requests.filter((item) => item.method === "GET").length, getsBefore);

  // A stale write from PID 72 is ignored after PID 74 becomes ready.
  deferredPost = {};
  deferredPost.promise = new Promise((resolve) => { deferredPost.resolve = resolve; });
  env.$("apply-adapters").click();
  await flush();
  runtime.render(readyState(74, settings));
  await flush();
  assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, "newest.gguf");
  deferredPost.resolve(response({ success: true }));
  await Promise.allSettled(panelState.actions.splice(0));
  await flush();
  assert.equal(env.window.document.querySelector(".live-adapter-filename").textContent, "newest.gguf");
  deferredPost = null;

  // A stopped process clears pending rows; a late response from PID 73 is ignored.
  runtime.render(readyState(73, settings));
  await flush();
  runtime.render({ state: "failed", pid: null, logs: [], error: "exited", running: undefined });
  await flush();
  assert.equal(env.$("live-adapters").hidden, true);
  resolve73(response({ pid: 73, adapters: [{ id: 0, path: "C:\\models\\late.gguf", scale: 1 }] }));
  await flush();
  assert.equal(env.window.document.querySelectorAll(".live-adapter-row").length, 0);
  assert.equal(env.$("live-adapters").hidden, true);
});

test("live adapter actions use app busy/notice handling and never dirty the preset or change the next launch", async (t) => {
  const env = await setup(t);
  const serverRows = [
    { id: 0, path: "C:\\models\\style.gguf", scale: 1 },
    { id: 1, path: "C:\\models\\direction.gguf", scale: 0.5, steering: "addition" },
  ];
  const savedRows = [
    { path: "C:\\models\\style.gguf", scale: 1, kind: "lora" },
    { path: "C:\\models\\direction.gguf", scale: 0.5, kind: "steering_addition" },
  ];
  env.initial.saved = true;
  env.initial.settings = { ...env.initial.settings, lora_adapters: savedRows };
  env.initial.document.launcher = {
    executable: env.initial.settings.executable, models_dir: env.initial.settings.models_dir,
    host: env.initial.settings.host, port: env.initial.settings.port,
  };
  env.initial.document.presets[0].settings = Object.fromEntries(
    Object.entries(env.initial.settings).filter(([key]) => !["executable", "models_dir", "host", "port"].includes(key)),
  );
  const requests = [];
  let holdPost = null;
  let postError = null;
  const ready = readyState(500, env.initial.settings);
  env.window.fetch = async (url, options = {}) => {
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url, method, body });
    if (url === "/api/settings") return response(structuredClone(env.initial));
    if (url === "/api/status") return response(ready);
    if (url === "/api/preview") return response({ command: "gufo --model unchanged" });
    if (url.startsWith("/api/lora-adapters?") && method === "GET") {
      return response({ pid: 500, adapters: serverRows.map((row) => ({ ...row })) });
    }
    if (url === "/api/lora-adapters" && method === "POST") {
      if (holdPost) {
        await holdPost.promise;
      }
      if (postError) return errorResponse(400, postError);
      for (const update of body.adapters) {
        const row = serverRows.find((item) => item.id === update.id);
        if (row) row.scale = update.scale;
      }
      return response({ success: true });
    }
    assert.fail(`Unexpected request ${url}`);
  };
  await env.use("app.js");
  await flush();
  await new Promise((resolve) => setTimeout(resolve, 320));
  assert.equal(env.$("live-adapters").hidden, false);
  assert.equal(env.$("saved-state").textContent, "Preset saved");
  const previewCount = requests.filter((item) => item.url === "/api/preview").length;
  const initialPreview = requests.filter((item) => item.url === "/api/preview").at(-1);
  assert.ok(initialPreview);
  assert.deepEqual(initialPreview.body.lora_adapters, savedRows);

  // Busy handling disables the live panel while POST is in flight.
  const scale = env.window.document.querySelector(".live-adapter-scale");
  scale.value = "0.4";
  holdPost = {};
  holdPost.promise = new Promise((resolve) => { holdPost.resolve = resolve; });
  env.$("apply-adapters").click();
  await flush();
  assert.equal(env.$("apply-adapters").disabled, true);
  assert.equal(env.$("reset-adapters").disabled, true);
  assert.equal(env.$("refresh-adapters").disabled, true);
  assert.equal(env.$("settings-form").inert, true);
  holdPost.resolve();
  holdPost = null;
  await flush();
  await flush();
  assert.equal(env.$("apply-adapters").disabled, false);
  assert.equal(env.$("settings-form").inert, false);
  assert.match(env.$("notice").textContent, /Live adapter scales applied for future requests/);
  assert.equal(env.$("saved-state").textContent, "Preset saved");
  // Live edits stay out of the form, command preview, and next launch values.
  assert.equal(requests.filter((item) => item.url === "/api/preview").length, previewCount);
  for (const item of requests.filter((entry) => entry.url === "/api/preview")) {
    assert.deepEqual(item.body.lora_adapters, savedRows);
  }
  const launcherRows = Array.from(env.window.document.querySelectorAll("#adapter-rows [data-adapter-field]"))
    .filter((input) => input.dataset.adapterField !== "kind");
  assert.equal(launcherRows.length, 4);
  assert.equal(launcherRows[0].value, savedRows[0].path);
  assert.equal(launcherRows[1].value, String(savedRows[0].scale));
  assert.equal(launcherRows[2].value, savedRows[1].path);
  assert.equal(launcherRows[3].value, String(savedRows[1].scale));
  assert.equal(env.$("saved-state").textContent, "Preset saved");

  // Failed write shows the app notice, preserves the local edit, and leaves the preset untouched.
  postError = "Gufo rejected scale 0.7";
  scale.value = "0.7";
  await flush();
  env.$("apply-adapters").click();
  await flush();
  await flush();
  assert.equal(env.$("notice").textContent, "Gufo rejected scale 0.7");
  assert.equal(scale.value, "0.7");
  assert.equal(env.$("saved-state").textContent, "Preset saved");
  assert.equal(requests.filter((item) => item.url === "/api/preview").length, previewCount);
});

