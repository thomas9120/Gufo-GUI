"""Installer contracts: plans are read-only, execution is reviewed, and children are owned."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
from tests.tools.installer_plan_schema import assert_valid_plan
from tools.installer.core import (BRANCH, GUI_REPOSITORY, REPOSITORY, Installer, Options, Runner,
                                  describe_plan, github_repo_slug, is_official_repository, load_options,
                                  operation_lock, parse_event, save_options, validate_branch, validate_repository)
from tools.installer.main import main


class InstallerTest(unittest.TestCase):
    def test_commands_preserve_argument_boundaries_and_disable_launch(self):
        options = Options(str(ROOT / "engine & space"), str(ROOT / "rock & space"), jobs=6)
        for windows in (True, False):
            installer = Installer(windows=windows)
            command = installer.command("install", options)
            self.assertIn(options.gufo_path, command)
            self.assertIn(options.rocm, command)
            self.assertIn("-NoLaunch" if windows else "--no-launch", command)
            plan = installer.command("update", options, Path("plan & space.json"))
            self.assertIn("-CheckOnly" if windows else "--check-only", plan)
            self.assertIn("plan & space.json", plan)
            self.assertNotIn("-Yes", plan)
        for options in (Options(jobs=0), Options(jobs=65), Options(gufo_path=str(ROOT)), Options(rocm="bad\npath"),
                        Options(extension_dirs=["bad;path"]), Options(extension_dirs=["bad\npath"]),
                        Options(gufo_repo="https://github.com/owner/repo"),
                        Options(gufo_repo="http://github.com/owner/repo.git"),
                        Options(gufo_repo="git@github.com:owner/repo.git"),
                        Options(gufo_repo="https://gitlab.com/owner/repo.git"),
                        Options(gufo_repo="--upload-pack=bad"),
                        Options(gufo_repo="https://github.com/owner/...git"),
                        Options(gufo_repo="https://github.com/-bad/repo.git"),
                        Options(gufo_branch="-bad"),
                        Options(gufo_branch="bad branch"),
                        Options(gufo_branch="bad..branch"),
                        Options(gufo_branch="bad.lock"),
                        Options(gufo_branch="feat/"),
                        Options(gufo_branch="@")):
            with self.assertRaises(ValueError):
                options.validate()
        fork_repo = "https://github.com/alice/my_gufo-fork.git"
        fork_options = Options(gufo_repo=fork_repo, gufo_branch="feat/new-arch")
        for windows in (True, False):
            cmd = Installer(windows=windows).command("install", fork_options)
            repo_flag = "-GufoRepo" if windows else "--gufo-repo"
            branch_flag = "-GufoBranch" if windows else "--gufo-branch"
            self.assertEqual(cmd[cmd.index(repo_flag) + 1], fork_repo)
            self.assertEqual(cmd[cmd.index(branch_flag) + 1], "feat/new-arch")
        default_cmd = Installer(windows=True).command("update", Options())
        self.assertEqual(default_cmd[default_cmd.index("-GufoRepo") + 1], REPOSITORY)
        self.assertEqual(default_cmd[default_cmd.index("-GufoBranch") + 1], BRANCH)
        ext_options = Options(extension_dirs=[str(ROOT / "ext1"), str(ROOT / "ext 2")])
        win_cmd = Installer(windows=True).command("install", ext_options)
        self.assertIn("-ExtensionDirs", win_cmd)
        self.assertEqual(win_cmd[win_cmd.index("-ExtensionDirs") + 1], f"{ROOT / 'ext1'};{ROOT / 'ext 2'}")
        linux_cmd = Installer(windows=False).command("update", ext_options)
        self.assertEqual(linux_cmd.count("--extension-dir"), 2)
        self.assertIn(str(ROOT / "ext 2"), linux_cmd)

    def test_options_and_setup_state_do_not_touch_presets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "build").mkdir()
            fork_repo = "https://github.com/alice/gufo.git"
            (root / "build/windows-setup.json").write_text(json.dumps({
                "GufoPath": str(root / "fork"),
                "GufoRepo": fork_repo,
                "GufoBranch": "dev",
            }))
            loaded = load_options(root, windows=True)
            self.assertEqual(loaded.gufo_path, str(root / "fork"))
            self.assertEqual(loaded.gufo_repo, fork_repo)
            self.assertEqual(loaded.gufo_branch, "dev")
            options = Options(str(root / "custom"), jobs=8)
            save_options(options, root)
            self.assertEqual(load_options(root, windows=True), options)
            self.assertEqual(load_options(root, windows=True).effective_repo, REPOSITORY)
            self.assertEqual(load_options(root, windows=True).effective_branch, BRANCH)
            self.assertEqual({p.name for p in (root / "build").iterdir()}, {"windows-setup.json", "installer-options.json"})

    def test_newer_native_setup_replaces_the_saved_engine_source(self):
        for windows in (True, False):
            with self.subTest(windows=windows), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                old = Options(str(root / "official"), jobs=8, gufo_repo=REPOSITORY, gufo_branch=BRANCH)
                save_options(old, root)
                preferences = root / "build/installer-options.json"
                os.utime(preferences, (1000, 1000))

                fork_repo = "https://github.com/alice/gufo.git"
                fork_path = str(root / "fork")
                state = root / "build" / ("windows-setup.json" if windows else "linux-setup.json")
                state.write_text(json.dumps({"GufoPath": fork_path, "GufoRepo": fork_repo, "GufoBranch": "dev"}),
                                 encoding="utf-8")
                os.utime(state, (2000, 2000))

                latest = load_options(root, windows=windows)
                self.assertEqual(latest, Options(fork_path, jobs=8, gufo_repo=fork_repo, gufo_branch="dev"))
                command = Installer(root, windows=windows).command("update", latest)
                flags = ("-GufoPath", "-GufoRepo", "-GufoBranch") if windows else ("--gufo-path", "--gufo-repo", "--gufo-branch")
                for flag, expected in zip(flags, (str(Path(fork_path).resolve()), fork_repo, "dev")):
                    self.assertEqual(command[command.index(flag) + 1], expected)

                save_options(old, root)
                self.assertEqual(load_options(root, windows=windows), old)

    def test_plan_validation_and_description_support_custom_forks(self):
        fork_repo = "https://github.com/alice/gufo.git"
        options = Options(gufo_repo=fork_repo, gufo_branch="dev")
        installer = Installer(ROOT)

        class FakeRunner:
            def __init__(self, payload):
                self.payload = payload

            def run(self, command, cwd, on_line=lambda line: None, log=None):
                flag = "-PlanJson" if installer.windows else "--plan-json"
                Path(command[command.index(flag) + 1]).write_text(json.dumps(self.payload), encoding="utf-8")
                return 0

        valid_plan = dict(schema=1, repository=fork_repo, branch="dev", gufoPath="fork", jobs=4)
        self.assertEqual(installer.plan("install", options, FakeRunner(valid_plan)), valid_plan)
        summary = describe_plan(valid_plan, "install")
        self.assertIn("Install Gufo fork (dev)", summary)
        self.assertIn(f"Source: {fork_repo} (dev)", summary)
        self.assertIn("Custom engine fork:", summary)
        self.assertIn("Update fetches dev", summary)

        for bad_plan in (dict(schema=1, repository=REPOSITORY, branch="dev", gufoPath="fork", jobs=4),
                         dict(schema=1, repository=fork_repo, branch="main", gufoPath="fork", jobs=4)):
            with self.assertRaisesRegex(RuntimeError, "Unsupported setup plan"):
                installer.plan("install", options, FakeRunner(bad_plan))

    def test_cli_repo_switch_resets_inherited_branch_unless_overridden(self):
        fork_a = "https://github.com/alice/gufo.git"
        same_fork = "https://github.com/Alice/Gufo.git"
        fork_b = "https://github.com/bob/gufo.git"
        captured = []

        def fake_plan(self, action, options, runner, on_line):
            captured.append((options.effective_repo, options.effective_branch))
            return dict(schema=1, repository=options.effective_repo, branch=options.effective_branch, gufoPath="fork", jobs=4)

        with patch("tools.installer.main.load_options", return_value=Options(gufo_repo=fork_a, gufo_branch="dev")), \
             patch("tools.installer.main.Installer.plan", fake_plan), patch("tools.installer.main.Installer.execute") as execute:
            with patch.object(sys, "argv", ["main.py", "--plain", "--action", "install", "--check-only",
                                            "--gufo-repo", f" {same_fork} "]):
                self.assertEqual(main(), 0)
            with patch.object(sys, "argv", ["main.py", "--plain", "--action", "install", "--check-only", "--gufo-repo", fork_b]):
                self.assertEqual(main(), 0)
            with patch.object(sys, "argv", ["main.py", "--plain", "--action", "install", "--check-only",
                                            "--gufo-repo", fork_b, "--gufo-branch", "next"]):
                self.assertEqual(main(), 0)
            execute.assert_not_called()
        self.assertEqual(captured, [(same_fork, "dev"), (fork_b, "main"), (fork_b, "next")])

    def test_events_are_structured_and_malformed_lines_remain_logs(self):
        self.assertEqual(parse_event('GUFO_EVENT {"schema":1,"phase":"build"}')["phase"], "build")
        for line in ('GUFO_EVENT {}', 'GUFO_EVENT []', 'GUFO_EVENT {"schema":1,"phase":[]}', 'GUFO_EVENT garbage', 'Compiling engine',
                     'GUFO_EVENT {"schema":1,"phase":"unknown"}'):
            self.assertIsNone(parse_event(line))

    def test_runner_streams_utf8_and_preserves_nonzero_status(self):
        with tempfile.TemporaryDirectory() as directory:
            lines = []
            log = Path(directory) / "result.log"
            code = Runner().run([sys.executable, "-u", "-c", "print('café'); raise SystemExit(7)"],
                                ROOT, lines.append, log)
            self.assertEqual(code, 7)
            self.assertEqual(lines, ["café"])
            self.assertEqual(log.read_text(encoding="utf-8"), "café\n")

    def test_cancellation_kills_descendant_before_it_can_write(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / "must-not-exist"
            child = f"import pathlib,time; time.sleep(2); pathlib.Path({str(marker)!r}).touch()"
            script = "import subprocess,sys,time; subprocess.Popen([sys.executable,'-c',sys.argv[1]]); print('ready',flush=True); time.sleep(30)"
            runner = Runner()
            ready = threading.Event()
            result = []
            worker = threading.Thread(target=lambda: result.append(runner.run(
                [sys.executable, "-u", "-c", script, child], ROOT, lambda line: ready.set())))
            worker.start()
            try:
                self.assertTrue(ready.wait(5), "Child never started")
                runner.cancel()
                worker.join(5)
                self.assertFalse(worker.is_alive(), "Cancellation left runner blocked")
                self.assertEqual(result, [2])
                time.sleep(2.1)
                self.assertFalse(marker.exists(), "Descendant survived cancellation")
            finally:
                runner.cancel()
                worker.join(5)

    def test_lock_rejects_second_process_and_releases(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            script = "import sys; from pathlib import Path; from tools.installer.core import operation_lock\nwith operation_lock(Path(sys.argv[1])): print('acquired')"
            command = [sys.executable, "-c", script, directory]
            with operation_lock(root):
                result = subprocess.run(command, cwd=ROOT, capture_output=True, text=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Another Gufo installer", result.stderr)
            self.assertEqual(subprocess.run(command, cwd=ROOT, capture_output=True, timeout=5).returncode, 0)

    def test_plain_check_only_never_executes(self):
        plan = dict(schema=1, repository=REPOSITORY, gufoPath="official", jobs=4)
        with patch.object(sys, "argv", ["main.py", "--plain", "--action", "install", "--check-only"]), \
             patch("tools.installer.main.Installer.plan", return_value=plan), patch("tools.installer.main.Installer.execute") as execute:
            self.assertEqual(main(), 0)
            execute.assert_not_called()

    def test_gui_update_fast_forwards_and_rejects_dirty_or_divergent_history(self):
        with tempfile.TemporaryDirectory() as directory:
            upstream = Path(directory) / "upstream"
            checkout = Path(directory) / "gui & spaces"

            def git(path, *args):
                return subprocess.run(["git", "-C", str(path), *args], check=True, capture_output=True, text=True).stdout.strip()

            upstream.mkdir()
            git(upstream, "init", "-b", "main")
            for key, value in (("user.name", "Test"), ("user.email", "test@example.com")):
                git(upstream, "config", key, value)
            (upstream / ".gitignore").write_text("/build/\n")
            git(upstream, "add", ".gitignore")
            git(upstream, "commit", "-m", "initial")
            subprocess.run(["git", "clone", str(upstream), str(checkout)], check=True, capture_output=True)
            git(checkout, "remote", "set-url", "origin", GUI_REPOSITORY)
            git(checkout, "config", f"url.{upstream.as_posix()}.insteadOf", GUI_REPOSITORY)
            # build is ignored in the real GUI repository.
            (upstream / "README.md").write_text("updated")
            git(upstream, "add", "README.md")
            git(upstream, "commit", "-m", "update")
            installer = Installer(checkout)
            before_check = installer.check_gui_update()
            self.assertEqual(before_check["status"], "update_available")
            self.assertTrue(before_check["update_available"])
            self.assertFalse(before_check["up_to_date"])
            self.assertEqual(before_check["remote_commit"], git(upstream, "rev-parse", "HEAD"))

            messages = []
            result = installer.update_gui(messages.append, managed_restart=True)
            self.assertTrue(result["changed"])
            self.assertTrue(any("Restarting launcher" in line for line in messages))
            self.assertFalse(any("Run Gufo Setup again" in line for line in messages))
            self.assertEqual(git(checkout, "rev-parse", "HEAD"), git(upstream, "rev-parse", "HEAD"))

            after_check = installer.check_gui_update()
            self.assertEqual(after_check["status"], "up_to_date")
            self.assertTrue(after_check["up_to_date"])
            self.assertFalse(after_check["update_available"])

            (checkout / "keep.txt").write_text("local")
            with self.assertRaisesRegex(RuntimeError, "local changes"):
                installer.update_gui(lambda line: None)
            self.assertEqual((checkout / "keep.txt").read_text(), "local")
            for key, value in (("user.name", "Test"), ("user.email", "test@example.com")):
                git(checkout, "config", key, value)
            git(checkout, "add", "keep.txt")
            git(checkout, "commit", "-m", "local")
            ahead_check = installer.check_gui_update()
            self.assertEqual(ahead_check["status"], "ahead")
            self.assertTrue(ahead_check["ahead"])
            self.assertFalse(ahead_check["update_available"])
            before = git(checkout, "rev-parse", "HEAD")
            git(upstream, "commit", "--allow-empty", "-m", "diverge")
            with self.assertRaisesRegex(RuntimeError, "update failed"):
                installer.update_gui(lambda line: None)
            self.assertEqual(git(checkout, "rev-parse", "HEAD"), before)

    def test_git_executable_falls_back_to_saved_setup_state(self):
        for windows, state_name in ((True, "windows-setup.json"), (False, "linux-setup.json")):
            with self.subTest(windows=windows), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                fake_git = root / ("git.exe" if windows else "git")
                fake_git.write_text("stub", encoding="utf-8")
                (root / "build").mkdir()
                (root / "build" / state_name).write_text(json.dumps({"Git": str(fake_git)}), encoding="utf-8")
                installer = Installer(root, windows=windows)
                with patch("tools.installer.core.shutil.which", return_value=None):
                    self.assertEqual(installer.git_executable(), str(fake_git))

    def test_cli_update_gui_check_only_uses_remote_check(self):
        check_payload = {
            "eligible": True, "revision": "abc1234", "local_commit": "a" * 40,
            "remote_revision": "def5678", "remote_commit": "d" * 40,
            "status": "update_available", "update_available": True,
            "up_to_date": False, "ahead": False, "repository": GUI_REPOSITORY, "branch": "main",
        }
        with patch.object(sys, "argv", ["main.py", "--action", "update-gui", "--check-only"]), \
             patch("tools.installer.main.Installer.check_gui_update", return_value=check_payload), \
             patch("tools.installer.main.Installer.update_gui") as update_gui:
            self.assertEqual(main(), 0)
            update_gui.assert_not_called()

    def test_repo_and_branch_validators_match_shared_parity_vectors(self):
        vectors = json.loads((ROOT / "tests/tools/installer_vectors.json").read_text(encoding="utf-8"))
        for entry in vectors["repositories"]["valid"]:
            url = entry["url"]
            with self.subTest(valid_repo=url):
                self.assertEqual(github_repo_slug(url), entry["slug"])
                self.assertEqual(is_official_repository(url), entry["official"])
                self.assertEqual(validate_repository(url), url)
        self.assertIsNone(github_repo_slug(""))
        for url in vectors["repositories"]["invalid"]:
            with self.subTest(invalid_repo=url):
                self.assertIsNone(github_repo_slug(url))
                self.assertFalse(is_official_repository(url))
                with self.assertRaises(ValueError):
                    validate_repository(url)
        for branch in vectors["branches"]["valid"]:
            with self.subTest(valid_branch=branch):
                self.assertEqual(validate_branch(branch), branch)
        for branch in vectors["branches"]["invalid"]:
            with self.subTest(invalid_branch=branch):
                with self.assertRaises(ValueError):
                    validate_branch(branch)

    def test_shared_plan_schema_validator_checks_common_and_platform_fields(self):
        windows_plan = {
            "schema": 1,
            "root": r"C:\Gufo-GUI",
            "gufoPath": r"C:\Gufo-GUI\gufo",
            "repository": REPOSITORY,
            "branch": BRANCH,
            "jobs": 4,
            "machine": {"cpu": "AMD Ryzen AI Max+ 395", "os": "Windows 11", "build": 26100, "ramGiB": 128},
            "space": [{"root": "C:\\", "freeGiB": 250.5}],
            "packages": [{"name": "Git", "wingetId": "Git.Git", "version": "2.49.0", "path": "git.exe", "action": "reuse"}],
            "rock": {"version": "10.0.0", "path": r"C:\rock", "action": "reuse"},
            "xrt": {"version": "2.21.75", "path": r"C:\xrt", "action": "reuse"},
            "vcpkg": {"path": r"C:\vcpkg", "action": "reuse"},
            "missing": [],
        }
        linux_plan = {
            "schema": 1,
            "root": "/opt/Gufo-GUI",
            "gufoPath": "/opt/Gufo-GUI/gufo",
            "repository": REPOSITORY,
            "branch": BRANCH,
            "jobs": 8,
            "packages": [{"name": "Git", "path": "/usr/bin/git", "action": "reuse"}],
            "missing": [],
            "rock": {"path": "/opt/rocm", "action": "reuse"},
            "xrt": {"path": "/opt/xilinx/xrt/share/cmake/XRT", "action": "reuse"},
            "requiresSudo": False,
            "pkexecAvailable": True,
            "systemPackages": [],
            "packageManager": "apt-get",
        }
        assert_valid_plan(windows_plan, platform="windows")
        assert_valid_plan(linux_plan, platform="linux")
        self.assertIn("Install official Gufo (main)", describe_plan(windows_plan, "install"))
        self.assertIn("Install official Gufo (main)", describe_plan(linux_plan, "install"))

        with self.assertRaises(AssertionError):
            assert_valid_plan(windows_plan, platform="linux")
        with self.assertRaises(AssertionError):
            assert_valid_plan(linux_plan, platform="windows")
        for key in ("schema", "root", "gufoPath", "repository", "branch", "jobs", "packages", "missing", "rock", "xrt"):
            trimmed = dict(linux_plan)
            trimmed.pop(key)
            with self.subTest(missing_key=key), self.assertRaises(AssertionError):
                assert_valid_plan(trimmed, platform="linux")
        with self.assertRaises(AssertionError):
            assert_valid_plan(linux_plan | {"jobs": True}, platform="linux")
        with self.assertRaises(AssertionError):
            assert_valid_plan(windows_plan | {"vcpkg": {"path": "", "action": "invalid"}}, platform="windows")
