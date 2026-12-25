"""Local file selection and lightweight artifact checks."""

import ctypes
import json
import os
from pathlib import Path
import re

from tools.gui.errors import LocalizedError


SHARD = re.compile(r"^(.*)-(\d{5})-of-(\d{5})\.gguf$", re.IGNORECASE)
SAFETENSORS_SHARD = re.compile(r"^(.*)-(\d{5})-of-(\d{5})\.safetensors$", re.IGNORECASE)


def check_gguf(value, label, *, sharded=False):
    path = Path(value)
    if not value or not path.is_file() or path.suffix.lower() != ".gguf":
        raise LocalizedError("{label}: select an existing GGUF file.", label=label)
    with path.open("rb") as stream:
        if stream.read(4) != b"GGUF":
            raise LocalizedError("{label}: the file does not have a GGUF header.", label=label)
    match = SHARD.match(path.name)
    if match and sharded:
        prefix, index, count = match.groups()
        if int(index) != 1 or not 1 <= int(count) <= 99999:
            raise LocalizedError("{label}: select the first shard (-00001-of-...).", label=label)
        for number in range(1, int(count) + 1):
            sibling = path.with_name(f"{prefix}-{number:05d}-of-{count}{path.suffix}")
            if not sibling.is_file():
                raise LocalizedError("{label}: missing shard {name}.", label=label, name=sibling.name)


def _safetensors_requirement_error(label):
    return LocalizedError(
        "{label}: select a checkpoint folder containing config.json and safetensors weights.",
        label=label,
    )


def check_safetensors_directory(value, label):
    """Check the metadata and shard presence of a Hugging Face checkpoint folder."""
    path = Path(value)
    config_path = path / "config.json"
    if not config_path.is_file():
        raise _safetensors_requirement_error(label)
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise LocalizedError("{label}: invalid config.json.", label=label) from None
    if not isinstance(config, dict):
        raise LocalizedError("{label}: invalid config.json.", label=label)

    index_path = path / "model.safetensors.index.json"
    shard_names = set()
    if index_path.exists():
        try:
            index = json.loads(index_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise LocalizedError("{label}: invalid model.safetensors.index.json.", label=label) from None
        weight_map = index.get("weight_map") if isinstance(index, dict) else None
        if not isinstance(weight_map, dict) or not weight_map:
            raise LocalizedError("{label}: invalid model.safetensors.index.json.", label=label)
        for shard in weight_map.values():
            if (not isinstance(shard, str) or not shard.lower().endswith(".safetensors")
                    or "\x00" in shard or Path(shard).name != shard or "/" in shard or "\\" in shard):
                raise LocalizedError("{label}: invalid safetensors shard name in the index.", label=label)
            shard_names.add(shard)
    else:
        try:
            present = [child.name for child in path.iterdir()
                       if child.is_file() and child.suffix.lower() == ".safetensors"]
        except OSError:
            raise _safetensors_requirement_error(label) from None
        for name in present:
            shard_names.add(name)
            match = SAFETENSORS_SHARD.match(name)
            if match:
                prefix, _index, count = match.groups()
                if 1 <= int(count) <= 99999:
                    suffix = Path(name).suffix
                    shard_names.update(f"{prefix}-{number:05d}-of-{count}{suffix}"
                                       for number in range(1, int(count) + 1))
    if not shard_names:
        raise _safetensors_requirement_error(label)
    for name in sorted(shard_names):
        if not (path / name).is_file():
            raise LocalizedError("{label}: missing safetensors shard {name}.", label=label, name=name)


def check_model(value, label, *, sharded=False, allow_safetensors=False):
    """Check a GGUF file or, when enabled, a safetensors checkpoint directory."""
    path = Path(value)
    if allow_safetensors:
        if value and path.is_dir():
            check_safetensors_directory(path, label)
            return
        if value and path.is_file() and path.suffix.lower() == ".safetensors":
            raise LocalizedError(
                "{label}: select the safetensors checkpoint folder, not an individual shard.",
                label=label,
            )
        if not value or not path.is_file() or path.suffix.lower() != ".gguf":
            raise LocalizedError(
                "{label}: select an existing GGUF file or safetensors checkpoint folder.",
                label=label,
            )
    check_gguf(value, label, sharded=sharded)


def _clean_browse_path(value):
    text = (value or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ("'", '"'):
        text = text[1:-1].strip()
    if os.name == "nt" and re.fullmatch(r"[A-Za-z]:", text):
        text += "\\"
    return text


def browse_directory(value, kind="gguf"):
    if kind not in ("gguf", "model", "executable", "folder", "models_folder", "path"):
        raise ValueError("Unknown file picker type.")
    cleaned = _clean_browse_path(value)
    path = Path(cleaned or Path.home()).expanduser()
    if not path.is_absolute() or not path.is_dir():
        raise ValueError("Choose an existing folder using its full path.")
    path = path.resolve()
    entries = []
    with os.scandir(path) as children:
        for child in children:
            if len(entries) >= 2000:
                raise ValueError("This folder has too many entries. Enter a more specific folder.")
            try:
                is_dir = child.is_dir()
                shard_count = 1
                if not is_dir:
                    if kind == "folder" or not child.is_file():
                        continue
                    shard = SHARD.match(child.name)
                    safe_shard = SAFETENSORS_SHARD.match(child.name) if kind == "model" else None
                    lower = child.name.lower()
                    if kind in ("gguf", "models_folder") and (not lower.endswith(".gguf") or
                                                              (shard and int(shard[2]) != 1)):
                        continue
                    if kind == "model":
                        if lower.endswith(".gguf"):
                            if shard and int(shard[2]) != 1:
                                continue
                        elif lower.endswith(".safetensors"):
                            if safe_shard and int(safe_shard[2]) != 1:
                                continue
                        else:
                            continue
                    if kind == "executable" and not (lower.endswith(".exe") or child.name == "gufo"):
                        continue
                    if shard and kind in ("gguf", "models_folder", "model"):
                        shard_count = int(shard[3])
                    elif safe_shard:
                        shard_count = int(safe_shard[3])
                entries.append({"name": child.name, "path": str(path / child.name),
                                "directory": is_dir, "shards": shard_count})
            except OSError:
                continue  # A deleted or inaccessible entry need not hide the folder.
    entries.sort(key=lambda entry: (not entry["directory"], entry["name"].casefold()))
    roots = [str(Path.home())]
    if os.name == "nt":
        # A bitmask avoids touching each drive; probing a disconnected network
        # drive can stall every folder change for seconds.
        drives = ctypes.windll.kernel32.GetLogicalDrives()
        roots.extend(f"{chr(65 + index)}:\\" for index in range(26) if drives >> index & 1)
    else:
        roots.append("/")
    return {"path": str(path), "parent": str(path.parent), "roots": roots, "entries": entries}
