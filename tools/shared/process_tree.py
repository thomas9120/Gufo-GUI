"""Stdlib-only process-tree spawn, Windows Job ownership, and cross-platform teardown."""

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import threading

if os.name == "nt":
    from tools.shared.windows_job import WindowsJob

_GATE_SCRIPT = Path(__file__).resolve().with_name("process_gate.py")


class ProcessTree:
    """Own one child process (and its Windows Job or POSIX session) without dictating state."""

    def __init__(self, process, job=None, *, new_session=False):
        self.process = process
        self._job = job
        self._new_session = bool(new_session)
        self._lock = threading.Lock()

    @property
    def job(self):
        with self._lock:
            return self._job

    @classmethod
    def spawn(cls, command, *, cwd, env=None, no_window=True, new_session=False,
              use_gate=False, bufsize=-1):
        """Spawn a process with stdout/stderr merged and optional Windows Job/gate ownership."""
        job = None
        child = None
        try:
            if os.name == "nt":
                job = WindowsJob()
            gated = bool(use_gate and job is not None)
            launch = [sys.executable, "-u", str(_GATE_SCRIPT), json.dumps(list(command))] if gated else command
            popen_kwargs = {
                "cwd": cwd,
                "shell": False,
                "stdin": subprocess.PIPE if gated else subprocess.DEVNULL,
                "stdout": subprocess.PIPE,
                "stderr": subprocess.STDOUT,
                "text": True,
                "encoding": "utf-8",
                "errors": "replace",
                "bufsize": bufsize,
            }
            if env is not None:
                popen_kwargs["env"] = env
            if new_session and os.name != "nt":
                popen_kwargs["start_new_session"] = True
            if no_window and os.name == "nt":
                popen_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
            child = subprocess.Popen(launch, **popen_kwargs)
            if job is not None:
                try:
                    job.assign(child)
                except OSError:
                    # Without a gate, an already-exited child needs no lifetime protection.
                    if gated or child.poll() is None:
                        raise
                if gated:
                    child.stdin.write("start\n")
                    child.stdin.close()
        except BaseException:
            if child is not None:
                try:
                    child.kill()
                except OSError:
                    pass
                try:
                    child.wait()
                except OSError:
                    pass
                for stream in (child.stdin, child.stdout):
                    if stream is not None:
                        try:
                            stream.close()
                        except OSError:
                            pass
            if job is not None:
                try:
                    job.close()
                except OSError:
                    pass
            raise
        return cls(child, job, new_session=new_session)

    def signal_stop(self, *, force=False):
        """Send a stop signal to the owned tree (Windows Job terminate or POSIX signal)."""
        with self._lock:
            if self._job is not None:
                self._job.terminate()
                return
            child = self.process
        if child is None or child.poll() is not None:
            return
        if os.name == "nt":
            if force:
                child.kill()
            else:
                child.terminate()
        elif self._new_session:
            sig = signal.SIGKILL if force else signal.SIGTERM
            try:
                os.killpg(child.pid, sig)
            except ProcessLookupError:
                pass
        else:
            if force:
                child.kill()
            else:
                child.terminate()

    def terminate(self, *, grace_seconds=5.0, kill_timeout=3.0):
        """Stop the owned tree and wait for the child process to exit."""
        child = self.process
        if grace_seconds <= 0:
            self.signal_stop(force=True)
            if child is not None:
                child.wait(timeout=kill_timeout)
            return
        self.signal_stop(force=False)
        if child is not None:
            try:
                child.wait(timeout=grace_seconds)
            except subprocess.TimeoutExpired:
                self.signal_stop(force=True)
                child.wait(timeout=kill_timeout)

    def close(self):
        """Idempotently release the Windows Job handle."""
        with self._lock:
            job = self._job
            self._job = None
            if job is not None:
                job.close()
