import { text, rawText, errorDetail } from "./i18n.js";
import { $, api } from "./api.js";
import { createPoller } from "./poller.js";
import { renderMetrics } from "./runtime-metrics.js";
import { renderIdentity } from "./runtime-identity.js";

export function createRuntime(onChange, adapters = null) {
  let runtime = { state: "stopped" }, closed = false;

  function renderStatus(state) {
    runtime = state;
    renderMetrics(state);
    renderIdentity(state);
    adapters?.onStatus(state);
    const active = state.pid != null || ["loading", "ready", "stopping"].includes(state.state);
    const launch = state.running;
    text($("running-preset"), launch ? "{state}: {name}{modified}" : "", launch ? {
      state: active ? "Running" : "Last launch", name: launch.preset_name,
      modified: launch.modified ? " (modified)" : "",
    } : {});
    const title = state.state[0].toUpperCase() + state.state.slice(1);
    text($("status"), state.state === "loading" ? "{state} · {seconds}s" : title,
      { state: title, seconds: state.elapsed_seconds });
    $("status").className = `status ${state.state}`;
    const host = $("host").value.trim() || "127.0.0.1";
    rawText($("api-url"), state.base_url || `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${$("port").value || 8080}/v1`);
    text($("active-model"), state.model_name ? "Model: {name}" : "", { name: state.model_name });
    const noteKey = state.error_i18n?.template || state.error || ({
      stopped: "Start Gufo to connect your OpenAI-compatible client.",
      loading: "Loading weights. This can take a few minutes; the process log shows progress.",
      ready: "Ready for requests · PID {pid}. Closing this tab keeps Gufo running.",
      stopping: "Stopping Gufo and releasing its GPU memory…",
    }[state.state] || "Check the process log.");
    const noteValues = state.error_i18n?.template ? (state.error_i18n.params || {}) : { pid: state.pid };
    text($("runtime-note"), noteKey, noteValues);
    if (state.state === "failed") $("logs-details").open = true;
    const output = state.logs.join("\n") || "No process output yet.";
    if ($("logs").textContent !== output) {
      const atBottom = $("logs").scrollTop + $("logs").clientHeight >= $("logs").scrollHeight - 30;
      if (state.logs.length) rawText($("logs"), output); else text($("logs"), output);
      if (atBottom) $("logs").scrollTop = $("logs").scrollHeight;
    }
    onChange(state);
  }

  const poller = createPoller({
    intervalMs: 1000,
    poll: () => api("status"),
    onValue(state) {
      renderStatus(state);
      return true;
    },
    onError(error) {
      text($("status"), "Disconnected");
      runtime = { ...runtime, state: "disconnected", metrics: null, props: null };
      renderMetrics(runtime);
      renderIdentity(runtime);
      adapters?.onStatus(runtime);
      $("status").className = "status failed";
      text($("runtime-note"), "Cannot reach the launcher. {detail}", { detail: errorDetail(error) });
      return true;
    },
  });

  return {
    get state() { return runtime; },
    render: renderStatus,
    poll() {
      return closed ? Promise.resolve() : poller.startNow();
    },
    close() {
      closed = true;
      poller.stop();
      adapters?.close();
      renderMetrics({ state: "stopped" });
      renderIdentity({ state: "stopped" });
      text($("status"), "Launcher closed");
      $("status").className = "status stopped";
      text($("runtime-note"), "Gufo has stopped. You can close this tab.");
      text($("running-preset"), "");
    },
  };
}
