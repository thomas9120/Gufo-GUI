# WebUI Setup Prototype Plan

Tracking plan for folding `Gufo-Setup.cmd` / `gufo-setup.sh` into the local Gufo WebUI while maintaining full support for custom Gufo forks (`gufo_repo` + `gufo_branch`), structured plan review, live build logs, and clean cross-platform operation.

## Decisions

1. **Primary setup interface:** Move interactive setup into a dedicated **Setup** view in the WebUI (`Launcher` | `Setup` topbar switcher). Interactive `Gufo-Setup.cmd` / `gufo-setup.sh` launches the WebUI directly on the Setup view (`/?view=setup`), while `--plain`, `--check-only`, `--action`, and headless/non-TTY runs continue using `tools/installer/main.py` (pure stdlib) for CI and automation.
2. **First-run Launcher experience:** Stay on the **Launcher** view by default and display a prominent **"Install Gufo"** banner whenever no built `gufo` executable is found, with a button that switches directly to the **Setup** view.
3. **Custom Gufo forks:** First-class support for custom GitHub HTTPS repository URL (`gufo_repo`) and branch name (`gufo_branch`), plus custom engine path, ROCm/TheRock prefix, Windows vcpkg folder, compiled-in `extension_dirs`, and parallel build jobs (`1–64`), with explicit fork badges and review warnings.

## Implementation Checklist

### Phase 1: Installer Core & Platform Script Updates
- [x] Extend `tools/installer/core.py` with additive helpers: `extra_env` / `no_window` support on `Runner.run()`, checkout inspection helper (`inspect_engine_checkout`), and `gui_update_status` helper while preserving 100% stdlib compatibility and existing CLI contracts.
- [x] Update `tools/windows/setup.ps1` and `tools/linux/setup.sh` to honor `GUFO_SKIP_GUI_PREPARE=1` so Install/Repair invoked from inside the active `build/gui-env` does not overwrite loaded venv files.
- [x] Update `tools/linux/common.sh` (`install_system_packages`) to support `GUFO_INSTALLER_ELEVATION=pkexec` for native desktop Polkit elevation alongside the existing `sudo -n` path and copyable terminal command fallback.
- [x] Update `tools/windows/gui.ps1` and `tools/linux/gui.sh`:
  - [x] Add Day-0 WinGet Python check to `tools/windows/gui.ps1` (matching `tools/installer/bootstrap.ps1`).
  - [x] Add `-OpenSetup` / `--open-setup` to open `http://127.0.0.1:<port>/?view=setup`.
  - [x] Add managed restart loop (`GUFO_LAUNCHER_MANAGED=1`, exit code `42`) so GUI self-updates safely re-verify `requirements.txt` and restart `server.py --no-browser`.
- [x] Route interactive `Gufo-Setup.cmd` and `gufo-setup.sh` to the WebUI Setup view (`gui.ps1 -OpenSetup` / `gui.sh --open-setup`), preserving `--plain`, `--check-only`, `--action`, `--help`, and non-TTY/headless fallback to `tools/installer/main.py` (plus `--tui` fallback if explicitly requested).

### Phase 2: Backend Setup Manager & HTTP API
- [x] Create `tools/gui/setup_manager.py` (`SetupJobManager`) wrapping `tools/installer/core.py`:
  - [x] Thread-safe state machine (`idle | planning | plan_ready | running | succeeded | failed | cancelled | restarting`).
  - [x] Cursor-based log streaming (`snapshot(after=0)`) + structured `GUFO_EVENT` phase tracking.
  - [x] Plan-before-execute binding (confirmed execution uses the reviewed action and options snapshot).
  - [x] Safe GUI self-update (`git pull --ff-only`, detects whether `HEAD` changed, triggers managed restart code `42` when `GUFO_LAUNCHER_MANAGED=1`).
  - [x] Safe log listing and bounded tail reader restricted to `build/installer-logs/`.
- [x] Wire `/api/setup/*` routes into `tools/gui/server.py` (protected by `X-Gufo-Token`, `Origin`, `TRUSTED_HOSTS`, and `action_lock`):
  - [x] `GET /api/setup/status`
  - [x] `POST /api/setup/options`
  - [x] `POST /api/setup/plan`
  - [x] `POST /api/setup/execute`
  - [x] `GET /api/setup/job`
  - [x] `POST /api/setup/cancel`
  - [x] `GET /api/setup/logs`
- [x] Include lightweight `setup` summary (`executable_exists`, `running`, `phase`) in `GET /api/settings` so initial load needs no extra HTTP calls.
- [x] Enforce mutual exclusion between `ProcessManager`, `ExtensionJobManager`, and `SetupJobManager` (including exit protection, dynamic `default_executable()` refresh, and `extensions.clear_cache()` after engine build/update).

### Phase 3: Frontend WebUI Setup View & Launcher Banner
- [x] Add topbar `Launcher` | `Setup` view switcher and compact active-setup status pill in `tools/gui/templates/index.html`.
- [x] Add prominent **"Install Gufo"** banner to the Launcher view when no built executable exists, with one-click navigation to **Setup**.
- [x] Create `tools/gui/templates/setup-view.html` and `tools/gui/static/setup.js`:
  - [x] Engine & GUI overview card (OS/arch, engine folder, git revision, repo + branch + fork badge, executable status, jobs).
  - [x] Action cards: **Install Gufo**, **Update engine**, **Repair / Rebuild**, **Update Gufo-GUI**.
  - [x] Build & source settings card with custom fork fields (`gufo_repo`, `gufo_branch`), folder picker buttons (`gufo_path`, `rocm`, `vcpkg`, `extension_dirs` add/remove list), and parallel jobs (`1–64`).
  - [x] Structured **Review Plan** panel (machine specs, free space, Reuse/Install tool table, SDKs, custom fork warning banner, Linux Polkit/manual `sudo` guidance, Back/Continue confirmation).
  - [x] Live **Activity** panel (phase stepper, elapsed timer, cursor-polled auto-scrolling log viewer, copy log, Cancel confirmation, auto-reload overlay on GUI self-update, **"Go to Launcher →"** CTA on completion).
  - [x] **Installer logs** viewer (recent log selector + bounded tail output).
- [x] Style Setup view and Launcher banner in `tools/gui/static/style.css` (light + dark themes, responsive layout).
- [x] Add Simplified Chinese translations for every new UI string in `tools/gui/static/locales/zh-CN.js`.

### Phase 4: Verification & Automated Tests
- [x] Add backend unit & HTTP route tests (`tests/tools/gui_setup_test.py`) covering status, options validation (including custom forks), plan→execute gating, mutual exclusion with server/extensions, cursor log polling, cancellation, GUI self-update restart signaling, and log path traversal guards.
- [x] Add DOM & i18n tests in `tests/tools/gui_dom_test.mjs` covering the Launcher "Install Gufo" banner, view switching, `?view=setup`, custom fork settings & warning, plan review rendering, live phase/log polling, and `zh-CN` coverage.
- [x] Run full Python test suite (`tests/tools/*_test.py`) and Node DOM test suite (`tests/tools/gui_dom_test.mjs`) and verify everything passes cleanly.

### Phase 5: Retire Legacy Root Scripts & Textual TUI
- [x] Remove root setup/update wrappers (`Gufo-Setup.cmd`, `gufo-setup.sh`, `setup-windows.bat`, `setup-linux.sh`, `update-windows.bat`, `update-linux.sh`), leaving `launch-gui.bat` / `launch-gui.sh` as the sole root entry points.
- [x] Remove Textual TUI files (`tools/installer/tui.py`, `theme.tcss`, `bootstrap.py`, `bootstrap.ps1`, `requirements.txt`) while retaining stdlib-only `tools/installer/core.py` and `tools/installer/main.py` for WebUI + headless CLI.
- [x] Update platform script hints, CI workflows, launcher/installer tests, and documentation (`README.md`, `tools/gui/README.md`, `tools/installer/README.md`).
