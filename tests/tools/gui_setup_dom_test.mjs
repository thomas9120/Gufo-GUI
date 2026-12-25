import assert from "node:assert/strict";
import test from "node:test";
import { setup, edit, tick } from "./gui_dom_helpers.mjs";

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
