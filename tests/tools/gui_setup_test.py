"""WebUI Setup manager and /api/setup/* route tests."""

import os
from pathlib import Path
import re
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

from tools.gui.extension_manager import ExtensionJobManager
from tools.gui.launcher_process import ProcessManager
from tools.gui.server import create_app
from tools.gui.setup_manager import SetupJobManager, parse_options_payload
from tools.installer import core as installer_core

ROOT = Path(__file__).resolve().parents[2]


class FakeInstaller:
    """Deterministic installer stub for fast, isolated WebUI setup tests."""

    def __init__(self, root, windows=True):
        self.root = Path(root).resolve()
        self.windows = windows
        self.last_log = None
        self.plan_calls = []
        self.execute_calls = []
        self.gui_update_eligible = True
        self.gui_revision = "abc1234"
        self.gui_remote_revision = "def5678"
        self.gui_check_error = ""
        self.gui_update_changed = True
        self.gui_update_calls = []
        self.block_execute = None
        self.execute_exit_code = 0

    def inspect_engine_checkout(self, options):
        source = Path(options.gufo_path or (self.root / "gufo"))
        exe = source / "build" / ("windows-release" if self.windows else "release") / ("gufo.exe" if self.windows else "gufo")
        return {
            "path": str(source),
            "exists": (source / ".git").exists(),
            "revision": "deadbeef" if (source / ".git").exists() else "",
            "branch": options.effective_branch if (source / ".git").exists() else "",
            "dirty": False,
            "error": "",
            "executable": str(exe),
            "executable_exists": exe.is_file(),
            "repository": options.effective_repo,
            "configured_branch": options.effective_branch,
            "is_official": installer_core.is_official_repository(options.effective_repo),
        }

    def gui_update_plan(self):
        if not self.gui_update_eligible:
            raise RuntimeError("GUI updates require main.")
        return self.gui_revision

    def check_gui_update(self):
        if not self.gui_update_eligible:
            raise RuntimeError("GUI updates require main.")
        if self.gui_check_error:
            raise RuntimeError(self.gui_check_error)
        up_to_date = not self.gui_update_changed
        remote = self.gui_revision if up_to_date else self.gui_remote_revision
        return {
            "eligible": True,
            "revision": self.gui_revision,
            "local_commit": self.gui_revision.ljust(40, "0"),
            "remote_revision": remote,
            "remote_commit": remote.ljust(40, "0"),
            "status": "up_to_date" if up_to_date else "update_available",
            "update_available": not up_to_date,
            "up_to_date": up_to_date,
            "ahead": False,
            "repository": installer_core.GUI_REPOSITORY,
            "branch": "main",
        }

    def gui_update_status(self):
        if self.gui_update_eligible:
            return {"eligible": True, "revision": self.gui_revision, "reason": ""}
        return {"eligible": False, "revision": self.gui_revision, "reason": "GUI updates require main."}

    def plan(self, action, options, runner, on_line=lambda line: None):
        self.plan_calls.append((action, options))
        on_line('GUFO_EVENT {"schema":1,"phase":"inspect"}')
        on_line("Inspecting machine...")
        return {
            "schema": 1,
            "root": str(self.root),
            "gufoPath": str(Path(options.gufo_path or (self.root / "gufo"))),
            "repository": options.effective_repo,
            "branch": options.effective_branch,
            "jobs": options.jobs,
            "packages": [{"name": "Git", "action": "reuse", "path": "git.exe"}],
            "missing": [],
            "requiresSudo": False,
        }

    def execute(self, action, options, runner, on_line=lambda line: None):
        self.execute_calls.append((action, options, dict(getattr(runner, "_extra_env", None) or {})))
        self.last_log = self.root / "build/installer-logs" / f"{action}-test.log"
        self.last_log.parent.mkdir(parents=True, exist_ok=True)
        self.last_log.write_text("build line 1\nbuild line 2\n", encoding="utf-8")
        on_line('GUFO_EVENT {"schema":1,"phase":"build"}')
        on_line("Compiling engine...")
        if self.block_execute is not None:
            while not self.block_execute.is_set() and not runner.cancelled.is_set():
                time.sleep(0.02)
            if runner.cancelled.is_set():
                return 2
        if self.execute_exit_code == 0:
            exe = Path(self.inspect_engine_checkout(options)["executable"])
            exe.parent.mkdir(parents=True, exist_ok=True)
            exe.write_bytes(b"exe")
            on_line('GUFO_EVENT {"schema":1,"phase":"verify"}')
            on_line("GPU ok")
            on_line('GUFO_EVENT {"schema":1,"phase":"complete"}')
        return self.execute_exit_code

    def update_gui(self, on_line=print, runner=None, managed_restart=False):
        self.gui_update_calls.append({"managed_restart": managed_restart})
        self.last_log = self.root / "build/installer-logs/update-gui-test.log"
        self.last_log.parent.mkdir(parents=True, exist_ok=True)
        self.last_log.write_text("Fast-forward ok\n", encoding="utf-8")
        on_line("Updating Gufo-GUI...")
        return {"before": self.gui_revision, "after": "def5678" if self.gui_update_changed else self.gui_revision,
                "changed": self.gui_update_changed}


def wait_for_state(client, headers, states, timeout=5.0):
    deadline = time.monotonic() + timeout
    last = None
    while time.monotonic() < deadline:
        last = client.get("/api/setup/job", headers=headers).json
        if last["state"] in states:
            return last
        time.sleep(0.02)
    raise AssertionError(f"Timed out waiting for {states}; last state={last}")


class GuiSetupTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.config = self.root / "settings.json"
        self.manager = Mock(spec=ProcessManager)
        self.manager.snapshot.return_value = {"state": "stopped", "pid": None}
        self.manager.stop.return_value = {"state": "stopped", "pid": None}
        self.ext_manager = Mock(spec=ExtensionJobManager)
        self.ext_manager.is_running.return_value = False
        self.ext_manager.cancel.return_value = {"state": "idle"}
        self.fake_installer = FakeInstaller(self.root, windows=True)
        self.restart_called = threading.Event()
        self.engine_updated = threading.Event()
        self.setup_manager = SetupJobManager(
            root=self.root,
            installer=self.fake_installer,
            windows=True,
            on_restart_requested=self.restart_called.set,
            on_engine_updated=self.engine_updated.set,
        )
        self.exiting = threading.Event()
        self.app = create_app(
            self.config, self.manager, self.exiting,
            extension_manager=self.ext_manager, setup_manager=self.setup_manager,
        )
        self.client = self.app.test_client()
        page = self.client.get("/")
        self.assertEqual(page.status_code, 200)
        token = re.search(r'name="gufo-token" content="([^"]+)"', page.text)[1]
        self.headers = {"X-Gufo-Token": token}

    def test_setup_routes_require_token_and_origin(self):
        for method, path in (("get", "/api/setup/status"), ("get", "/api/setup/job"),
                             ("get", "/api/setup/logs"), ("post", "/api/setup/gui-check"),
                             ("post", "/api/setup/options"),
                             ("post", "/api/setup/plan"), ("post", "/api/setup/execute"),
                             ("post", "/api/setup/cancel")):
            for headers in ({}, self.headers | {"Origin": "https://evil.example"}, {"X-Gufo-Token": "wrong"}):
                with self.subTest(path=path, headers=headers):
                    resp = getattr(self.client, method)(path, headers=headers)
                    self.assertEqual(resp.status_code, 403)

    def test_options_validation_supports_custom_forks_and_rejects_bad_inputs(self):
        fork_repo = "https://github.com/alice/my-gufo-fork.git"
        fork_dir = str(self.root / "gufo-fork")
        resp = self.client.post("/api/setup/options", json={
            "gufo_path": fork_dir,
            "gufo_repo": fork_repo,
            "gufo_branch": "feat/custom-arch",
            "rocm": "",
            "vcpkg": "",
            "jobs": 8,
            "extension_dirs": [str(self.root / "ext1")],
        }, headers=self.headers)
        self.assertEqual(resp.status_code, 200, resp.text)
        data = resp.json
        self.assertEqual(data["options"]["gufo_repo"], fork_repo)
        self.assertEqual(data["options"]["gufo_branch"], "feat/custom-arch")
        self.assertEqual(data["options"]["jobs"], 8)
        self.assertFalse(data["engine"]["is_official"])

        for bad_payload in (
            {"unknown_field": "x"},
            {"gufo_repo": "https://gitlab.com/alice/gufo.git"},
            {"gufo_repo": "https://github.com/alice/gufo"},
            {"gufo_branch": "bad..branch"},
            {"jobs": 0},
            {"jobs": True},
            {"extension_dirs": ["bad;dir"]},
            {"gufo_path": str(self.root)},
        ):
            with self.subTest(bad_payload=bad_payload):
                err = self.client.post("/api/setup/options", json=bad_payload, headers=self.headers)
                self.assertEqual(err.status_code, 400)

    def test_plan_review_and_execute_lifecycle_with_cursor_polling(self):
        # Cannot execute before reviewing a plan.
        premature = self.client.post("/api/setup/execute", json={"action": "install", "confirmed": True},
                                     headers=self.headers)
        self.assertEqual(premature.status_code, 400)

        fork_repo = "https://github.com/alice/my-gufo-fork.git"
        plan_start = self.client.post("/api/setup/plan", json={
            "action": "install",
            "options": {"gufo_repo": fork_repo, "gufo_branch": "dev", "jobs": 6},
        }, headers=self.headers)
        self.assertEqual(plan_start.status_code, 200, plan_start.text)

        ready = wait_for_state(self.client, self.headers, {"plan_ready"})
        self.assertEqual(ready["plan"]["repository"], fork_repo)
        self.assertEqual(ready["plan"]["branch"], "dev")
        self.assertEqual(ready["plan"]["jobs"], 6)
        self.assertIs(ready["plan"]["is_official"], False)

        status = self.client.get("/api/setup/status", headers=self.headers).json
        self.assertEqual(status["phase_order"], list(installer_core.PHASES))

        # Must explicitly confirm and match planned action.
        unconfirmed = self.client.post("/api/setup/execute", json={"action": "install", "confirmed": False},
                                       headers=self.headers)
        self.assertEqual(unconfirmed.status_code, 400)
        wrong_action = self.client.post("/api/setup/execute", json={"action": "update", "confirmed": True},
                                        headers=self.headers)
        self.assertEqual(wrong_action.status_code, 400)

        # Execute reviewed plan.
        exec_start = self.client.post("/api/setup/execute", json={"action": "install", "confirmed": True},
                                      headers=self.headers)
        self.assertEqual(exec_start.status_code, 200, exec_start.text)

        done = wait_for_state(self.client, self.headers, {"succeeded"})
        self.assertEqual(done["exit_code"], 0)
        self.assertIn("build", done["completed_phases"])
        self.assertIn("complete", done["completed_phases"])
        self.assertTrue(Path(done["built_executable"]).is_file())
        self.assertTrue(self.engine_updated.is_set())
        # GUFO_SKIP_GUI_PREPARE=1 must be passed so setup does not touch active gui-env.
        self.assertEqual(self.fake_installer.execute_calls[-1][2].get("GUFO_SKIP_GUI_PREPARE"), "1")

        # Cursor polling returns only lines after cursor.
        tail = self.client.get(f"/api/setup/job?after={done['next_cursor']}", headers=self.headers).json
        self.assertEqual(tail["lines"], [])
        self.assertEqual(tail["next_cursor"], done["next_cursor"])

    def test_mutual_exclusion_with_running_server_and_cancel(self):
        # Plan is blocked while an extension job is active.
        self.ext_manager.is_running.return_value = True
        ext_blocked = self.client.post("/api/setup/plan", json={"action": "repair"}, headers=self.headers)
        self.assertEqual(ext_blocked.status_code, 400)
        self.assertIn("running extension task", ext_blocked.json["error"])
        self.ext_manager.is_running.return_value = False

        # Plan succeeds while idle, then block execute when server is active.
        self.client.post("/api/setup/plan", json={"action": "repair"}, headers=self.headers)
        official_plan = wait_for_state(self.client, self.headers, {"plan_ready"})
        self.assertIs(official_plan["plan"]["is_official"], True)

        self.manager.snapshot.return_value = {"state": "ready", "pid": 1234}
        blocked = self.client.post("/api/setup/execute", json={"action": "repair", "confirmed": True},
                                   headers=self.headers)
        self.assertEqual(blocked.status_code, 400)
        self.assertIn("Stop the running Gufo server", blocked.json["error"])

        # Now let execute run and block so we can verify /api/start rejection and cancellation.
        self.manager.snapshot.return_value = {"state": "stopped", "pid": None}
        self.fake_installer.block_execute = threading.Event()
        self.client.post("/api/setup/execute", json={"action": "repair", "confirmed": True}, headers=self.headers)
        wait_for_state(self.client, self.headers, {"running"})

        start_blocked = self.client.post("/api/start", json={"settings": {}, "preset_id": "default"},
                                         headers=self.headers)
        self.assertEqual(start_blocked.status_code, 400)
        self.assertIn("running setup task", start_blocked.json["error"])

        self.client.post("/api/setup/cancel", json={}, headers=self.headers)
        cancelled = wait_for_state(self.client, self.headers, {"cancelled"})
        self.assertEqual(cancelled["exit_code"], 2)

    def test_gui_update_triggers_managed_restart_when_changed(self):
        with patch.dict(os.environ, {"GUFO_LAUNCHER_MANAGED": "1"}):
            check = self.client.post("/api/setup/gui-check", json={}, headers=self.headers)
            self.assertEqual(check.status_code, 200)
            self.assertTrue(check.json["update_available"])
            self.assertEqual(check.json["remote_revision"], "def5678")

            plan = self.client.post("/api/setup/plan", json={"action": "update-gui"}, headers=self.headers)
            self.assertEqual(plan.status_code, 200)
            self.assertEqual(plan.json["state"], "plan_ready")
            self.assertTrue(plan.json["plan"]["managedRestart"])
            self.assertTrue(plan.json["plan"]["updateAvailable"])
            self.assertEqual(plan.json["plan"]["remoteRevision"], "def5678")

            exec_resp = self.client.post("/api/setup/execute", json={"action": "update-gui", "confirmed": True},
                                         headers=self.headers)
            self.assertEqual(exec_resp.status_code, 200)
            restarting = wait_for_state(self.client, self.headers, {"restarting"})
            self.assertTrue(restarting["gui_update_changed"])
            self.assertEqual(self.fake_installer.gui_update_calls[-1]["managed_restart"], True)
            self.assertTrue(self.restart_called.wait(timeout=2.5))

    def test_gui_update_check_and_plan_handle_errors_cleanly(self):
        self.fake_installer.gui_check_error = "network unreachable"
        err = self.client.post("/api/setup/gui-check", json={}, headers=self.headers)
        self.assertEqual(err.status_code, 400)
        self.assertIn("network unreachable", err.json["error"])

        plan = self.client.post("/api/setup/plan", json={"action": "update-gui"}, headers=self.headers)
        self.assertEqual(plan.status_code, 200)
        self.assertEqual(plan.json["plan"]["checkError"], "network unreachable")
        self.assertIsNone(plan.json["plan"]["updateAvailable"])

        self.fake_installer.gui_update_eligible = False
        blocked = self.client.post("/api/setup/plan", json={"action": "update-gui"}, headers=self.headers)
        self.assertEqual(blocked.status_code, 400)
        self.assertIn("require main", blocked.json["error"])

    def test_logs_endpoint_reads_tail_and_blocks_path_traversal(self):
        logs_dir = self.root / "build/installer-logs"
        logs_dir.mkdir(parents=True)
        (logs_dir / "install-20260101.log").write_text("line1\nline2\n", encoding="utf-8")

        resp = self.client.get("/api/setup/logs", headers=self.headers)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json["selected"], "install-20260101.log")
        self.assertEqual(resp.json["lines"], ["line1", "line2"])

        for bad in ("../settings.json", "..\\settings.json", "/etc/passwd", "foo/bar.log"):
            with self.subTest(bad=bad):
                err = self.client.get(f"/api/setup/logs?file={bad}", headers=self.headers)
                self.assertEqual(err.status_code, 400)

    def test_settings_includes_setup_summary_and_parse_options_helper(self):
        resp = self.client.get("/api/settings", headers=self.headers)
        self.assertEqual(resp.status_code, 200)
        self.assertIn("setup", resp.json)
        self.assertIn("executable_exists", resp.json["setup"])
        opts = parse_options_payload({"gufo_repo": "https://github.com/org/fork.git", "gufo_branch": "next"}, self.root)
        self.assertEqual(opts.effective_repo, "https://github.com/org/fork.git")
        self.assertEqual(opts.effective_branch, "next")


if __name__ == "__main__":
    unittest.main()
