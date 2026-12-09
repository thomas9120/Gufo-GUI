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
   double-click **launch-gui.bat**. **Linux:** open a terminal in the repository
   folder and run `bash launch-gui.sh`.
3. If Gufo is not built yet, click **Install Gufo** on the top banner (or switch
   to the **Setup** tab), click **Install Gufo**, review the plan, and click
   **Continue**. Setup installs missing tools, clones the official
   `gufo-org/gufo` engine (or a custom GitHub fork), builds it, and verifies GPU
   startup. The first build can take a while.
4. Return to the **Launcher** tab, select your GGUF model (plus any optional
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

The local web UI includes a built-in **Setup** tab for installing, updating, and
repairing the Gufo engine (including custom GitHub forks) and keeping Gufo-GUI
up to date.

On Windows, double-click **launch-gui.bat**. If 64-bit Python 3.10+ is missing,
accept the prompt to install it with WinGet; the launcher prepares an isolated
Python environment (`build/gui-env`) and opens the browser UI. On Linux, open a
terminal in the repository folder and run:

```sh
bash launch-gui.sh
```

Use `bash` so the script also works when a downloaded ZIP has not preserved
executable permissions. You can pass `-OpenSetup` (Windows) or `--open-setup`
(Linux) to jump straight to the **Setup** tab.

In the **Setup** tab, click **Install Gufo**. Every action inspects your machine
and displays a structured plan first; nothing is installed or changed until you
click **Continue**. Setup installs missing tools, clones **gufo-org/gufo, branch
main** (or your configured GitHub fork and branch), builds the engine, and
verifies GPU startup. On Linux with apt, dnf, or pacman it offers desktop
Polkit elevation (`pkexec`) or a copyable `sudo` command for missing system
packages. Setup never installs ROCm, changes GPU drivers, or alters graphics
memory allocation. Downloads and completed build steps are reused when setup is
rerun.

What setup installs on each platform, every action, and headless/CLI automation
details are in the [Gufo Setup guide](tools/installer/README.md).

## Using the GUI

Launch the web UI with **launch-gui.bat** on Windows or `bash launch-gui.sh` on
Linux.

The GUI opens at `http://127.0.0.1:8090`. Opening it does not load a model;
select a preset and click **Start Gufo** when ready. Keep the terminal open:
**Stop** unloads the engine, **Exit** closes the launcher and its engine, and
closing the terminal stops both.

The engine serves an OpenAI-compatible API at `http://127.0.0.1:8080/v1` with
model name `gufo` by default. For GUI controls, settings, and model-specific
tips, see [tools/gui/README.md](tools/gui/README.md).

To use an engine you have already built: install 64-bit Python 3.10+, run the
launcher, and select its executable in the **Launcher** tab. The launcher
creates `build/gui-env` and installs its Python dependencies on first use. Keep
`gufo.exe` beside its runtime DLLs and `rocblas`/`hipblaslt` folders on
Windows; on Debian/Ubuntu install `python3-venv` if environment creation fails.

## Updating

Open the **Setup** tab in the web UI and choose:

- **Update engine** — stop Gufo in the Launcher first. Setup fast-forwards the
  separate engine checkout on its configured repository and branch (default:
  official `main`), rebuilds, and verifies GPU startup. Local changes,
  untracked files, a different branch, or a divergent history stop the update;
  resolve them in the engine checkout before retrying.
- **Update Gufo-GUI** — stop the engine first. Requires a clean GUI checkout on
  `main` with the official GUI origin. Click **Check for GUI updates** to see
  whether a newer revision is available on GitHub before applying. When started
  through `launch-gui.bat` / `launch-gui.sh`, Gufo-GUI pulls the fast-forward
  update, refreshes Python dependencies if needed, and re-launches the updated
  launcher automatically while reloading your browser tab. If a broken GUI
  update ever prevents the web UI from starting, run `.\launch-gui.bat -UpdateGui`
  (Windows) or `bash launch-gui.sh --update-gui` (Linux) to update before the
  server starts. Source archives and development branches must be updated
  manually; preserve the `gufo` and `build` folders when replacing a source
  download.

Engine updates build in place: if compilation or verification fails after
pulling, the source update is retained and the old runtime may have been
replaced. Fix the error and use **Repair / rebuild**; there is no automatic
runtime rollback. Updating the engine leaves GUI code and presets intact.

## If something goes wrong

- Read the error, fix the missing prerequisite, and choose **Repair / rebuild**
  in the **Setup** tab. Repair reruns setup against the current engine revision,
  reusing completed downloads and build steps.
- Open **Installer logs** at the bottom of the **Setup** tab to inspect recent
  output. Full logs are saved under `build/installer-logs/`; platform setup also
  writes `build/setup-*.log`.
- See [update and recovery limits](tools/installer/README.md#update-and-recovery-limits)
  for what setup cannot undo.

## Advanced

### Folders and existing installations

The GUI and engine have separate checkouts:

```text
Gufo-GUI/
  launch-gui.bat                     Windows launcher & Setup WebUI
  launch-gui.sh                      Linux launcher & Setup WebUI
  tools/gui/                         GUI code and assets
  tools/installer/                   shared setup core and headless CLI
  tools/windows/                     Windows setup, build, and update scripts
  tools/linux/                       Linux setup and update scripts
  gufo/                              official Gufo source (created by setup)
    build/windows-release/gufo.exe   engine and staged runtime libraries
    build/release/gufo               Linux engine
  build/gui-env/                     isolated GUI Python environment
  build/installer-logs/              setup and update operation logs
  build/windows-setup.json           saved tool and engine paths
  build/linux-setup.json             saved Linux tool and engine paths
  build/setup-*.log                  platform setup transcripts
```

You can choose another folder, repository (`https://github.com/owner/repo.git`),
or branch—including an existing clean checkout of official Gufo or a compatible
fork. Under **Source & build settings** in the **Setup** tab, set the engine
source folder, repository URL, and branch before clicking **Save setup
settings** or **Install Gufo**. The folder, repository, and branch are
remembered for later setup, update, and default executable discovery.

Setup refuses a checkout whose `origin` remote or branch does not match the
configured source, and it never converts or overwrites an existing checkout:
when switching between official Gufo and a fork, choose a separate engine
source folder.

Saved presets live at `%LOCALAPPDATA%\Gufo\launcher.json` on Windows and
`~/.config/Gufo/launcher.json` on Linux, shared with the original launcher.
Existing executable selections are preserved: if migrating from the Windows
port, select the new official `gufo.exe` and save each preset you want to
migrate. Back up presets using the GUI's Export function.

### Command-line & direct platform scripts

For headless/SSH machines or automation, you can run the stdlib-only CLI in
`tools/installer/main.py` (see the [Gufo Setup guide](tools/installer/README.md))
or invoke the platform scripts under `tools/windows/` and `tools/linux/`
directly. Stop the engine before running an updater.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\setup.ps1 -CheckOnly
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\setup.ps1 -Yes -NoLaunch -Jobs 8
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\setup.ps1 -GufoPath "D:\AI\Gufo-Fork" -GufoRepo "https://github.com/owner/gufo.git" -GufoBranch "dev"
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\update.ps1 -Jobs 8
.\launch-gui.bat -Port 8091 -NoBrowser
.\launch-gui.bat -Config "D:\AI\launcher.json"
.\launch-gui.bat -UpdateGui
```

```sh
bash tools/linux/setup.sh --check-only
bash tools/linux/setup.sh --yes --no-launch --jobs 8
bash tools/linux/setup.sh --gufo-path ~/AI/gufo --rocm /opt/rocm
bash tools/linux/setup.sh --gufo-path ~/AI/gufo-fork --gufo-repo https://github.com/owner/gufo.git --gufo-branch dev
bash tools/linux/update.sh --jobs 8
bash launch-gui.sh --port 8091 --no-browser
bash launch-gui.sh --config ~/AI/launcher.json
bash launch-gui.sh --update-gui
```

Use `--help` with the Linux scripts or `python tools/installer/main.py --help`
to see all available options.