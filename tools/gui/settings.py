"""Common launcher fields and validation; no persistence or process operations."""

from dataclasses import dataclass
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import struct

from tools.gui.errors import LocalizedError, localized
from tools.gui.models import MODEL_FAMILIES, REASONING_LEVELS, SPECULATIVE_MODES, validate_model_settings


ROOT = Path(__file__).resolve().parents[2]
PROVIDER_OPTION_NAME = re.compile(r"^--[a-z0-9][a-z0-9-]*$")
MAX_PROVIDER_OPTIONS = 64
MAX_TEXT_ADAPTERS = 32
EXCLUSIVE_ZERO_HTML_MIN = "0.000001"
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
# Flags managed or reserved by the engine/launcher that provider_options may not override.
RESERVED_CLI_FLAGS = frozenset({
    "-h", "--help", "-m", "--draft-tokens", "--min-draft-tokens", "--draft-policy",
})


@dataclass(frozen=True)
class FieldSpec:
    default: object
    kind: str  # "str" | "path" | "int" | "float" | "bool" | "enum" | "adapters" | "provider_options"
    min: int | float | None = None
    max: int | float | None = None
    exclusive_min: bool = False
    choices: tuple[str, ...] = ()
    cli_flag: str | None = None
    cli_flags: tuple[str, ...] = ()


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


def _default_cache_disk_dir():
    base = Path(os.environ["LOCALAPPDATA"]) / "Gufo" / "cache" if os.environ.get("LOCALAPPDATA") else Path.home() / ".cache" / "gufo"
    return str(base)


FIELDS = {
    "executable": FieldSpec(default_executable(), "path"),
    "models_dir": FieldSpec(str(Path.home()), "path"),
    "model": FieldSpec("", "path", cli_flags=("--model",)),
    "model_family": FieldSpec("generic", "enum", choices=tuple(MODEL_FAMILIES)),
    **{
        spec["file_field"]: FieldSpec("", "path", cli_flags=(spec["flag"],) if spec.get("flag") else ())
        for spec in SPECULATIVE_MODES.values()
        if spec.get("file_field")
    },
    # Empty means engine auto-discovery, not disabled vision.
    "mmproj": FieldSpec("", "path", cli_flags=("--mmproj",)),
    "context": FieldSpec(32768, "int", min=0, max=2**32 - 1, cli_flag="--context"),
    "max_tokens": FieldSpec(2048, "int", min=-1, max=2**32 - 1, cli_flag="--max-tokens"),
    "reasoning_budget": FieldSpec(-1, "int", min=-1, max=2**31 - 1, cli_flags=("--reasoning-budget",)),
    "think": FieldSpec("on", "enum", choices=("auto", "on", "off"), cli_flag="--think"),
    "reasoning_effort": FieldSpec("auto", "enum", choices=REASONING_LEVELS, cli_flags=("--reasoning-effort",)),
    "preserve_thinking": FieldSpec("auto", "enum", choices=("auto", "on", "off"), cli_flags=("--preserve-thinking",)),
    "cache_ram_gib": FieldSpec(0, "int", min=0, max=65536, cli_flags=("--cache-ram-bytes",)),
    "cache_ram_off": FieldSpec(False, "bool", cli_flags=("--cache-ram-bytes",)),
    "cache_disk": FieldSpec(False, "bool", cli_flags=("--cache-disk",)),
    "cache_disk_dir": FieldSpec(_default_cache_disk_dir(), "path", cli_flags=("--cache-disk",)),
    "cache_disk_gib": FieldSpec(8, "int", min=1, max=65536, cli_flags=("--cache-disk-bytes",)),
    "cache_disk_staging_gib": FieldSpec(0, "int", min=0, max=65536, cli_flags=("--cache-disk-staging-bytes",)),
    "host": FieldSpec("127.0.0.1", "str", cli_flags=("--host",)),
    "port": FieldSpec(8080, "int", min=1, max=65535, cli_flags=("--port",)),
    "served_model_name": FieldSpec("gufo", "str", cli_flag="--served-model-name"),
    "sessions": FieldSpec(1, "int", min=1, max=64, cli_flags=("--sessions",)),
    "temperature": FieldSpec(1.0, "float", min=0, max=2, cli_flag="--temperature"),
    "top_k": FieldSpec(20, "int", min=0, max=2**31 - 1, cli_flag="--top-k"),
    "top_p": FieldSpec(0.95, "float", min=0, max=1, exclusive_min=True, cli_flag="--top-p"),
    "min_p": FieldSpec(0.0, "float", min=0, max=1, cli_flag="--min-p"),
    "seed": FieldSpec(-1, "int", min=-1, max=2**53 - 1, cli_flag="--seed"),
    "repeat_penalty": FieldSpec(1.0, "float", min=0, max=100, exclusive_min=True, cli_flag="--repeat-penalty"),
    "repeat_last_n": FieldSpec(64, "int", min=0, max=2**32 - 1, cli_flag="--repeat-last-n"),
    "frequency_penalty": FieldSpec(0.0, "float", min=-2, max=2, cli_flag="--frequency-penalty"),
    "presence_penalty": FieldSpec(0.0, "float", min=-2, max=2, cli_flag="--presence-penalty"),
    "speculative": FieldSpec("off", "enum", choices=tuple(SPECULATIVE_MODES), cli_flags=("--speculative",)),
    "lora_adapters": FieldSpec([], "adapters"),
    "lora_init_without_apply": FieldSpec(False, "bool"),
    "provider_options": FieldSpec({}, "provider_options"),
}

DEFAULTS = {name: spec.default for name, spec in FIELDS.items()}
PATH_FIELDS = tuple(name for name, spec in FIELDS.items() if spec.kind == "path")
INTEGER_LIMITS = {name: (spec.min, spec.max) for name, spec in FIELDS.items() if spec.kind == "int"}
FLOAT_LIMITS = {name: (spec.min, spec.max) for name, spec in FIELDS.items() if spec.kind == "float"}
ENUMS = {name: spec.choices for name, spec in FIELDS.items() if spec.kind == "enum"}
CORE_CLI_FLAGS = RESERVED_CLI_FLAGS | frozenset(
    flag
    for spec in FIELDS.values()
    for flag in (((spec.cli_flag,) if spec.cli_flag else ()) + spec.cli_flags)
)


def html_bounds(name):
    """HTML numeric input attributes derived from FIELDS for Jinja templates."""
    spec = FIELDS[name]
    if spec.kind == "int":
        return {"min": str(spec.min), "max": str(spec.max), "step": "1"}
    if spec.kind == "float":
        low = EXCLUSIVE_ZERO_HTML_MIN if spec.exclusive_min and spec.min == 0 else str(spec.min)
        return {"min": low, "max": str(spec.max), "step": "any"}
    raise KeyError(f"{name} is not a numeric field")

# Options from older launchers ignored without rewriting saved settings on load.
RETIRED_FIELDS = frozenset({
    "mtp_policy", "mtp_draft_vocab", "prompt_lookup", "debug_tool_calls", "draft_tokens",
})
LEGACY_FIELDS = RETIRED_FIELDS | {"mtp"}


def settings_path():
    base = Path(os.environ.get("LOCALAPPDATA", Path.home() / ".config"))
    return base / "Gufo" / "launcher.json"


def validate_adapter_scale(value, label="scale"):
    """Accept any finite float32-representable number, preserving its original value."""
    if type(value) not in (int, float):
        raise LocalizedError("{field}: enter a number.", field=label)
    try:
        number = float(value)
    except (OverflowError, ValueError):
        raise LocalizedError("{field}: enter a finite number.", field=label) from None
    if not math.isfinite(number):
        raise LocalizedError("{field}: enter a finite number.", field=label)
    try:
        rounded = struct.unpack("<f", struct.pack("<f", number))[0]
    except (OverflowError, struct.error):
        raise LocalizedError("{field}: enter a finite 32-bit float.", field=label) from None
    if not math.isfinite(rounded):
        raise LocalizedError("{field}: enter a finite 32-bit float.", field=label)
    if number != 0 and rounded == 0.0:
        raise LocalizedError("{field}: magnitude is too small for a 32-bit float.", field=label)
    return value


def validate_lora_adapters(raw):
    if not isinstance(raw, list):
        raise ValueError("lora_adapters: expected a list of text adapters.")
    if len(raw) > MAX_TEXT_ADAPTERS:
        raise LocalizedError("lora_adapters: keep at most {count} text adapters.", count=MAX_TEXT_ADAPTERS)
    normalized = []
    for index, item in enumerate(raw):
        label = localized("Text adapter #{index}", index=index)
        path_field = localized("Text adapter #{index} path", index=index)
        scale_field = localized("Text adapter #{index} scale", index=index)
        kind_field = localized("Text adapter #{index} kind", index=index)
        if not isinstance(item, dict):
            raise LocalizedError("{label}: invalid adapter entry.", label=label)
        unknown = sorted(set(item) - {"path", "scale", "kind"})
        if unknown:
            raise LocalizedError("{label}: unknown field {field}.", label=label, field=repr(unknown[0]))
        if "path" not in item:
            raise LocalizedError("{field}: enter a file path.", field=path_field)
        raw_path = item["path"]
        if not isinstance(raw_path, str) or any(ord(c) < 32 for c in raw_path):
            raise LocalizedError("{field}: enter a single line of text.", field=path_field)
        text = raw_path.strip()
        if not text:
            raise LocalizedError("{field}: enter a file path.", field=path_field)
        try:
            expanded = Path(text).expanduser()
        except (OSError, RuntimeError):
            raise LocalizedError("{field}: use a full filesystem path.", field=path_field) from None
        if not expanded.is_absolute():
            raise LocalizedError("{field}: use a full filesystem path.", field=path_field)
        path = str(expanded)
        if not path or any(ord(c) < 32 for c in path):
            raise LocalizedError("{field}: enter a single line of text.", field=path_field)
        if "scale" not in item:
            raise LocalizedError("{field}: enter a number.", field=scale_field)
        scale = validate_adapter_scale(item["scale"], scale_field)
        kind = item.get("kind", "lora")
        if not isinstance(kind, str) or kind not in ADAPTER_KINDS:
            raise LocalizedError(
                "{field}: choose one of {choices}.",
                field=kind_field,
                choices=", ".join(ADAPTER_KINDS),
            )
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
            raise LocalizedError("{field}: managed by the main launcher settings.", field=flag)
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
                raise LocalizedError("{field}: enter a finite number.", field=flag)
            normalized[flag] = value
        elif isinstance(value, str):
            if any(ord(c) < 32 for c in value):
                raise LocalizedError("{field}: enter a single line of text.", field=flag)
            stripped = value.strip()
            if stripped:
                normalized[flag] = stripped
        else:
            raise LocalizedError("{field}: enter a valid value.", field=flag)
    return normalized


def migrate_legacy(values):
    """Reject unknown keys and migrate or strip legacy launcher fields without mutating input."""
    if not isinstance(values, dict) or set(values) - DEFAULTS.keys() - LEGACY_FIELDS:
        raise ValueError("Settings must contain only the supported launcher fields.")
    if RETIRED_FIELDS & values.keys():
        values = {key: value for key, value in values.items() if key not in RETIRED_FIELDS}
    # Migrate the original MTP checkbox without rewriting saved settings on load.
    if "mtp" in values:
        values = dict(values)
        mtp = values.pop("mtp")
        if type(mtp) is not bool:
            raise LocalizedError("{field}: expected a checkbox value.", field="mtp")
        values.setdefault("speculative", "mtp" if mtp else "off")
    if type(values.get("preserve_thinking")) is bool:
        values = values | {"preserve_thinking": "on" if values["preserve_thinking"] else "off"}
    return values


def coerce_fields(values):
    """Apply defaults and per-field type, range, enum, and path checks from FIELDS."""
    result = DEFAULTS | values
    for key, spec in FIELDS.items():
        value = result[key]
        if spec.kind == "provider_options":
            result[key] = validate_provider_options(value)
        elif spec.kind == "adapters":
            result[key] = validate_lora_adapters(value)
        elif spec.kind in ("str", "path", "enum"):
            if not isinstance(value, str) or any(ord(c) < 32 for c in value):
                raise LocalizedError("{field}: enter a single line of text.", field=key)
            value = value.strip()
            if spec.kind == "enum" and value not in spec.choices:
                raise LocalizedError(
                    "{field}: choose one of {choices}.",
                    field=key,
                    choices=", ".join(spec.choices),
                )
            if spec.kind == "path" and value:
                path = Path(value).expanduser()
                if not path.is_absolute():
                    raise LocalizedError("{field}: use a full filesystem path.", field=key)
                value = str(path)
            result[key] = value
        elif spec.kind == "bool":
            if type(value) is not bool:
                raise LocalizedError("{field}: expected a checkbox value.", field=key)
        elif spec.kind == "int":
            if type(value) is not int or not spec.min <= value <= spec.max:
                raise LocalizedError(
                    "{field}: enter a whole number from {low} to {high}.",
                    field=key,
                    low=spec.min,
                    high=spec.max,
                )
        elif spec.kind == "float":
            if type(value) not in (int, float) or not math.isfinite(value) or not spec.min <= value <= spec.max:
                raise LocalizedError(
                    "{field}: enter a number from {low} to {high}.",
                    field=key,
                    low=spec.min,
                    high=spec.max,
                )
    return result


def check_cross_field(result):
    """Enforce semantic and cross-field constraints after per-field coercion."""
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
    for key, spec in FIELDS.items():
        if spec.exclusive_min and result[key] <= spec.min:
            raise ValueError(f"{key}: must be greater than {spec.min}.")
    if not result["served_model_name"]:
        raise ValueError("served_model_name: enter the model name your API client will use.")
    if result["cache_disk"] and not result["cache_disk_dir"]:
        raise ValueError("cache_disk_dir: choose a folder when disk caching is enabled.")
    validate_model_settings(result)
    return result


def validate_settings(values):
    return check_cross_field(coerce_fields(migrate_legacy(values)))
