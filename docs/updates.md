# Updates and troubleshooting

## Updating

Open the **Setup** tab in the web UI and choose:

- **Update engine** — stop Gufo in the Launcher first. Setup fast-forwards the
  separate engine checkout on its configured repository and branch (default:
  official `main`), rebuilds, and verifies GPU startup. Local changes,
  untracked files, a different branch, or a divergent history stop the update;
  resolve them in the engine checkout before retrying.
  For a Debian APT installation, use `sudo apt update && sudo apt upgrade`
  instead; see [Debian APT installations](setup.md#debian-apt-installations).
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
- See [update and recovery limits](../tools/installer/README.md#update-and-recovery-limits)
  for what setup cannot undo.
