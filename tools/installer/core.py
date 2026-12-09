"""Installer operations shared by the WebUI Setup view and plain CLI. Stdlib-only."""

from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import datetime
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[2]
REPOSITORY = "https://github.com/gufo-org/gufo.git"
BRANCH = "main"
GUI_REPOSITORY = "https://github.com/thomas9120/Gufo-GUI.git"
GITHUB_REPO_PATTERN = re.compile(
    r"^https://github\.com/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)/([A-Za-z0-9._-]+)\.git$"
)
EVENT_PREFIX = "GUFO_EVENT "
PHASES = {"inspect": "Inspect machine and tools", "tools": "Prepare build tools",
          "source": "Prepare Gufo source", "dependencies": "Prepare libraries and GPU runtime",
          "build": "Compile engine", "verify": "Verify executable and GPU",
          "gui": "Prepare GUI environment", "complete": "Finish"}


def github_repo_slug(repo):
    match = GITHUB_REPO_PATTERN.fullmatch(repo.strip())
    if match and match.group(2) not in (".", ".."):
        return "/".join(match.groups()).lower()
    return None


def validate_repository(value):
    if not isinstance(value, str):
        raise ValueError("gufo_repo: enter a GitHub HTTPS URL like https://github.com/owner/repo.git.")
    cleaned = value.strip()
    if not cleaned:
        return ""
    if github_repo_slug(cleaned) is None:
        raise ValueError("gufo_repo: enter a GitHub HTTPS URL like https://github.com/owner/repo.git.")
    return cleaned


def validate_branch(value):
    if not isinstance(value, str):
        raise ValueError("gufo_branch: enter a valid Git branch name (for example, main).")
    cleaned = value.strip()
    if not cleaned:
        return ""
    if (any(ord(c) <= 32 or ord(c) == 127 for c in cleaned)
            or cleaned == "@"
            or cleaned.startswith(("-", "/", "."))
            or cleaned.endswith(("/", ".", ".lock"))
            or any(bad in cleaned for bad in ("..", "//", "/.", "@{", "~", "^", ":", "?", "*", "[", "\\"))
            or any(part.endswith(".lock") for part in cleaned.split("/"))):
        raise ValueError("gufo_branch: enter a valid Git branch name (for example, main).")
    return cleaned


def is_official_repository(repo):
    return github_repo_slug(repo or REPOSITORY) == "gufo-org/gufo"


@dataclass
class Options:
    gufo_path: str = ""
    rocm: str = ""
    vcpkg: str = ""
    jobs: int = 4
    extension_dirs: list[str] = field(default_factory=list)
    gufo_repo: str = ""
    gufo_branch: str = ""

    @property
    def effective_repo(self):
        return self.gufo_repo or REPOSITORY

    @property
    def effective_branch(self):
        return self.gufo_branch or BRANCH

    def validate(self, root=ROOT):
        if type(self.jobs) is not int or not 1 <= self.jobs <= 64:
            raise ValueError("Build jobs must be a whole number from 1 to 64.")
        for name in ("gufo_path", "rocm", "vcpkg"):
            value = getattr(self, name)
            if not isinstance(value, str) or any(ord(c) < 32 for c in value):
                raise ValueError(f"{name}: enter a single line path.")
        if self.gufo_path and Path(self.gufo_path).expanduser().resolve() == root.resolve():
            raise ValueError("Choose a separate folder for the Gufo engine.")
        self.gufo_repo = validate_repository(self.gufo_repo)
        self.gufo_branch = validate_branch(self.gufo_branch)
        if not isinstance(self.extension_dirs, list):
            raise ValueError("extension_dirs: expected a list of folder paths.")
        cleaned = []
        for item in self.extension_dirs:
            if not isinstance(item, str) or any(ord(c) < 32 for c in item) or ";" in item:
                raise ValueError("extension_dirs: enter single-line folder paths without semicolons.")
            stripped = item.strip()
            if stripped:
                cleaned.append(stripped)
        self.extension_dirs = cleaned
        return self


def load_options(root=ROOT, windows=None):
    windows = os.name == "nt" if windows is None else windows
    options = Options()
    state = root / "build" / ("windows-setup.json" if windows else "linux-setup.json")
    state_keys = {"GufoPath": "gufo_path", "GufoRepo": "gufo_repo", "GufoBranch": "gufo_branch",
                  "Rocm": "rocm", "Vcpkg": "vcpkg"}
    source_fields = ("gufo_path", "gufo_repo", "gufo_branch")
    source_mtime = None
    for path, keys in ((state, state_keys), (root / "build/installer-options.json", None)):
        try:
            with path.open(encoding="utf-8-sig") as file:
                modified = os.fstat(file.fileno()).st_mtime_ns
                values = json.load(file)
            if not isinstance(values, dict):
                continue
            current = asdict(options)
            overrides = {target: values[source] for source, target in (keys or {key: key for key in current}).items()
                         if source in values}
            # Both entry points save the source. Keep the latest selection together.
            use_source = any(key in overrides for key in source_fields) and (source_mtime is None or modified >= source_mtime)
            if use_source:
                overrides = dict.fromkeys(source_fields, "") | overrides
            else:
                for key in source_fields:
                    overrides.pop(key, None)
            options = Options(**(current | overrides)).validate(root)
            if use_source:
                source_mtime = modified
        except (OSError, ValueError, TypeError):
            continue
    return options


def save_options(options, root=ROOT):
    options.validate(root)
    path = root / "build/installer-options.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent,
                                     prefix="installer-options-", suffix=".tmp", delete=False) as file:
        temporary = Path(file.name)
        json.dump(asdict(options), file, indent=2)
    try:
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def parse_event(line):
    if line.startswith(EVENT_PREFIX):
        try:
            event = json.loads(line[len(EVENT_PREFIX):])
            if (isinstance(event, dict) and event.get("schema") == 1
                    and isinstance(event.get("phase"), str) and event["phase"] in PHASES):
                return event
        except (ValueError, AttributeError):
            pass
    return None


class Runner:
    """One owned process tree, streamed logs, and cancellation even while output is quiet."""

    def __init__(self, *, extra_env=None, no_window=False):
        self.cancelled = threading.Event()
        self._mutex = threading.Lock()
        self._process = None
        self._job = None
        self._extra_env = dict(extra_env) if extra_env else None
        self._no_window = bool(no_window)

    def cancel(self):
        self.cancelled.set()
        self._stop_tree()

    def _stop_tree(self):
        with self._mutex:
            if self._job is not None:
                self._job.terminate()
            elif self._process is not None:
                if os.name == "nt":
                    self._process.kill()
                else:
                    try:
                        os.killpg(self._process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def run(self, command, cwd, on_line=lambda line: None, log=None):
        environment = os.environ | {"GUFO_INSTALLER_EVENTS": "1", "PYTHONUTF8": "1", "GIT_TERMINAL_PROMPT": "0"}
        if self._extra_env:
            environment |= self._extra_env
        # PowerShell's inherited module path can belong to a different PS edition.
        environment = {k: v for k, v in environment.items() if k.lower() != "psmodulepath"}
        job = None
        stream = None
        try:
            if log:
                log.parent.mkdir(parents=True, exist_ok=True)
                stream = log.open("a", encoding="utf-8")
            if os.name == "nt":
                sys.path.insert(0, str(ROOT / "tools/gui"))
                from windows_job import WindowsJob
                job = WindowsJob()
                launch = [sys.executable, "-u", str(ROOT / "tools/installer/process_gate.py"), json.dumps(command)]
            else:
                launch = command
            with self._mutex:
                if self.cancelled.is_set():
                    return 2
                popen_kwargs = {}
                if self._no_window and os.name == "nt":
                    popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
                process = subprocess.Popen(launch, cwd=cwd, env=environment,
                                           stdin=subprocess.PIPE if job else subprocess.DEVNULL,
                                           stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                           encoding="utf-8", errors="replace", bufsize=1,
                                           start_new_session=os.name != "nt", **popen_kwargs)
                self._process, self._job = process, job
                if job:
                    try:
                        job.assign(process)
                        process.stdin.write("start\n")
                        process.stdin.close()
                    except BaseException:
                        process.kill()
                        process.wait()
                        raise
            try:
                for line in process.stdout:
                    line = line.rstrip("\r\n")
                    if stream:
                        stream.write(line + "\n")
                        stream.flush()
                    on_line(line)
                code = process.wait()
                return 2 if self.cancelled.is_set() else code
            finally:
                self._stop_tree()
                process.wait()
                process.stdout.close()
        finally:
            with self._mutex:
                self._process = self._job = None
                if job:
                    job.close()
            if stream:
                stream.close()


@contextmanager
def operation_lock(root):
    """OS lock releases on crashes; the persistent file needs no stale-lock deletion."""
    path = root / "build/installer.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            if path.stat().st_size == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as error:
                raise RuntimeError("Another Gufo installer is running in this folder.") from error
        else:
            import fcntl
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                raise RuntimeError("Another Gufo installer is running in this folder.") from error
        yield


class Installer:
    def __init__(self, root=ROOT, windows=None):
        self.root = root.resolve()
        self.windows = os.name == "nt" if windows is None else windows
        self.last_log = None

    def command(self, action, options, plan_path=None):
        options.validate(self.root)
        if action not in ("install", "repair", "update", "launch"):
            raise ValueError("Unknown installer action")
        if action == "launch":
            script = "gui"
        else:
            script = "update" if action == "update" else "setup"
        if self.windows:
            command = [shutil.which("powershell.exe") or "powershell.exe", "-NoLogo", "-NoProfile",
                       "-ExecutionPolicy", "Bypass", "-File", str(self.root / f"tools/windows/{script}.ps1")]
            if action == "launch":
                return command
            command += ["-Jobs", str(options.jobs),
                        "-GufoRepo", options.effective_repo,
                        "-GufoBranch", options.effective_branch]
            for key, value in (("GufoPath", options.gufo_path), ("Rocm", options.rocm), ("Vcpkg", options.vcpkg)):
                if value:
                    command += [f"-{key}", str(Path(value).expanduser().resolve())]
            if options.extension_dirs:
                command += ["-ExtensionDirs", ";".join(str(Path(path).expanduser().resolve()) for path in options.extension_dirs)]
            if plan_path:
                command += ["-CheckOnly", "-PlanJson", str(plan_path)]
            elif action != "update":
                command += ["-Yes", "-NoLaunch"]
        else:
            command = ["bash", str(self.root / f"tools/linux/{script}.sh")]
            if action == "launch":
                return command
            command += ["--jobs", str(options.jobs),
                        "--gufo-repo", options.effective_repo,
                        "--gufo-branch", options.effective_branch]
            for key, value in (("gufo-path", options.gufo_path), ("rocm", options.rocm)):
                if value:
                    command += [f"--{key}", str(Path(value).expanduser().resolve())]
            for path in options.extension_dirs:
                command += ["--extension-dir", str(Path(path).expanduser().resolve())]
            if plan_path:
                command += ["--check-only", "--plan-json", str(plan_path)]
            elif action != "update":
                command += ["--yes", "--no-launch"]
        return command

    def plan(self, action, options, runner, on_line=lambda line: None):
        with tempfile.TemporaryDirectory(prefix="gufo-plan-") as directory:
            path = Path(directory) / "plan.json"
            code = runner.run(self.command(action, options, path), self.root, on_line)
            if code:
                raise RuntimeError("Inspection cancelled." if code == 2 else "Inspection failed. Read the log output above.")
            plan = json.loads(path.read_text(encoding="utf-8-sig"))
            if (plan.get("schema") != 1
                    or plan.get("repository") != options.effective_repo
                    or plan.get("branch", BRANCH) != options.effective_branch):
                raise RuntimeError("Unsupported setup plan. Update Gufo-GUI before continuing.")
            return plan

    def execute(self, action, options, runner, on_line=lambda line: None):
        self.last_log = self.root / "build/installer-logs" / f"{action}-{datetime.now():%Y%m%d-%H%M%S-%f}.log"
        with operation_lock(self.root):
            save_options(options, self.root)
            return runner.run(self.command(action, options), self.root, on_line, self.last_log)

    def git_executable(self):
        found = shutil.which("git")
        if found:
            return found
        state = self.root / "build" / ("windows-setup.json" if self.windows else "linux-setup.json")
        try:
            saved = json.loads(state.read_text(encoding="utf-8-sig"))
            if isinstance(saved, dict):
                candidate = saved.get("Git")
                if isinstance(candidate, str) and candidate.strip() and Path(candidate.strip()).is_file():
                    return candidate.strip()
        except (OSError, ValueError, TypeError):
            pass
        if self.windows:
            for env_key, fallback in (("ProgramFiles", r"C:\Program Files"),
                                      ("ProgramFiles(x86)", r"C:\Program Files (x86)")):
                candidate = Path(os.environ.get(env_key) or fallback) / "Git" / "cmd" / "git.exe"
                if candidate.is_file():
                    return str(candidate)
        return "git"

    def _run_git_raw(self, cwd, *args, timeout=30):
        popen_kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
        env = os.environ | {"GIT_TERMINAL_PROMPT": "0"}
        try:
            return subprocess.run(
                [self.git_executable(), "-C", str(cwd), *args],
                capture_output=True, text=True, encoding="utf-8", errors="replace",
                env=env, timeout=timeout, **popen_kwargs,
            )
        except FileNotFoundError as error:
            raise RuntimeError("Git was not found. Install Git or run Install Gufo first.") from error

    def git(self, *args, timeout=30):
        result = self._run_git_raw(self.root, *args, timeout=timeout)
        if result.returncode:
            raise RuntimeError(result.stderr.strip() or "Git inspection failed.")
        return result.stdout.strip()

    def gui_update_plan(self):
        if Path(self.git("rev-parse", "--show-toplevel")).resolve() != self.root:
            raise RuntimeError("GUI updates require a Git checkout. Download a new source archive instead.")
        remote = self.git("config", "--get", "remote.origin.url")
        if not re.fullmatch(r"(?:https://github\.com/|git@github\.com:)thomas9120/Gufo-GUI(?:\.git)?/?", remote, re.I):
            raise RuntimeError("GUI origin is not thomas9120/Gufo-GUI. Update this checkout manually.")
        if self.git("symbolic-ref", "--short", "HEAD") != "main":
            raise RuntimeError("GUI updates require main. This branch is kept intact; update it manually.")
        if self.git("status", "--porcelain", "--untracked-files=all"):
            raise RuntimeError("GUI checkout has local changes or untracked files. Commit, stash, or move them first.")
        return self.git("rev-parse", "--short", "HEAD")

    def check_gui_update(self):
        local_short = self.gui_update_plan()
        local_full = self.git("rev-parse", "HEAD").lower()
        output = self.git("ls-remote", GUI_REPOSITORY, "refs/heads/main", timeout=15)
        lines = [line.strip() for line in output.splitlines() if line.strip()]
        parts = lines[0].split() if lines else []
        if not parts or not re.fullmatch(r"[0-9a-f]{40,64}", parts[0], re.I):
            raise RuntimeError("Could not read the latest Gufo-GUI revision from GitHub.")
        remote_full = parts[0].lower()
        remote_short = remote_full[:max(7, len(local_short))]
        if local_full == remote_full:
            status = "up_to_date"
        else:
            ancestor = self._run_git_raw(self.root, "merge-base", "--is-ancestor", remote_full, "HEAD", timeout=5)
            status = "ahead" if ancestor.returncode == 0 else "update_available"
        return {
            "eligible": True,
            "revision": local_short,
            "local_commit": local_full,
            "remote_revision": remote_short,
            "remote_commit": remote_full,
            "status": status,
            "update_available": status == "update_available",
            "up_to_date": status == "up_to_date",
            "ahead": status == "ahead",
            "repository": GUI_REPOSITORY,
            "branch": "main",
        }

    def gui_update_status(self):
        try:
            revision = self.gui_update_plan()
            return {"eligible": True, "revision": revision, "reason": ""}
        except (OSError, RuntimeError, subprocess.SubprocessError) as error:
            revision = ""
            try:
                revision = self.git("rev-parse", "--short", "HEAD")
            except (OSError, RuntimeError, subprocess.SubprocessError):
                pass
            return {"eligible": False, "revision": revision, "reason": str(error)}

    def inspect_engine_checkout(self, options):
        source = Path(options.gufo_path or (self.root / "gufo")).expanduser()
        exe_name = "gufo.exe" if self.windows else "gufo"
        preset = "windows-release" if self.windows else "release"
        executable = source / "build" / preset / exe_name
        exists = (source / ".git").exists()
        revision = ""
        branch = ""
        dirty = False
        git_error = ""
        if exists:
            def run_git(*args):
                return self._run_git_raw(source, *args, timeout=3)

            try:
                rev = run_git("rev-parse", "--short", "HEAD")
                if rev.returncode == 0:
                    revision = rev.stdout.strip()
                else:
                    git_error = "checkout needs attention"
                br = run_git("symbolic-ref", "--short", "HEAD")
                if br.returncode == 0:
                    branch = br.stdout.strip()
                st = run_git("status", "--porcelain", "--untracked-files=all")
                if st.returncode == 0:
                    dirty = bool(st.stdout.strip())
            except (OSError, RuntimeError, subprocess.TimeoutExpired):
                git_error = "Git unavailable"
        return {
            "path": str(source),
            "exists": exists,
            "revision": revision,
            "branch": branch,
            "dirty": dirty,
            "error": git_error,
            "executable": str(executable),
            "executable_exists": executable.is_file(),
            "repository": options.effective_repo,
            "configured_branch": options.effective_branch,
            "is_official": is_official_repository(options.effective_repo),
        }

    def update_gui(self, on_line=print, runner=None, managed_restart=False):
        # Called right before managed WebUI restart or from plain CLI.
        with operation_lock(self.root):
            before = self.gui_update_plan()
            active_runner = runner or Runner()
            self.last_log = self.root / "build/installer-logs" / f"update-gui-{datetime.now():%Y%m%d-%H%M%S-%f}.log"
            code = active_runner.run([self.git_executable(), "-C", str(self.root), "pull", "--ff-only", "--no-rebase",
                                      "--no-autostash", GUI_REPOSITORY, "main"],
                                     self.root, on_line, self.last_log)
            if code:
                raise RuntimeError("GUI update cancelled." if code == 2 else "GUI update failed. Your local changes were not discarded.")
            after = self.git("rev-parse", "--short", "HEAD")
        changed = before != after
        if changed:
            on_line("Gufo-GUI updated. Restarting launcher to load the new version..."
                    if managed_restart else "Gufo-GUI updated. Restart the launcher to load the new version.")
        else:
            on_line("Gufo-GUI is already up to date.")
        return {"before": before, "after": after, "changed": changed}


def describe_plan(plan, action):
    repo = plan["repository"]
    branch = plan.get("branch") or BRANCH
    official = is_official_repository(repo)
    label = "official Gufo" if official else "Gufo fork"
    lines = [f"{action.title()} {label} ({branch})", f"Source: {repo} ({branch})",
             f"Engine folder: {plan['gufoPath']}", f"Parallel build jobs: {plan['jobs']}"]
    for package in plan.get("packages", []):
        detail = package.get("path") or package.get("version") or "system package"
        lines.append(f"  {package['action'].title()} {package['name']}: {detail}")
    for key in ("rock", "xrt", "vcpkg"):
        if key in plan:
            item = plan[key]
            lines.append(f"  {item['action'].title()} {key}: {item.get('path') or item.get('version', 'managed folder')}")
    if plan.get("missing"):
        lines.append("Missing prerequisites: " + ", ".join(plan["missing"]))
    if plan.get("systemPackages"):
        lines.append(f"Install with {plan.get('packageManager')}: " + " ".join(plan["systemPackages"]))
    if any(package.get("wingetId") and package.get("action") == "install" for package in plan.get("packages", [])):
        lines.append("Continuing accepts WinGet source and package agreements for the listed installations.")
    lines.append("")
    if official:
        lines.append(f"Engine updates track upstream {branch}; compatibility can change.")
    else:
        lines.append(f"Custom engine fork: review {repo} ({branch}) before continuing; setup runs its build scripts.")
        lines.append(f"Engine updates track {branch} on this fork; compatibility with Gufo-GUI can change.")
    lines += [f"Install/repair reuse the existing source revision; Update fetches {branch}.",
              "Builds run in the engine checkout. If a build fails after pulling, the source update is retained.",
              "Stop the engine before continuing. Models and saved presets are preserved."]
    if plan.get("requiresSudo"):
        lines.append("System packages need sudo. Authentication takes place in the terminal before installation.")
    return "\n".join(lines)
