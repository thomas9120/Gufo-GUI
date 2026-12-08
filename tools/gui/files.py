"""Local file selection and lightweight artifact checks."""

import ctypes
import os
from pathlib import Path
import re


SHARD = re.compile(r"^(.*)-(\d{5})-of-(\d{5})\.gguf$", re.IGNORECASE)


def check_gguf(value, label, *, sharded=False):
    path = Path(value)
    if not value or not path.is_file() or path.suffix.lower() != ".gguf":
        raise ValueError(f"{label}: select an existing GGUF file.")
    with path.open("rb") as stream:
        if stream.read(4) != b"GGUF":
            raise ValueError(f"{label}: the file does not have a GGUF header.")
    match = SHARD.match(path.name)
    if match and sharded:
        prefix, index, count = match.groups()
        if int(index) != 1 or not 1 <= int(count) <= 99999:
            raise ValueError(f"{label}: select the first shard (-00001-of-...).")
        for number in range(1, int(count) + 1):
            sibling = path.with_name(f"{prefix}-{number:05d}-of-{count}{path.suffix}")
            if not sibling.is_file():
                raise ValueError(f"{label}: missing shard {sibling.name}.")


def check_dflash_draft(value, label):
    """Validate a DFlash2 drafter: converted GGUF, safetensors checkpoint, or checkpoint folder."""
    if not value:
        raise ValueError(f"{label}: select an existing GGUF file, safetensors checkpoint, or checkpoint folder.")
    path = Path(value)
    if path.is_dir():
        if not (path / "config.json").is_file() or not (path / "model.safetensors").is_file():
            raise ValueError(f"{label}: checkpoint folder must contain config.json and model.safetensors.")
        return
    if path.is_file():
        suffix = path.suffix.lower()
        if suffix == ".gguf":
            check_gguf(value, label, sharded=True)
            return
        if suffix == ".safetensors":
            if not (path.parent / "config.json").is_file():
                raise ValueError(f"{label}: config.json must be beside the safetensors file.")
            return
    raise ValueError(f"{label}: select an existing GGUF file, safetensors checkpoint, or checkpoint folder.")


def _clean_browse_path(value):
    text = (value or "").strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in ("'", '"'):
        text = text[1:-1].strip()
    if os.name == "nt" and re.fullmatch(r"[A-Za-z]:", text):
        text += "\\"
    return text


def browse_directory(value, kind="gguf"):
    if kind not in ("gguf", "dflash", "executable", "folder", "models_folder", "path"):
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
                shard = SHARD.match(child.name)
                if not is_dir:
                    if kind == "folder" or not child.is_file():
                        continue
                    lower = child.name.lower()
                    if kind in ("gguf", "models_folder") and (not lower.endswith(".gguf") or
                                                              (shard and int(shard[2]) != 1)):
                        continue
                    if kind == "dflash" and (
                        not (lower.endswith(".gguf") or lower.endswith(".safetensors"))
                        or (shard and int(shard[2]) != 1)
                    ):
                        continue
                    if kind == "executable" and not (lower.endswith(".exe") or child.name == "gufo"):
                        continue
                entries.append({"name": child.name, "path": str(path / child.name),
                                "directory": is_dir,
                                "shards": int(shard[3]) if (shard and kind in ("gguf", "models_folder", "dflash")) else 1})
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
