"""Settings survive restarts, and GUI choices generate a safe native argv."""

import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools/gui"))
from command import build_command
from files import browse_directory, check_gguf
from presets import load_document, new_document, resolved_settings, save_document
from settings import DEFAULTS, validate_settings


class ConfigTest(unittest.TestCase):
    def test_bind_address_validation_and_command(self):
        self.assertEqual(validate_settings({})["host"], "127.0.0.1")
        for host in ("127.0.0.1", "0.0.0.0", "192.168.1.10"):
            command = build_command({"host": host})
            self.assertEqual(command[command.index("--host") + 1], host)
        for host in ("", "localhost", "::1", "http://127.0.0.1", "127.0.0.1:8080", "256.1.1.1", None, True):
            with self.subTest(host=host), self.assertRaises(ValueError):
                validate_settings({"host": host})

    def test_round_trip_and_failed_write_preserves_previous_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings/launcher.json"
            self.assertEqual(resolved_settings(load_document(path)), DEFAULTS)
            settings = DEFAULTS | {"model": str(Path(directory) / "模型 & test.gguf"), "speculative": "mtp"}
            save_document(path, new_document(settings))
            self.assertEqual(resolved_settings(load_document(path)), settings)
            before = path.read_bytes()
            with patch("presets.os.replace", side_effect=OSError("disk error")):
                with self.assertRaises(OSError):
                    save_document(path, new_document(settings | {"context": 8192}))
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(list(path.parent.glob("*.tmp")), [])
            path.write_text('{"version": 99, "settings": {}}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Unsupported"):
                resolved_settings(load_document(path))
            path.write_text("{bad json", encoding="utf-8")
            with self.assertRaises(ValueError):
                resolved_settings(load_document(path))

    def test_retired_windows_options_are_ignored_without_writing(self):
        for key, flag in (("debug_tool_calls", "--debug-tool-calls"),
                          ("mtp_draft_vocab", "--mtp-draft-vocab"),
                          ("prompt_lookup", "--prompt-lookup")):
            with self.subTest(key=key):
                self.assertNotIn(key, validate_settings({key: True}))
                self.assertNotIn(flag, build_command({key: True}))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "launcher.json"
            legacy = {"debug_tool_calls": True, "mtp_draft_vocab": "latin",
                      "prompt_lookup": True}
            path.write_text(json.dumps({"version": 1, "settings": legacy}), encoding="utf-8")
            before = path.read_bytes()
            settings = resolved_settings(load_document(path))
            for key in legacy:
                self.assertNotIn(key, settings)
            for flag in ("--debug-tool-calls", "--mtp-draft-vocab", "--prompt-lookup"):
                self.assertNotIn(flag, build_command(settings))
            self.assertEqual(path.read_bytes(), before)

    def test_rejects_invalid_values_before_save_or_launch(self):
        for change in ({"port": True}, {"port": 0}, {"port": 65536}, {"context": -1},
                       {"temperature": float("nan")}, {"temperature": 2.1}, {"top_p": 1.1}, {"top_p": 0},
                       {"top_k": 2.5}, {"seed": 2**60}, {"max_tokens": 0}, {"repeat_penalty": 0},
                       {"think": "yes"}, {"mtp": "false"}, {"speculative": "unknown"},
                       {"preserve_thinking": "true"}, {"cache_disk": 1},
                       {"cache_disk": True, "cache_disk_dir": ""}, {"cache_disk_dir": "relative"},
                       {"cache_disk_gib": 0}, {"cache_disk_gib": 1.5},
                       {"cache_disk_staging_gib": -1}, {"cache_disk_staging_gib": True},
                       {"cache_ram_gib": -1}, {"cache_ram_gib": True},
                       {"cache_ram_gib": 1.5}, {"cache_ram_gib": 65537},
                       {"dflash_model": "relative.gguf"}, {"model": "relative.gguf"},
                       {"served_model_name": "line\nbreak"}, {"extra_args": "--anything"}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                validate_settings(change)

    def test_ram_cap_is_independent_of_disk_cache_and_saved_per_preset(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "launcher.json"
            document = new_document()
            # Older presets gain the automatic default without a write on load.
            document["presets"][0]["settings"].pop("cache_ram_gib")
            path.write_text(json.dumps(document), encoding="utf-8")
            before = path.read_bytes()
            self.assertEqual(resolved_settings(load_document(path))["cache_ram_gib"], 0)
            self.assertEqual(path.read_bytes(), before)
            self.assertNotIn("--cache-ram-bytes", build_command(DEFAULTS))
            for disk_enabled in (False, True):
                settings = DEFAULTS | {"cache_ram_gib": 2, "cache_disk": disk_enabled}
                save_document(path, new_document(settings))
                restored = resolved_settings(load_document(path))
                self.assertEqual(restored, settings)
                command = build_command(restored)
                self.assertEqual(command[command.index("--cache-ram-bytes") + 1], str(2 * 1024**3))

    def test_shards_sidecars_and_paths_with_spaces(self):
        with tempfile.TemporaryDirectory(prefix="gufo files ") as directory:
            root = Path(directory)
            model = root / "模型-00001-of-00003.gguf"
            model.write_bytes(b"GGUF")  # Metadata-only first shards are valid.
            exe = root / "gufo.exe"
            exe.touch()
            settings = DEFAULTS | {"model": str(model), "executable": str(exe)}
            with self.assertRaisesRegex(ValueError, "missing shard"):
                build_command(settings, check_files=True)
            for index in (2, 3):
                (root / f"模型-{index:05d}-of-00003.gguf").write_bytes(b"GGUF")
            command = build_command(settings, check_files=True)
            self.assertEqual(command[0], str(exe))
            self.assertEqual(command[command.index("--model") + 1], str(model))
            self.assertNotIn("--mmproj", command)
            self.assertNotIn("--mtp-model", command)
            with self.assertRaisesRegex(ValueError, "first shard"):
                check_gguf(str(root / "模型-00002-of-00003.gguf"), "Model", sharded=True)
            settings.update(speculative="mtp")
            # Generic family allows built-in MTP without a separate sidecar file.
            builtin_mtp = build_command(settings, check_files=True)
            self.assertEqual(builtin_mtp[builtin_mtp.index("--speculative") + 1], "mtp")
            self.assertNotIn("--mtp-model", builtin_mtp)
            # Families without a built-in MTP head still require the sidecar file.
            with self.assertRaisesRegex(ValueError, "MTP sidecar"):
                build_command(settings | {"model_family": "qwen38_flash_next"}, check_files=True)
            sidecar = root / "mtp & sidecar.gguf"
            sidecar.write_bytes(b"GGUF")
            settings.update(mtp_model=str(sidecar), mmproj=str(sidecar))
            command = build_command(settings, check_files=True)
            for flag in ("--mtp-draft-vocab", "--prompt-lookup"):
                self.assertNotIn(flag, command)
            self.assertEqual(command[command.index("--mtp-model") + 1], str(sidecar))
            self.assertEqual(command[command.index("--mmproj") + 1], str(sidecar))
            sidecar.write_text("not a model")
            with self.assertRaisesRegex(ValueError, "GGUF header"):
                build_command(settings, check_files=True)

    def test_generic_family_accepts_safetensors_checkpoint_folders(self):
        with tempfile.TemporaryDirectory(prefix="gufo safetensors ") as directory:
            root = Path(directory)
            exe = root / "gufo.exe"
            exe.touch()
            gguf = root / "main.gguf"
            gguf.write_bytes(b"GGUF")
            checkpoint = root / "Muse-Glimmer-1.5-30B-INT4"
            checkpoint.mkdir()
            (checkpoint / "config.json").write_text("{}", encoding="utf-8")
            shard1 = checkpoint / "model-00001-of-00002.safetensors"
            shard2 = checkpoint / "model-00002-of-00002.safetensors"
            shard1.touch()
            shard2.touch()
            (checkpoint / "model.safetensors.index.json").write_text(json.dumps({
                "weight_map": {"first": shard1.name, "second": shard2.name},
            }), encoding="utf-8")
            assistant = root / "Muse-Glimmer-1.5-30B-INT4-assistant"
            assistant.mkdir()
            (assistant / "config.json").write_text("{}", encoding="utf-8")
            (assistant / "model.safetensors").touch()

            settings = DEFAULTS | {
                "executable": str(exe), "model": str(checkpoint),
                "speculative": "dflash2", "dflash_model": str(assistant),
            }
            command = build_command(settings, check_files=True)
            self.assertEqual(command[command.index("--model") + 1], str(checkpoint))
            self.assertEqual(command[command.index("--dflash-model") + 1], str(assistant))

            # The same generic family still accepts GGUF main models and drafts.
            gguf_settings = settings | {"model": str(gguf), "dflash_model": str(gguf)}
            command = build_command(gguf_settings, check_files=True)
            self.assertEqual(command[command.index("--model") + 1], str(gguf))

            # A safetensors shard is not a substitute for its checkpoint folder.
            with self.assertRaisesRegex(ValueError, "checkpoint folder, not an individual shard"):
                build_command(settings | {"model": str(shard1), "speculative": "off"}, check_files=True)

            shard2.unlink()
            with self.assertRaisesRegex(ValueError, "missing safetensors shard"):
                build_command(settings, check_files=True)
            (checkpoint / "config.json").unlink()
            with self.assertRaisesRegex(ValueError, "containing config.json"):
                build_command(settings, check_files=True)

            # Curated GGUF families and core MTP/DSpark drafts stay GGUF-only.
            curated = settings | {"model_family": "qwen4_35b_a3b", "speculative": "off"}
            with self.assertRaisesRegex(ValueError, "existing GGUF file"):
                build_command(curated, check_files=True)
            mtp = settings | {"model": str(gguf), "speculative": "mtp", "mtp_model": str(assistant)}
            with self.assertRaisesRegex(ValueError, "existing GGUF file"):
                build_command(mtp, check_files=True)

    def test_safetensors_validation_rejects_corrupt_metadata_and_missing_shards(self):
        with tempfile.TemporaryDirectory(prefix="gufo safetensors errors ") as directory:
            root = Path(directory)
            exe = root / "gufo.exe"
            exe.touch()
            base = DEFAULTS | {"executable": str(exe), "speculative": "off"}

            # Missing or nonexistent path reports the combined format requirement.
            for missing in ("", str(root / "does-not-exist")):
                with self.assertRaisesRegex(ValueError, "existing GGUF file or safetensors checkpoint folder"):
                    build_command(base | {"model": missing}, check_files=True)

            checkpoint = root / "checkpoint"
            checkpoint.mkdir()
            config = checkpoint / "config.json"

            # Corrupt or non-object config.json fails explicitly.
            for bad_config in ("{broken", "[]"):
                config.write_text(bad_config, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "invalid config.json"):
                    build_command(base | {"model": str(checkpoint)}, check_files=True)

            # Valid config.json with no safetensors weights fails.
            config.write_text("{}", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "containing config.json and safetensors weights"):
                build_command(base | {"model": str(checkpoint)}, check_files=True)

            # Unindexed sharded checkpoints still verify sibling shards.
            shard1 = checkpoint / "model-00001-of-00002.safetensors"
            shard2 = checkpoint / "model-00002-of-00002.safetensors"
            shard1.touch()
            with self.assertRaisesRegex(ValueError, r"missing safetensors shard model-00002-of-00002\.safetensors"):
                build_command(base | {"model": str(checkpoint)}, check_files=True)
            shard1.unlink()
            shard2.touch()
            with self.assertRaisesRegex(ValueError, r"missing safetensors shard model-00001-of-00002\.safetensors"):
                build_command(base | {"model": str(checkpoint)}, check_files=True)
            shard1.touch()
            self.assertIn(str(checkpoint), build_command(base | {"model": str(checkpoint)}, check_files=True))

            # Corrupt, non-object, or empty index JSON is rejected.
            index = checkpoint / "model.safetensors.index.json"
            for bad_index in ("{broken", "[]", "{}", json.dumps({"weight_map": {}}),
                              json.dumps({"weight_map": ["model.safetensors"]})):
                index.write_text(bad_index, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, r"invalid model\.safetensors\.index\.json"):
                    build_command(base | {"model": str(checkpoint)}, check_files=True)

            # Traversal, subdirectories, wrong extension, non-strings, and NUL bytes in weight_map are rejected.
            for bad_shard in ("../escape.safetensors", "sub/shard.safetensors", "sub\\shard.safetensors",
                              "weights.bin", "bad\x00.safetensors", 123):
                index.write_text(json.dumps({"weight_map": {"w": bad_shard}}), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "invalid safetensors shard name in the index"):
                    build_command(base | {"model": str(checkpoint)}, check_files=True)

    def test_legacy_mtp_settings_migrate_without_writing(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "launcher.json"
            for enabled, mode in ((True, "mtp"), (False, "off")):
                legacy = {"mtp": enabled, "context": 200000, "draft_tokens": 3,
                          "mtp_model": str(Path(directory) / "mtp.gguf"),
                          "mtp_policy": "survival"}
                path.write_text(json.dumps({"version": 1, "settings": legacy}), encoding="utf-8")
                before = path.read_bytes()
                settings = resolved_settings(load_document(path))
                self.assertEqual(settings["speculative"], mode)
                self.assertNotIn("mtp", settings)
                self.assertNotIn("mtp_policy", settings)
                self.assertEqual(settings["mtp_model"], legacy["mtp_model"])
                self.assertEqual(settings["context"], 200000)
                self.assertNotIn("draft_tokens", settings)
                self.assertNotIn("--draft-tokens", build_command(settings))
                self.assertEqual(path.read_bytes(), before)
                save_document(path, new_document(settings))
                self.assertEqual(resolved_settings(load_document(path)), settings)

    def test_dflash_and_off_do_not_inherit_mtp_flags(self):
        with tempfile.TemporaryDirectory(prefix="gufo draft ") as directory:
            root = Path(directory)
            exe, model, draft = (root / name for name in ("gufo.exe", "main.gguf", "DFlash2.gguf"))
            exe.touch()
            model.write_bytes(b"GGUF")
            settings = DEFAULTS | {
                "executable": str(exe), "model": str(model), "speculative": "dflash2",
                "dflash_model": str(draft), "mtp_model": str(root / "missing-mtp.gguf"),
            }
            with self.assertRaisesRegex(ValueError, "DFlash2 draft"):
                build_command(settings, check_files=True)
            draft.write_bytes(b"GGUF")
            command = build_command(settings, check_files=True)
            self.assertEqual(command[command.index("--speculative") + 1], "dflash2")
            self.assertEqual(command[command.index("--dflash-model") + 1], str(draft))
            for flag in ("--mtp-model", "--draft-tokens"):
                self.assertNotIn(flag, command)
            path = root / "launcher.json"
            save_document(path, new_document(settings))
            self.assertEqual(resolved_settings(load_document(path)), settings)
            draft.unlink()
            command = build_command(settings | {"speculative": "off"}, check_files=True)
            self.assertEqual(command[command.index("--speculative") + 1], "off")
            self.assertNotIn("--dflash-model", command)
            self.assertNotIn("--mtp-model", command)

    def test_reasoning_and_disk_cache_arguments(self):
        command = build_command({})
        self.assertEqual(command[command.index("--preserve-thinking") + 1], "auto")
        self.assertNotIn("--cache-disk", command)
        with tempfile.TemporaryDirectory(prefix="gufo cache ") as directory:
            root = Path(directory)
            exe, model = root / "gufo.exe", root / "model.gguf"
            exe.touch()
            model.write_bytes(b"GGUF")
            cache = root / "new cache" / "snapshots"
            settings = DEFAULTS | {"executable": str(exe), "model": str(model),
                                  "preserve_thinking": False, "think": "off",
                                  "cache_disk": True, "cache_disk_dir": str(cache),
                                  "cache_disk_gib": 16, "cache_disk_staging_gib": 8}
            command = build_command(settings, check_files=True)
            for flag, value in (("--preserve-thinking", "off"), ("--cache-disk", str(cache)),
                                ("--cache-disk-bytes", str(16 * 1024**3)),
                                ("--cache-disk-staging-bytes", str(8 * 1024**3))):
                self.assertEqual(command[command.index(flag) + 1], value)
            self.assertFalse(cache.exists())  # Preview/validation must not create folders.
            automatic = build_command(settings | {"cache_disk_staging_gib": 0})
            self.assertEqual(automatic[automatic.index("--cache-disk-staging-bytes") + 1], "0")
            disabled = build_command(settings | {"cache_disk": False, "preserve_thinking": True})
            self.assertEqual(disabled[disabled.index("--preserve-thinking") + 1], "on")
            self.assertFalse(any(arg.startswith("--cache-disk") for arg in disabled))
            for invalid in (model, model / "child"):
                with self.assertRaisesRegex(ValueError, "folder, not a file"):
                    build_command(settings | {"cache_disk_dir": str(invalid)}, check_files=True)

    def test_folder_picker_groups_shards_without_loading_weights(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "subfolder").mkdir()
            for name in ("model-00001-of-00002.gguf", "model-00002-of-00002.gguf", "mtp.gguf",
                         "model.safetensors", "config.json", "gufo.exe", "notes.txt"):
                (root / name).touch()
            result = browse_directory(directory)
            self.assertEqual([entry["name"] for entry in result["entries"]],
                             ["subfolder", "model-00001-of-00002.gguf", "mtp.gguf"])
            self.assertEqual(result["entries"][1]["shards"], 2)
            self.assertEqual([entry["name"] for entry in browse_directory(directory, "executable")["entries"]],
                             ["subfolder", "gufo.exe"])
            models_folder_result = browse_directory(directory, "models_folder")
            self.assertEqual([entry["name"] for entry in models_folder_result["entries"]],
                             ["subfolder", "model-00001-of-00002.gguf", "mtp.gguf"])
            self.assertEqual(models_folder_result["entries"][1]["shards"], 2)
            leaf = root / "subfolder"
            (leaf / "leaf-model.gguf").touch()
            self.assertEqual([entry["name"] for entry in browse_directory(f' "{leaf}" ', "models_folder")["entries"]],
                             ["leaf-model.gguf"])
            self.assertEqual(browse_directory(str(leaf), "folder")["entries"], [])
            with self.assertRaises(ValueError):
                browse_directory("relative")

    def test_model_picker_offers_gguf_and_safetensors_checkpoint_folders(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            checkpoint = root / "checkpoint"
            checkpoint.mkdir()
            tricky_dir = root / "dir-00001-of-00002.safetensors"
            tricky_dir.mkdir()
            for name in ("model-00001-of-00002.gguf", "model-00002-of-00002.gguf",
                         "model-00001-of-00002.safetensors", "model-00002-of-00002.safetensors",
                         "model.safetensors", "config.json", "notes.txt"):
                (root / name).touch()

            result = browse_directory(directory, "model")
            self.assertEqual([entry["name"] for entry in result["entries"]], [
                "checkpoint", "dir-00001-of-00002.safetensors", "model-00001-of-00002.gguf",
                "model-00001-of-00002.safetensors", "model.safetensors",
            ])
            by_name = {entry["name"]: entry for entry in result["entries"]}
            self.assertEqual(by_name["model-00001-of-00002.gguf"]["shards"], 2)
            self.assertEqual(by_name["model-00001-of-00002.safetensors"]["shards"], 2)
            self.assertEqual(by_name["model.safetensors"]["shards"], 1)
            self.assertTrue(by_name["checkpoint"]["directory"])
            self.assertTrue(by_name["dir-00001-of-00002.safetensors"]["directory"])
            self.assertEqual(by_name["dir-00001-of-00002.safetensors"]["shards"], 1)

            # The existing GGUF-only pickers do not change.
            self.assertNotIn("model.safetensors",
                             [entry["name"] for entry in browse_directory(directory, "gguf")["entries"]])
            self.assertNotIn("model.safetensors",
                             [entry["name"] for entry in browse_directory(directory, "models_folder")["entries"]])


if __name__ == "__main__":
    unittest.main()
