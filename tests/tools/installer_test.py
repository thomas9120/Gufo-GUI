"""Installer contracts: plans are read-only, execution is reviewed, and children are owned."""

import asyncio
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
sys.path.insert(0, str(ROOT / "tools/installer"))
from core import (BRANCH, GUI_REPOSITORY, REPOSITORY, Installer, Options, Runner,
                  describe_plan, load_options, operation_lock, parse_event, save_options)
from main import main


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

        with patch("main.load_options", return_value=Options(gufo_repo=fork_a, gufo_branch="dev")), \
             patch("main.Installer.plan", fake_plan), patch("main.Installer.execute") as execute:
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
            script = "import sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); from core import operation_lock\nwith operation_lock(Path(sys.argv[2])): print('acquired')"
            command = [sys.executable, "-c", script, str(ROOT / "tools/installer"), directory]
            with operation_lock(root):
                result = subprocess.run(command, capture_output=True, text=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Another Gufo installer", result.stderr)
            self.assertEqual(subprocess.run(command, capture_output=True, timeout=5).returncode, 0)

    def test_plain_check_only_never_executes(self):
        plan = dict(schema=1, repository=REPOSITORY, gufoPath="official", jobs=4)
        with patch.object(sys, "argv", ["main.py", "--plain", "--action", "install", "--check-only"]), \
             patch("main.Installer.plan", return_value=plan), patch("main.Installer.execute") as execute:
            self.assertEqual(main(), 0)
            execute.assert_not_called()

    def test_tui_flag_rejects_conflicting_or_non_interactive_runs(self):
        for argv, pattern in (
            (["main.py", "--tui", "--plain"], "either --tui or --plain"),
            (["main.py", "--tui", "--check-only"], "--check-only cannot be combined with --tui"),
            (["main.py", "--tui"], "requires an interactive terminal"),
        ):
            with self.subTest(argv=argv), patch.object(sys, "argv", argv), \
                 patch.object(sys.stdin, "isatty", return_value=False), \
                 patch.object(sys.stdout, "isatty", return_value=False):
                with self.assertRaisesRegex(ValueError, pattern):
                    main()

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
            installer.update_gui(lambda line: None)
            self.assertEqual(git(checkout, "rev-parse", "HEAD"), git(upstream, "rev-parse", "HEAD"))
            (checkout / "keep.txt").write_text("local")
            with self.assertRaisesRegex(RuntimeError, "local changes"):
                installer.update_gui(lambda line: None)
            self.assertEqual((checkout / "keep.txt").read_text(), "local")
            for key, value in (("user.name", "Test"), ("user.email", "test@example.com")):
                git(checkout, "config", key, value)
            git(checkout, "add", "keep.txt")
            git(checkout, "commit", "-m", "local")
            before = git(checkout, "rev-parse", "HEAD")
            git(upstream, "commit", "--allow-empty", "-m", "diverge")
            with self.assertRaisesRegex(RuntimeError, "update failed"):
                installer.update_gui(lambda line: None)
            self.assertEqual(git(checkout, "rev-parse", "HEAD"), before)


try:
    from tui import Confirm, SetupApp
    from textual.widgets import Button, Input
except ImportError:
    SetupApp = None


@unittest.skipUnless(SetupApp, "Install tools/installer/requirements.txt for headless TUI checks")
class TuiTest(unittest.IsolatedAsyncioTestCase):
    async def test_cancel_requires_confirmation_and_returns_to_menu(self):
        class FakeInstaller(Installer):
            def execute(self, action, options, runner, on_line):
                # Only an actual cancellation may finish this fake operation.
                runner.cancelled.wait()
                return 2

        with tempfile.TemporaryDirectory() as directory:
            app = SetupApp(FakeInstaller(Path(directory)), Options())
            async with app.run_test(size=(100, 32)) as pilot:
                app.selected_action = "install"
                app.start_activity("Installing")
                app.perform()
                # Exercise immediate retry without the button's cosmetic cooldown.
                app.query_one("#cancel", Button).active_effect_duration = 0

                async def click(selector):
                    # Pilot resolves coordinates before it processes pending layout.
                    # A newly pushed dialog must be laid out before targeting it.
                    await pilot.pause()
                    self.assertTrue(await pilot.click(selector), f"Click missed {selector}")

                try:
                    await click("#cancel")
                    self.assertIsInstance(app.screen, Confirm)
                    await click("#no")
                    self.assertNotIsInstance(app.screen, Confirm)
                    self.assertTrue(app.busy)
                    self.assertFalse(app.runner.cancelled.is_set())
                    await click("#cancel")
                    self.assertIsInstance(app.screen, Confirm)
                    await click("#yes")
                    self.assertNotIsInstance(app.screen, Confirm)
                    await asyncio.wait_for(app.workers.wait_for_complete(), timeout=5)
                    await pilot.pause()
                    self.assertTrue(app.runner.cancelled.is_set())
                    self.assertFalse(app.busy)
                    self.assertFalse(app.quit_pending, "Cancel button unexpectedly quit the app")
                    await click("#activity-back")
                    self.assertEqual(app.view, "home")
                finally:
                    app.runner.cancel()

    async def test_keyboard_navigation_plan_review_and_execution(self):
        class FakeInstaller(Installer):
            executions = 0

            def plan(self, action, options, runner, on_line):
                return dict(schema=1, repository=REPOSITORY, gufoPath="official", jobs=4)

            def execute(self, action, options, runner, on_line):
                self.executions += 1
                on_line('GUFO_EVENT {"schema":1,"phase":"build"}')
                on_line("Compiler output")
                return 0

        with tempfile.TemporaryDirectory() as directory:
            installer = FakeInstaller(Path(directory))
            app = SetupApp(installer, Options())
            async with app.run_test(size=(100, 32)) as pilot:
                await pilot.press("enter")
                await app.workers.wait_for_complete()
                await pilot.pause()
                self.assertEqual(app.view, "review")
                self.assertEqual(installer.executions, 0, "Inspection ran installation")
                # Back is focused, so Enter cannot accidentally accept the plan.
                await pilot.press("enter")
                self.assertEqual(app.view, "home")
                await pilot.press("enter")
                await app.workers.wait_for_complete()
                await pilot.pause()
                await pilot.click("#execute")
                await app.workers.wait_for_complete()
                await pilot.pause()
                self.assertEqual(installer.executions, 1)
                self.assertFalse(app.busy)
                self.assertFalse(app.query_one("#activity-back", Button).disabled)
                self.assertIn("build", app.completed_phases)
                await pilot.press("escape", "f2")
                app.query_one("#save", Button).active_effect_duration = 0
                app.query_one("#jobs", Input).value = "0"
                await pilot.click("#save")
                self.assertEqual(app.view, "settings")
                self.assertEqual(app.options.jobs, 4)
                app.query_one("#jobs", Input).value = "4"
                app.query_one("#gufo_repo", Input).value = "https://github.com/alice/gufo.git"
                app.query_one("#gufo_branch", Input).value = "dev"
                await pilot.click("#save")
                self.assertEqual(app.view, "home")
                self.assertEqual(app.options.gufo_repo, "https://github.com/alice/gufo.git")
                self.assertEqual(app.options.gufo_branch, "dev")

    async def test_small_terminal_remains_navigable(self):
        app = SetupApp()
        async with app.run_test(size=(60, 20)) as pilot:
            await pilot.press("down", "down", "down", "down", "down", "enter")
            self.assertEqual(app.view, "settings")
            await pilot.press("escape")
            self.assertEqual(app.view, "home")
