# Command-line reference

For headless/SSH machines or automation, you can run the stdlib-only CLI in
`tools/installer/main.py` (see the [Gufo Setup guide](../tools/installer/README.md))
or invoke the platform scripts under `tools/windows/` and `tools/linux/`
directly. Stop the engine before running an updater.

## Windows

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\setup.ps1 -CheckOnly
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\setup.ps1 -Yes -NoLaunch -Jobs 8
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\setup.ps1 -GufoPath "D:\AI\Gufo-Fork" -GufoRepo "https://github.com/owner/gufo.git" -GufoBranch "dev"
powershell -NoProfile -ExecutionPolicy Bypass -File tools\windows\update.ps1 -Jobs 8
.\launch-gui.bat -Port 8091 -NoBrowser
.\launch-gui.bat -Config "D:\AI\launcher.json"
.\launch-gui.bat -UpdateGui
```

## Linux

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
