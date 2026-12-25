"""Own one Gufo child, drain its output, and report model readiness."""

from collections import deque
from http.client import HTTPException
import json
import math
from pathlib import Path
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request

from tools.gui.engine_props import fetch_props
from tools.gui.errors import LocalizedError, LocalizedText, localized
from tools.gui.settings import validate_adapter_scale
from tools.shared.process_tree import ProcessTree


ADAPTER_REQUEST_TIMEOUT = 2.0
ADAPTER_READ_LIMIT = 262144
ADAPTER_ERROR_READ_LIMIT = 16384


class AdapterRequestError(Exception):
    """An adapter status/update failure with the HTTP status the launcher should return."""

    def __init__(self, message, status=502, *, i18n=None):
        if isinstance(message, LocalizedText):
            i18n = message.to_dict()
            message = str(message)
        elif isinstance(message, LocalizedError):
            i18n = message.to_i18n()
            message = str(message)
        super().__init__(message)
        self.message = str(message)
        self.status = status
        self.i18n = i18n

    def to_payload(self):
        return {"error": self.message, **self.i18n} if self.i18n else {"error": self.message}


def parse_metrics(text):
    fields = {
        "llamacpp:prompt_tokens_seconds": "prefill_tps",
        "llamacpp:predicted_tokens_seconds": "generation_tps",
        "llamacpp:prompt_tokens_total": "prompt_tokens_total",
        "llamacpp:tokens_predicted_total": "generated_tokens_total",
    }
    required = set(fields.values())
    fields.update({
        "llamacpp:prompt_seconds_total": "prompt_seconds_total",
        "llamacpp:requests_processing": "requests_processing",
        "llamacpp:requests_deferred": "requests_deferred",
    })
    metrics = {}
    for line in text.splitlines():
        parts = line.split()
        if not parts or parts[0] not in fields:
            continue
        if len(parts) < 2:
            raise ValueError("Missing metric value")
        value = float(parts[1])
        if not math.isfinite(value) or value < 0:
            raise ValueError("Invalid metric value")
        if fields[parts[0]].startswith("requests_") and not value.is_integer():
            raise ValueError("Invalid request count")
        metrics[fields[parts[0]]] = value
    if not required.issubset(metrics):
        raise ValueError("Incomplete Gufo metrics")
    return metrics


def _local_http_opener():
    """Local probes must not inherit HTTP proxy settings from the user's shell."""
    return urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _is_timeout(error):
    if isinstance(error, (TimeoutError, socket.timeout)):
        return True
    reason = getattr(error, "reason", None)
    return isinstance(reason, (TimeoutError, socket.timeout))


def _upstream_error_message(raw):
    try:
        decoded = raw.decode("utf-8")
    except UnicodeDecodeError:
        return ""
    try:
        payload = json.loads(decoded)
    except ValueError:
        lines = decoded.strip().splitlines()
        return lines[0].strip() if lines else ""
    if not isinstance(payload, dict):
        return ""
    error = payload.get("error")
    if isinstance(error, str):
        return error.strip()
    if isinstance(error, dict):
        message = error.get("message")
        if isinstance(message, str):
            return message.strip()
    return ""


def _adapter_request(request):
    """Send one bounded local request, preserving Gufo's useful client errors."""
    writing = request.get_method() == "POST"
    limit = ADAPTER_ERROR_READ_LIMIT if writing else ADAPTER_READ_LIMIT
    try:
        with _local_http_opener().open(request, timeout=ADAPTER_REQUEST_TIMEOUT) as response:
            raw = response.read(limit + 1)
    except urllib.error.HTTPError as error:
        status = error.code
        with error:
            try:
                detail = _upstream_error_message(error.read(ADAPTER_ERROR_READ_LIMIT))
            except (OSError, HTTPException):
                detail = ""
        if not writing and status == 404:
            raise AdapterRequestError("Active text adapters are not available on this Gufo build.", 404) from None
        if writing and status == 400:
            raise AdapterRequestError(detail or "Gufo rejected the adapter scales.", 400) from None
        if detail:
            raise AdapterRequestError(detail) from None
        if writing:
            raise AdapterRequestError(localized("Gufo could not update text adapters (HTTP {status}).", status=status)) from None
        raise AdapterRequestError(localized("Gufo could not list text adapters (HTTP {status}).", status=status)) from None
    except (OSError, HTTPException) as error:
        if _is_timeout(error):
            message = ("Gufo did not respond while updating text adapter scales." if writing
                       else "Gufo did not respond while listing text adapters.")
            raise AdapterRequestError(message, 504) from None
        message = ("Could not reach Gufo to update text adapter scales." if writing
                   else "Could not reach Gufo to list text adapters.")
        raise AdapterRequestError(message) from None
    if len(raw) > limit:
        raise AdapterRequestError("Gufo returned too much text adapter data.")
    try:
        return json.loads(raw.decode("utf-8"))
    except ValueError:
        message = ("Gufo returned an invalid text adapter acknowledgment." if writing
                   else "Gufo returned an invalid text adapter list.")
        raise AdapterRequestError(message) from None


def normalize_lora_listing(payload):
    """Validate Gufo's GET /lora-adapters rows and drop task/prompt metadata."""
    if not isinstance(payload, list):
        raise AdapterRequestError("Gufo returned an invalid text adapter list.")
    rows = []
    seen = set()
    for item in payload:
        if not isinstance(item, dict):
            raise AdapterRequestError("Gufo returned an invalid text adapter entry.")
        ident = item.get("id")
        if type(ident) is not int or ident < 0 or ident in seen:
            raise AdapterRequestError("Gufo returned an invalid text adapter ID.")
        path = item.get("path")
        if not isinstance(path, str) or not path:
            raise AdapterRequestError("Gufo returned an invalid text adapter path.")
        if "scale" not in item:
            raise AdapterRequestError("Gufo returned a text adapter without a scale.")
        try:
            scale = validate_adapter_scale(item["scale"], "Adapter scale")
        except ValueError as exc:
            detail = exc.to_localized() if isinstance(exc, LocalizedError) else str(exc)
            raise AdapterRequestError(
                localized("Gufo returned an invalid text adapter scale: {detail}", detail=detail)
            ) from None
        row = {"id": ident, "path": path, "scale": scale}
        if "steering" in item:
            steering = item.get("steering")
            if steering not in ("ablation", "addition"):
                raise AdapterRequestError("Gufo returned an invalid steering adapter kind.")
            row["steering"] = steering
        seen.add(ident)
        rows.append(row)
    return rows


def add_live_rates(metrics, previous, elapsed):
    """Measure live throughput between polls; engine timing totals lag until completion."""
    live = "requests_processing" in metrics and "requests_deferred" in metrics
    continuous = (live and previous is not None and elapsed > 0
                  and all(metrics[key] >= previous[key]
                          for key in ("prompt_tokens_total", "generated_tokens_total")))
    for total, rate in (("prompt_tokens_total", "live_prefill_tps"),
                        ("generated_tokens_total", "live_generation_tps")):
        metrics[rate] = (metrics[total] - previous[total]) / elapsed if continuous else None
    return metrics if live else None


class ProcessManager:
    def __init__(self):
        self.lock = threading.RLock()
        self.lifecycle_lock = threading.Lock()
        self.process = None
        self.tree = None
        self.state = "stopped"
        self.error = ""
        self.error_i18n = None
        self.exit_code = None
        self.logs = deque(maxlen=300)
        self.command = []
        self.base_url = ""
        self.model_name = ""
        self.started_at = None
        self.metrics = None
        self.props = None

    @property
    def job(self):
        return self.tree.job if self.tree is not None else None

    def snapshot(self):
        with self.lock:
            return {"state": self.state, "error": self.error, "error_i18n": self.error_i18n,
                    "exit_code": self.exit_code,
                    "metrics": self.metrics if self.state == "ready" else None,
                    "props": self.props if self.state == "ready" else None,
                    "logs": list(self.logs), "command": list(self.command),
                    "base_url": self.base_url, "model_name": self.model_name,
                    "pid": self.process.pid if self.process and self.process.poll() is None else None,
                    "elapsed_seconds": int(time.monotonic() - self.started_at) if self.started_at else 0}

    def start(self, command, port, model_name, host="127.0.0.1"):
        with self.lifecycle_lock, self.lock:
            if self.state == "stopping" or (self.process and self.process.poll() is None):
                raise ValueError("Stop the running Gufo server before starting another.")
            # Match Gufo's address reuse so TIME_WAIT does not block a restart.
            # Windows can also allow this bind beside a reusable listener, so
            # check for an accepting server before launching our child.
            connect_host = "127.0.0.1" if host == "0.0.0.0" else host
            with socket.socket() as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    probe.bind((host, port))
                except OSError as exc:
                    raise LocalizedError("Port {port} is unavailable or already in use.", port=port) from exc
            try:
                connection = socket.create_connection((connect_host, port), timeout=0.25)
            except OSError:
                pass
            else:
                connection.close()
                raise LocalizedError("Port {port} is already in use. Choose another port.", port=port)
            self.logs.clear()
            self.metrics = None
            self.props = None
            self.command = list(command)
            self.base_url = f"http://{connect_host}:{port}/v1"
            self.model_name = model_name
            self.error = ""
            self.error_i18n = None
            self.exit_code = None
            self.started_at = time.monotonic()
            self.process = None  # Retire any observer from an earlier exited child.
            if self.tree is not None:
                self.tree.close()
                self.tree = None
            try:
                tree = ProcessTree.spawn(
                    command, cwd=Path(command[0]).parent,
                    no_window=True, new_session=False, use_gate=False,
                )
            except OSError as exc:
                err = LocalizedError("Could not launch Gufo: {detail}", detail=str(exc))
                self.state = "failed"
                self.error = str(err)
                self.error_i18n = err.to_i18n()
                raise err from exc
            self.tree = tree
            self.process = tree.process
            self.state = "loading"
            threading.Thread(target=self._read_output, args=(tree.process,), daemon=True).start()
            threading.Thread(target=self._watch, args=(tree.process, connect_host, port, model_name), daemon=True).start()
        return self.snapshot()

    def _adapter_target(self, expected_pid):
        if type(expected_pid) is not int or expected_pid <= 0:
            raise ValueError("pid: provide a positive whole number.")
        with self.lock:
            child = self.process
            state = self.state
            base_url = self.base_url
            alive = child is not None and child.poll() is None
            pid = child.pid if alive else None
        if not alive or state != "ready" or pid != expected_pid:
            raise AdapterRequestError(
                "The running Gufo server changed. Refresh the server state and try again.", 409
            )
        root = base_url.rstrip("/")
        if root.endswith("/v1"):
            root = root[:-3]
        if not root:
            raise AdapterRequestError("The running Gufo server has no API address.", 409)
        return f"{root}/lora-adapters"

    def get_lora_adapters(self, expected_pid):
        """Read and validate the owned ready server's active text adapter defaults."""
        request = urllib.request.Request(self._adapter_target(expected_pid))
        return normalize_lora_listing(_adapter_request(request))

    def post_lora_adapters(self, expected_pid, adapters):
        """Replace the owned ready server's live adapter defaults and return its acknowledgment."""
        url = self._adapter_target(expected_pid)
        body = json.dumps(adapters, separators=(",", ":")).encode("utf-8")
        request = urllib.request.Request(
            url, data=body, method="POST", headers={"Content-Type": "application/json"}
        )
        acknowledgement = _adapter_request(request)
        if not isinstance(acknowledgement, dict) or acknowledgement.get("success") is not True:
            raise AdapterRequestError("Gufo did not confirm the text adapter update.")
        return {"success": True}

    def _read_output(self, child):
        with child.stdout:
            while line := child.stdout.readline(4096):
                with self.lock:
                    if self.process is child:
                        self.logs.append(line.rstrip("\r\n"))

    def _watch(self, child, host, port, model_name):
        client = _local_http_opener()
        next_metrics_poll = 0.0
        previous_metrics = None
        previous_metrics_at = 0.0
        while child.poll() is None:
            with self.lock:
                if self.process is not child:
                    return
                loading = self.state == "loading"
                ready = self.state == "ready"
            if loading:
                try:
                    with client.open(f"http://{host}:{port}/ready", timeout=0.5) as response:
                        body = json.loads(response.read(16384))
                    ready = isinstance(body, dict) and body.get("status") == "ready" and body.get("model") == model_name
                    with self.lock:
                        if ready and self.process is child and self.state == "loading" and child.poll() is None:
                            self.state = "ready"
                except (OSError, ValueError, urllib.error.URLError):
                    pass  # The model loads before Gufo starts listening.
            elif ready and time.monotonic() >= next_metrics_poll:
                try:
                    with client.open(f"http://{host}:{port}/metrics", timeout=0.5) as response:
                        metrics = parse_metrics(response.read(16384).decode("utf-8"))
                except urllib.error.HTTPError as error:
                    error.close()
                    metrics = None
                except (OSError, ValueError, urllib.error.URLError):
                    metrics = None
                sampled_at = time.monotonic()
                if metrics is not None:
                    elapsed = sampled_at - previous_metrics_at
                    previous_metrics = add_live_rates(metrics, previous_metrics, elapsed)
                    previous_metrics_at = sampled_at
                else:
                    previous_metrics = None
                props = fetch_props(client, f"http://{host}:{port}/props")
                with self.lock:
                    if self.process is child and self.state == "ready":
                        self.metrics = metrics
                        self.props = props
                next_metrics_poll = time.monotonic() + 1.0
            time.sleep(0.25)
        with self.lifecycle_lock, self.lock:
            if self.process is child:
                if self.tree is not None:
                    self.tree.close()
                    self.tree = None
                self.exit_code = child.returncode
                if self.state == "stopping":
                    self.state = "stopped"
                elif self.state != "stopped":
                    err = localized(
                        "Gufo exited with code {code}. Check the process log below.",
                        code=child.returncode,
                    )
                    self.state = "failed"
                    self.error = str(err)
                    self.error_i18n = err.to_dict()

    def stop(self):
        # Serialize ownership changes without blocking output draining/status
        # while waiting for a child to exit.
        with self.lifecycle_lock:
            with self.lock:
                tree = self.tree
                child = self.process
                self.state = "stopping"
            error = ""
            error_i18n = None
            try:
                if tree is not None:
                    tree.terminate(grace_seconds=8.0, kill_timeout=5.0)
                    tree.close()
            except (OSError, subprocess.TimeoutExpired) as exc:
                err = localized("Gufo could not be stopped; try Stop again. {detail}", detail=str(exc))
                error = str(err)
                error_i18n = err.to_dict()
            with self.lock:
                if self.tree is tree and not error:
                    self.tree = None
                self.state = "failed" if error else "stopped"
                self.error = error
                self.error_i18n = error_i18n
                self.exit_code = child.poll() if child is not None else None
            return self.snapshot()
