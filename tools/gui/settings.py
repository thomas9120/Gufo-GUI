"""Common launcher fields and validation; no persistence or process operations."""

import ipaddress
import json
import math
import os
from pathlib import Path
import re
import struct

from models import MODEL_FAMILIES, REASONING_LEVELS, SPECULATIVE_MODES, validate_model_settings


ROOT = Path(__file__).resolve().parents[2]
SPECULATIVE_FILE_FIELDS = tuple(
    spec["file_field"] for spec in SPECULATIVE_MODES.values() if spec.get("file_field")
)
PATH_FIELDS = ("executable", "models_dir", "model", *SPECULATIVE_FILE_FIELDS, "mmproj", "cache_disk_dir")
PROVIDER_OPTION_NAME = re.compile(r"^--[a-z0-9][a-z0-9-]*$")
MAX_PROVIDER_OPTIONS = 64
MAX_TEXT_ADAPTERS = 32
# Shared with the browser so the capability warnings follow command construction.
ADAPTER_KINDS = {
    "lora": {"label": "LoRA", "unit": "--lora", "scaled": "--lora-scaled"},
    "steering_ablation": {"label": "Ablation", "scaled": "--steering-ablation"},
    "steering_addition": {"label": "Addition", "scaled": "--steering-addition"},
}
ADAPTER_INACTIVE_FLAG = "--lora-init-without-apply"
ADAPTER_FLAGS = frozenset(
    spec[key] for spec in ADAPTER_KINDS.values() for key in ("unit", "scaled") if key in spec
) | {ADAPTER_INACTIVE_FLAG}
CORE_CLI_FLAGS = frozenset({
    "-h", "--help", "--host", "--port", "--sessions", "--model", "-m",
    "--context", "--max-tokens", "--think", "--served-model-name",
    "--temperature", "--top-k", "--top-p", "--min-p", "--seed",
    "--repeat-penalty", "--repeat-last-n", "--frequency-penalty",
    "--presence-penalty", "--reasoning-budget", "--reasoning-effort",
    "--preserve-thinking", "--cache-ram-bytes", "--cache-disk",
    "--cache-disk-bytes", "--cache-disk-staging-bytes", "--mmproj",
    "--speculative", "--mtp-model", "--dspark-model", "--dflash-model",
    "--draft-tokens", "--min-draft-tokens", "--draft-policy",
})


def default_executable():
    """Find the official checkout without changing any saved preset selection."""
    name = "gufo.exe" if os.name == "nt" else "gufo"
    source = ROOT / "gufo"
    # Each platform's setup records its checkout; prefer this platform's record.
    states = ("windows-setup.json",) if os.name == "nt" else ("linux-setup.json", "windows-setup.json")
    for state_name in states:
        try:
            state = json.loads((ROOT / "build" / state_name).read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if isinstance(state, dict) and isinstance(state.get("GufoPath"), str) and Path(state["GufoPath"]).is_absolute():
            source = Path(state["GufoPath"])
            break
    for preset in ("windows-release", "release", "gpu-test", "cpu-test"):
        candidate = source / "build" / preset / name
        if candidate.is_file():
            return str(candidate)
    return str(source / "build" / ("windows-release" if os.name == "nt" else "release") / name)


DEFAULTS = {
    "executable": default_executable(),
    "models_dir": str(Path.home()),
    "model": "",
    "model_family": "generic",
    "mtp_model": "",
    "dflash_model": "",
    "dfly_model": "",
    "dspark_model": "",
    "mmproj": "",  # Empty means engine auto-discovery, not disabled vision.
    "context": 32768,
    "max_tokens": 2048,
    "reasoning_budget": -1,
    "think": "on",
    "reasoning_effort": "auto",
    "preserve_thinking": "auto",
    "cache_ram_gib": 0,
    "cache_ram_off": False,
    "cache_disk": False,
    "cache_disk_dir": str(Path(os.environ["LOCALAPPDATA"]) / "Gufo" / "cache"
                          if os.environ.get("LOCALAPPDATA") else Path.home() / ".cache" / "gufo"),
    "cache_disk_gib": 8,
    "cache_disk_staging_gib": 0,
    "host": "127.0.0.1",
    "port": 8080,
    "served_model_name": "gufo",
    "sessions": 1,
    "temperature": 1.0,
    "top_k": 20,
    "top_p": 0.95,
    "min_p": 0.0,
    "seed": -1,
    "repeat_penalty": 1.0,
    "repeat_last_n": 64,
    "frequency_penalty": 0.0,
    "presence_penalty": 0.0,
    "speculative": "off",
    "lora_adapters": [],
    "lora_init_without_apply": False,
    "provider_options": {},
}
INTEGER_LIMITS = {
    "context": (0, 2**32 - 1), "max_tokens": (-1, 2**32 - 1),
    "reasoning_budget": (-1, 2**31 - 1),
    "port": (1, 65535), "sessions": (1, 64), "top_k": (0, 2**31 - 1),
    "seed": (-1, 2**53 - 1), "repeat_last_n": (0, 2**32 - 1),
    "cache_ram_gib": (0, 65536),
    "cache_disk_gib": (1, 65536), "cache_disk_staging_gib": (0, 65536),
}
FLOAT_LIMITS = {
    "temperature": (0, 2), "top_p": (0, 1), "min_p": (0, 1),
    "repeat_penalty": (0, 100), "frequency_penalty": (-2, 2),
    "presence_penalty": (-2, 2),
}
ENUMS = {"model_family": tuple(MODEL_FAMILIES), "think": ("auto", "on", "off"),
         "reasoning_effort": REASONING_LEVELS, "speculative": tuple(SPECULATIVE_MODES),
         "preserve_thinking": ("auto", "on", "off")}

# Fields older launchers saved; validate_settings migrates or ignores them.
LEGACY_FIELDS = {"mtp", "mtp_policy", "mtp_draft_vocab", "prompt_lookup",
                 "debug_tool_calls", "draft_tokens"}


def settings_path():
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".config"))
    return base / "Gufo" / "launcher.json"


def validate_adapter_scale(value, label="scale"):
    """Accept any finite float32-representable number, preserving its original value."""
    if type(value) not in (int, float):
        raise ValueError(f"{label}: enter a number.")
    try:
        number = float(value)
    except (OverflowError, ValueError):
        raise ValueError(f"{label}: enter a finite number.") from None
    if not math.isfinite(number):
        raise ValueError(f"{label}: enter a finite number.")
    try:
        rounded = struct.unpack("<f", struct.pack("<f", number))[0]
    except (OverflowError, struct.error):
        raise ValueError(f"{label}: enter a finite 32-bit float.") from None
    if not math.isfinite(rounded):
        raise ValueError(f"{label}: enter a finite 32-bit float.")
    if number != 0 and rounded == 0.0:
        raise ValueError(f"{label}: magnitude is too small for a 32-bit float.")
    return value


def validate_lora_adapters(raw):
    if not isinstance(raw, list):
        raise ValueError("lora_adapters: expected a list of text adapters.")
    if len(raw) > MAX_TEXT_ADAPTERS:
        raise ValueError(f"lora_adapters: keep at most {MAX_TEXT_ADAPTERS} text adapters.")
    normalized = []
    for index, item in enumerate(raw):
        label = f"Text adapter #{index}"
        if not isinstance(item, dict):
            raise ValueError(f"{label}: invalid adapter entry.")
        unknown = sorted(set(item) - {"path", "scale", "kind"})
        if unknown:
            raise ValueError(f"{label}: unknown field {unknown[0]!r}.")
        if "path" not in item:
            raise ValueError(f"{label} path: enter a file path.")
        raw_path = item["path"]
        if not isinstance(raw_path, str) or any(ord(c) < 32 for c in raw_path):
            raise ValueError(f"{label} path: enter a single line of text.")
        text = raw_path.strip()
        if not text:
            raise ValueError(f"{label} path: enter a file path.")
        try:
            expanded = Path(text).expanduser()
        except (OSError, RuntimeError):
            raise ValueError(f"{label} path: use a full filesystem path.") from None
        if not expanded.is_absolute():
            raise ValueError(f"{label} path: use a full filesystem path.")
        path = str(expanded)
        if not path or any(ord(c) < 32 for c in path):
            raise ValueError(f"{label} path: enter a single line of text.")
        if "scale" not in item:
            raise ValueError(f"{label} scale: enter a number.")
        scale = validate_adapter_scale(item["scale"], f"{label} scale")
        kind = item.get("kind", "lora")
        if not isinstance(kind, str) or kind not in ADAPTER_KINDS:
            raise ValueError(f"{label} kind: choose one of {', '.join(ADAPTER_KINDS)}.")
        normalized.append({"path": path, "scale": scale, "kind": kind})
    return normalized


def validate_provider_options(raw):
    if not isinstance(raw, dict):
        raise ValueError("provider_options: expected a map of extension options.")
    if len(raw) > MAX_PROVIDER_OPTIONS:
        raise ValueError(f"provider_options: keep at most {MAX_PROVIDER_OPTIONS} extension options.")
    normalized = {}
    for flag in sorted(raw):
        if not isinstance(flag, str) or not PROVIDER_OPTION_NAME.match(flag):
            raise ValueError(f"provider_options: invalid option name {flag!r}.")
        if flag in CORE_CLI_FLAGS:
            raise ValueError(f"{flag}: managed by the main launcher settings.")
        value = raw[flag]
        if value is None:
            continue
        if isinstance(value, bool):
            if value:
                normalized[flag] = True
        elif isinstance(value, int):
            normalized[flag] = value
        elif isinstance(value, float):
            if not math.isfinite(value):
                raise ValueError(f"{flag}: enter a finite number.")
            normalized[flag] = value
        elif isinstance(value, str):
            if any(ord(c) < 32 for c in value):
                raise ValueError(f"{flag}: enter a single line of text.")
            stripped = value.strip()
            if stripped:
                normalized[flag] = stripped
        else:
            raise ValueError(f"{flag}: enter a valid value.")
    return normalized


def validate_settings(values):
    if not isinstance(values, dict) or set(values) - DEFAULTS.keys() - LEGACY_FIELDS:
        raise ValueError("Settings must contain only the supported launcher fields.")
    # Options from the Windows-fork launcher that this engine does not expose
    # are ignored without rewriting saved settings on load.
    retired = {"mtp_policy", "mtp_draft_vocab", "prompt_lookup", "debug_tool_calls", "draft_tokens"}
    if retired & values.keys():
        values = {key: value for key, value in values.items() if key not in retired}
    # Migrate the original MTP checkbox without rewriting saved settings on load.
    if "mtp" in values:
        values = dict(values)
        mtp = values.pop("mtp")
        if type(mtp) is not bool:
            raise ValueError("mtp: expected a checkbox value.")
        values.setdefault("speculative", "mtp" if mtp else "off")
    if type(values.get("preserve_thinking")) is bool:
        values = values | {"preserve_thinking": "on" if values["preserve_thinking"] else "off"}
    result = DEFAULTS | values
    result["provider_options"] = validate_provider_options(result["provider_options"])
    result["lora_adapters"] = validate_lora_adapters(result["lora_adapters"])
    for key, default in DEFAULTS.items():
        if key in ("provider_options", "lora_adapters"):
            continue
        value = result[key]
        if isinstance(default, str):
            if not isinstance(value, str) or any(ord(c) < 32 for c in value):
                raise ValueError(f"{key}: enter a single line of text.")
            result[key] = value = value.strip()
        elif isinstance(default, bool) and type(value) is not bool:
            raise ValueError(f"{key}: expected a checkbox value.")
        if key in INTEGER_LIMITS:
            low, high = INTEGER_LIMITS[key]
            if type(value) is not int or not low <= value <= high:
                raise ValueError(f"{key}: enter a whole number from {low} to {high}.")
        if key in FLOAT_LIMITS:
            low, high = FLOAT_LIMITS[key]
            if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high:
                raise ValueError(f"{key}: enter a number from {low} to {high}.")
        if key in ENUMS and value not in ENUMS[key]:
            raise ValueError(f"{key}: choose one of {', '.join(ENUMS[key])}.")
        if key in PATH_FIELDS and value:
            path = Path(value).expanduser()
            if not path.is_absolute():
                raise ValueError(f"{key}: use a full filesystem path.")
            result[key] = str(path)
    try:
        ipaddress.IPv4Address(result["host"])
    except ipaddress.AddressValueError as exc:
        raise ValueError("host: enter an IPv4 address, such as 127.0.0.1 or 0.0.0.0.") from exc
    if result["max_tokens"] == 0:
        raise ValueError("max_tokens: use -1 for unlimited output, or a positive limit.")
    if result["repeat_penalty"] == 0:
        raise ValueError("repeat_penalty: must be greater than zero; 1 disables it.")
    if result["top_p"] == 0:
        raise ValueError("top_p: must be greater than zero; 1 disables it.")
    if not result["served_model_name"]:
        raise ValueError("served_model_name: enter the model name your API client will use.")
    if result["cache_disk"] and not result["cache_disk_dir"]:
        raise ValueError("cache_disk_dir: choose a folder when disk caching is enabled.")
    validate_model_settings(result)
    return result
