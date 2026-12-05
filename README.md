# Gufo GUI for Windows and Linux

A standalone browser launcher for the official [Gufo inference engine](https://github.com/gufo-org/gufo).
It manages one text inference server — model selection, presets, and Start/Stop/Exit —
so you never build or configure Gufo by hand.

This setup targets **Windows 11 x64 and Linux on AMD Strix Halo / gfx1151**.

Simplified Chinese language support by @jerrydong1988

## Quick start

1. Install the AMD graphics driver first. Models are downloaded separately; keep
   enough disk and GPU memory for your model and context size.
2. **Windows:** download or clone this repository into a writable folder and
   double-click **Gufo-Setup.cmd**. **Linux:** open a terminal in the repository
   folder and run `bash gufo-setup.sh`.
3. Choose **Install Gufo and prepare GUI**, review the plan, and choose
   **Continue**. Setup installs missing tools, clones the official
   `gufo-org/gufo` engine, builds it, and verifies GPU startup. The first build
   can take a while.
4. Choose **Launch Gufo-GUI**, select your GGUF model (plus any optional
   projector or draft files), save a preset, and click **Start Gufo**.
5. Connect your client to `http://127.0.0.1:8080/v1` with model name `gufo`.

## Prerequisites

- The AMD graphics driver, installed first.
- Windows: nothing else by hand — setup installs missing build tools and SDKs
  automatically.
- Linux: 64-bit Python 3.10+ with venv support, ROCm, Rust via rustup, and XRT
  with the amdxdna plugin. See the
  [platform prerequisites](tools/installer/README.md#platform-prerequisites).

## Installing

**Gufo Setup** is the recommended way to install and manage Gufo-GUI and the
official Gufo engine. The older `setup-windows.bat`, `update-windows.bat`,
`setup-linux.sh`, and `update-linux.sh` remain available as legacy/fallback
entry points; they use the same platform operations underneath.

On Windows, double-click **Gufo-Setup.cmd**. If Python is missing, accept the
prompt to install it; the bootstrap prepares an isolated environment for the
menu. On Linux, open a terminal in the repository folder and run:

```sh
bash gufo-setup.sh
```

Use `bash` so the script also works when a downloaded ZIP has not preserved
executable permissions.

In the menu, use arrow keys and **Enter** to select, **Tab** between controls,
**F2** for settings, **Escape** to go back, and **Q** or **Ctrl+C** to quit.
Installation starts only after choosing **Continue** on the review screen.

Choose **Install Gufo and prepare GUI**. Setup installs missing tools, clones
**gufo-org/gufo, branch main**, builds the engine, verifies GPU startup, and
prepares the GUI. With apt, dnf or pacman on Linux it offers to install missing
build tools and libraries through `sudo`; authenticate in the terminal when
prompted. Setup never installs ROCm, changes GPU drivers, or alters graphics
memory allocation. Downloads and completed build steps are reused when setup is
rerun.

What setup installs on each platform, every menu action, and automation
details are in the [Gufo Setup guide](tools/installer/README.md).

## Using the GUI

On later runs, choose **Launch Gufo-GUI** in Setup, or use the direct launchers
for quick access: **launch-gui.bat** on Windows or `bash launch-gui.sh` on
Linux.

The GUI opens at `http://127.0.0.1:8090`. Opening it does not load a model;
select a preset and click **Start Gufo** when ready. Keep the terminal open:
**Stop** unloads the engine, **Exit** closes the launcher and its engine, and
closing the terminal stops both.

The engine serves an OpenAI-compatible API at `http://127.0.0.1:8080/v1` with
model name `gufo` by default. For GUI controls, settings, and model-specific
tips, see [tools/gui/README.md](tools/gui/README.md).

To use an engine you have already built: install 64-bit Python 3.10+, run the
launcher, and select its executable in the GUI. The launcher creates
`build/gui-env` and installs its Python dependencies on first use. Keep
`gufo.exe` beside its runtime DLLs and `rocblas`/`hipblaslt` folders on
Windows; on Debian/Ubuntu install `python3-venv` if environment creation fails.

## Updating

Open **Gufo-Setup.cmd** / `bash gufo-setup.sh` and choose:

- **Update Gufo engine** — stop Gufo in the GUI first. Setup fast-forwards the
  separate engine checkout on its configured repository and branch (default:
  official `main`), rebuilds, and verifies GPU startup. Local changes,
  untracked files, a different branch, or a divergent history stop the update;
  resolve them in the engine checkout before retrying.
- **Update Gufo-GUI** — close the web GUI and engine first. Requires a clean
  GUI checkout on `main` with the official GUI origin. The menu closes before
  Git updates the repository; run Setup again afterward to load the updated
  installer. Source archives and development branches must be updated manually;
  preserve the `gufo` and `build` folders when replacing a source download.

Engine updates build in place: if compilation or verification fails after
pulling, the source update is retained and the old runtime may have been
replaced. Fix the error and use **Repair**; there is no automatic runtime
rollback. Launcher dependencies refresh when `requirements.txt` changes.
Updating the engine leaves GUI code and presets intact.

## If something goes wrong

- Read the error, fix the missing prerequisite, and choose **Repair tools /
  rebuild current source**. Repair reruns setup against the current engine
  revision, reusing completed downloads and build steps.
- Choose **View latest installer log** to inspect output after a failure. Full
  logs are saved under `build/installer-logs/`; platform setup also writes
  `build/setup-*.log`.
- See [update and recovery limits](tools/installer/README.md#update-and-recovery-limits)
  for what setup cannot undo.

## Advanced

### Folders and existing installations

The GUI and engine have separate checkouts:

```text
Gufo-GUI/
  Gufo-Setup.cmd                     recommended Windows setup menu
  gufo-setup.sh                      recommended Linux setup menu
  launch-gui.bat
  setup-windows.bat                  legacy/fallback Windows setup
  update-windows.bat                 legacy/fallback Windows engine update
  launch-gui.sh
  setup-linux.sh                     legacy/fallback Linux setup
  update-linux.sh                    legacy/fallback Linux engine update
  tools/gui/                         GUI code and assets
  tools/installer/                   shared TUI and plain CLI
  gufo/                              official Gufo source (created by setup)
    build/windows-release/gufo.exe   engine and staged runtime libraries
    build/release/gufo               Linux engine
  build/gui-env/                     isolated GUI Python environment
  build/installer-env/               isolated TUI Python environment
  build/installer-logs/              TUI/plain-mode operation logs
  build/windows-setup.json           saved tool and engine paths
  build/linux-setup.json             saved Linux tool and engine paths
  build/setup-*.log                  setup logs
```

You can choose another folder, repository (`https://github.com/owner/repo.git`),
or branch—including an existing clean checkout of official Gufo or a compatible
fork. Open **Settings / paths** in the menu and set the engine source folder,
repository URL, and branch before choosing Install. The folder, repository, and
branch are remembered for later setup, update, and default executable discovery.

Setup refuses a checkout whose `origin` remote or branch does not match the
configured source, and it never converts or overwrites an existing checkout:
when switching between official Gufo and a fork, choose a separate engine
source folder.

Saved presets live at `%LOCALAPPDATA%\Gufo\launcher.json` on Windows and
`~/.config/Gufo/launcher.json` on Linux, shared with the original launcher.
Existing executable selections are preserved: if migrating from the Windows
port, select the new official `gufo.exe` and save each preset you want to
migrate. Back up presets using the GUI's Export function.

### Legacy scripts

If you prefer the original direct scripts or need a fallback, use
**setup-windows.bat** / **update-windows.bat** on Windows or `setup-linux.sh` /
`update-linux.sh` on Linux. Stop the engine before running an updater. The
Windows updater reapplies upstream's idempotent SDK header patch, builds the
`windows-release` preset, and checks GPU startup. The Linux updater
fast-forwards official `main`, builds the `release` preset, and verifies GPU
startup; the Linux setup script opens the GUI when it finishes.

These examples use the legacy scripts' options; the Setup menu and its
`--plain` automation mode are documented in the
[Gufo Setup guide](tools/installer/README.md).

```powershell
.\setup-windows.bat -CheckOnly                      # show plan without installing
.\setup-windows.bat -CheckOnly -PlanJson plan.json  # also export the plan
.\setup-windows.bat -Yes -NoLaunch -Jobs 8
.\setup-windows.bat -GufoPath "D:\AI\Gufo-Fork" -GufoRepo "https://github.com/owner/gufo.git" -GufoBranch "dev"
.\setup-windows.bat -Rocm "C:\TheRock\build" -Vcpkg "C:\vcpkg"
.\update-windows.bat -Jobs 8
.\launch-gui.bat -Port 8091 -NoBrowser
.\launch-gui.bat -Config "D:\AI\launcher.json"
```

```sh
bash setup-linux.sh --check-only                  # show plan without installing
bash setup-linux.sh --yes --no-launch --jobs 8
bash setup-linux.sh --gufo-path ~/AI/gufo --rocm /opt/rocm
bash setup-linux.sh --gufo-path ~/AI/gufo-fork --gufo-repo https://github.com/owner/gufo.git --gufo-branch dev
bash update-linux.sh --jobs 8
bash launch-gui.sh --port 8091 --no-browser
bash launch-gui.sh --config ~/AI/launcher.json
```

Use `--help` with any of the scripts to see its available options.