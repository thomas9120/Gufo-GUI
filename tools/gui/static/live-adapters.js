import { text, t, errorDetail } from "./i18n.js";
import { $, api, notice } from "./api.js";
import { ask } from "./dialogs.js";
import { adapterKinds, hasAdapterFiles } from "./adapter-options.js";

function fileName(path) {
  const trimmed = String(path).replace(/[\\/]+$/, "");
  return trimmed.split(/[\\/]/).pop() || String(path);
}

function kindLabel(adapter) {
  return adapterKinds[`steering_${adapter.steering}`]?.label ?? adapterKinds.lora.label;
}

function failure(key, values = {}) {
  return Object.assign(new Error(key), { i18nValues: values });
}

export function createLiveAdapters({ action }) {
  const section = $("live-adapters");
  const rowsContainer = $("live-adapter-rows");
  const applyButton = $("apply-adapters");
  const resetButton = $("reset-adapters");
  const refreshButton = $("refresh-adapters");
  const statusElement = $("live-adapters-status");

  let activePid = null;
  let verified = false;
  let rows = [];
  let authoritative = [];
  let visible = false;
  let status = null;
  const attempted = new Set();
  let epoch = 0;
  let pending = false;
  let appBusy = false;
  let appClosed = false;
  let closed = false;

  function renderStatus() {
    if (!statusElement) return;
    if (status) text(statusElement, status.key, status.values);
    else text(statusElement, "");
  }

  function renderControls() {
    if (!section) return;
    section.hidden = !visible;
    const locked = appBusy || appClosed || closed;
    const canWrite = visible && verified && rows.length > 0 && !locked && !pending;
    if (applyButton) applyButton.disabled = !canWrite;
    if (resetButton) resetButton.disabled = !canWrite;
    if (refreshButton) refreshButton.disabled = !(visible && activePid != null && !locked && !pending);
    if (rowsContainer) {
      for (const input of rowsContainer.querySelectorAll("input")) input.disabled = locked || pending;
    }
  }

  function setStatus(key, values = {}) {
    status = key ? { key, values } : null;
    renderStatus();
  }

  function stale(requestEpoch, pid) {
    return requestEpoch !== epoch || activePid !== pid;
  }

  function clearPanel() {
    epoch += 1;
    const dialog = $("adapters-refresh-dialog");
    if (dialog.open) dialog.close("cancel");
    rows = [];
    authoritative = [];
    visible = false;
    status = null;
    pending = false;
    if (rowsContainer) rowsContainer.replaceChildren();
    renderStatus();
    renderControls();
  }

  function resetProcess() {
    clearPanel();
    activePid = null;
    verified = false;
    renderControls();
  }

  function renderRows() {
    if (!rowsContainer) return;
    const nodes = rows.map((adapter) => {
      const row = document.createElement("div");
      row.className = "live-adapter-row";
      row.dataset.adapterId = String(adapter.id);
      row.title = adapter.path;
      const idSpan = document.createElement("span");
      idSpan.className = "adapter-index";
      idSpan.textContent = `#${adapter.id}`;
      const name = document.createElement("span");
      name.className = "live-adapter-filename";
      name.textContent = fileName(adapter.path);
      name.title = adapter.path;
      const kind = document.createElement("span");
      kind.className = "tag live-adapter-kind";
      text(kind, kindLabel(adapter));
      const scale = document.createElement("input");
      scale.type = "number";
      scale.step = "any";
      scale.className = "live-adapter-scale";
      scale.dataset.liveAdapterScale = String(adapter.id);
      scale.setAttribute("data-i18n-aria-label", "Adapter scale");
      scale.setAttribute("aria-label", t("Adapter scale"));
      scale.value = String(adapter.scale);
      row.append(idSpan, name, kind, scale);
      return row;
    });
    rowsContainer.replaceChildren(...nodes);
  }

  function currentRowsFromDom() {
    const inputs = rowsContainer ? Array.from(rowsContainer.querySelectorAll("[data-live-adapter-scale]")) : [];
    const current = [];
    for (const input of inputs) {
      const id = Number(input.dataset.liveAdapterScale);
      const base = rows.find((row) => row.id === id);
      if (!base) continue;
      const raw = input.value.trim();
      current.push({
        id, path: base.path, steering: base.steering,
        scale: raw === "" ? NaN : input.valueAsNumber,
      });
    }
    return current;
  }

  function isDirty() {
    if (rows.length !== authoritative.length) return true;
    const current = currentRowsFromDom();
    if (current.length !== authoritative.length) return true;
    return current.some((row, index) => {
      const saved = authoritative.find((item) => item.id === row.id) || authoritative[index];
      if (!saved) return true;
      return !(row.scale === saved.scale || (Number.isNaN(row.scale) && Number.isNaN(saved.scale)));
    });
  }

  function collectPayload() {
    const current = currentRowsFromDom();
    for (const row of current) {
      if (!Number.isFinite(row.scale)) {
        throw failure("{field}: enter a number.", {
          field: { template: "Adapter #{index} scale", params: { index: row.id } },
        });
      }
    }
    return current.map(({ id, scale }) => ({ id, scale }));
  }

  async function requestListing(pid) {
    const result = await api(`lora-adapters?${new URLSearchParams({ pid: String(pid) })}`);
    if (!result || result.pid !== pid || !Array.isArray(result.adapters)
        || result.adapters.some((row) => !row || typeof row !== "object"
          || !Number.isInteger(row.id) || typeof row.path !== "string"
          || typeof row.scale !== "number" || !Number.isFinite(row.scale))) {
      throw Object.assign(new Error("Gufo returned an invalid active adapter list."), { invalid: true });
    }
    return result.adapters;
  }

  async function fetchAdapters(pid, { notify = false } = {}) {
    const requestEpoch = epoch;
    pending = true;
    renderControls();
    let listing;
    try {
      listing = await requestListing(pid);
    } catch (error) {
      if (stale(requestEpoch, pid)) return { ok: false, stale: true };
      pending = false;
      if (error.status === 404) {
        clearPanel();
        return { ok: true, hidden: true };
      }
      visible = true;
      if (error.invalid) {
        setStatus("Gufo returned an invalid active adapter list.");
      } else {
        setStatus("Could not load active adapters: {detail}. Use Refresh to try again.", {
          detail: errorDetail(error),
        });
      }
      renderControls();
      if (notify) throw error;
      return { ok: false, error };
    }
    if (stale(requestEpoch, pid)) return { ok: false, stale: true };
    pending = false;
    if (listing.length === 0) {
      clearPanel();
      return { ok: true, hidden: true };
    }
    rows = listing.map((row) => ({ ...row }));
    authoritative = listing.map((row) => ({ ...row }));
    visible = true;
    setStatus("");
    renderRows();
    renderControls();
    return { ok: true, rows: rows.slice() };
  }

  function onStatus(state) {
    if (closed) return;
    const statusName = state?.state;
    const pid = state?.pid;
    if (statusName === "disconnected") {
      verified = false;
      renderControls();
      return;
    }
    const ready = statusName === "ready" && Number.isInteger(pid) && pid > 0;
    if (!ready) {
      if (activePid !== null || visible || rows.length) resetProcess();
      else { verified = false; renderControls(); }
      return;
    }
    if (activePid !== pid) {
      clearPanel();
      activePid = pid;
      verified = false;
    }
    verified = true;
    if (!hasAdapterFiles(state.running?.settings)) {
      if (visible || rows.length) clearPanel();
      renderControls();
      return;
    }
    if (!attempted.has(pid)) {
      attempted.add(pid);
      fetchAdapters(pid);
    }
    renderControls();
  }

  async function reloadAfterWrite(pid, requestEpoch) {
    const reloaded = await fetchAdapters(pid);
    if (stale(requestEpoch, pid) || reloaded.stale) return { ok: false, stale: true };
    if (reloaded.ok) return reloaded;
    const detail = errorDetail(reloaded.error);
    const key = "Scales applied, but the active adapter list could not be refreshed: {detail}. Use Refresh to try again.";
    setStatus(key, { detail });
    renderControls();
    throw failure(key, { detail });
  }

  function writeScales(reset) {
    action(async () => {
      if (!(visible && verified && activePid != null && rows.length > 0)) return;
      const pid = activePid;
      const requestEpoch = epoch;
      const adapters = reset ? [] : collectPayload();
      try {
        await api("lora-adapters", { pid, adapters });
      } catch (error) {
        if (stale(requestEpoch, pid)) return;
        throw error;
      }
      if (stale(requestEpoch, pid)) return;
      // Remember the acknowledged scales even if the authoritative GET fails.
      if (reset) {
        rows = rows.map((row) => ({ ...row, scale: 0 }));
        renderRows();
      }
      authoritative = reset ? rows : adapters;
      const reloaded = await reloadAfterWrite(pid, requestEpoch);
      if (reloaded.stale || reloaded.hidden) return;
      notice(reset ? "Live adapter scales reset to stock (0)." : "Live adapter scales applied for future requests.", true);
    });
  }

  function refreshScales() {
    action(async () => {
      if (!(visible && activePid != null)) return;
      const pid = activePid;
      const requestEpoch = epoch;
      if (isDirty() && await ask($("adapters-refresh-dialog")) !== "discard") return;
      if (stale(requestEpoch, pid)) return;
      await fetchAdapters(pid, { notify: true });
    });
  }

  applyButton?.addEventListener("click", () => writeScales(false));
  resetButton?.addEventListener("click", () => writeScales(true));
  refreshButton?.addEventListener("click", refreshScales);

  function close() {
    closed = true;
    clearPanel();
    activePid = null;
    verified = false;
    renderControls();
  }

  function sync({ busy = false, closed: appClosedState = false } = {}) {
    appBusy = Boolean(busy);
    appClosed = Boolean(appClosedState);
    renderControls();
  }

  renderControls();
  return { onStatus, close, sync };
}
