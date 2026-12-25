"""Current engine options and migration of older presets."""
import json
from pathlib import Path
import tempfile
import unittest

from tools.gui.command import build_command
from tools.gui.models import MODEL_FAMILIES
from tools.gui.presets import load_document, new_document, resolved_settings, save_document
from tools.gui.settings import validate_settings


class EngineAlignmentTest(unittest.TestCase):
    def test_legacy_preservation_and_draft_settings_migrate_without_writing(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "launcher.json"
            for old, expected in ((True, "on"), (False, "off")):
                for version in (1, 2):
                    values = {"preserve_thinking": old, "draft_tokens": 3}
                    document = {"version": 1, "settings": values} if version == 1 else new_document()
                    if version == 2:
                        document["presets"][0]["settings"].update(values)
                    before = json.dumps(document).encode()
                    path.write_bytes(before)
                    restored = resolved_settings(load_document(path))
                    self.assertEqual(restored["preserve_thinking"], expected)
                    self.assertNotIn("draft_tokens", restored)
                    self.assertEqual(path.read_bytes(), before)
                    save_document(path, new_document(restored))
                    self.assertEqual(resolved_settings(load_document(path)), restored)

    def test_reasoning_modes_and_ram_off(self):
        for level in ("minimal", "low", "medium", "high", "xhigh", "max"):
            command = build_command({"reasoning_effort": level})
            self.assertEqual(command[command.index("--reasoning-effort") + 1], level)
        for mode in ("auto", "on", "off"):
            command = build_command({"preserve_thinking": mode})
            self.assertEqual(command[command.index("--preserve-thinking") + 1], mode)
        command = build_command({"cache_ram_off": True, "cache_ram_gib": 16, "cache_disk": True})
        self.assertEqual(command[command.index("--cache-ram-bytes") + 1], "off")
        self.assertIn("--cache-disk", command)
        with self.assertRaises(ValueError):
            validate_settings({"cache_ram_off": "off"})

    def test_dspark_checks_support_file_and_emits_only_selected_draft(self):
        with tempfile.TemporaryDirectory(prefix="gufo dspark ") as directory:
            root = Path(directory)
            exe, model, support = (root / name for name in ("gufo.exe", "model.gguf", "support.gguf"))
            exe.touch()
            model.write_bytes(b"GGUF")
            values = {"executable": str(exe), "model": str(model), "model_family": "deepseek_v4_flash",
                      "speculative": "dspark", "dspark_model": str(support), "draft_tokens": 7}
            with self.assertRaisesRegex(ValueError, "DSpark support model"):
                build_command(values, check_files=True)
            support.write_bytes(b"GGUF")
            command = build_command(values, check_files=True)
            self.assertEqual(command[command.index("--dspark-model") + 1], str(support))
            for flag in ("--mtp-model", "--dflash-model", "--draft-tokens"):
                self.assertNotIn(flag, command)
            path = root / "launcher.json"
            save_document(path, new_document(validate_settings(values)))
            self.assertEqual(resolved_settings(load_document(path))["dspark_model"], str(support))
            support.unlink()
            self.assertNotIn("--dspark-model", build_command(values | {"speculative": "off"}, check_files=True))
            for family in ("qwen38_flash_next", "qwen38_27b"):
                with self.assertRaisesRegex(ValueError, "does not support"):
                    validate_settings(values | {"model_family": family})

    def test_deepseek_v41_flash_1214_metadata_sharded_weights_and_projector(self):
        family_id = "deepseek_v4_flash"
        family = MODEL_FAMILIES[family_id]
        self.assertEqual(family["label"], "DeepSeek V4.1 Flash")
        self.assertIn("DeepSeek-V4.1-Flash-1214-UD-IQ2_XXS-00001-of-00006.gguf", family["hint"])
        self.assertIn("DeepSeek-V4.1-Flash-1214-UD-Q2_K_XL-00001-of-00007.gguf", family["hint"])
        self.assertIn("DeepSeek-V4.1-Flash-1214-DSpark-draft-Q2K-Q4K.gguf", family["hint"])
        self.assertNotIn("Text only", family["hint"])
        self.assertIn("mmproj-BF16.gguf", family["projector_hint"])
        self.assertIn("high effort", family["thinking_hint"])

        values = {"model_family": family_id, **family["defaults"]}
        with self.assertRaisesRegex(ValueError, "DeepSeek V4.1 Flash does not support"):
            validate_settings(values | {"speculative": "mtp"})

        with tempfile.TemporaryDirectory(prefix="gufo deepseek41 ") as directory:
            root = Path(directory)
            exe = root / "gufo.exe"
            exe.touch()
            shards = [root / f"DeepSeek-V4.1-Flash-1214-UD-Q2_K_XL-{i:05d}-of-00007.gguf"
                      for i in range(1, 8)]
            dspark = root / "DeepSeek-V4.1-Flash-1214-DSpark-draft-Q2K-Q4K.gguf"
            projector = root / "mmproj-BF16.gguf"
            for gguf in (*shards, dspark, projector):
                gguf.write_bytes(b"GGUF")
            configured = values | {
                "executable": str(exe),
                "model": str(shards[0]),
                "speculative": "dspark",
                "dspark_model": str(dspark),
                "mmproj": str(projector),
            }
            path = root / "launcher.json"
            save_document(path, new_document(configured))
            restored = resolved_settings(load_document(path))
            command = build_command(restored, check_files=True)
            for flag, value in {
                "--model": str(shards[0]),
                "--speculative": "dspark",
                "--dspark-model": str(dspark),
                "--mmproj": str(projector),
                "--think": "auto",
            }.items():
                self.assertEqual(command[command.index(flag) + 1], value)
            for flag in ("--mtp-model", "--dflash-model", "--reasoning-effort", "--model-family"):
                self.assertNotIn(flag, command)

    def test_inkling_defaults_and_optional_components_map_to_gufo_arguments(self):
        family = "inkling_2_mini"
        values = {"model_family": family, **MODEL_FAMILIES[family]["defaults"]}
        command = build_command(values)
        expected = {"--context": "0", "--served-model-name": "inkling-2-mini", "--think": "auto",
                    "--temperature": "1.0", "--top-k": "0", "--top-p": "1.0", "--min-p": "0.0",
                    "--speculative": "off"}
        for flag, value in expected.items():
            self.assertEqual(command[command.index(flag) + 1], value)
        for flag in ("--mmproj", "--dspark-model", "--dflash-model", "--reasoning-effort", "--model-family"):
            self.assertNotIn(flag, command)

        with tempfile.TemporaryDirectory(prefix="gufo inkling ") as directory:
            root = Path(directory)
            exe, model, projector, dflash, dspark = (root / name for name in (
                "gufo.exe", "Inkling-2-Mini-UD-Q4_K_XL.gguf", "mmproj-BF16.gguf",
                "Inkling-2-Mini-DFlash2-Q4_K_M.gguf", "dspark-Inkling-2-Mini-Q8_0.gguf"))
            exe.touch()
            for gguf in (model, projector, dflash, dspark):
                gguf.write_bytes(b"GGUF")
            configured = values | {"executable": str(exe), "model": str(model), "mmproj": str(projector),
                                   "dflash_model": str(dflash), "dspark_model": str(dspark), "think": "off"}
            for mode, draft, draft_flag, inactive_flag in (
                ("dflash2", dflash, "--dflash-model", "--dspark-model"),
                ("dspark", dspark, "--dspark-model", "--dflash-model"),
            ):
                with self.subTest(mode=mode):
                    settings = configured | {"speculative": mode}
                    path = root / "launcher.json"
                    save_document(path, new_document(settings))
                    restored = resolved_settings(load_document(path))
                    command = build_command(restored, check_files=True)
                    for flag, value in {"--model": str(model), "--mmproj": str(projector), "--speculative": mode,
                                        draft_flag: str(draft), "--think": "off"}.items():
                        self.assertEqual(command[command.index(flag) + 1], value)
                    self.assertNotIn(inactive_flag, command)
        with self.assertRaisesRegex(ValueError, "Inkling 2 Mini does not support"):
            validate_settings(values | {"speculative": "mtp"})

    def test_muse_glimmer_1_5_defaults_safetensors_and_gguf_support(self):
        family_id = "muse_glimmer_1_5"
        family = MODEL_FAMILIES[family_id]
        self.assertEqual(family["label"], "Muse Glimmer 1.5")
        self.assertEqual(family["provider"], "muse-glimmer")
        self.assertEqual(family["weight_formats"], ("gguf", "safetensors"))
        self.assertEqual(family["safetensors_draft_modes"], ("dflash2",))
        self.assertIn("Muse-Glimmer-1.5-30B-INT4", family["hint"])
        self.assertIn("Muse-Glimmer-1.5-30B-INT4-assistant", family["hint"])
        self.assertIn("INT4", family["projector_hint"])
        self.assertIn("xhigh", family["thinking_hint"])

        values = {"model_family": family_id, **family["defaults"]}
        command = build_command(values)
        expected = {
            "--served-model-name": "muse-glimmer-1.5",
            "--think": "auto",
            "--temperature": "1.0",
            "--top-p": "0.95",
            "--top-k": "64",
            "--min-p": "0.0",
            "--speculative": "off",
        }
        for flag, value in expected.items():
            self.assertEqual(command[command.index(flag) + 1], value)
        for flag in ("--mmproj", "--dflash-model", "--reasoning-effort", "--model-family"):
            self.assertNotIn(flag, command)

        for mode in ("mtp", "dspark"):
            with self.assertRaisesRegex(ValueError, "Muse Glimmer 1.5 does not support"):
                validate_settings(values | {"speculative": mode})

        with tempfile.TemporaryDirectory(prefix="gufo muse ") as directory:
            root = Path(directory)
            exe = root / "gufo.exe"
            exe.touch()
            checkpoint = root / "Muse-Glimmer-1.5-30B-INT4"
            checkpoint.mkdir()
            (checkpoint / "config.json").write_text("{}", encoding="utf-8")
            shard = checkpoint / "model-00001-of-00002.safetensors"
            shard.touch()
            (checkpoint / "model-00002-of-00002.safetensors").touch()
            assistant = root / "Muse-Glimmer-1.5-30B-INT4-assistant"
            assistant.mkdir()
            (assistant / "config.json").write_text("{}", encoding="utf-8")
            (assistant / "model.safetensors").touch()

            safetensors_settings = values | {
                "executable": str(exe),
                "model": str(checkpoint),
                "speculative": "dflash2",
                "dflash_model": str(assistant),
            }
            path = root / "launcher.json"
            save_document(path, new_document(safetensors_settings))
            restored = resolved_settings(load_document(path))
            self.assertEqual(restored["model_family"], family_id)
            command = build_command(restored, check_files=True)
            for flag, value in {
                "--model": str(checkpoint),
                "--speculative": "dflash2",
                "--dflash-model": str(assistant),
                "--temperature": "1.0",
                "--top-p": "0.95",
                "--top-k": "64",
            }.items():
                self.assertEqual(command[command.index(flag) + 1], value)
            self.assertNotIn("--mmproj", command)

            with self.assertRaisesRegex(ValueError, "checkpoint folder, not an individual shard"):
                build_command(safetensors_settings | {"model": str(shard), "speculative": "off"}, check_files=True)

            # Unsloth GGUF weights with separate DFlash2 GGUF and mmproj also validate cleanly.
            gguf_model = root / "Muse-Glimmer-1.5-30B-UD-Q4_K_XL.gguf"
            gguf_draft = root / "Muse-Glimmer-1.5-30B-DFlash2-Q4_K_M.gguf"
            mmproj = root / "mmproj-BF16.gguf"
            for gguf in (gguf_model, gguf_draft, mmproj):
                gguf.write_bytes(b"GGUF")
            gguf_command = build_command(values | {
                "executable": str(exe),
                "model": str(gguf_model),
                "speculative": "dflash2",
                "dflash_model": str(gguf_draft),
                "mmproj": str(mmproj),
            }, check_files=True)
            for flag, value in {
                "--model": str(gguf_model),
                "--speculative": "dflash2",
                "--dflash-model": str(gguf_draft),
                "--mmproj": str(mmproj),
            }.items():
                self.assertEqual(gguf_command[gguf_command.index(flag) + 1], value)

    def test_nemochonk_defaults_projector_and_separate_mtp_sidecar(self):
        family_id = "nemochonk_nano"
        family = MODEL_FAMILIES[family_id]
        self.assertFalse(family.get("text_only"))
        self.assertNotIn("Text only", family["hint"])
        self.assertIn("mmproj-BF16.gguf", family["projector_hint"])
        values = {"model_family": family_id, **family["defaults"]}
        for mode in ("dspark", "dflash2"):
            with self.assertRaisesRegex(ValueError, "NemoChonk Nano 95B-A7B does not support"):
                validate_settings(values | {"speculative": mode})

        with tempfile.TemporaryDirectory(prefix="gufo nemochonk ") as directory:
            root = Path(directory)
            exe = root / "gufo"
            exe.touch()
            model = root / "NemoChonk-Nano-95B-A7B-Preview-UD-Q4_K_XL-00001-of-00002.gguf"
            second = root / model.name.replace("00001", "00002")
            mtp = root / "mtp-NemoChonk-Nano-95B-A7B-Preview-Q8_0.gguf"
            projector = root / "mmproj-BF16.gguf"
            model.write_bytes(b"GGUF")
            values.update(executable=str(exe), model=str(model))
            with self.assertRaisesRegex(ValueError, "Model: missing shard"):
                build_command(values, check_files=True)
            second.write_bytes(b"GGUF")
            command = build_command(values, check_files=True)
            expected = {"--model": str(model), "--served-model-name": "nemochonk-nano-95b-a7b-q4",
                        "--think": "auto", "--temperature": "1.0", "--top-k": "0", "--top-p": "1.0",
                        "--min-p": "0.005", "--speculative": "off"}
            for flag, value in expected.items():
                self.assertEqual(command[command.index(flag) + 1], value)
            for flag in ("--mmproj", "--mtp-model", "--reasoning-effort"):
                self.assertNotIn(flag, command)

            with self.assertRaisesRegex(ValueError, "Vision projector"):
                build_command(values | {"mmproj": str(projector)}, check_files=True)
            projector.write_bytes(b"GGUF")
            values.update(speculative="mtp", reasoning_effort="max", mmproj=str(projector))
            with self.assertRaisesRegex(ValueError, "MTP sidecar"):
                build_command(values, check_files=True)
            mtp.write_bytes(b"GGUF")
            path = root / "launcher.json"
            save_document(path, new_document(values | {"mtp_model": str(mtp)}))
            restored = resolved_settings(load_document(path))
            self.assertEqual(restored["model_family"], family_id)
            command = build_command(restored, check_files=True)
            for flag, value in {"--mmproj": str(projector), "--speculative": "mtp",
                                "--mtp-model": str(mtp), "--reasoning-effort": "max"}.items():
                self.assertEqual(command[command.index(flag) + 1], value)
            mtp.unlink()
            self.assertNotIn("--mtp-model", build_command(restored | {"speculative": "off"}, check_files=True))

    def test_qwen4_defaults_and_optional_mtp_file_map_to_gufo_arguments(self):
        family = "qwen4_35b_a3b"
        values = {"model_family": family, **MODEL_FAMILIES[family]["defaults"]}
        command = build_command(values)
        expected = {"--served-model-name": "qwen4-35b-a3b-q4", "--think": "auto",
                    "--temperature": "1.0", "--top-p": "0.95", "--top-k": "20", "--min-p": "0.0",
                    "--speculative": "off"}
        for flag, value in expected.items():
            self.assertEqual(command[command.index(flag) + 1], value)
        for flag in ("--mmproj", "--mtp-model", "--reasoning-effort", "--model-family"):
            self.assertNotIn(flag, command)

        with tempfile.TemporaryDirectory(prefix="gufo qwen4 ") as directory:
            root = Path(directory)
            exe, projector, mtp = (root / name for name in (
                "gufo.exe", "mmproj-BF16.gguf", "mtp-Qwen4-35B-A3B-Q8_0.gguf"))
            model = root / "Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf"
            shard2 = root / "Qwen4-35B-A3B-UD-Q4_K_XL-00002-of-00002.gguf"
            exe.touch()
            for gguf in (projector, mtp, model, shard2):
                gguf.write_bytes(b"GGUF")
            configured = values | {"executable": str(exe), "model": str(model),
                                   "mmproj": str(projector), "speculative": "mtp"}
            # The weights carry the MTP head: launching needs no draft file.
            path = root / "launcher.json"
            save_document(path, new_document(configured))
            restored = resolved_settings(load_document(path))
            command = build_command(restored, check_files=True)
            for flag, value in {"--model": str(model), "--mmproj": str(projector),
                                "--speculative": "mtp"}.items():
                self.assertEqual(command[command.index(flag) + 1], value)
            self.assertNotIn("--mtp-model", command)
            # An explicit draft file still passes through unchanged.
            for draft in (model, mtp):
                command = build_command(configured | {"mtp_model": str(draft)}, check_files=True)
                self.assertEqual(command[command.index("--mtp-model") + 1], str(draft))
            # Sharded draft files must point to the first shard with all siblings present.
            with self.assertRaisesRegex(ValueError, "MTP sidecar: select the first shard"):
                build_command(configured | {"mtp_model": str(shard2)}, check_files=True)
            incomplete_draft = root / "incomplete-00001-of-00002.gguf"
            incomplete_draft.write_bytes(b"GGUF")
            with self.assertRaisesRegex(ValueError, "MTP sidecar: missing shard"):
                build_command(configured | {"mtp_model": str(incomplete_draft)}, check_files=True)
            # Families without a built-in MTP head still require the draft file.
            with self.assertRaisesRegex(ValueError, "MTP sidecar"):
                build_command(configured | {"model_family": "qwen38_flash_next"}, check_files=True)

            # DFlash2 drafts are converted GGUFs; Gufo's loader reads only GGUF.
            dflash_gguf = root / "Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf"
            dflash_gguf.write_bytes(b"GGUF")
            ckpt_dir = root / "Qwen4-35B-A3B-Dflash2"
            ckpt_dir.mkdir()
            ckpt_weights = ckpt_dir / "model.safetensors"
            ckpt_weights.write_bytes(b"weights")
            dflash_base = configured | {"speculative": "dflash2"}
            with self.assertRaisesRegex(ValueError, "DFlash2 draft"):
                build_command(dflash_base, check_files=True)
            settings = dflash_base | {"dflash_model": str(dflash_gguf)}
            save_document(path, new_document(settings))
            restored = resolved_settings(load_document(path))
            command = build_command(restored, check_files=True)
            self.assertEqual(command[command.index("--speculative") + 1], "dflash2")
            self.assertEqual(command[command.index("--dflash-model") + 1], str(dflash_gguf))
            self.assertNotIn("--mtp-model", command)
            for draft in (ckpt_weights, ckpt_dir):
                with self.subTest(dflash_draft=draft.name):
                    with self.assertRaisesRegex(ValueError, "select an existing GGUF file"):
                        build_command(dflash_base | {"dflash_model": str(draft)}, check_files=True)
        with self.assertRaisesRegex(ValueError, "Qwen4 35B-A3B does not support"):
            validate_settings(values | {"speculative": "dspark"})
