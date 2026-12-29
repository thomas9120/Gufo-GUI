# Gufo Setup

Shared Windows/Linux installer core powering the **Setup** tab inside the local
Gufo WebUI as well as a zero-dependency plain CLI for headless and automated
runs. It manages the Gufo engine (official `gufo-org/gufo` or a custom GitHub
fork) in a separate checkout.

For interactive setup, run the launcher and open the **Setup** tab (or pass
`-OpenSetup` / `--open-setup` to jump straight there):

```powershell
.\launch-gui.bat -OpenSetup
```

```sh
bash launch-gui.sh --open-setup
```

Windows can install missing Python through WinGet after asking. Linux requires
64-bit Python 3.10+ with venv support (`python3-venv` on Debian/Ubuntu) for the
web UI; the plain CLI (`tools/installer/main.py`) uses only the Python standard
library and needs no virtual environment. These scripts require the repository
files beside them; they are not standalone release downloaders.

## Platform prerequisites

Gufo Setup targets Windows 11 x64 and x86-64 Linux on AMD Strix Halo / gfx1151.

### Windows

Install the AMD graphics driver first. Setup then installs missing Git, Visual
Studio C++ Build Tools/Windows SDK, CMake, Ninja, Rust (via rustup), and 64-bit
Python using WinGet, reusing suitable existing tools. Setup can request Windows
elevation and license acceptance for missing tools; dependencies it installs
are kept under `%LOCALAPPDATA%\Gufo\dependencies`. It does not change your AMD
driver or graphics memory allocation.

The first run downloads the verified TheRock 10.0.0 and XRT 2.21.75 SDKs and
prepares a full vcpkg clone. Rustup selects Gufo's pinned Rust toolchain during
the build. The XRT SDK supplies build headers and libraries; the NPU runtime
comes from AMD's driver. The SDK comes from the mirror documented by upstream
because AMD's index no longer serves this version; Setup verifies its pinned
SHA-256 before extracting it. Downloads and completed build steps are reused
when setup is rerun.

See the [official Windows prerequisites and build instructions](https://github.com/gufo-org/gufo/blob/main/BUILD-WINDOWS.md).

### Linux

Install the AMD graphics driver and ROCm first, using
[AMD's Linux instructions](https://rocm.docs.amd.com/projects/install-on-linux/en/latest/)
(upstream qualifies ROCm 7.2.3), including the hipBLAS, hipBLASLt, rocBLAS,
hipCUB, rocPRIM and rocWMMA development packages. Add your user to the `render`
and `video` groups, then log out and back in.

Also install before setup or engine updates:

- 64-bit Python 3.10+ with venv support (`python3-venv` on Debian/Ubuntu).
- Rust/Cargo 1.88+ through [rustup](https://rustup.rs).
- XRT with the amdxdna plugin; follow the
  [upstream Linux prerequisites](https://github.com/gufo-org/gufo/blob/main/docs/install.md).
  Setup checks its CMake configuration under `/opt/xilinx/xrt/share/cmake/XRT`,
  `$XILINX_XRT/share/cmake/XRT`, or `$XRT_DIR`. For a custom installation,
  export `XRT_DIR` before launching Setup.

Setup installs libopus development files with the other system dependencies;
libsndfile and soxr are no longer required. Rust and XRT must be installed
separately.

## Actions

- **Install:** inspect hardware/tools, review missing packages and paths, clone
  the configured GitHub engine repo and branch (default: official
  `gufo-org/gufo`, `main`) if absent, build, verify GPU startup, prepare GUI.
- **Update engine:** validate the clean checkout matching the configured
  repository/branch and prerequisites, review, fast-forward the branch, rebuild,
  verify, and run `gufo extension update` when installed extension modules are
  present. Mismatched remotes, other branches, and dirty checkouts stop the
  operation; existing checkouts are never converted or reset. Choose a separate
  engine folder when switching between official Gufo and a fork.
  For a Debian APT installation, use `sudo apt update && sudo apt upgrade`
  instead; the default Linux updater stops with instructions when it detects the
  package-owned `/usr/bin/gufo`. See the
  [existing engine instructions](../../docs/setup.md#debian-apt-installations).
- **Repair:** rerun setup against the existing revision, reusing downloads and
  build outputs. Missing GUI environments are recreated. It does not pull source
  or delete models/presets; it does not clean local changes automatically.
- **Launch GUI (plain CLI):** run the web launcher (`launch-gui.bat` / `launch-gui.sh`) directly from `tools/installer/main.py --action launch`.
- **Update GUI:** stop the engine first. A clean `main` checkout with the
  official GUI origin is required. Use **Check for GUI updates** in the Setup
  tab (or `python tools/installer/main.py --action update-gui --check-only`) to
  check whether a newer commit is available on GitHub. When launched via
  `launch-gui.bat` or `launch-gui.sh`, the Setup tab pulls the fast-forward
  update, refreshes Python dependencies if `requirements.txt` changed, and
  re-launches the updated launcher script automatically. You can also run
  `.\launch-gui.bat -UpdateGui` (Windows) or `bash launch-gui.sh --update-gui`
  (Linux) to update Gufo-GUI via the stdlib CLI before starting the web UI
  (useful for headless runs or recovering from a broken GUI environment). Source
  archives and development branches must be updated manually.
- **Settings / logs:** customize the engine source folder, GitHub repository URL
  (`--gufo-repo https://github.com/owner/repo.git`), branch (`--gufo-branch`),
  tool paths, optional compiled-in extension source paths (`--extension-dir` /
  `-DGUFO_EXTENSION_DIRS`), and build jobs; inspect recent installer logs under
  `build/installer-logs`.

On Linux, the WebUI Setup tab offers desktop Polkit authentication (`pkexec`) or
a copyable `sudo` command; the plain CLI authenticates `sudo` in the terminal
before package installation and uses `sudo -n` in the worker so a hidden
password prompt cannot hang. ROCm and graphics drivers must be installed
separately on Linux. Continuing a Windows package plan accepts WinGet source and
package agreements; installers may display UAC dialogs.

Cancellation terminates the owned subprocess tree (Windows Job / POSIX process
group). Packages already installed remain. A lock prevents two installers from
executing concurrently in the same GUI folder. Do not point two GUI
installations at one engine concurrently.

## Plain mode and automation

`tools/installer/main.py` uses only the Python standard library and the platform
scripts under `tools/windows/` and `tools/linux/`:

```powershell
python tools\installer\main.py --action install --check-only
python tools\installer\main.py --action install --yes --gufo-path "D:\AI\gufo" --jobs 8
python tools\installer\main.py --action install --yes --gufo-path "D:\AI\gufo-fork" --gufo-repo "https://github.com/owner/gufo.git" --gufo-branch "dev"
python tools\installer\main.py --action update
```

```sh
python3 tools/installer/main.py --action install --check-only
python3 tools/installer/main.py --action install --yes --gufo-path "$HOME/AI/gufo" --jobs 8
python3 tools/installer/main.py --action install --yes --gufo-path "$HOME/AI/gufo-fork" --gufo-repo "https://github.com/owner/gufo.git" --gufo-branch "dev"
python3 tools/installer/main.py --action update
```

`--check-only` changes no engine files or setup state. When input is redirected,
supply `--action` explicitly; without `--yes`, redirected input never accepts
installation automatically. `--yes` does not bypass OS elevation requirements.

## Update and recovery limits

The engine tracks upstream main, using the tool versions already pinned by the
platform scripts. This is not a promise that every future main revision will
build with those versions. Upstream owns CMake presets, build dependencies, and
SDK compatibility. Build errors remain visible with a full log for diagnosis.

Builds currently run in place. A failure after pulling retains the new source;
the previous executable may have been replaced before GPU verification fails.
There is no automatic runtime rollback. Fix the reported issue and use Repair,
or restore a known working engine revision manually. GUI updates are Git
fast-forwards, not staged application deployments. Models and saved presets
remain outside the updater's operations. This version deliberately offers no
uninstall action that could remove user files.

## Development

`core.py` has no UI dependencies and is imported directly by
`tools/gui/setup_manager.py` as well as `main.py` (the stdlib-only plain CLI).
Platform scripts retain ownership of package managers and builds. They export
schema-1 plans with `-CheckOnly -PlanJson PATH` (Windows) / `--check-only
--plan-json PATH` (Linux). When `GUFO_INSTALLER_EVENTS=1`, they emit
`GUFO_EVENT ` followed by a JSON object with `schema: 1` and `phase`. Ordinary
command output remains log text.

```sh
python -m unittest discover -s tests/tools -p installer_test.py -v
python -m unittest discover -s tests/tools -p '*launcher_test.py' -v
```

Tests use temporary Git repos and simulated builds; no GPU build, system package
installation, or live engine update occurs. Real Strix Halo smoke tests remain
necessary to qualify a toolchain/upstream combination.
