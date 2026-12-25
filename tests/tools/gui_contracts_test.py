"""Contract and drift-guard tests across Python settings, HTML controls, and CLI flags."""

from collections import Counter
from html.parser import HTMLParser
from pathlib import Path
import re
import sys
import tempfile
import threading
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools/gui"))

from command import build_command
from launcher_process import ProcessManager
from models import SPECULATIVE_MODES
from server import create_app
from settings import (ADAPTER_FLAGS, CORE_CLI_FLAGS, DEFAULTS, EXCLUSIVE_ZERO_HTML_MIN,
                      FIELDS, FLOAT_LIMITS, INTEGER_LIMITS, validate_settings)


COMPOUND_FIELDS = frozenset(
    name for name, spec in FIELDS.items() if spec.kind in ("provider_options", "adapters")
)
EXCLUSIVE_ZERO_FIELDS = frozenset(
    name for name, spec in FIELDS.items() if spec.exclusive_min
)
CLI_FLAG_RE = re.compile(r"^--[a-z0-9][a-z0-9-]*$")


class _FormControlParser(HTMLParser):
    """Collect <input>/<select> controls inside <form id='settings-form'>."""

    def __init__(self):
        super().__init__()
        self._in_settings_form = False
        self._form_depth = 0
        self.id_counts = Counter()
        self.controls_by_id = {}
        self.named_controls = {}

    def handle_starttag(self, tag, attrs):
        attr_map = dict(attrs)
        if tag == "form":
            if attr_map.get("id") == "settings-form":
                self._in_settings_form = True
                self._form_depth = 1
            elif self._in_settings_form:
                self._form_depth += 1
            return
        if not self._in_settings_form or tag not in ("input", "select"):
            return
        control_id = attr_map.get("id")
        if control_id:
            self.id_counts[control_id] += 1
            self.controls_by_id[control_id] = (tag, attr_map)
        name = attr_map.get("name")
        if name:
            self.named_controls[name] = (tag, attr_map)

    def handle_endtag(self, tag):
        if tag == "form" and self._in_settings_form:
            self._form_depth -= 1
            if self._form_depth == 0:
                self._in_settings_form = False


def _render_index_html():
    with tempfile.TemporaryDirectory() as directory:
        app = create_app(Path(directory) / "launcher.json", ProcessManager(), threading.Event())
        response = app.test_client().get("/")
        assert response.status_code == 200
        return response.text


def _all_emitted_core_flags():
    """Exercise build_command across combinations to collect every non-provider flag it emits."""
    abs_root = Path(tempfile.gettempdir()).resolve()
    exe = str(abs_root / "gufo.exe")
    model = str(abs_root / "model.gguf")
    mmproj = str(abs_root / "mmproj.gguf")
    adapter = str(abs_root / "adapter.gguf")
    cache_dir = str(abs_root / "cache")

    scenarios = [
        {
            "executable": exe,
            "model": model,
            "mmproj": mmproj,
            "reasoning_budget": 1024,
            "reasoning_effort": "high",
            "think": "on",
            "preserve_thinking": "on",
            "cache_ram_gib": 8,
            "cache_disk": True,
            "cache_disk_dir": cache_dir,
            "cache_disk_gib": 16,
            "cache_disk_staging_gib": 4,
            "lora_adapters": [
                {"path": adapter, "scale": 1, "kind": "lora"},
                {"path": adapter, "scale": 0.5, "kind": "lora"},
                {"path": adapter, "scale": 0.25, "kind": "steering_ablation"},
                {"path": adapter, "scale": 0.75, "kind": "steering_addition"},
            ],
            "lora_init_without_apply": True,
        },
        {
            "executable": exe,
            "model": model,
            "cache_ram_off": True,
        },
    ]
    for mode, spec in SPECULATIVE_MODES.items():
        if not spec.get("flag"):
            continue
        scenarios.append({
            "executable": exe,
            "model": model,
            "model_family": "generic",
            "speculative": mode,
            spec["file_field"]: str(abs_root / f"{mode}.gguf"),
        })

    flags = set()
    for values in scenarios:
        argv = build_command(values, check_files=False)
        for token in argv[1:]:
            if CLI_FLAG_RE.match(token):
                flags.add(token)
    return flags


class GuiContractsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.html = _render_index_html()
        cls.parser = _FormControlParser()
        cls.parser.feed(cls.html)

    def test_scalar_defaults_match_settings_form_controls_one_to_one(self):
        scalar_keys = set(DEFAULTS) - COMPOUND_FIELDS
        self.assertTrue(COMPOUND_FIELDS.issubset(DEFAULTS))
        for key in sorted(scalar_keys):
            with self.subTest(field=key):
                self.assertEqual(
                    self.parser.id_counts[key], 1,
                    f"Expected exactly one form control with id={key!r} in #settings-form",
                )
                _, attrs = self.parser.controls_by_id[key]
                self.assertEqual(attrs.get("name"), key)
        extra_named = set(self.parser.named_controls) - scalar_keys
        self.assertEqual(extra_named, set(), f"Named form controls missing from DEFAULTS: {sorted(extra_named)}")

    def test_html_numeric_bounds_match_python_limits(self):
        for key, (low, high) in INTEGER_LIMITS.items():
            with self.subTest(integer_field=key):
                self.assertIn(key, self.parser.controls_by_id)
                tag, attrs = self.parser.controls_by_id[key]
                self.assertEqual(tag, "input")
                self.assertEqual(attrs.get("type"), "number")
                self.assertEqual(attrs.get("step"), "1")
                self.assertEqual(int(attrs["min"]), low)
                self.assertEqual(int(attrs["max"]), high)

        for key, (low, high) in FLOAT_LIMITS.items():
            with self.subTest(float_field=key):
                self.assertIn(key, self.parser.controls_by_id)
                tag, attrs = self.parser.controls_by_id[key]
                self.assertEqual(tag, "input")
                self.assertEqual(attrs.get("type"), "number")
                self.assertEqual(attrs.get("step"), "any")
                self.assertEqual(float(attrs["max"]), float(high))
                if key in EXCLUSIVE_ZERO_FIELDS:
                    self.assertEqual(attrs.get("min"), EXCLUSIVE_ZERO_HTML_MIN)
                    with self.assertRaises(ValueError):
                        validate_settings({key: 0})
                else:
                    self.assertEqual(float(attrs["min"]), float(low))

    def test_emitted_cli_flags_are_registered_in_core_or_adapter_flags(self):
        emitted = _all_emitted_core_flags()
        self.assertGreaterEqual(len(emitted), 30)
        registered = CORE_CLI_FLAGS | ADAPTER_FLAGS
        unregistered = sorted(emitted - registered)
        self.assertEqual(
            unregistered, [],
            f"Flags emitted by build_command are missing from CORE_CLI_FLAGS / ADAPTER_FLAGS: {unregistered}",
        )

    @unittest.skipUnless((ROOT / "gufo/src/cli/dispatch/src").is_dir(), "local gufo checkout not present")
    def test_emitted_cli_flags_exist_in_local_engine_sources(self):
        dispatch_dir = ROOT / "gufo/src/cli/dispatch/src"
        source_files = [
            path for path in dispatch_dir.rglob("*.rs")
            if not path.name.endswith("_tests.rs")
        ]
        ext_options = ROOT / "gufo/src/ext/options.cpp"
        if ext_options.is_file():
            source_files.append(ext_options)
        corpus = "\n".join(path.read_text(encoding="utf-8", errors="ignore") for path in source_files)
        emitted = _all_emitted_core_flags()
        missing = sorted(flag for flag in emitted if flag not in corpus)
        self.assertEqual(
            missing, [],
            f"Flags emitted by build_command were not found in local gufo sources: {missing}",
        )


if __name__ == "__main__":
    unittest.main()
