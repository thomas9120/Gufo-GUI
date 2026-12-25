"""Text adapter settings, presets, extension capability discovery, live adapter HTTP and process traffic."""

import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

from tools.gui.command import adapter_argument, build_command
from tools.gui import extensions
from tools.gui.launcher_process import (ADAPTER_ERROR_READ_LIMIT, ADAPTER_READ_LIMIT, AdapterRequestError,
                                        ProcessManager, normalize_lora_listing)
from tools.gui.presets import (change_preset, export_presets, import_presets, load_document, new_document,
                               resolved_settings, save_document)
from tools.gui.server import IMPORT_MAX_BYTES, REQUEST_MAX_BYTES, create_app, create_http_server
from tools.gui.settings import (ADAPTER_FLAGS, DEFAULTS, MAX_TEXT_ADAPTERS,
                                validate_adapter_scale, validate_lora_adapters, validate_settings)

PYTHON = getattr(sys, "_base_executable", sys.executable)


def adapter_path(directory, name):
    return str(Path(directory) / name)


class TextAdapterConfigTest(unittest.TestCase):
    def test_defaults_are_fresh_and_do_not_change_settings_or_presets_layout(self):
        first = validate_settings({})
        self.assertEqual(first["lora_adapters"], [])
        self.assertIs(first["lora_init_without_apply"], False)
        first["lora_adapters"].append({"path": "/tmp/a.gguf", "scale": 1, "kind": "lora"})
        self.assertEqual(validate_settings({})["lora_adapters"], [])
        self.assertEqual(resolved_settings(new_document()), DEFAULTS)

    def test_validate_rows_paths_kinds_and_counts(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = str(root / "model.gguf")
            rows = validate_lora_adapters([
                {"path": f"  {path}  ", "scale": 1},
                {"path": path, "scale": 0.5, "kind": "steering_addition"},
                {"path": path, "scale": -2, "kind": "steering_ablation"},
            ])
            self.assertEqual(rows, [
                {"path": path, "scale": 1, "kind": "lora"},
                {"path": path, "scale": 0.5, "kind": "steering_addition"},
                {"path": path, "scale": -2, "kind": "steering_ablation"},
            ])
            self.assertIsNot(rows[0], rows[1])
            self.assertEqual(rows[0]["scale"], 1)
            self.assertEqual(validate_lora_adapters([{"path": "~", "scale": 1}])[0]["path"],
                             str(Path("~").expanduser()))
            self.assertEqual(validate_lora_adapters([{"path": path, "scale": 1.25}])[0]["scale"], 1.25)
            max_rows = [{"path": path, "scale": i} for i in range(MAX_TEXT_ADAPTERS)]
            self.assertEqual(len(validate_lora_adapters(max_rows)), MAX_TEXT_ADAPTERS)
            with self.assertRaisesRegex(ValueError, "at most 32"):
                validate_lora_adapters(max_rows + [{"path": path, "scale": 1}])
            bad = (
                "not-a-list", {"path": path, "scale": 1},
                [None], [{"scale": 1}], [{"path": path}],
                [{"path": "", "scale": 1}], [{"path": "   ", "scale": 1}],
                [{"path": "relative.gguf", "scale": 1}],
                [{"path": path + "\nnext", "scale": 1}],
                [{"path": True, "scale": 1}],
                [{"path": path, "scale": 1, "kind": "other"}],
                [{"path": path, "scale": 1, "kind": True}],
                [{"path": path, "scale": 1, "extra": 1}],
            )
            for value in bad:
                with self.subTest(value=value), self.assertRaises(ValueError) as caught:
                    validate_lora_adapters(value)
                if isinstance(value, list) and value and isinstance(value[0], dict):
                    self.assertIn("Text adapter #0", str(caught.exception))

    def test_shared_scale_validator_accepts_signed_finite_float32_values_only(self):
        for value in (0, -0.0, 1, 2.5, -2.5, 3.4028235e38, -3.4028235e38, 1e-45):
            with self.subTest(value=value):
                self.assertEqual(validate_adapter_scale(value), value)
        for bad in (True, False, "1", None, [], float("nan"), float("inf"), float("-inf"),
                    3.5e38, -3.5e38, 1e39, 10**400, 1e-50, -1e-50):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                validate_adapter_scale(bad)
        self.assertEqual(validate_lora_adapters([{"path": str(Path(tempfile.gettempdir()) / "a.gguf"), "scale": 0.1}])[0]["scale"], 0.1)

    def test_mixed_kinds_command_order_csv_and_inactive_start(self):
        with tempfile.TemporaryDirectory(prefix="gufo adapters, ") as directory:
            root = Path(directory)
            exe, model = root / "gufo.exe", root / "main.gguf"
            exe.touch()
            model.write_bytes(b"GGUF")
            a = adapter_path(root, "a,b.gguf")
            b = adapter_path(root, 'quote"file.gguf')
            rows = [
                {"path": a, "scale": 1, "kind": "lora"},
                {"path": a, "scale": 1, "kind": "lora"},
                {"path": b, "scale": 0, "kind": "lora"},
                {"path": str(root / "neg.gguf"), "scale": -0.5, "kind": "lora"},
                {"path": str(root / "abl.gguf"), "scale": 2, "kind": "steering_ablation"},
                {"path": str(root / "add.gguf"), "scale": 1, "kind": "steering_addition"},
            ]

            def csv(value):
                return '"' + value.replace('"', '""') + '"' if "," in value or '"' in value else value

            settings = DEFAULTS | {
                "executable": str(exe), "model": str(model), "lora_adapters": rows,
                "lora_init_without_apply": True,
            }
            command = build_command(settings)
            start = command.index("--lora")
            tail = command[start:start + 13]
            self.assertEqual(tail, [
                "--lora", csv(a),
                "--lora", csv(a),
                "--lora-scaled", csv(f"{b}:0"),
                "--lora-scaled", csv(f"{root / 'neg.gguf'}:-0.5"),
                "--steering-ablation", csv(f"{root / 'abl.gguf'}:2"),
                "--steering-addition", csv(f"{root / 'add.gguf'}:1"),
                "--lora-init-without-apply",
            ])
            # The empty list emits no adapter flags even when inactive start is saved.
            plain = build_command(DEFAULTS | {"executable": str(exe), "model": str(model),
                                             "lora_init_without_apply": True})
            for flag in ADAPTER_FLAGS:
                self.assertNotIn(flag, plain)
            # An active list without the checkbox emits no inactive flag.
            active = build_command(settings | {"lora_init_without_apply": False})
            self.assertNotIn("--lora-init-without-apply", active)

    def test_windows_drive_paths_and_round_trip_scale_strings(self):
        for row, expected_flag, expected_field in (
            ({"path": "C:\\Models\\style.gguf", "scale": 1, "kind": "lora"},
             "--lora", "C:\\Models\\style.gguf"),
            ({"path": "C:\\Models\\style.gguf", "scale": 0.25, "kind": "lora"},
             "--lora-scaled", "C:\\Models\\style.gguf:0.25"),
            ({"path": "C:\\Models\\dir,one\\a\"b.gguf", "scale": 0.30000000000000004, "kind": "lora"},
             "--lora-scaled", '"C:\\Models\\dir,one\\a""b.gguf:0.30000000000000004"'),
            ({"path": "C:\\Models\\dir.gguf", "scale": -0.0, "kind": "steering_ablation"},
             "--steering-ablation", "C:\\Models\\dir.gguf:-0.0"),
            ({"path": "C:\\Models\\dir.gguf", "scale": 2, "kind": "steering_addition"},
             "--steering-addition", "C:\\Models\\dir.gguf:2"),
        ):
            with self.subTest(row=row):
                flag, field = adapter_argument(row)
                self.assertEqual((flag, field), (expected_flag, expected_field))
                if expected_flag != "--lora":
                    # Gufo splits at the last colon, preserving a Windows drive letter.
                    unquoted = field[1:-1].replace('""', '"') if field.startswith('"') else field
                    path_part, scale_part = unquoted.rsplit(":", 1)
                    self.assertEqual(path_part, row["path"])
                    expected_scale = str(row["scale"]) if type(row["scale"]) is int else repr(float(row["scale"]))
                    self.assertEqual(scale_part, expected_scale)

    def test_start_file_checks_use_row_index_and_are_not_sharded(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            exe, model = root / "gufo.exe", root / "main.gguf"
            exe.touch()
            model.write_bytes(b"GGUF")
            good1 = root / "first.gguf"
            good1.write_bytes(b"GGUF")
            shard_name = root / "adapter-00002-of-00002.gguf"
            shard_name.write_bytes(b"GGUF")
            bad = root / "bad.gguf"
            bad.write_text("not a model")
            base = DEFAULTS | {"executable": str(exe), "model": str(model)}
            preview = build_command(base | {"lora_adapters": [{"path": str(root / "missing.gguf"), "scale": 1}]})
            self.assertIn("--lora", preview)
            with self.assertRaisesRegex(ValueError, "Text adapter #0: select an existing GGUF file"):
                build_command(base | {"lora_adapters": [{"path": str(root / "missing.gguf"), "scale": 1}]},
                              check_files=True)
            with self.assertRaisesRegex(ValueError, "Text adapter #1: select an existing GGUF file"):
                build_command(base | {"lora_adapters": [
                    {"path": str(good1), "scale": 1},
                    {"path": str(root / "missing.gguf"), "scale": 1},
                ]}, check_files=True)
            with self.assertRaisesRegex(ValueError, "Text adapter #0: the file does not have a GGUF header"):
                build_command(base | {"lora_adapters": [{"path": str(bad), "scale": 1}]}, check_files=True)
            checked = build_command(base | {"lora_adapters": [
                {"path": str(good1), "scale": 1},
                {"path": str(shard_name), "scale": 0.5},
            ]}, check_files=True)
            self.assertEqual(checked.count("--lora"), 1)
            self.assertEqual(checked.count("--lora-scaled"), 1)

    def test_legacy_provider_flags_keep_existing_behavior_and_conflicts_block_commands(self):
        legacy = {"--lora": "legacy.gguf", "--lora-init-without-apply": True,
                  "--steering-addition": "direction.gguf:0.5"}
        settings = DEFAULTS | {"provider_options": legacy}
        validated = validate_settings(settings)
        self.assertEqual(validated["provider_options"], legacy)
        command = build_command(settings)
        tail = command[-3:]
        self.assertEqual(tail, ["--lora=legacy.gguf", "--lora-init-without-apply",
                                "--steering-addition=direction.gguf:0.5"])
        conflict = settings | {"lora_adapters": [{"path": str(Path(tempfile.gettempdir()) / "a.gguf"), "scale": 1, "kind": "lora"}]}
        validated = validate_settings(conflict)
        self.assertEqual(len(validated["lora_adapters"]), 1)
        self.assertEqual(validated["provider_options"], legacy)
        with self.assertRaises(ValueError) as caught:
            build_command(conflict)
        message = str(caught.exception)
        for flag in legacy:
            self.assertIn(flag, message)
        # A conflict still keeps the preset readable and its legacy-only command intact when rows are removed.
        self.assertIn("--lora=legacy.gguf", build_command(conflict | {"lora_adapters": []}))


class PresetAdapterTest(unittest.TestCase):
    def test_older_documents_gain_adapter_defaults_without_rewrite_and_round_trip(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "launcher.json"
            document = new_document()
            document["presets"][0]["settings"].pop("lora_adapters")
            document["presets"][0]["settings"].pop("lora_init_without_apply")
            original = json.dumps(document).encode()
            path.write_bytes(original)
            loaded = load_document(path)
            values = resolved_settings(loaded)
            self.assertEqual(values["lora_adapters"], [])
            self.assertIs(values["lora_init_without_apply"], False)
            self.assertEqual(path.read_bytes(), original)

            rows = [
                {"path": adapter_path(root, "style.gguf"), "scale": 1, "kind": "lora"},
                {"path": adapter_path(root, "direction.gguf"), "scale": 0.5, "kind": "steering_addition"},
            ]
            settings = values | {"lora_adapters": rows, "lora_init_without_apply": True}
            saved = save_document(path, new_document(settings))
            restored = resolved_settings(load_document(path))
            self.assertEqual(restored["lora_adapters"], rows)
            self.assertIs(restored["lora_init_without_apply"], True)
            backup = export_presets(saved)
            self.assertEqual(backup["presets"][0]["settings"]["lora_adapters"], rows)
            self.assertIs(backup["presets"][0]["settings"]["lora_init_without_apply"], True)
            imported = import_presets(new_document(), {"revision": 0, "data": json.loads(json.dumps(backup))})
            self.assertEqual(resolved_settings(imported, imported["presets"][1]["id"])["lora_adapters"], rows)
            # launcher fields stay unchanged and adapter fields stay per-preset.
            self.assertFalse({"lora_adapters", "lora_init_without_apply"} & set(imported["launcher"]))

    def test_legacy_flags_survive_unselected_presets_and_conflicts_stay_editable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            path = root / "launcher.json"
            document = new_document()
            legacy_settings = {"provider_options": {"--lora": "old.gguf", "--lora-init-without-apply": True}}
            document = change_preset(document, {"revision": document["revision"], "action": "create",
                                                "name": "Legacy", "settings": DEFAULTS | legacy_settings})
            legacy_id = document["selected_preset"]
            conflict_settings = DEFAULTS | {
                "lora_adapters": [{"path": adapter_path(root, "new.gguf"), "scale": 0.5, "kind": "lora"}],
                "provider_options": {"--steering-addition": "old.gguf:0.5"},
            }
            # Add the mixed-source preset, then leave it selected so all presets validate together.
            document = change_preset(document, {"revision": document["revision"], "action": "create",
                                                "name": "Mixed", "settings": conflict_settings})
            mixed_id = document["selected_preset"]
            save_document(path, document)
            loaded = load_document(path)
            self.assertEqual(resolved_settings(loaded, legacy_id)["provider_options"], legacy_settings["provider_options"])
            self.assertEqual(resolved_settings(loaded, legacy_id)["lora_adapters"], [])
            self.assertEqual(resolved_settings(loaded, mixed_id)["lora_adapters"], conflict_settings["lora_adapters"])
            self.assertEqual(resolved_settings(loaded, mixed_id)["provider_options"], conflict_settings["provider_options"])
            backup = export_presets(loaded)
            imported = import_presets(new_document(), {"revision": 0, "data": json.loads(json.dumps(backup))})
            legacy_copy = next(p for p in imported["presets"] if p["name"] == "Legacy")
            self.assertEqual(resolved_settings(imported, legacy_copy["id"])["provider_options"],
                             legacy_settings["provider_options"])
            with self.assertRaisesRegex(ValueError, "--steering-addition"):
                build_command(resolved_settings(loaded, mixed_id))


class ExtensionAdapterHelpTest(unittest.TestCase):
    FULL_HELP = """Usage: gufo serve llm [OPTIONS]

Provider options:
      --lora <PATH>            Legacy adapter (hy4flash)
      --custom-flag <VALUE>    Custom value

Text adapters:
      --lora <PATH>                     Register text GGUF adapters at scale 1, in CSV order
      --lora-scaled <PATH:SCALE>        Register text GGUF adapters at their scales, in CSV order
      --steering-ablation <PATH:SCALE>  Register control-vector GGUFs
      --steering-addition <PATH:SCALE>  Register control-vector GGUFs
      --lora-init-without-apply         Register adapters with all default scales zero

General:
  -h, --help  Show help
"""
    PARTIAL_HELP = """Usage: gufo serve llm [OPTIONS]

Text adapters:
      --lora <PATH>              Register text GGUF adapters at scale 1
      --lora-scaled <PATH:SCALE> Register text GGUF adapters at their scales

Server:
      --port <N>  Port
"""
    OLDER_HELP = """Usage: gufo serve llm [OPTIONS]

Provider options:
      --custom-flag <VALUE>  Custom value

Server:
      --port <N>  Port
"""

    def setUp(self):
        extensions.clear_cache()
        self.addCleanup(extensions.clear_cache)

    def test_parse_text_adapter_section_and_exclude_adapter_flags_from_provider_options(self):
        parsed = extensions.parse_adapter_flags_help(self.FULL_HELP)
        self.assertEqual(parsed, ["--lora", "--lora-scaled", "--steering-ablation",
                                  "--steering-addition", "--lora-init-without-apply"])
        self.assertEqual(extensions.parse_adapter_flags_help(self.PARTIAL_HELP),
                         ["--lora", "--lora-scaled"])
        self.assertEqual(extensions.parse_adapter_flags_help(self.OLDER_HELP), [])
        self.assertEqual(extensions.parse_adapter_flags_help(""), [])
        provider_flags = [item["name"] for item in extensions.parse_provider_options_help(self.FULL_HELP)]
        self.assertEqual(provider_flags, ["--custom-flag"])

    def test_inspect_executable_caches_current_partial_older_and_unavailable_capabilities(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            exe = root / "gufo.exe"
            exe.write_bytes(b"binary")

            def inspect_for(help_text, help_code=0, help_error=None):
                def fake_run(cmd, **kwargs):
                    if "diagnose" in cmd:
                        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps({
                            "extensionApiVersion": "0.4", "builtExtensions": [], "excludedExtensions": [],
                            "providers": [], "sharedKeys": [],
                        }), stderr="")
                    if "serve" in cmd:
                        if help_error is not None:
                            raise help_error
                        return subprocess.CompletedProcess(cmd, help_code, stdout=help_text, stderr="")
                    raise AssertionError(f"Unexpected command {cmd}")

                with patch("tools.gui.extensions.subprocess.run", side_effect=fake_run) as mocked:
                    info = extensions.inspect_executable(str(exe), store_dir=root / "store", refresh=True)
                    self.assertEqual(mocked.call_count, 2)
                    self.assertEqual(info["adapter_flags"],
                                     extensions.parse_adapter_flags_help(help_text)
                                     if help_code == 0 and help_error is None else None)
                    # Cached inspection returns the same adapter capability without another subprocess.
                    self.assertEqual(extensions.inspect_executable(str(exe), store_dir=root / "store"), info)
                    self.assertEqual(mocked.call_count, 2)
                    return info

            self.assertEqual(inspect_for(self.FULL_HELP)["adapter_flags"],
                             ["--lora", "--lora-scaled", "--steering-ablation",
                              "--steering-addition", "--lora-init-without-apply"])
            self.assertEqual(inspect_for(self.PARTIAL_HELP)["adapter_flags"], ["--lora", "--lora-scaled"])
            self.assertEqual(inspect_for(self.OLDER_HELP)["adapter_flags"], [])
            self.assertIsNone(inspect_for(self.FULL_HELP, help_code=2)["adapter_flags"])
            self.assertIsNone(inspect_for(self.FULL_HELP, help_error=OSError("not runnable"))["adapter_flags"])
            missing = extensions.inspect_executable(str(root / "missing"), store_dir=root / "store")
            self.assertIsNone(missing["adapter_flags"])


class FakeAdapterServer:
    """Small local HTTP server used to exercise ProcessManager adapter traffic."""

    def __init__(self, handler):
        self.requests = []
        self.handler = handler
        server = self

        class RequestHandler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def _send(self, status, payload):
                raw = payload if isinstance(payload, bytes) else json.dumps(payload).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _handle(self, method):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                server.requests.append((method, self.path, body))
                result = server.handler(method, self.path, body)
                time.sleep(getattr(server, "delay", 0))
                status, payload = result
                try:
                    self._send(status, payload)
                except OSError:
                    pass

            def do_GET(self):
                self._handle("GET")

            def do_POST(self):
                self._handle("POST")

        self.httpd = HTTPServer(("127.0.0.1", 0), RequestHandler)
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class AdapterProcessTest(unittest.TestCase):
    def make_manager(self, base_path="/v1"):
        manager = ProcessManager()
        child = subprocess.Popen([PYTHON, "-c", "import time; time.sleep(60)"],
                                 stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                 stderr=subprocess.DEVNULL)
        manager.process = child
        manager.state = "ready"
        manager.base_url = f"http://127.0.0.1:{self.server.port}{base_path}"
        self.addCleanup(lambda: (child.terminate(), child.wait(timeout=5)))
        return manager

    def setUp(self):
        self.server = FakeAdapterServer(lambda method, path, body: (200, []))
        self.addCleanup(self.server.close)

    def test_requests_use_root_lora_adapters_url_bypass_proxy_and_validate_listing(self):
        listing = [
            {"id": 0, "path": "C:\\models\\style.gguf", "scale": 0, "task_name": "task",
             "prompt_prefix": "prefix"},
            {"id": 1, "path": "C:\\models\\direction.gguf", "scale": 0.5,
             "steering": "addition", "task_name": "t2"},
            {"id": 2, "path": "/models/ablation.gguf", "scale": 2, "steering": "ablation"},
        ]
        self.server.handler = lambda method, path, body: (200, listing if method == "GET" else {"success": True})
        manager = self.make_manager()
        self.server.requests.clear()
        with patch.dict(os.environ, {"HTTP_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:1",
                                     "http_proxy": "http://127.0.0.1:1"}):
            rows = manager.get_lora_adapters(manager.process.pid)
        self.assertEqual(rows, [
            {"id": 0, "path": "C:\\models\\style.gguf", "scale": 0},
            {"id": 1, "path": "C:\\models\\direction.gguf", "scale": 0.5, "steering": "addition"},
            {"id": 2, "path": "/models/ablation.gguf", "scale": 2, "steering": "ablation"},
        ])
        self.assertEqual([req[:2] for req in self.server.requests], [("GET", "/lora-adapters")])
        self.assertEqual(manager.get_lora_adapters(manager.process.pid), rows)
        self.assertEqual([req[:2] for req in self.server.requests][-1], ("GET", "/lora-adapters"))
        self.server.handler = lambda method, path, body: (200, [])
        self.assertEqual(manager.get_lora_adapters(manager.process.pid), [])
        self.server.handler = lambda method, path, body: (200, {"not": "a list"})
        with self.assertRaises(AdapterRequestError) as caught:
            manager.get_lora_adapters(manager.process.pid)
        self.assertEqual(caught.exception.status, 502)
        for invalid in (
            [{"id": True, "path": "/a.gguf", "scale": 1}],
            [{"id": 0, "path": "", "scale": 1}],
            [{"id": 0, "path": "/a.gguf"}],
            [{"id": 0, "path": "/a.gguf", "scale": True}],
            [{"id": 0, "path": "/a.gguf", "scale": 1, "steering": "other"}],
            [{"id": 0, "path": "/a.gguf", "scale": 1}, {"id": 0, "path": "/b.gguf", "scale": 1}],
        ):
            with self.subTest(invalid=invalid), self.assertRaises(AdapterRequestError):
                normalize_lora_listing(invalid)

    def test_oversized_responses_cannot_be_accepted_as_complete_json(self):
        manager = self.make_manager()
        pid = manager.process.pid
        for method, limit, prefix in (("GET", ADAPTER_READ_LIMIT, b"[]"),
                                      ("POST", ADAPTER_ERROR_READ_LIMIT, b'{"success":true}')):
            with self.subTest(method=method):
                payload = prefix.ljust(limit, b" ") + b"!"
                self.server.handler = lambda method, path, body: (200, payload)
                with self.assertRaises(AdapterRequestError) as caught:
                    if method == "GET":
                        manager.get_lora_adapters(pid)
                    else:
                        manager.post_lora_adapters(pid, [])
                self.assertEqual(caught.exception.status, 502)

    def test_post_forwards_array_surface_upstream_400_and_rejects_stale_process(self):
        self.server.handler = lambda method, path, body: (200, {"success": True})
        manager = self.make_manager()
        pid = manager.process.pid
        self.server.requests.clear()
        self.assertEqual(manager.post_lora_adapters(pid, [{"id": 0, "scale": 0.5}, {"id": 1, "scale": 0.8}]),
                         {"success": True})
        method, path, body = self.server.requests[-1]
        self.assertEqual((method, path), ("POST", "/lora-adapters"))
        self.assertEqual(json.loads(body), [{"id": 0, "scale": 0.5}, {"id": 1, "scale": 0.8}])
        self.server.handler = lambda method, path, body: (200, {"success": True})
        self.assertEqual(manager.post_lora_adapters(pid, []), {"success": True})
        self.assertEqual(json.loads(self.server.requests[-1][2]), [])

        # Gufo's HTTP 400 message is surfaced exactly.
        self.server.handler = lambda method, path, body: (400, {
            "error": {"message": "unknown adapter ID 4", "type": "invalid_request_error", "code": "invalid_request"}
        })
        with self.assertRaises(AdapterRequestError) as caught:
            manager.post_lora_adapters(pid, [{"id": 4, "scale": 0.5}])
        self.assertEqual((caught.exception.status, caught.exception.message), (400, "unknown adapter ID 4"))

        # A missing endpoint is a 404 for GET, and a timeout is a 504.
        self.server.handler = lambda method, path, body: (404, {"error": "not found"})
        with self.assertRaises(AdapterRequestError) as caught:
            manager.get_lora_adapters(pid)
        self.assertEqual(caught.exception.status, 404)
        self.server.handler = lambda method, path, body: (200, [])
        self.server.delay = 0.4
        with patch("tools.gui.launcher_process.ADAPTER_REQUEST_TIMEOUT", 0.08):
            with self.assertRaises(AdapterRequestError) as caught:
                manager.get_lora_adapters(pid)
        self.assertEqual(caught.exception.status, 504)
        self.server.delay = 0
        self.server.handler = lambda method, path, body: (200, [])

        # A stopped/loading process or another PID is rejected before any network request.
        before = len(self.server.requests)
        manager.state = "loading"
        with self.assertRaises(AdapterRequestError) as caught:
            manager.get_lora_adapters(pid)
        self.assertEqual(caught.exception.status, 409)
        manager.state = "ready"
        with self.assertRaises(AdapterRequestError) as caught:
            manager.post_lora_adapters(pid + 1, [])
        self.assertEqual(caught.exception.status, 409)
        self.assertEqual(len(self.server.requests), before)

    def test_real_watch_loop_makes_no_adapter_requests_or_status_payload(self):
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "requests.log"
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                port = listener.getsockname()[1]
            child_code = (
                "import json, sys, time\n"
                f"log = {str(log)!r}\n"
                "from http.server import BaseHTTPRequestHandler, HTTPServer\n"
                "class H(BaseHTTPRequestHandler):\n"
                "    def log_message(self, *args): pass\n"
                "    def do_GET(self):\n"
                "        with open(log, 'a') as stream: stream.write(self.path + '\\n')\n"
                "        if self.path == '/ready':\n"
                "            body = json.dumps({'status': 'ready', 'model': 'fixture'}).encode()\n"
                "        elif self.path == '/metrics':\n"
                "            body = ('llamacpp:prompt_tokens_seconds 1\\n'\n"
                "                    'llamacpp:predicted_tokens_seconds 1\\n'\n"
                "                    'llamacpp:prompt_tokens_total 0\\n'\n"
                "                    'llamacpp:tokens_predicted_total 0\\n').encode()\n"
                "        else:\n"
                "            self.send_response(404); self.end_headers(); return\n"
                "        self.send_response(200); self.end_headers(); self.wfile.write(body)\n"
                "HTTPServer(('127.0.0.1', int(sys.argv[1])), H).serve_forever()\n"
            )
            manager = ProcessManager()
            self.addCleanup(manager.stop)
            manager.start([PYTHON, "-u", "-c", child_code, str(port)], port, "fixture")
            deadline = time.monotonic() + 8
            while manager.snapshot()["state"] != "ready" and time.monotonic() < deadline:
                time.sleep(0.05)
            self.assertEqual(manager.snapshot()["state"], "ready")
            time.sleep(1.1)
            snapshot = manager.snapshot()
            self.assertNotIn("adapters", snapshot)
            self.assertNotIn("lora_adapters", snapshot)
            manager.stop()
            paths = log.read_text(encoding="utf-8").splitlines()
            self.assertTrue(paths)
            self.assertNotIn("/lora-adapters", paths)

    def test_watch_loop_makes_no_adapter_requests_and_status_has_no_adapter_payload(self):
        self.server.handler = lambda method, path, body: (200, [])
        manager = self.make_manager()
        self.server.requests.clear()
        manager.get_lora_adapters(manager.process.pid)
        self.assertEqual(len(self.server.requests), 1)
        # No background timer exists on ProcessManager itself.
        snapshot = manager.snapshot()
        self.assertNotIn("adapters", snapshot)
        self.assertNotIn("lora_adapters", snapshot)


class AdapterServerRouteTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.manager = Mock(spec=ProcessManager)
        self.manager.snapshot.return_value = {"state": "ready", "pid": 1234}
        self.exiting = threading.Event()
        self.app = create_app(self.root / "settings.json", self.manager, self.exiting)
        self.client = self.app.test_client()
        page = self.client.get("/")
        token = re.search(r'name="gufo-token" content="([^"]+)"', page.text).group(1)
        self.headers = {"X-Gufo-Token": token}

    def test_live_routes_enforce_token_origin_pid_validation_and_stale_processes(self):
        for method, path in (("get", "/api/lora-adapters?pid=1234"), ("post", "/api/lora-adapters")):
            for headers in ({}, self.headers | {"Origin": "https://evil.example"},
                            {"X-Gufo-Token": "stale"}):
                with self.subTest(method=method, headers=headers):
                    response = getattr(self.client, method)(path, headers=headers)
                    self.assertEqual(response.status_code, 403)
        for query in ("", "pid=", "pid=0", "pid=-1", "pid=abc", "pid=1.5", "pid=%2B1"):
            with self.subTest(query=query):
                response = self.client.get(f"/api/lora-adapters?{query}", headers=self.headers)
                self.assertEqual(response.status_code, 400)
        self.assertEqual(self.client.get("/api/lora-adapters?pid=999", headers=self.headers).status_code, 409)
        self.manager.snapshot.return_value = {"state": "loading", "pid": 1234}
        self.assertEqual(self.client.get("/api/lora-adapters?pid=1234", headers=self.headers).status_code, 409)
        self.manager.snapshot.return_value = {"state": "ready", "pid": 1234}
        post = self.client.post("/api/lora-adapters", json={"pid": 999, "adapters": []}, headers=self.headers)
        self.assertEqual(post.status_code, 409)
        self.manager.post_lora_adapters.assert_not_called()

    def test_get_returns_pid_rows_404_empty_and_timeout_errors(self):
        rows = [{"id": 0, "path": "/models/style.gguf", "scale": 0}]
        self.manager.get_lora_adapters.return_value = rows
        response = self.client.get("/api/lora-adapters?pid=1234", headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, {"pid": 1234, "adapters": rows})
        self.manager.get_lora_adapters.assert_called_once_with(1234)
        self.manager.get_lora_adapters.return_value = []
        empty = self.client.get("/api/lora-adapters?pid=1234", headers=self.headers)
        self.assertEqual(empty.status_code, 200)
        self.assertEqual(empty.json, {"pid": 1234, "adapters": []})
        for status, message in ((404, ""), (504, "timed out")):
            self.manager.get_lora_adapters.side_effect = AdapterRequestError(message or "not found", status)
            failed = self.client.get("/api/lora-adapters?pid=1234", headers=self.headers)
            self.assertEqual(failed.status_code, status)
            self.assertIn("error", failed.json)
        self.manager.get_lora_adapters.side_effect = None

    def test_post_requires_explicit_valid_unique_entries_and_forwards_only_the_array(self):
        invalid_payloads = (
            {}, [], {"pid": 1234}, {"adapters": []}, {"pid": 1234, "adapters": None},
            {"pid": 1234, "adapters": {}}, {"pid": 1234, "adapters": "[]"},
            {"pid": True, "adapters": []}, {"pid": 0, "adapters": []}, {"pid": -1, "adapters": []},
            {"pid": 1.5, "adapters": []}, {"pid": 1234, "adapters": [], "extra": 1},
            {"pid": 1234, "adapters": [None]}, {"pid": 1234, "adapters": [{"scale": 1}]},
            {"pid": 1234, "adapters": [{"id": 0}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": 1, "steering": "addition"}]},
            {"pid": 1234, "adapters": [{"id": True, "scale": 1}]},
            {"pid": 1234, "adapters": [{"id": -1, "scale": 1}]},
            {"pid": 1234, "adapters": [{"id": 1.5, "scale": 1}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": True}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": "0.5"}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": None}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": 1e40}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": 1e-50}]},
            {"pid": 1234, "adapters": [{"id": 0, "scale": 1}, {"id": 0, "scale": 2}]},
        )
        for payload in invalid_payloads:
            with self.subTest(payload=payload):
                response = self.client.post("/api/lora-adapters", json=payload, headers=self.headers)
                self.assertEqual(response.status_code, 400)
        self.manager.post_lora_adapters.assert_not_called()
        # Missing adapters is never treated as a reset.
        self.assertEqual(self.client.post("/api/lora-adapters", json={"pid": 1234},
                                          headers=self.headers).status_code, 400)
        self.manager.post_lora_adapters.assert_not_called()

        self.manager.post_lora_adapters.return_value = {"success": True}
        reset = self.client.post("/api/lora-adapters", json={"pid": 1234, "adapters": []},
                                 headers=self.headers)
        self.assertEqual(reset.status_code, 200)
        self.assertEqual(reset.json, {"success": True})
        self.manager.post_lora_adapters.assert_called_once_with(1234, [])
        self.manager.post_lora_adapters.reset_mock()
        updates = [{"id": 0, "scale": 0.5}, {"id": 2, "scale": -1.0}]
        applied = self.client.post("/api/lora-adapters", json={"pid": 1234, "adapters": updates},
                                   headers=self.headers)
        self.assertEqual(applied.status_code, 200)
        self.assertEqual(applied.json, {"success": True})
        self.manager.post_lora_adapters.assert_called_once_with(1234, updates)
        self.manager.post_lora_adapters.side_effect = AdapterRequestError("unknown adapter ID 4", 400)
        rejected = self.client.post("/api/lora-adapters",
                                    json={"pid": 1234, "adapters": [{"id": 4, "scale": 1}]},
                                    headers=self.headers)
        self.assertEqual(rejected.status_code, 400)
        self.assertEqual(rejected.json, {"error": "unknown adapter ID 4"})

    def test_oversized_utf8_requests_return_413_with_operation_and_limit_and_export_warns(self):
        def body(payload):
            return json.dumps(payload, ensure_ascii=False).encode("utf-8")

        large = "/" + ("你" * 12000)
        cases = (
            ("/api/preview", {"models_dir": large}, "Preview request", "32 KiB (32768 bytes)"),
            ("/api/start", {"settings": {"models_dir": large}, "preset_id": "default"},
             "Start request", "32 KiB (32768 bytes)"),
            ("/api/presets", {"action": "save", "id": "default", "revision": 0,
                              "settings": {"models_dir": large}}, "Save request", "32 KiB (32768 bytes)"),
        )
        for path, payload, operation, limit in cases:
            raw = body(payload)
            self.assertGreater(len(raw), REQUEST_MAX_BYTES)
            self.assertLess(len(raw.decode("utf-8")), REQUEST_MAX_BYTES)
            response = self.client.post(path, data=raw, content_type="application/json", headers=self.headers)
            with self.subTest(path=path):
                self.assertEqual(response.status_code, 413)
                self.assertIn(operation, response.json["error"])
                self.assertIn(limit, response.json["error"])
        import_raw = body({"revision": 0, "data": {"padding": "你" * 400000}})
        self.assertGreater(len(import_raw), IMPORT_MAX_BYTES)
        self.assertLess(len(import_raw.decode("utf-8")), IMPORT_MAX_BYTES)
        oversized_import = self.client.post("/api/presets/import", data=import_raw,
                                            content_type="application/json", headers=self.headers)
        self.assertEqual(oversized_import.status_code, 413)
        self.assertIn("Preset import request", oversized_import.json["error"])
        self.assertIn("1 MiB (1048576 bytes)", oversized_import.json["error"])
        # The HTTP server's transport limit admits an exactly 1 MiB import body and
        # lets Flask return the clear 413 message just above the import limit.
        server = create_http_server(self.app, 0)
        self.addCleanup(server.close)
        threading.Thread(target=server.run, daemon=True).start()
        self.addCleanup(server.task_dispatcher.shutdown)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        base_import = json.dumps({"data": {"padding": ""}, "revision": 0},
                                 separators=(",", ":")).encode()
        padding = IMPORT_MAX_BYTES - len(base_import)
        exact_bytes = (b'{"data":{"padding":"' + b"x" * padding + b'"},"revision":0}')
        self.assertEqual(len(exact_bytes), IMPORT_MAX_BYTES)
        exact_req = urllib.request.Request(f"http://127.0.0.1:{server.effective_port}/api/presets/import",
                                           data=exact_bytes,
                                           headers=self.headers | {"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as rejected_exact:
            opener.open(exact_req, timeout=5)
        with rejected_exact.exception:
            self.assertEqual(rejected_exact.exception.code, 400)
            self.assertIn("not a Gufo preset backup", json.loads(rejected_exact.exception.read())["error"])
        over_bytes = exact_bytes + b" "
        over_req = urllib.request.Request(f"http://127.0.0.1:{server.effective_port}/api/presets/import",
                                         data=over_bytes,
                                         headers=self.headers | {"Content-Type": "application/json"})
        with self.assertRaises(urllib.error.HTTPError) as rejected_over:
            opener.open(over_req, timeout=5)
        with rejected_over.exception:
            self.assertEqual(rejected_over.exception.code, 413)
            self.assertIn("Preset import request", json.loads(rejected_over.exception.read())["error"])
        # A UTF-8 body above the ordinary 32 KiB limit still reaches the import route.
        allowed_import = body({"revision": 0, "data": {"padding": "你" * 12000}})
        self.assertGreater(len(allowed_import), REQUEST_MAX_BYTES)
        self.assertLess(len(allowed_import), IMPORT_MAX_BYTES)
        accepted_route = self.client.post("/api/presets/import", data=allowed_import,
                                          content_type="application/json", headers=self.headers)
        self.assertEqual(accepted_route.status_code, 400)
        self.assertIn("not a Gufo preset backup", accepted_route.json["error"])

        # Export still downloads the backup but warns when its compact import request exceeds 1 MiB.
        padding_text = "你" * 400_000  # Below the character limit, above the byte limit.
        document = new_document(DEFAULTS | {"provider_options": {"--extension-padding": padding_text}})
        config = self.root / "large.json"
        save_document(config, document)
        with patch("tools.gui.server.inspect_executable", return_value={
            "available": False, "options": [], "extensions": [], "draft_options": {}, "adapter_flags": None,
        }):
            large_app = create_app(config, self.manager, self.exiting)
        large_client = large_app.test_client()
        token = re.search(r'name="gufo-token" content="([^"]+)"', large_client.get("/").text).group(1)
        exported = large_client.get("/api/presets/export", headers={"X-Gufo-Token": token})
        self.assertEqual(exported.status_code, 200)
        self.assertIn("X-Gufo-Export-Warning", exported.headers)
        self.assertIn("1 MiB", exported.headers["X-Gufo-Export-Warning"])
        self.assertEqual(exported.json["format"], "gufo-presets")
        self.assertEqual(exported.json["presets"][0]["settings"]["provider_options"]["--extension-padding"],
                         padding_text)
        small = self.client.get("/api/presets/export", headers=self.headers)
        self.assertEqual(small.status_code, 200)
        self.assertNotIn("X-Gufo-Export-Warning", small.headers)

    def test_preview_and_start_block_mixed_legacy_and_row_sources_by_name(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            exe, model = root / "gufo.exe", root / "main.gguf"
            exe.touch()
            model.write_bytes(b"GGUF")
            settings = DEFAULTS | {
                "executable": str(exe), "model": str(model),
                "lora_adapters": [{"path": str(root / "style.gguf"), "scale": 1, "kind": "lora"}],
                "provider_options": {"--lora": "old.gguf", "--lora-init-without-apply": True},
            }
            preview = self.client.post("/api/preview", json=settings, headers=self.headers)
            self.assertEqual(preview.status_code, 400)
            self.assertIn("--lora", preview.json["error"])
            self.assertIn("--lora-init-without-apply", preview.json["error"])
            started = self.client.post("/api/start", json={"settings": settings, "preset_id": "default"},
                                       headers=self.headers)
            self.assertEqual(started.status_code, 400)
            self.assertIn("--lora", started.json["error"])
            self.manager.start.assert_not_called()


if __name__ == "__main__":
    unittest.main()
