import { text, rawText, t, errorTemplate, errorParams } from "./i18n.js";
import { $, api } from "./api.js";
import { ask } from "./dialogs.js";
import { createPoller, JOB_STATUS_BADGES } from "./poller.js";
import { ACTION_LABELS, renderPlan, renderPhases } from "./setup-plan.js";

const ACTIVE_STATES = new Set(["planning", "running", "restarting"]);

export function createSetupView({
  isServerActive, isExtensionRunning, onStateChange, onGoToLauncher, onEngineBuilt,
}) {
  let statusData = null;
  let jobState = { id: 0, state: "idle", lines: [], next_cursor: 0, completed_phases: [] };
  let extensionDirs = [];
  let logLines = [];
  let cursor = 0;
  let lastJobId = 0;
  let lastCompletedKey = "";
  let loadedOnce = false;
  let lastActionRequested = "";
  let checkingGuiUpdate = false;
  let guiCheck = null;

  const jobPoller = createPoller({
    intervalMs: 600,
    poll: () => api(`setup/job?after=${cursor}`),
    onValue(snapshot) {
      renderJob(snapshot, { append: true, fromPoller: true });
      return ["planning", "running"].includes(jobState.state);
    },
    onError(error) {
      if (jobState.state !== "restarting") showNotice(errorTemplate(error), false, errorParams(error));
      return false;
    },
  });

  const reloadPoller = createPoller({
    intervalMs: 1000,
    poll: () => fetch("/", { cache: "no-store" }),
    onValue(res) {
      if (res.ok) {
        window.location.reload();
        return false;
      }
      return true;
    },
    onError() {
      return true;
    },
  });

  function running() {
    return ACTIVE_STATES.has(jobState.state);
  }

  function showNotice(message, success = false, values = {}) {
    const el = $("setup-notice");
    if (!el) return;
    text(el, message, values);
    el.className = `notice${success ? " success" : ""}`;
    el.hidden = !message;
  }

  function readOptionsForm() {
    const jobsText = $("setup-jobs").value.trim();
    return {
      gufo_path: $("setup-gufo-path").value.trim(),
      gufo_repo: $("setup-gufo-repo").value.trim(),
      gufo_branch: $("setup-gufo-branch").value.trim(),
      rocm: $("setup-rocm").value.trim(),
      vcpkg: $("setup-vcpkg").disabled ? "" : $("setup-vcpkg").value.trim(),
      jobs: jobsText === "" ? null : Number(jobsText),
      extension_dirs: [...extensionDirs],
    };
  }

  function renderExtensionDirs() {
    const list = $("setup-ext-dirs-list");
    if (!list) return;
    if (!extensionDirs.length) {
      list.replaceChildren();
      return;
    }
    list.replaceChildren(...extensionDirs.map((dir, index) => {
      const chip = document.createElement("div");
      chip.className = "setup-ext-dir-chip";
      const code = document.createElement("code");
      code.textContent = dir;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "quiet ext-remove";
      text(remove, "Remove");
      remove.disabled = running();
      remove.addEventListener("click", () => {
        extensionDirs.splice(index, 1);
        renderExtensionDirs();
      });
      chip.append(code, remove);
      return chip;
    }));
  }

  function populateOptionsForm(options, windows) {
    $("setup-gufo-path").value = options.gufo_path || "";
    $("setup-gufo-repo").value = options.gufo_repo || "";
    $("setup-gufo-branch").value = options.gufo_branch || "";
    $("setup-rocm").value = options.rocm || "";
    $("setup-vcpkg").value = options.vcpkg || "";
    $("setup-vcpkg").disabled = !windows;
    $("setup-vcpkg-browse").disabled = !windows;
    $("setup-vcpkg-group").hidden = !windows;
    $("setup-jobs").value = String(options.jobs ?? 4);
    extensionDirs = Array.isArray(options.extension_dirs) ? [...options.extension_dirs] : [];
    renderExtensionDirs();
  }

  function renderGuiCheckBadge(check) {
    const badge = $("setup-gui-status-badge");
    if (!badge) return;
    if (!check) {
      badge.hidden = true;
      return;
    }
    if (check.update_available) {
      text(badge, "Update available ({revision})", { revision: check.remote_revision || "—" });
      badge.className = "tag ext-unknown-tag";
      badge.hidden = false;
    } else if (check.up_to_date) {
      text(badge, "Up to date");
      badge.className = "tag";
      badge.hidden = false;
    } else if (check.ahead) {
      text(badge, "Ahead of main");
      badge.className = "tag";
      badge.hidden = false;
    } else {
      badge.hidden = true;
    }
  }

  function syncButtons() {
    const busy = running();
    const serverBusy = isServerActive();
    const extBusy = Boolean(isExtensionRunning?.());
    $("setup-server-warning").hidden = !serverBusy;
    const guiEligible = statusData?.gui_update ? statusData.gui_update.eligible : true;
    for (const button of document.querySelectorAll("[data-setup-action]")) {
      const action = button.dataset.setupAction;
      button.disabled = busy || extBusy || (action === "update-gui" && !guiEligible);
    }
    const checkGuiBtn = $("setup-check-gui-update");
    if (checkGuiBtn) checkGuiBtn.disabled = busy || checkingGuiUpdate || !guiEligible;
    $("setup-refresh").disabled = busy;
    $("setup-save-options").disabled = busy;
    $("setup-reset-official").disabled = busy;
    $("setup-ext-dir-add").disabled = busy;
    $("setup-execute-button").disabled = busy || serverBusy || extBusy;
    $("setup-review-back").disabled = busy;
    $("setup-cancel-button").disabled = !["planning", "running"].includes(jobState.state);
    renderExtensionDirs();
    onStateChange?.();
  }

  function renderOverview(data) {
    statusData = data;
    const platformInfo = data.platform || {};
    rawText($("setup-platform-chip"), `●   ${platformInfo.system || ""} ${platformInfo.machine || ""}`.trim());
    const engine = data.engine || {};
    const badge = $("setup-engine-badge");
    if (engine.executable_exists) {
      text(badge, "Installed");
      badge.className = "status ready";
    } else if (engine.exists) {
      text(badge, "Source cloned (not built)");
      badge.className = "status loading";
    } else {
      text(badge, "Not installed");
      badge.className = "status";
    }
    const repo = engine.repository || data.defaults?.repository || "";
    const branch = engine.configured_branch || data.defaults?.branch || "";
    rawText($("setup-fact-source"), `${repo} (${branch})`);
    $("setup-fork-badge").hidden = engine.is_official !== false;
    rawText($("setup-fact-path"), engine.path || "—");
    if (engine.error) {
      rawText($("setup-fact-revision"), engine.error);
    } else if (engine.exists) {
      const parts = [engine.revision || "—"];
      if (engine.branch) parts.push(`(${engine.branch})`);
      if (engine.dirty) parts.push(`[${t("local changes")}]`);
      rawText($("setup-fact-revision"), parts.join(" "));
    } else {
      text($("setup-fact-revision"), "Not cloned yet");
    }
    rawText($("setup-fact-jobs"), String(data.options?.jobs ?? 4));
    const gui = data.gui_update || {};
    if (gui.eligible) {
      rawText($("setup-fact-gui"), `main (${gui.revision || "—"})`);
      $("setup-gui-update-hint").hidden = true;
      renderGuiCheckBadge(guiCheck);
    } else {
      guiCheck = null;
      renderGuiCheckBadge(null);
      rawText($("setup-fact-gui"), gui.revision ? `${gui.revision}` : "—");
      if (gui.reason) {
        rawText($("setup-gui-update-hint"), gui.reason);
        $("setup-gui-update-hint").hidden = false;
      } else {
        $("setup-gui-update-hint").hidden = true;
      }
    }
    syncButtons();
  }

  function renderJob(snapshot, { append = true, fromPoller = false } = {}) {
    if (!snapshot) return;
    if (snapshot.id !== lastJobId || snapshot.truncated || !append) {
      lastJobId = snapshot.id;
      logLines = Array.isArray(snapshot.lines) ? [...snapshot.lines] : [];
    } else if (Array.isArray(snapshot.lines) && snapshot.lines.length) {
      logLines.push(...snapshot.lines);
      if (logLines.length > 2000) logLines = logLines.slice(-2000);
    }
    cursor = snapshot.next_cursor ?? cursor;
    jobState = snapshot;

    renderPlan(snapshot, {
      statusData,
      onGuiCheck(check) {
        guiCheck = check;
        renderGuiCheckBadge(guiCheck);
      },
    });

    const showActivity = snapshot.state !== "idle" && !(snapshot.state === "plan_ready" && !logLines.length);
    $("setup-activity-card").hidden = !showActivity;

    const [statusLabel, statusClass] = JOB_STATUS_BADGES[snapshot.state] || JOB_STATUS_BADGES.idle;
    text($("setup-job-status"), statusLabel);
    $("setup-job-status").className = statusClass;

    const actionLabel = ACTION_LABELS[snapshot.action] || snapshot.action || "Setup";
    if (snapshot.action) {
      text($("setup-activity-meta"), "{action} · {seconds}s", {
        action: t(actionLabel),
        seconds: snapshot.elapsed_seconds ?? 0,
      });
    } else {
      rawText($("setup-activity-meta"), "");
    }

    renderPhases(snapshot, statusData);

    const pre = $("setup-output");
    if (logLines.length) {
      const atBottom = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30;
      rawText(pre, logLines.join("\n"));
      if (atBottom) pre.scrollTop = pre.scrollHeight;
    } else {
      text(pre, "No setup output yet.");
    }

    const completeBar = $("setup-complete-bar");
    const restartingBar = $("setup-restarting-bar");
    restartingBar.hidden = snapshot.state !== "restarting";
    if (snapshot.state === "succeeded") {
      completeBar.hidden = false;
      if (snapshot.action === "update-gui") {
        text($("setup-complete-title"), snapshot.gui_update_changed
          ? "Gufo-GUI updated. Restart the launcher to load the new version."
          : "Gufo-GUI is already up to date.");
        rawText($("setup-complete-detail"), snapshot.log_path || "");
      } else {
        text($("setup-complete-title"), "Setup complete.");
        rawText($("setup-complete-detail"), snapshot.built_executable || snapshot.log_path || "");
      }
    } else {
      completeBar.hidden = true;
    }

    if (snapshot.error && ["failed", "cancelled"].includes(snapshot.state)) {
      showNotice(snapshot.error, false);
    }

    syncButtons();

    if (snapshot.state === "restarting") {
      jobPoller.stop();
      if (!reloadPoller.isActive()) reloadPoller.schedule(1500);
    } else if (["planning", "running"].includes(snapshot.state)) {
      if (!fromPoller) jobPoller.schedule();
    } else {
      jobPoller.stop();
      const key = `${snapshot.id}:${snapshot.state}:${snapshot.exit_code}`;
      if (snapshot.state === "succeeded" && key !== lastCompletedKey) {
        lastCompletedKey = key;
        if (snapshot.action === "update-gui") guiCheck = null;
        refreshStatus({ keepForm: true });
        if (snapshot.action !== "update-gui") {
          onEngineBuilt?.(snapshot.built_executable || "");
        }
      } else if (snapshot.state === "plan_ready" && key !== lastCompletedKey) {
        lastCompletedKey = key;
        $("setup-review-card").scrollIntoView?.({ block: "nearest" });
      }
    }
  }

  async function refreshStatus({ keepForm = false } = {}) {
    try {
      const data = await api("setup/status");
      loadedOnce = true;
      renderOverview(data);
      if (!keepForm) populateOptionsForm(data.options || {}, Boolean(data.platform?.windows));
      if (data.job && (data.job.state !== "idle" || lastJobId === 0)) {
        const full = await api(`setup/job?after=${lastJobId === data.job.id ? cursor : 0}`);
        renderJob(full, { append: lastJobId === full.id });
      }
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    }
  }

  async function loadLogs(selected = "") {
    try {
      const query = selected ? `?file=${encodeURIComponent(selected)}` : "";
      const data = await api(`setup/logs${query}`);
      const select = $("setup-log-select");
      select.replaceChildren(...(data.files || []).map((f) => {
        const opt = document.createElement("option");
        opt.value = f.name;
        opt.textContent = f.name;
        if (f.name === data.selected) opt.selected = true;
        return opt;
      }));
      rawText($("setup-log-path"), data.path || "");
      if (data.lines?.length) {
        rawText($("setup-log-content"), data.lines.join("\n"));
      } else {
        text($("setup-log-content"), "No installer logs yet.");
      }
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    }
  }

  async function startPlan(action) {
    showNotice("");
    lastActionRequested = action;
    jobPoller.stop();
    try {
      const payload = { action };
      if (action !== "update-gui") payload.options = readOptionsForm();
      lastCompletedKey = "";
      cursor = 0;
      const snapshot = await api("setup/plan", payload);
      renderJob(snapshot, { append: false });
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    }
  }

  async function startExecute() {
    if (!jobState.planned_action) return;
    showNotice("");
    jobPoller.stop();
    try {
      const action = jobState.planned_action;
      let elevation = "";
      if (jobState.plan?.requiresSudo && jobState.plan?.pkexecAvailable && $("setup-use-pkexec").checked) {
        elevation = "pkexec";
      }
      lastCompletedKey = "";
      cursor = 0;
      const snapshot = await api("setup/execute", { action, confirmed: true, elevation });
      renderJob(snapshot, { append: false });
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    }
  }

  async function requestCancel() {
    if (!["planning", "running"].includes(jobState.state)) return;
    const choice = await ask($("setup-cancel-dialog"));
    if (choice !== "confirm") return;
    try {
      const snapshot = await api("setup/cancel", {});
      renderJob(snapshot, { append: true });
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    }
  }

  async function checkGuiUpdate() {
    if (checkingGuiUpdate || running()) return;
    showNotice("");
    checkingGuiUpdate = true;
    syncButtons();
    try {
      const result = await api("setup/gui-check", {});
      guiCheck = result;
      renderGuiCheckBadge(result);
      if (result.update_available) {
        showNotice("Gufo-GUI update available ({local} → {remote}). Click Update Gufo-GUI to review and apply.", true, {
          local: result.revision || "—",
          remote: result.remote_revision || "—",
        });
      } else if (result.up_to_date) {
        showNotice("Gufo-GUI is already up to date ({revision}).", true, { revision: result.revision || "—" });
      } else if (result.ahead) {
        showNotice("Gufo-GUI main ({local}) is ahead of upstream ({remote}).", true, {
          local: result.revision || "—",
          remote: result.remote_revision || "—",
        });
      }
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    } finally {
      checkingGuiUpdate = false;
      syncButtons();
    }
  }

  for (const button of document.querySelectorAll("[data-setup-action]")) {
    button.addEventListener("click", () => startPlan(button.dataset.setupAction));
  }
  $("setup-check-gui-update")?.addEventListener("click", checkGuiUpdate);
  $("setup-refresh")?.addEventListener("click", () => {
    guiCheck = null;
    refreshStatus({ keepForm: false });
  });
  $("setup-execute-button")?.addEventListener("click", startExecute);
  $("setup-review-back")?.addEventListener("click", () => {
    $("setup-review-card").hidden = true;
    showNotice("");
  });
  $("setup-cancel-button")?.addEventListener("click", requestCancel);
  $("setup-recheck-plan")?.addEventListener("click", () => {
    if (lastActionRequested) startPlan(lastActionRequested);
  });
  $("setup-copy-sudo")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("setup-sudo-command").textContent);
      showNotice("Command copied.", true);
    } catch { /* Ignore clipboard errors. */ }
  });
  $("setup-copy-log")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("setup-output").textContent);
      showNotice("Log output copied.", true);
    } catch { /* Ignore clipboard errors. */ }
  });
  $("setup-go-launcher")?.addEventListener("click", () => onGoToLauncher?.());

  $("setup-ext-dir-add")?.addEventListener("click", () => {
    const input = $("setup-ext-dir-input");
    const value = input.value.trim();
    if (!value) return;
    if (!extensionDirs.includes(value)) {
      extensionDirs.push(value);
      renderExtensionDirs();
    }
    input.value = "";
  });

  $("setup-reset-official")?.addEventListener("click", () => {
    $("setup-gufo-repo").value = "";
    $("setup-gufo-branch").value = "";
    showNotice("Repository and branch reset to official Gufo defaults. Click Save setup settings to keep.", true);
  });

  $("setup-options-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    showNotice("");
    try {
      const data = await api("setup/options", readOptionsForm());
      renderOverview(data);
      populateOptionsForm(data.options || {}, Boolean(data.platform?.windows));
      showNotice("Setup settings saved. Saved launcher presets are unchanged.", true);
    } catch (error) {
      showNotice(errorTemplate(error), false, errorParams(error));
    }
  });

  $("setup-logs-details")?.addEventListener("toggle", (event) => {
    if (event.target.open) loadLogs();
  });
  $("setup-log-select")?.addEventListener("change", (event) => loadLogs(event.target.value));
  $("setup-log-refresh")?.addEventListener("click", () => loadLogs($("setup-log-select").value));

  return {
    open() {
      refreshStatus({ keepForm: loadedOnce });
    },
    isRunning: running,
    phaseLabel() { return jobState.phase_label || ""; },
    syncServerState: syncButtons,
    seedSummary(summary) {
      if (summary?.job?.running) {
        jobState = { ...jobState, state: summary.job.state, action: summary.job.action, phase: summary.job.phase, phase_label: summary.job.phase_label };
        jobPoller.schedule();
        onStateChange?.();
      }
    },
    dispose() {
      jobPoller.stop();
      reloadPoller.stop();
    },
  };
}
