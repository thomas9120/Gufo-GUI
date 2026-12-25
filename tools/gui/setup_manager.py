"""Background engine setup, update, repair, and GUI self-update manager for the WebUI."""

from collections import deque
from dataclasses import asdict
import os
from pathlib import Path
import platform
import re
import subprocess
import threading
import time

from tools.gui.settings import ROOT, default_executable
from tools.installer import core as installer_core


RESTART_EXIT_CODE = 42
_ACTIVE_STATES = ("planning", "running", "restarting")
_VALID_ACTIONS = ("install", "update", "repair", "update-gui")
_OPTION_KEYS = frozenset({"gufo_path", "gufo_repo", "gufo_branch", "rocm", "vcpkg", "jobs", "extension_dirs"})
_LOG_NAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]+\.log$")
_MAX_LOG_LINES = 2000
_MAX_LOG_READ_BYTES = 128 * 1024
_MAX_LOG_TAIL_LINES = 1000


def parse_options_payload(payload, root=ROOT):
    """Strictly validate a JSON payload into an installer Options instance."""
    if not isinstance(payload, dict) or set(payload) - _OPTION_KEYS:
        raise ValueError("Invalid setup options payload.")
    merged = asdict(installer_core.Options())
    for key, value in payload.items():
        if key == "jobs":
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError("Build jobs must be a whole number from 1 to 64.")
            merged[key] = value
        elif key == "extension_dirs":
            if not isinstance(value, list):
                raise ValueError("extension_dirs: expected a list of folder paths.")
            merged[key] = value
        else:
            if not isinstance(value, str):
                raise ValueError(f"{key}: enter a single line path.")
            merged[key] = value.strip()
    return installer_core.Options(**merged).validate(root)


class SetupJobManager:
    """Own one background setup/update/repair/GUI-update job with cursor-polled logs."""

    def __init__(self, root=ROOT, installer=None, windows=None,
                 on_restart_requested=None, on_engine_updated=None):
        self.root = Path(root).resolve()
        self.windows = (os.name == "nt") if windows is None else bool(windows)
        self.installer = installer if installer is not None else installer_core.Installer(self.root, windows=self.windows)
        self._on_restart_requested = on_restart_requested
        self._on_engine_updated = on_engine_updated
        self.lock = threading.RLock()
        self.job_id = 0
        self.state = "idle"  # idle | planning | plan_ready | running | succeeded | failed | cancelled | restarting
        self.action = ""
        self.phase = ""
        self.completed_phases = []
        self.plan = None
        self.planned_action = ""
        self.planned_options = None
        self.error = ""
        self.exit_code = None
        self.started_at = None
        self.runner = None
        self.log_path = ""
        self.built_executable = ""
        self.gui_update_changed = False
        self._lines = deque(maxlen=_MAX_LOG_LINES)
        self._next_seq = 0

    def is_running(self):
        with self.lock:
            return self.state in _ACTIVE_STATES

    def managed_restart_supported(self):
        return os.environ.get("GUFO_LAUNCHER_MANAGED") == "1" and self._on_restart_requested is not None

    def _append_line(self, job_id, line):
        event = installer_core.parse_event(line)
        with self.lock:
            if self.job_id != job_id:
                return
            if event:
                phase = event["phase"]
                self.phase = phase
                if phase not in self.completed_phases:
                    self.completed_phases.append(phase)
            else:
                self._lines.append((self._next_seq, line))
                self._next_seq += 1

    def _reset_job_locked(self, action, state):
        self.job_id += 1
        self.state = state
        self.action = action
        self.phase = "inspect" if state == "planning" else ""
        self.completed_phases = ["inspect"] if state == "planning" else []
        self.error = ""
        self.exit_code = None
        self.started_at = time.monotonic()
        self.log_path = ""
        self.built_executable = ""
        self.gui_update_changed = False
        self._lines.clear()
        self._next_seq = 0
        return self.job_id

    def snapshot(self, after=0):
        try:
            cursor = max(0, int(after))
        except (TypeError, ValueError):
            cursor = 0
        with self.lock:
            oldest = self._lines[0][0] if self._lines else self._next_seq
            truncated = cursor > 0 and cursor < oldest
            lines = [text for seq, text in self._lines if seq >= cursor]
            return {
                "id": self.job_id,
                "state": self.state,
                "action": self.action,
                "phase": self.phase,
                "phase_label": installer_core.PHASES.get(self.phase, ""),
                "completed_phases": list(self.completed_phases),
                "plan": self.plan,
                "planned_action": self.planned_action,
                "planned_options": dict(self.planned_options) if isinstance(self.planned_options, dict) else None,
                "error": self.error,
                "exit_code": self.exit_code,
                "elapsed_seconds": int(time.monotonic() - self.started_at) if self.started_at else 0,
                "log_path": self.log_path,
                "built_executable": self.built_executable,
                "gui_update_changed": self.gui_update_changed,
                "managed_restart": self.managed_restart_supported(),
                "lines": lines,
                "next_cursor": self._next_seq,
                "truncated": truncated,
            }

    def _summary_locked(self):
        return {
            "id": self.job_id,
            "state": self.state,
            "action": self.action,
            "phase": self.phase,
            "phase_label": installer_core.PHASES.get(self.phase, ""),
            "running": self.state in _ACTIVE_STATES,
        }

    def summary_for_settings(self, current_executable):
        exe_exists = False
        if isinstance(current_executable, str) and current_executable.strip():
            try:
                exe_exists = Path(current_executable.strip()).expanduser().is_file()
            except OSError:
                exe_exists = False
        fresh_default = default_executable()
        default_exists = False
        try:
            default_exists = Path(fresh_default).expanduser().is_file()
        except OSError:
            default_exists = False
        with self.lock:
            job = self._summary_locked()
        return {
            "executable_exists": exe_exists,
            "default_executable": fresh_default,
            "default_executable_exists": default_exists,
            "windows": self.windows,
            "job": job,
        }

    def _list_log_files(self):
        logs_dir = self.root / "build" / "installer-logs"
        if not logs_dir.is_dir():
            return []
        entries = []
        for item in logs_dir.iterdir():
            if item.is_file() and _LOG_NAME_PATTERN.fullmatch(item.name):
                try:
                    stat = item.stat()
                    entries.append((stat.st_mtime_ns, item.name, stat.st_size))
                except OSError:
                    continue
        entries.sort(reverse=True)
        return [{"name": name, "size": size} for _, name, size in entries[:30]]

    def status(self):
        options = installer_core.load_options(self.root, self.windows)
        engine = self.installer.inspect_engine_checkout(options)
        gui_update = self.installer.gui_update_status()
        logs = self._list_log_files()
        with self.lock:
            job = self.snapshot(after=self._next_seq)
        return {
            "platform": {
                "system": platform.system(),
                "machine": platform.machine(),
                "windows": self.windows,
            },
            "defaults": {
                "repository": installer_core.REPOSITORY,
                "branch": installer_core.BRANCH,
                "gui_repository": installer_core.GUI_REPOSITORY,
                "jobs": 4,
            },
            "options": asdict(options),
            "engine": engine,
            "gui_update": gui_update,
            "managed_restart": self.managed_restart_supported(),
            "phases": dict(installer_core.PHASES),
            "phase_order": list(installer_core.PHASES),
            "latest_log": logs[0]["name"] if logs else "",
            "job": job,
        }

    def save_options(self, payload):
        options = parse_options_payload(payload, self.root)
        installer_core.save_options(options, self.root)
        return self.status()

    def check_gui_update(self):
        try:
            return self.installer.check_gui_update()
        except (RuntimeError, subprocess.SubprocessError) as exc:
            raise ValueError(str(exc)) from exc

    def start_plan(self, action, raw_options=None):
        if action not in _VALID_ACTIONS:
            raise ValueError("Unknown setup action.")
        with self.lock:
            if self.is_running():
                raise ValueError("Wait for the current setup task to finish or cancel it first.")
        if action == "update-gui":
            try:
                revision = self.installer.gui_update_plan()
            except (RuntimeError, subprocess.SubprocessError) as exc:
                raise ValueError(str(exc)) from exc
            check = None
            check_error = ""
            if hasattr(self.installer, "check_gui_update"):
                try:
                    check = self.installer.check_gui_update()
                except (OSError, RuntimeError, subprocess.SubprocessError) as exc:
                    check_error = str(exc)
            plan = {
                "schema": 1,
                "action": "update-gui",
                "revision": check["revision"] if check else revision,
                "remoteRevision": check["remote_revision"] if check else "",
                "status": check["status"] if check else "",
                "updateAvailable": bool(check["update_available"]) if check else None,
                "upToDate": bool(check["up_to_date"]) if check else False,
                "ahead": bool(check["ahead"]) if check else False,
                "checkError": check_error,
                "repository": installer_core.GUI_REPOSITORY,
                "branch": "main",
                "managedRestart": self.managed_restart_supported(),
            }
            with self.lock:
                self._reset_job_locked(action, "plan_ready")
                self.plan = plan
                self.planned_action = action
                self.planned_options = None
                self.phase = ""
                self.completed_phases = []
                self.runner = None
                return self.snapshot()

        options = (parse_options_payload(raw_options, self.root) if raw_options is not None
                   else installer_core.load_options(self.root, self.windows))
        runner = installer_core.Runner(no_window=True)
        with self.lock:
            if self.is_running():
                raise ValueError("Wait for the current setup task to finish or cancel it first.")
            job_id = self._reset_job_locked(action, "planning")
            self.plan = None
            self.planned_action = ""
            self.planned_options = None
            self.runner = runner
            snapshot = self.snapshot()
        threading.Thread(target=self._run_plan, args=(job_id, action, options, runner), daemon=True).start()
        return snapshot

    def _fail_locked(self, job_id, runner, exc, *, capture_log=False):
        if self.job_id != job_id:
            return
        if capture_log:
            self.log_path = str(self.installer.last_log) if self.installer.last_log else ""
        self.runner = None
        cancelled = runner.cancelled.is_set()
        self.state = "cancelled" if cancelled else "failed"
        self.exit_code = 2 if cancelled else 1
        self.error = str(exc)

    def _run_plan(self, job_id, action, options, runner):
        try:
            plan = self.installer.plan(
                action, options, runner,
                on_line=lambda line: self._append_line(job_id, line),
            )
            if isinstance(plan, dict):
                plan = {
                    **plan,
                    "is_official": installer_core.is_official_repository(
                        plan.get("repository") or options.effective_repo
                    ),
                }
            with self.lock:
                if self.job_id == job_id:
                    self.plan = plan
                    self.planned_action = action
                    self.planned_options = asdict(options)
                    self.state = "plan_ready"
                    self.runner = None
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            with self.lock:
                self._fail_locked(job_id, runner, exc)

    def start_execute(self, action, *, confirmed=False, elevation=""):
        if action not in _VALID_ACTIONS:
            raise ValueError("Unknown setup action.")
        if confirmed is not True:
            raise ValueError("Review and confirm the setup plan before continuing.")
        if elevation not in ("", "pkexec", "sudo-n"):
            raise ValueError("Unsupported elevation mode.")
        with self.lock:
            if self.is_running():
                raise ValueError("Wait for the current setup task to finish or cancel it first.")
            if self.state != "plan_ready" or self.planned_action != action or not self.plan:
                raise ValueError("Inspect and review the plan before continuing.")
            reviewed_options = dict(self.planned_options) if isinstance(self.planned_options, dict) else None
            extra_env = {"GUFO_SKIP_GUI_PREPARE": "1"} if action != "update-gui" else None
            if extra_env is not None and not self.windows and elevation == "pkexec":
                extra_env["GUFO_INSTALLER_ELEVATION"] = "pkexec"
            runner = installer_core.Runner(extra_env=extra_env, no_window=True)
            job_id = self._reset_job_locked(action, "running")
            self.runner = runner
            snapshot = self.snapshot()

        if action == "update-gui":
            threading.Thread(target=self._run_gui_update, args=(job_id, runner), daemon=True).start()
        else:
            options = installer_core.Options(**reviewed_options).validate(self.root)
            threading.Thread(target=self._run_execute, args=(job_id, action, options, runner), daemon=True).start()
        return snapshot

    def _run_execute(self, job_id, action, options, runner):
        try:
            code = self.installer.execute(
                action, options, runner,
                on_line=lambda line: self._append_line(job_id, line),
            )
            built = ""
            if code == 0 and not runner.cancelled.is_set():
                if self._on_engine_updated is not None:
                    self._on_engine_updated()
                info = self.installer.inspect_engine_checkout(options)
                if info["executable_exists"]:
                    built = info["executable"]
            with self.lock:
                if self.job_id == job_id:
                    self.exit_code = code
                    self.log_path = str(self.installer.last_log) if self.installer.last_log else ""
                    self.built_executable = built
                    self.runner = None
                    if runner.cancelled.is_set() or code == 2:
                        self.state = "cancelled"
                        self.error = "Cancelled. Completed downloads/build steps can be reused."
                    elif code == 0:
                        self.state = "succeeded"
                        self.phase = "complete"
                        if "complete" not in self.completed_phases:
                            self.completed_phases.append("complete")
                    else:
                        self.state = "failed"
                        self.error = f"Setup stopped (exit {code}). Check the log output below."
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            with self.lock:
                self._fail_locked(job_id, runner, exc, capture_log=True)

    def _run_gui_update(self, job_id, runner):
        try:
            managed_restart = self.managed_restart_supported()
            result = self.installer.update_gui(
                on_line=lambda line: self._append_line(job_id, line),
                runner=runner,
                managed_restart=managed_restart,
            )
            changed = bool(result.get("changed"))
            will_restart = changed and managed_restart
            with self.lock:
                if self.job_id == job_id:
                    self.exit_code = 0
                    self.log_path = str(self.installer.last_log) if self.installer.last_log else ""
                    self.gui_update_changed = changed
                    self.runner = None
                    self.state = "restarting" if will_restart else "succeeded"
            if will_restart:
                threading.Timer(0.8, self._on_restart_requested).start()
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            with self.lock:
                self._fail_locked(job_id, runner, exc, capture_log=True)

    def cancel(self):
        with self.lock:
            runner = self.runner
        if runner is not None:
            runner.cancel()
        return self.snapshot()

    def read_logs(self, requested_name=""):
        files = self._list_log_files()
        if not files:
            return {"files": [], "selected": "", "path": "", "lines": []}
        selected = (requested_name or "").strip() or files[0]["name"]
        if not _LOG_NAME_PATTERN.fullmatch(selected):
            raise ValueError("Invalid installer log filename.")
        logs_dir = (self.root / "build" / "installer-logs").resolve()
        target = (logs_dir / selected).resolve()
        if target.parent != logs_dir or not target.is_file():
            raise ValueError("Installer log not found.")
        with target.open("rb") as handle:
            size = target.stat().st_size
            handle.seek(max(0, size - _MAX_LOG_READ_BYTES))
            lines = handle.read().decode("utf-8", errors="replace").splitlines()[-_MAX_LOG_TAIL_LINES:]
        return {"files": files, "selected": selected, "path": str(target), "lines": lines}
