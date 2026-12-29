# Installation and configuration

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
details are in the [Gufo Setup guide](../tools/installer/README.md).

## Using an existing engine

To use an engine you have already built: install 64-bit Python 3.10+, run the
launcher, and select its executable in the **Launcher** tab. The launcher
creates `build/gui-env` and installs its Python dependencies on first use. Keep
`gufo.exe` beside its runtime DLLs and `rocblas`/`hipblaslt` folders on
Windows; on Debian/Ubuntu install `python3-venv` if environment creation fails.

### Debian APT installations

If you installed Gufo from the [Debian APT repository](https://github.com/gufo-org/apt#install),
select `/usr/bin/gufo` in **Launcher**. Use `sudo apt update && sudo apt upgrade`
for engine updates; the default Linux Git updater stops with these instructions
when it detects the package-owned binary. To build or update extensions, install
the matching `gufo-extension-sdk` package and use `gufo extension install` or
`gufo extension update`.

The automatic updater guard applies to the default official checkout. A separately
configured source folder, fork, or branch keeps its existing Git behavior.

## Folders and custom sources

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

## Presets

Saved presets live at `%LOCALAPPDATA%\Gufo\launcher.json` on Windows and
`~/.config/Gufo/launcher.json` on Linux, shared with the original launcher.
If migrating from the Windows port, select the new official `gufo.exe`.
The executable path is shared across presets. Use **Back up all** to export
presets as JSON. Shared settings such as the executable path are excluded.
