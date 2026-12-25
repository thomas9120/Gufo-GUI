"""Build native Gufo arguments from validated launch settings."""

from pathlib import Path

from tools.gui.errors import LocalizedError, localized
from tools.gui.files import check_gguf, check_model
from tools.gui.models import MODEL_FAMILIES, SPECULATIVE_MODES
from tools.gui.settings import ADAPTER_FLAGS, ADAPTER_INACTIVE_FLAG, ADAPTER_KINDS, FIELDS, validate_settings


CLI_FIELDS = tuple((name, spec.cli_flag) for name, spec in FIELDS.items() if spec.cli_flag)

def selected_draft(settings):
    """The speculative mode's native draft file, or None when its family leaves it optional and it is unset.

    A required family with an unset file keeps its empty value so Start reports
    it; an optional one omits the engine flag and lets the model supply its own.
    """
    mode = SPECULATIVE_MODES.get(settings["speculative"])
    if not mode or not mode.get("flag"):
        return None
    value = settings[mode["file_field"]]
    if value or settings["speculative"] not in MODEL_FAMILIES[settings["model_family"]].get("optional_draft_modes", ()):
        return value
    return None


def _adapter_scale_text(scale):
    """Round-trip-safe numeric text for Gufo's float32 scale parser."""
    return str(scale) if type(scale) is int else repr(float(scale))


def _adapter_csv_field(field):
    if "," in field or '"' in field:
        return '"' + field.replace('"', '""') + '"'
    return field


def adapter_argument(row):
    """Return the flag and single CSV argv field for one configured adapter row."""
    path = row["path"]
    scale = row["scale"]
    spec = ADAPTER_KINDS[row["kind"]]
    if scale == 1 and "unit" in spec:
        return spec["unit"], _adapter_csv_field(path)
    return spec["scaled"], _adapter_csv_field(f"{path}:{_adapter_scale_text(scale)}")


def build_command(values, *, check_files=False, extension_info=None):
    settings = validate_settings(values)
    legacy_adapter_flags = sorted(set(settings["provider_options"]) & ADAPTER_FLAGS)
    if settings["lora_adapters"] and legacy_adapter_flags:
        raise LocalizedError(
            "Text adapters conflict with adapter flags in Extension options: {flags}. "
            "Remove those flags from Extension options before using adapter rows.",
            flags=", ".join(legacy_adapter_flags),
        )
    option_specs = {
        opt["name"]: opt for opt in (extension_info or {}).get("options", [])
        if isinstance(opt, dict) and isinstance(opt.get("name"), str)
    }
    draft_options = (extension_info or {}).get("draft_options", {})
    if not isinstance(draft_options, dict):
        draft_options = {}

    # DFly is provider-owned: the GUI mode maps to the extension's path option
    # while the native speculative backend remains off (as the Hy4 runner requires).
    mode_spec = SPECULATIVE_MODES.get(settings["speculative"], {})
    extension_flag = mode_spec.get("draft_flag")
    if extension_flag:
        for flag, meta in draft_options.items():
            if isinstance(meta, dict) and meta.get("mode") == settings["speculative"]:
                extension_flag = flag
                break
    provider_options = dict(settings["provider_options"])
    if extension_flag:
        draft_path = settings.get(mode_spec.get("file_field") or "") or provider_options.get(extension_flag)
        if draft_path is not None and draft_path != "":
            if isinstance(draft_path, str):
                expanded = Path(draft_path).expanduser()
                if not expanded.is_absolute():
                    raise LocalizedError("{field}: use a full filesystem path.", field=extension_flag)
                if check_files and not expanded.exists():
                    raise LocalizedError("{field}: select an existing file or folder.", field=extension_flag)
                provider_options[extension_flag] = str(expanded)
            else:
                raise LocalizedError("{field}: use a full filesystem path.", field=extension_flag)
        elif check_files:
            raise LocalizedError(
                "{field}: select an existing file or folder.",
                field=mode_spec.get("field_label") or f"{mode_spec['label']} draft",
            )

    draft = selected_draft(settings)
    family = MODEL_FAMILIES[settings["model_family"]]
    projector = None if family.get("text_only") else settings["mmproj"]
    weight_formats = family.get("weight_formats", ("gguf",))
    allow_safetensors = "safetensors" in weight_formats
    if check_files:
        if not settings["executable"] or not Path(settings["executable"]).is_file():
            raise ValueError("Select gufo.exe from a built Gufo directory, with its runtime DLLs.")
        check_model(settings["model"], "Model", sharded=True, allow_safetensors=allow_safetensors)
        if projector:
            check_gguf(projector, "Vision projector")
        if draft is not None:
            allow_safe_draft = allow_safetensors and settings["speculative"] in family.get("safetensors_draft_modes", ())
            check_model(draft, mode_spec["field_label"], sharded=True,
                        allow_safetensors=allow_safe_draft)
        if settings["cache_disk"]:
            directory = Path(settings["cache_disk_dir"])
            if any(path.exists() and not path.is_dir() for path in (directory, *directory.parents)):
                raise ValueError("Disk cache: choose a folder, not a file.")
        for index, row in enumerate(settings["lora_adapters"]):
            check_gguf(row["path"], localized("Text adapter #{index}", index=index), sharded=False)
    provider_args = []
    for flag, value in provider_options.items():
        if flag in draft_options and settings["speculative"] != "off":
            meta = draft_options[flag]
            meta_mode = meta.get("mode") if isinstance(meta, dict) else None
            if meta_mode != settings["speculative"]:
                raise LocalizedError(
                    "{field}: set Speculative decoding to Off when using this extension's drafter.",
                    field=flag,
                )
        spec = option_specs.get(flag)
        if spec:
            opt_type = spec.get("type")
            if opt_type == "boolean":
                if type(value) is not bool:
                    raise LocalizedError("{field}: expected a checkbox value.", field=flag)
            elif opt_type == "integer":
                if type(value) is not int:
                    raise LocalizedError("{field}: enter a whole number.", field=flag)
            elif opt_type == "number":
                if type(value) not in (int, float):
                    raise LocalizedError("{field}: enter a number.", field=flag)
            elif opt_type == "path":
                if not isinstance(value, str):
                    raise LocalizedError("{field}: use a full filesystem path.", field=flag)
                expanded = Path(value).expanduser()
                if not expanded.is_absolute():
                    raise LocalizedError("{field}: use a full filesystem path.", field=flag)
                if check_files and not expanded.exists():
                    raise LocalizedError("{field}: select an existing file or folder.", field=flag)
                value = str(expanded)
            elif opt_type == "string":
                if not isinstance(value, str):
                    raise LocalizedError("{field}: enter a single line of text.", field=flag)
        if value is True:
            provider_args.append(flag)
        elif value is not False and value is not None and value != "":
            provider_args.append(f"{flag}={value}")
    if extension_flag and extension_flag not in provider_options and not check_files:
        # Keep the required DFly path visible in a command preview.
        provider_args.append(f"{extension_flag}=")
    command = [settings["executable"], "serve", "--host", settings["host"],
               "--port", str(settings["port"]), "--sessions", str(settings["sessions"]),
               "llm", "--model", settings["model"]]
    for key, flag in CLI_FIELDS:
        command.extend([flag, str(settings[key])])
    if settings["reasoning_budget"] >= 0:
        command.extend(["--reasoning-budget", str(settings["reasoning_budget"])])
    command.extend(["--preserve-thinking", settings["preserve_thinking"]])
    if settings["cache_ram_off"]:
        command.extend(["--cache-ram-bytes", "off"])
    elif settings["cache_ram_gib"]:
        command.extend(["--cache-ram-bytes", str(settings["cache_ram_gib"] * 1024**3)])
    if settings["cache_disk"]:
        command.extend(["--cache-disk", settings["cache_disk_dir"],
                        "--cache-disk-bytes", str(settings["cache_disk_gib"] * 1024**3),
                        "--cache-disk-staging-bytes", str(settings["cache_disk_staging_gib"] * 1024**3)])
    if settings["think"] != "off" and settings["reasoning_effort"] != "auto":
        command.extend(["--reasoning-effort", settings["reasoning_effort"]])
    if projector:
        command.extend(["--mmproj", projector])
    command.extend(["--speculative", "off" if extension_flag else settings["speculative"]])
    if draft is not None:
        command.extend([mode_spec["flag"], draft])
    for row in settings["lora_adapters"]:
        flag, field = adapter_argument(row)
        command.extend([flag, field])
    if settings["lora_adapters"] and settings["lora_init_without_apply"]:
        command.append(ADAPTER_INACTIVE_FLAG)
    command.extend(provider_args)
    return command
