"""Local browser launcher. Run with python tools/gui/server.py."""

import argparse
import hmac
import json
import os
from pathlib import Path
import secrets
import shlex
import signal
import subprocess
import sys
import threading
import webbrowser

from flask import Flask, abort, jsonify, render_template, request, send_file
from werkzeug.exceptions import HTTPException

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.gui.command import build_command
from tools.gui.errors import LocalizedError, localized
from tools.gui.extension_manager import ExtensionJobManager, list_catalog, parse_extension_source, validate_extension_name
from tools.gui.extensions import clear_cache as clear_extensions_cache, inspect_executable
from tools.gui.files import browse_directory
from tools.gui.launcher_process import AdapterRequestError, ProcessManager
from tools.gui.models import MODEL_FAMILIES, SPECULATIVE_MODES
from tools.gui.presets import (change_preset, export_presets, find_preset, import_presets, load_document,
                               new_document, resolved_settings, save_document)
from tools.gui.settings import (ADAPTER_INACTIVE_FLAG, ADAPTER_KINDS, DEFAULTS, ROOT, html_bounds,
                                settings_path, validate_adapter_scale, validate_settings)
from tools.gui.setup_manager import RESTART_EXIT_CODE, SetupJobManager


# A backup of 100 presets exceeds the small default request limit.
REQUEST_MAX_BYTES = 32768
IMPORT_MAX_BYTES = 1024 * 1024


def _request_limit(operation, limit=REQUEST_MAX_BYTES):
    size = "1 MiB" if limit == IMPORT_MAX_BYTES else "32 KiB"
    return {"bytes": limit, "message": f"{operation} is too large. The limit is {size} ({limit} bytes)."}


REQUEST_LIMITS = {
    "preview": _request_limit("Preview request"),
    "start": _request_limit("Start request"),
    "presets": _request_limit("Save request"),
    "presets/import": _request_limit("Preset import request", IMPORT_MAX_BYTES),
}


def _validate_live_adapters(raw):
    if not isinstance(raw, list):
        raise ValueError("adapters: provide an array of scale updates.")
    normalized = []
    seen = set()
    for entry in raw:
        if not isinstance(entry, dict) or set(entry) != {"id", "scale"}:
            raise ValueError("adapters: each entry must contain only id and scale.")
        ident = entry["id"]
        if type(ident) is not int or ident < 0:
            raise ValueError("adapters: IDs must be nonnegative whole numbers.")
        if ident in seen:
            raise LocalizedError("adapters: duplicate ID {id}.", id=ident)
        seen.add(ident)
        scale = validate_adapter_scale(entry["scale"], localized("Adapter #{index} scale", index=ident))
        normalized.append({"id": ident, "scale": scale})
    return normalized


_BUSY_EXCLUSIONS = {
    ("extensions", "server"): "Stop the running Gufo server before managing extensions.",
    ("setup-execute", "server"): "Stop the running Gufo server before running setup or updates.",
    ("server", "extensions"): "Wait for the running extension task to finish or cancel it before starting Gufo.",
    ("setup-plan", "extensions"): "Wait for the running extension task to finish or cancel it before running setup or updates.",
    ("setup-execute", "extensions"): "Wait for the running extension task to finish or cancel it before running setup or updates.",
    ("server", "setup"): "Wait for the running setup task to finish or cancel it before starting Gufo.",
    ("extensions", "setup"): "Wait for the running setup task to finish or cancel it before managing extensions.",
}


def _json_body(*, allowed=None, required=None, allow_empty=False, silent=True, error="Invalid request."):
    payload = request.get_json(silent=silent)
    if payload is None and allow_empty:
        payload = {}
    if not isinstance(payload, dict):
        raise ValueError(error)
    keys = set(payload)
    if allowed is not None and keys - allowed:
        raise ValueError(error)
    if required is not None and not required.issubset(keys):
        raise ValueError(error)
    return payload


class AppState:
    """Mutable launcher state and locks for one Flask app instance.

    Lock acquisition order (never invert):
        action_lock -> status_lock -> manager.lifecycle_lock -> manager.lock
    """

    def __init__(self, config_path, manager, exit_event, ui_port, extension_manager, setup_manager):
        self.config_path = config_path
        self.manager = manager
        self.exit_event = exit_event
        self.ui_port = ui_port
        self.token = secrets.token_urlsafe(32)
        self.action_lock = threading.Lock()
        # Pairs each snapshot with its launch record; Stop does not hold it, so
        # status keeps reporting "stopping" while the engine releases GPU memory.
        self.status_lock = threading.Lock()
        self.shutting_down = False
        self.running = None
        self.ext_manager = extension_manager if extension_manager is not None else ExtensionJobManager()
        self.setup_mgr = setup_manager if setup_manager is not None else SetupJobManager(
            on_engine_updated=clear_extensions_cache
        )
        try:
            self.document = load_document(config_path)
            self.load_error = ""
            self.load_error_i18n = None
        except (ValueError, OSError) as exc:
            self.document = new_document()
            self.load_error = str(exc)
            self.load_error_i18n = exc.to_i18n() if isinstance(exc, LocalizedError) else None

    def resolve_extension_executable(self, payload, *, locked=False):
        if "executable" in payload:
            executable = payload["executable"]
            if not isinstance(executable, str) or any(ord(c) < 32 for c in executable):
                raise LocalizedError("{field}: enter a single line of text.", field="executable")
            executable = executable.strip()
            if executable and not Path(executable).expanduser().is_absolute():
                raise LocalizedError("{field}: use a full filesystem path.", field="executable")
            return executable
        if locked:
            return resolved_settings(self.document)["executable"]
        with self.action_lock:
            return resolved_settings(self.document)["executable"]

    def server_is_active(self):
        snapshot = self.manager.snapshot()
        return snapshot.get("pid") is not None or snapshot.get("state") in ("loading", "ready", "stopping")

    def assert_idle_for(self, target):
        for resource, is_busy in (
            ("server", self.server_is_active),
            ("extensions", self.ext_manager.is_running),
            ("setup", self.setup_mgr.is_running),
        ):
            message = _BUSY_EXCLUSIONS.get((target, resource))
            if message and is_busy():
                raise ValueError(message)

    def require_ready_pid(self, pid):
        snapshot = self.manager.snapshot()
        if snapshot.get("state") != "ready" or snapshot.get("pid") != pid:
            abort(409, "The running Gufo server changed. Refresh the server state and try again.")


def create_app(config_path, manager, exit_event, ui_port=8090, extension_manager=None, setup_manager=None):
    app = Flask(__name__)
    app.config.update(MAX_CONTENT_LENGTH=REQUEST_MAX_BYTES, TRUSTED_HOSTS=["127.0.0.1", "localhost"])
    state = AppState(config_path, manager, exit_event, ui_port, extension_manager, setup_manager)

    @app.before_request
    def local_requests_only():
        origin = request.headers.get("Origin")
        if origin and origin != request.host_url.rstrip("/"):
            abort(403, "Open the launcher directly on localhost.")
        if request.path.startswith("/api/"):
            if not hmac.compare_digest(request.headers.get("X-Gufo-Token", ""), state.token):
                abort(403, "Reload the launcher page to reconnect.")
            if state.shutting_down or state.exit_event.is_set():
                abort(503, "The launcher is shutting down.")

    @app.after_request
    def response_headers(response):
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; "
            "connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        )
        return response

    @app.errorhandler(ValueError)
    @app.errorhandler(OSError)
    def invalid_input(error):
        if isinstance(error, LocalizedError):
            return jsonify(error.to_payload()), 400
        return jsonify(error=str(error)), 400

    @app.errorhandler(HTTPException)
    def http_error(error):
        if error.code == 413:
            limit = REQUEST_LIMITS.get(request.path.removeprefix("/api/"), _request_limit("Request"))
            return jsonify(error=limit["message"]), 413
        return jsonify(error=error.description), error.code

    @app.get("/")
    def index():
        return render_template("index.html", token=state.token, request_limits=REQUEST_LIMITS,
                               adapter_kinds=ADAPTER_KINDS, inactive_flag=ADAPTER_INACTIVE_FLAG,
                               modes=SPECULATIVE_MODES, field_bounds=html_bounds)

    @app.get("/logo.jpg")
    def logo():
        # A small copy: the 2048px source is 2.4 MB, and responses are not cached.
        return send_file(ROOT / "assets/gufo-logo-192.jpg")

    @app.get("/api/settings")
    def settings():
        with state.action_lock:
            current = resolved_settings(state.document)
            return jsonify(document=state.document, settings=current, defaults=DEFAULTS,
                           families=MODEL_FAMILIES, modes=SPECULATIVE_MODES,
                           extensions=inspect_executable(current["executable"]),
                           setup=state.setup_mgr.summary_for_settings(current["executable"]),
                           path=str(state.config_path), warning=state.load_error,
                           warning_i18n=state.load_error_i18n,
                           saved=state.config_path.exists() and not state.load_error, home=str(Path.home()))

    @app.post("/api/extensions")
    def extensions():
        payload = _json_body(allowed={"executable", "refresh"}, allow_empty=True,
                             error="Invalid extension inspection request.")
        refresh = payload.get("refresh", False)
        if type(refresh) is not bool:
            raise LocalizedError("{field}: expected a checkbox value.", field="refresh")
        executable = state.resolve_extension_executable(payload)
        return jsonify(inspect_executable(executable, refresh=refresh))

    @app.post("/api/extensions/catalog")
    def extensions_catalog():
        payload = _json_body(allowed={"executable"}, allow_empty=True,
                             error="Invalid extension catalog request.")
        executable = state.resolve_extension_executable(payload)
        return jsonify(list_catalog(executable))

    @app.get("/api/extensions/job")
    def extensions_job():
        return jsonify(state.ext_manager.snapshot())

    @app.post("/api/extensions/install")
    def extensions_install():
        with state.action_lock:
            state.assert_idle_for("extensions")
            payload = _json_body(allowed={"executable", "source", "replace_builtin", "confirmed"},
                                 error="Invalid extension install request.")
            parsed = parse_extension_source(payload.get("source"))
            replace_builtin = payload.get("replace_builtin", False)
            confirmed = payload.get("confirmed", False)
            if type(replace_builtin) is not bool or type(confirmed) is not bool:
                raise ValueError("Expected a checkbox value.")
            if not parsed["trusted"] and not confirmed:
                raise ValueError("Confirm that you trust this unreviewed extension source before installing.")
            executable = state.resolve_extension_executable(payload, locked=True)
            args = ["install", parsed["source"]]
            if replace_builtin:
                args.append("--replace-builtin")
            if not parsed["trusted"]:
                args.append("--yes")
            return jsonify(state.ext_manager.start(executable, "install", args, target=parsed["source"]))

    @app.post("/api/extensions/update")
    def extensions_update():
        with state.action_lock:
            state.assert_idle_for("extensions")
            payload = _json_body(allowed={"executable", "name"}, allow_empty=True,
                                 error="Invalid extension update request.")
            executable = state.resolve_extension_executable(payload, locked=True)
            name = payload.get("name")
            args = ["update"]
            target = "all"
            if name is not None and name != "":
                target = validate_extension_name(name)
                args.append(target)
            return jsonify(state.ext_manager.start(executable, "update", args, target=target))

    @app.post("/api/extensions/remove")
    def extensions_remove():
        with state.action_lock:
            state.assert_idle_for("extensions")
            payload = _json_body(allowed={"executable", "name"},
                                 error="Invalid extension remove request.")
            name = validate_extension_name(payload.get("name"))
            executable = state.resolve_extension_executable(payload, locked=True)
            return jsonify(state.ext_manager.start(executable, "remove", ["remove", name], target=name))

    @app.post("/api/extensions/cancel")
    def extensions_cancel():
        return jsonify(state.ext_manager.cancel())

    @app.get("/api/setup/status")
    def setup_status():
        return jsonify(state.setup_mgr.status())

    @app.post("/api/setup/gui-check")
    def setup_gui_check():
        _json_body(allowed=set(), allow_empty=True, error="Invalid GUI update check request.")
        return jsonify(state.setup_mgr.check_gui_update())

    @app.post("/api/setup/options")
    def setup_save_options():
        with state.action_lock:
            if state.setup_mgr.is_running():
                raise ValueError("Wait for the current setup task to finish or cancel it before changing settings.")
            payload = request.get_json(silent=True)
            return jsonify(state.setup_mgr.save_options(payload))

    @app.post("/api/setup/plan")
    def setup_plan():
        with state.action_lock:
            state.assert_idle_for("setup-plan")
            payload = _json_body(allowed={"action", "options"}, error="Invalid setup inspection request.")
            return jsonify(state.setup_mgr.start_plan(payload.get("action"), payload.get("options")))

    @app.post("/api/setup/execute")
    def setup_execute():
        with state.action_lock:
            state.assert_idle_for("setup-execute")
            payload = _json_body(allowed={"action", "confirmed", "elevation"},
                                 error="Invalid setup execution request.")
            confirmed = payload.get("confirmed", False)
            if type(confirmed) is not bool:
                raise ValueError("Expected a checkbox value.")
            elevation = payload.get("elevation", "")
            if not isinstance(elevation, str):
                raise ValueError("Unsupported elevation mode.")
            return jsonify(state.setup_mgr.start_execute(
                payload.get("action"), confirmed=confirmed, elevation=elevation
            ))

    @app.get("/api/setup/job")
    def setup_job():
        return jsonify(state.setup_mgr.snapshot(after=request.args.get("after", 0)))

    @app.post("/api/setup/cancel")
    def setup_cancel():
        return jsonify(state.setup_mgr.cancel())

    @app.get("/api/setup/logs")
    def setup_logs():
        return jsonify(state.setup_mgr.read_logs(request.args.get("file", "")))

    @app.post("/api/presets")
    def save():
        with state.action_lock:
            state.document = save_document(state.config_path, change_preset(state.document, request.get_json()))
            state.load_error = ""
            state.load_error_i18n = None
            return jsonify(document=state.document)

    @app.get("/api/presets/export")
    def export():
        with state.action_lock:
            backup = export_presets(state.document)
            compact = json.dumps({"data": backup, "revision": state.document["revision"]},
                                 separators=(",", ":"), ensure_ascii=False).encode("utf-8")
            response = jsonify(backup)
            if len(compact) > IMPORT_MAX_BYTES:
                response.headers["X-Gufo-Export-Warning"] = (
                    "This backup is too large to import in one request (over 1 MiB). "
                    "The download itself is complete."
                )
            return response

    @app.post("/api/presets/import")
    def import_backup():
        request.max_content_length = IMPORT_MAX_BYTES
        with state.action_lock:
            added = import_presets(state.document, request.get_json())
            count = len(added["presets"]) - len(state.document["presets"])
            state.document = save_document(state.config_path, added)
            state.load_error = ""
            state.load_error_i18n = None
            return jsonify(document=state.document, imported=count)

    @app.get("/api/browse")
    def browse():
        return jsonify(browse_directory(request.args.get("path", ""), request.args.get("kind", "gguf")))

    @app.post("/api/preview")
    def preview():
        payload = request.get_json()
        values = validate_settings(payload)
        command = build_command(values, extension_info=inspect_executable(values["executable"]))
        display = subprocess.list2cmdline(command) if os.name == "nt" else shlex.join(command)
        return jsonify(command=display)

    @app.get("/api/lora-adapters")
    def lora_adapters():
        raw_pid = request.args.get("pid", "")
        if not raw_pid or not raw_pid.isascii() or not raw_pid.isdigit() or int(raw_pid) <= 0:
            raise ValueError("pid: provide the running Gufo server's positive PID.")
        pid = int(raw_pid)
        with state.action_lock:
            state.require_ready_pid(pid)
            try:
                rows = state.manager.get_lora_adapters(pid)
            except AdapterRequestError as exc:
                return jsonify(exc.to_payload()), exc.status
            return jsonify(pid=pid, adapters=rows)

    @app.post("/api/lora-adapters")
    def update_lora_adapters():
        payload = _json_body(
            allowed={"pid", "adapters"}, required={"pid", "adapters"},
            error="Provide the running Gufo server's PID and an explicit adapters array.",
        )
        pid = payload["pid"]
        if type(pid) is not int or pid <= 0:
            raise ValueError("pid: provide a positive whole number.")
        adapters = _validate_live_adapters(payload["adapters"])
        with state.action_lock:
            state.require_ready_pid(pid)
            try:
                acknowledgement = state.manager.post_lora_adapters(pid, adapters)
            except AdapterRequestError as exc:
                return jsonify(exc.to_payload()), exc.status
            return jsonify(acknowledgement)

    @app.get("/api/status")
    def status():
        ext_running = state.ext_manager.is_running()
        with state.status_lock:
            return jsonify(state.manager.snapshot() | {"running": state.running, "extensions_running": ext_running})

    @app.post("/api/start")
    def start():
        with state.action_lock:
            if state.shutting_down or state.exit_event.is_set():
                abort(503, "The launcher is shutting down.")
            state.assert_idle_for("server")
            payload = _json_body(
                allowed={"settings", "preset_id"}, required={"settings", "preset_id"},
                silent=False, error="Provide launch settings and the selected preset.",
            )
            preset = find_preset(state.document, payload["preset_id"])
            values = validate_settings(payload["settings"])
            if values["port"] == state.ui_port:
                raise ValueError("The Gufo API and launcher need different ports (defaults: 8080 and 8090).")
            command = build_command(values, check_files=True,
                                    extension_info=inspect_executable(values["executable"]))
            launch = {"preset_id": preset["id"], "preset_name": preset["name"],
                      "modified": values != resolved_settings(state.document, preset["id"]),
                      "settings": values}
            with state.status_lock:
                snapshot = state.manager.start(command, values["port"], values["served_model_name"], host=values["host"])
                state.running = launch
            return jsonify(snapshot | {"running": state.running})

    @app.post("/api/stop")
    def stop():
        with state.action_lock:
            return jsonify(state.manager.stop() | {"running": state.running})

    @app.post("/api/exit")
    def exit_launcher():
        with state.action_lock:
            state.setup_mgr.cancel()
            state.ext_manager.cancel()
            stopped = state.manager.stop()
            if stopped["state"] != "stopped":
                message = stopped.get("error") or "Gufo is still running; try Stop again."
                if stopped.get("error_i18n"):
                    return jsonify({"error": message, **stopped["error_i18n"]}), 503
                abort(503, message)
            state.shutting_down = True
            # Allow the acknowledgement to reach the browser before closing HTTP.
            threading.Timer(0.3, state.exit_event.set).start()
            return jsonify(stopped=True)

    return app


def create_http_server(app, port):
    from waitress import create_server

    # Keep waitress's transport cap above both Flask limits so over-limit
    # requests reach the operation-specific 413 response, and bodies up to
    # exactly 1 MiB are admitted to the import route.
    return create_server(app, host="127.0.0.1", port=port, threads=4,
                         max_request_body_size=IMPORT_MAX_BYTES * 2,
                         clear_untrusted_proxy_headers=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8090, help="Launcher port (Gufo defaults to 8080)")
    parser.add_argument("--config", type=Path, default=settings_path(), help="Saved launcher settings file")
    parser.add_argument("--no-browser", action="store_true", help="Do not open the browser automatically")
    parser.add_argument("--open-setup", action="store_true", help="Open the browser directly to the Setup view")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be from 1 to 65535")
    manager, ext_manager, exiting, restarting = ProcessManager(), ExtensionJobManager(), threading.Event(), threading.Event()

    def request_restart():
        restarting.set()
        exiting.set()

    setup_manager = SetupJobManager(on_restart_requested=request_restart, on_engine_updated=clear_extensions_cache)
    app = create_app(args.config, manager, exiting, args.port,
                     extension_manager=ext_manager, setup_manager=setup_manager)
    try:
        server = create_http_server(app, args.port)
    except OSError as exc:
        parser.exit(1, f"Cannot open launcher port {args.port}: {exc}\n")
    signal.signal(signal.SIGINT, lambda *_: exiting.set())
    signal.signal(signal.SIGTERM, lambda *_: exiting.set())
    if hasattr(signal, "SIGHUP"):
        # Closing the terminal must still stop the owned engine on POSIX.
        signal.signal(signal.SIGHUP, lambda *_: exiting.set())
    url = f"http://127.0.0.1:{args.port}"
    open_url = f"{url}/?view=setup" if args.open_setup else url
    print(f"Gufo launcher: {url}\nSettings: {args.config}\nCtrl+C stops the launcher and its Gufo server.", flush=True)
    worker = threading.Thread(target=server.run, daemon=True)
    worker.start()
    try:
        if not args.no_browser:
            webbrowser.open(open_url)
        while worker.is_alive() and not exiting.wait(0.5):
            pass
    finally:
        exiting.set()
        setup_manager.cancel()
        ext_manager.cancel()
        manager.stop()
        server.task_dispatcher.shutdown()
        server.close()
    return RESTART_EXIT_CODE if restarting.is_set() else 0


if __name__ == "__main__":
    raise SystemExit(main())
