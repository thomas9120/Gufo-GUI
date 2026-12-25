import { text, rawText, t } from "./i18n.js";
import { $ } from "./api.js";

export const ACTION_LABELS = {
  install: "Install Gufo",
  update: "Update engine",
  repair: "Repair / rebuild",
  "update-gui": "Update Gufo-GUI",
};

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

export function renderPlan(snapshot, { statusData, onGuiCheck } = {}) {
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
      onGuiCheck?.({
        status: plan.status,
        revision: plan.revision || "",
        remote_revision: plan.remoteRevision || "",
        update_available: Boolean(plan.updateAvailable),
        up_to_date: Boolean(plan.upToDate),
        ahead: Boolean(plan.ahead),
      });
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
    return;
  }

  const repo = plan.repository || statusData?.defaults?.repository || "";
  const branch = plan.branch || statusData?.defaults?.branch || "";
  const official = plan.is_official !== false;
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
}

export function renderPhases(snapshot, statusData) {
  const list = $("setup-phases");
  list.replaceChildren();
  if (snapshot.action === "update-gui") {
    list.hidden = true;
    return;
  }
  list.hidden = false;
  const phases = statusData?.phases || {};
  const phaseOrder = Array.isArray(statusData?.phase_order) ? statusData.phase_order : Object.keys(phases);
  const completed = new Set(snapshot.completed_phases || []);
  const active = snapshot.phase || "";
  const relevant = snapshot.state === "planning"
    ? ["inspect"]
    : phaseOrder.filter((key) => key !== "gui" && (key !== "dependencies" || statusData?.platform?.windows !== false || completed.has("dependencies")));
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
