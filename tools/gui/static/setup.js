import { text, rawText, t } from "./i18n.js";
import { $, api } from "./api.js";
import { ask } from "./dialogs.js";

const DEFAULT_REPO = "https://github.com/gufo-org/gufo.git";
const DEFAULT_BRANCH = "main";
const OFFICIAL_REPO_RE = /^https:\/\/github\.com\/gufo-org\/gufo\.git$/i;
const ACTIVE_STATES = new Set(["planning", "running", "restarting"]);
const PHASE_ORDER = ["inspect", "tools", "source", "dependencies", "build", "verify", "gui", "complete"];
const ACTION_LABELS = {
  install: "Install Gufo",
  update: "Update engine",
  repair: "Repair / rebuild",
  "update-gui": "Update Gufo-GUI",
};

function isOfficialRepo(repo) {
  return OFFICIAL_REPO_RE.test(String(repo || DEFAULT_REPO).trim());
}

export function createSetupView({ isServerActive, onStateChange, onGoToLauncher, onEngineBuilt }) {
  let statusData = null;
  let jobState = { id: 0, state: "idle", lines: [], next_cursor: 0, completed_phases: [] };
  let extensionDirs = [];
  let logLines = [];
  let cursor = 0;
  let lastJobId = 0;
  let lastCompletedKey = "";
  let pollTimer = null;
  let reloadTimer = null;
  let loadedOnce = false;
  let lastActionRequested = "";
  let checkingGuiUpdate = false;
  let guiCheck = null;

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
    $("setup-server-warning").hidden = !serverBusy;
    const guiEligible = statusData?.gui_update ? statusData.gui_update.eligible : true;
    for (const button of document.querySelectorAll("[data-setup-action]")) {
      const action = button.dataset.setupAction;
      button.disabled = busy || (action === "update-gui" && !guiEligible);
    }
    const checkGuiBtn = $("setup-check-gui-update");
    if (checkGuiBtn) checkGuiBtn.disabled = busy || checkingGuiUpdate || !guiEligible;
    $("setup-refresh").disabled = busy;
    $("setup-save-options").disabled = busy;
    $("setup-reset-official").disabled = busy;
    $("setup-ext-dir-add").disabled = busy;
    $("setup-execute-button").disabled = busy || serverBusy;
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
    const repo = engine.repository || DEFAULT_REPO;
    const branch = engine.configured_branch || DEFAULT_BRANCH;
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

  function appendMetaItem(dl, labelKey, value, useCode = false) {
    const wrap = document.createElement("div");
    const dt = document.createElement("dt");
    text(dt, labelKey);
    const dd = document.createElement("dd");
    if (useCode) {
      const code = document.createElement("code");
      code.textContent = value;
      dd.append(code);
    } else {
      dd.textContent = value;
    }
    wrap.append(dt, dd);
    dl.append(wrap);
  }

  function renderPlan(snapshot) {
    const card = $("setup-review-card");
    if (snapshot.state !== "plan_ready" || !snapshot.plan) {
      card.hidden = true;
      return;
    }
    const plan = snapshot.plan;
    const action = snapshot.planned_action || snapshot.action;
    card.hidden = false;

    const meta = $("setup-plan-meta");
    const pkgList = $("setup-plan-packages");
    const notesList = $("setup-review-notes");
    meta.replaceChildren();
    pkgList.replaceChildren();
    notesList.replaceChildren();
    $("setup-fork-warning").hidden = true;
    $("setup-plan-missing").hidden = true;
    $("setup-linux-sudo").hidden = true;
    $("setup-winget-note").hidden = true;

    if (action === "update-gui") {
      if (plan.status) {
        guiCheck = {
          status: plan.status,
          revision: plan.revision || "",
          remote_revision: plan.remoteRevision || "",
          update_available: Boolean(plan.updateAvailable),
          up_to_date: Boolean(plan.upToDate),
          ahead: Boolean(plan.ahead),
        };
        renderGuiCheckBadge(guiCheck);
      }
      if (plan.updateAvailable && plan.remoteRevision) {
        text($("setup-review-summary"), "Fast-forward Gufo-GUI on main from {revision} to {remote}.", {
          revision: plan.revision || "—",
          remote: plan.remoteRevision,
        });
      } else if (plan.upToDate) {
        text($("setup-review-summary"), "Gufo-GUI is already up to date at revision {revision}.", {
          revision: plan.revision || "—",
        });
      } else if (plan.ahead && plan.remoteRevision) {
        text($("setup-review-summary"), "Gufo-GUI on main ({revision}) is ahead of upstream ({remote}).", {
          revision: plan.revision || "—",
          remote: plan.remoteRevision,
        });
      } else {
        text($("setup-review-summary"), "Fast-forward Gufo-GUI on main from revision {revision}.", { revision: plan.revision || "—" });
      }
      appendMetaItem(meta, "Repository", plan.repository || "", true);
      appendMetaItem(meta, "Branch", plan.branch || "main");
      appendMetaItem(meta, "Current revision", plan.revision || "—", true);
      if (plan.remoteRevision) {
        appendMetaItem(meta, "Latest revision", plan.remoteRevision, true);
      }
      if (plan.checkError) {
        text($("setup-plan-missing"), "Could not check GitHub for the latest revision: {detail}", { detail: plan.checkError });
        $("setup-plan-missing").hidden = false;
      }
      const notes = [
        plan.managedRestart
          ? "Gufo-GUI will pull the update, refresh Python dependencies if needed, and restart automatically."
          : "After pulling, restart the launcher manually to load the updated version.",
        "Stop any running Gufo server first. Engine files, build environments, and saved presets are preserved.",
      ];
      for (const line of notes) {
        const li = document.createElement("li");
        text(li, line);
        notesList.append(li);
      }
      syncButtons();
      return;
    }

    const repo = plan.repository || DEFAULT_REPO;
    const branch = plan.branch || DEFAULT_BRANCH;
    const official = isOfficialRepo(repo);
    text($("setup-review-summary"), official
      ? "{action} · official Gufo ({branch})"
      : "{action} · custom Gufo fork ({branch})", {
      action: t(ACTION_LABELS[action] || action),
      branch,
    });

    if (!official) {
      text($("setup-fork-warning"),
        "Custom engine fork: review {repo} ({branch}) before continuing; setup runs its build scripts.",
        { repo, branch });
      $("setup-fork-warning").hidden = false;
    }

    appendMetaItem(meta, "Source repository", repo, true);
    appendMetaItem(meta, "Branch", branch);
    appendMetaItem(meta, "Engine folder", plan.gufoPath || "", true);
    appendMetaItem(meta, "Parallel build jobs", String(plan.jobs ?? 4));
    if (plan.machine) {
      const m = plan.machine;
      const desc = [m.cpu, m.os, m.ramGiB ? `${m.ramGiB} GiB RAM` : ""].filter(Boolean).join(" · ");
      if (desc) appendMetaItem(meta, "Machine", desc);
    }
    if (Array.isArray(plan.space) && plan.space.length) {
      appendMetaItem(meta, "Free disk space", plan.space.map((s) => `${s.root} ${s.freeGiB} GiB`).join(" · "));
    }

    const rows = [];
    for (const pkg of (plan.packages || [])) {
      rows.push({ name: pkg.name, action: pkg.action || "reuse", detail: pkg.path || pkg.version || "system package" });
    }
    for (const key of ["rock", "xrt", "vcpkg"]) {
      if (plan[key]) {
        const item = plan[key];
        rows.push({ name: key.toUpperCase(), action: item.action || "reuse", detail: item.path || item.version || "managed folder" });
      }
    }
    for (const row of rows) {
      const div = document.createElement("div");
      div.className = "setup-plan-row";
      const name = document.createElement("strong");
      name.textContent = row.name;
      const badge = document.createElement("span");
      badge.className = row.action === "reuse" ? "tag" : "tag ext-unknown-tag";
      badge.textContent = row.action;
      const detail = document.createElement("code");
      detail.className = "setup-plan-detail";
      detail.textContent = row.detail;
      div.append(name, badge, detail);
      pkgList.append(div);
    }

    if (Array.isArray(plan.missing) && plan.missing.length) {
      text($("setup-plan-missing"), "Missing prerequisites: {items}", { items: plan.missing.join(", ") });
      $("setup-plan-missing").hidden = false;
    }

    if (plan.requiresSudo && Array.isArray(plan.systemPackages) && plan.systemPackages.length) {
      const manager = plan.packageManager || "apt-get";
      const cmd = `sudo ${manager} ${manager === "pacman" ? "-S --needed --noconfirm" : "install -y"} ${plan.systemPackages.join(" ")}`;
      rawText($("setup-sudo-command"), cmd);
      const pkexecWrap = $("setup-pkexec-wrap");
      pkexecWrap.hidden = !plan.pkexecAvailable;
      $("setup-use-pkexec").checked = Boolean(plan.pkexecAvailable);
      $("setup-linux-sudo").hidden = false;
    }

    const hasWingetInstall = (plan.packages || []).some((p) => p.wingetId && p.action === "install");
    $("setup-winget-note").hidden = !hasWingetInstall;

    const notes = [
      official
        ? "Engine updates track upstream; compatibility with Gufo-GUI can change."
        : "Engine updates track the configured branch on this fork; compatibility with Gufo-GUI can change.",
      "Install and Repair reuse the existing source revision; Update fast-forwards the configured branch.",
      "Builds run in place. Stop the engine before continuing. Models and saved presets are preserved.",
    ];
    for (const line of notes) {
      const li = document.createElement("li");
      text(li, line);
      notesList.append(li);
    }
    syncButtons();
  }

  function renderPhases(snapshot) {
    const list = $("setup-phases");
    list.replaceChildren();
    if (snapshot.action === "update-gui") {
      list.hidden = true;
      return;
    }
    list.hidden = false;
    const phases = statusData?.phases || {};
    const completed = new Set(snapshot.completed_phases || []);
    const active = snapshot.phase || "";
    const relevant = snapshot.state === "planning"
      ? ["inspect"]
      : PHASE_ORDER.filter((key) => key !== "gui" && (key !== "dependencies" || statusData?.platform?.windows !== false || completed.has("dependencies")));
    for (const key of relevant) {
      const li = document.createElement("li");
      const isDone = (completed.has(key) && key !== active) || snapshot.state === "succeeded";
      const isActive = key === active && ["planning", "running"].includes(snapshot.state);
      li.className = isDone ? "done" : isActive ? "active" : "";
      const marker = document.createElement("span");
      marker.className = "setup-phase-dot";
      marker.textContent = isDone ? "✓" : isActive ? "●" : "○";
      const label = document.createElement("span");
      text(label, phases[key] || key);
      li.append(marker, label);
      list.append(li);
    }
  }

  function startAutoReloadWatch() {
    if (reloadTimer) return;
    const poll = async () => {
      try {
        const res = await fetch("/", { cache: "no-store" });
        if (res.ok) {
          window.location.reload();
          return;
        }
      } catch { /* Server is still restarting. */ }
      reloadTimer = setTimeout(poll, 1000);
    };
    reloadTimer = setTimeout(poll, 1500);
  }

  function renderJob(snapshot, { append = true } = {}) {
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

    renderPlan(snapshot);

    const showActivity = snapshot.state !== "idle" && !(snapshot.state === "plan_ready" && !logLines.length);
    $("setup-activity-card").hidden = !showActivity;

    const statusMap = {
      idle: ["Idle", "status"],
      planning: ["Inspecting", "status loading"],
      plan_ready: ["Plan ready", "status ready"],
      running: ["Running", "status loading"],
      succeeded: ["Complete", "status ready"],
      failed: ["Failed", "status failed"],
      cancelled: ["Cancelled", "status"],
      restarting: ["Restarting", "status loading"],
    };
    const [statusLabel, statusClass] = statusMap[snapshot.state] || statusMap.idle;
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

    renderPhases(snapshot);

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
      clearTimeout(pollTimer);
      pollTimer = null;
      startAutoReloadWatch();
    } else if (["planning", "running"].includes(snapshot.state)) {
      schedulePoll();
    } else {
      clearTimeout(pollTimer);
      pollTimer = null;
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

  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      try {
        const snapshot = await api(`setup/job?after=${cursor}`);
        renderJob(snapshot, { append: true });
      } catch (error) {
        if (jobState.state === "restarting") return;
        showNotice(error.message, false);
      }
    }, 600);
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
      showNotice(error.message, false);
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
      showNotice(error.message, false);
    }
  }

  async function startPlan(action) {
    showNotice("");
    lastActionRequested = action;
    try {
      const payload = { action };
      if (action !== "update-gui") payload.options = readOptionsForm();
      lastCompletedKey = "";
      cursor = 0;
      const snapshot = await api("setup/plan", payload);
      renderJob(snapshot, { append: false });
    } catch (error) {
      showNotice(error.message, false);
    }
  }

  async function startExecute() {
    if (!jobState.planned_action) return;
    showNotice("");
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
      showNotice(error.message, false);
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
      showNotice(error.message, false);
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
      showNotice(error.message, false);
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
      showNotice(error.message, false);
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
        schedulePoll();
        onStateChange?.();
      }
    },
    dispose() {
      clearTimeout(pollTimer);
      clearTimeout(reloadTimer);
    },
  };
}
