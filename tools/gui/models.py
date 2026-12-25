"""Curated UI families, not a claim of compatibility with a selected artifact."""

from tools.gui.errors import LocalizedError

REASONING_LEVELS = ("auto", "minimal", "low", "medium", "high", "xhigh", "max")
SPECULATIVE_MODES = {
    "off": {"label": "Off", "file_field": None},
    "mtp": {
        "label": "MTP",
        "file_field": "mtp_model",
        "field_label": "MTP sidecar",
        "aria_label": "Choose MTP sidecar",
        "flag": "--mtp-model",
        "path_kind": "gguf",
        "placeholder": "Matching shared Q8_0 sidecar",
        "optional_placeholder": "Leave blank to use the model's built-in MTP head",
    },
    "dspark": {
        "label": "DSpark",
        "file_field": "dspark_model",
        "field_label": "DSpark support model",
        "aria_label": "Choose DSpark support model",
        "flag": "--dspark-model",
        "path_kind": "gguf",
    },
    "dflash2": {
        "label": "DFlash2",
        "file_field": "dflash_model",
        "field_label": "DFlash2 draft",
        "aria_label": "Choose DFlash2 draft",
        "flag": "--dflash-model",
        "path_kind": "gguf",
        "placeholder": "Matching DFlash2 draft GGUF",
        "safetensors_placeholder": "Matching DFlash2 draft GGUF or checkpoint folder",
        "field_hint": "Uses Gufo's adaptive DFlash2 defaults.",
    },
    "dfly": {
        "label": "DFly",
        "file_field": "dfly_model",
        "field_label": "DFly2 draft",
        "aria_label": "Choose DFly2 draft",
        "draft_flag": "--dfly-model",
        "path_kind": "path",
        "placeholder": "DFly2 or DFly2.1 file or checkpoint folder",
        "draft_hint": "Select a DFly2 or DFly2.1 safetensors file or checkpoint directory.",
    },
}
MODEL_FAMILIES = {
    "generic": {
        "label": "Other / existing configuration",
        "speculative": ("off", "mtp", "dflash2", "dspark", "dfly"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {},
        "weight_formats": ("gguf", "safetensors"),
        "safetensors_draft_modes": ("dflash2",),
        # Extension and custom models may carry a built-in MTP head.
        "optional_draft_modes": ("mtp",),
        "hint": ("Choose GGUF files or safetensors checkpoint folders. "
                 "Gufo checks artifact compatibility when loading."),
    },
    "deepseek_v4_flash": {
        "label": "DeepSeek V4.1 Flash",
        "speculative": ("off", "dspark"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "auto", "reasoning_effort": "auto"},
        "hint": ("Select the first shard of a DeepSeek V4.1 Flash 1214 GGUF (such as "
                 "DeepSeek-V4.1-Flash-1214-UD-IQ2_XXS-00001-of-00006.gguf or "
                 "DeepSeek-V4.1-Flash-1214-UD-Q2_K_XL-00001-of-00007.gguf). For DSpark, select "
                 "DeepSeek-V4.1-Flash-1214-DSpark-draft-Q2K-Q4K.gguf. Gufo checks compatibility when loading."),
        "projector_hint": "Select mmproj-BF16.gguf from DeepSeek V4.1 Flash to accept images.",
        "thinking_hint": ("Auto uses high effort. Set Thinking to Off to disable thinking, or lower the level to "
                          "shorten it. Clients can override the level per request."),
    },
    "inkling_2_mini": {
        "label": "Inkling 2 Mini",
        "speculative": ("off", "dflash2", "dspark"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "auto", "reasoning_effort": "auto", "context": 0,
                     "served_model_name": "inkling-2-mini", "temperature": 1.0,
                     "top_k": 0, "top_p": 1.0, "min_p": 0.0},
        "hint": ("Use Inkling-2-Mini-UD-Q4_K_XL.gguf. For DFlash2, select Inkling-2-Mini-DFlash2-Q4_K_M.gguf. "
                 "For DSpark on older Gufo builds, select dspark-Inkling-2-Mini-Q8_0.gguf."),
        "projector_hint": "Select mmproj-BF16.gguf from Inkling 2 Mini to accept images.",
        "thinking_off_label": "Lowest effort",
        "thinking_hint": "Auto uses high effort. Inkling may still emit a short thought at the lowest effort. Clients can override the level per request.",
    },
    "muse_glimmer_1_5": {
        "label": "Muse Glimmer 1.5",
        "provider": "muse-glimmer",
        "speculative": ("off", "dflash2"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "auto", "reasoning_effort": "auto",
                     "served_model_name": "muse-glimmer-1.5", "temperature": 1.0,
                     "top_p": 0.95, "top_k": 64, "min_p": 0.0},
        "weight_formats": ("gguf", "safetensors"),
        "safetensors_draft_modes": ("dflash2",),
        "hint": ("Requires the muse_glimmer extension. Select Meta's Muse-Glimmer-1.5-30B-INT4 "
                 "checkpoint folder or an Unsloth GGUF (such as UD-Q4_K_XL or UD-IQ4_XS). "
                 "For DFlash2, select Meta's Muse-Glimmer-1.5-30B-INT4-assistant folder or "
                 "Unsloth's DFlash2 GGUF."),
        "projector_hint": ("Leave blank for Meta's INT4 checkpoint folder (vision weights are included). "
                           "For GGUF models, select the matching mmproj GGUF to accept images."),
        "thinking_hint": ("Auto uses xhigh effort. Gufo maps the levels to Muse Glimmer's low, medium, "
                          "high and xhigh. With Thinking Off, it answers directly unless tools are offered. "
                          "Clients can override the level per request."),
    },
    "nemochonk_nano": {
        "label": "NemoChonk Nano 95B-A7B",
        "provider": "nemochonk-nano",
        "speculative": ("off", "mtp"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "auto", "reasoning_effort": "auto",
                     "served_model_name": "nemochonk-nano-95b-a7b-q4", "temperature": 1.0,
                     "top_k": 0, "top_p": 1.0, "min_p": 0.005},
        "hint": ("Keep both Unsloth UD-Q4_K_XL shards together and select "
                 "NemoChonk-Nano-95B-A7B-Preview-UD-Q4_K_XL-00001-of-00002.gguf."),
        "projector_hint": "Select mmproj-BF16.gguf from NemoChonk Nano 95B-A7B to accept images.",
        "draft_hints": {"mtp": "MTP requires mtp-NemoChonk-Nano-95B-A7B-Preview-Q8_0.gguf."},
        "thinking_off_label": "Lowest effort",
        "thinking_hint": ("Auto uses high effort. Gufo maps the levels to low, high and max. "
                          "NemoChonk may still reason at the lowest effort."),
    },
    "qwen38_flash_next": {
        "label": "Qwen3.8-Flash-Next",
        "speculative": ("off", "mtp"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "on", "reasoning_effort": "auto", "temperature": 1.0,
                     "top_p": 0.95, "top_k": 20, "min_p": 0.0},
        "hint": "MTP needs a matching shared Q8_0 sidecar. Gufo checks projector compatibility when loading.",
    },
    "qwen38_27b": {
        "label": "Qwen3.8-27B",
        "speculative": ("off", "dflash2"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "auto", "reasoning_effort": "auto"},
        "hint": "DFlash2 needs a matching draft and uses Gufo's adaptive defaults. Sampling remains editable.",
    },
    "qwen4_35b_a3b": {
        "label": "Qwen4 35B-A3B",
        "speculative": ("off", "dflash2", "mtp"),
        "reasoning_effort": REASONING_LEVELS,
        "defaults": {"think": "auto", "reasoning_effort": "auto",
                     "served_model_name": "qwen4-35b-a3b-q4", "temperature": 1.0,
                     "top_p": 0.95, "top_k": 20, "min_p": 0.0},
        "hint": ("Use Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf. For DFlash2, select a converted "
                 "DFlash2 GGUF such as Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf; Gufo loads only GGUF "
                 "drafts, so RadixArk's safetensors checkpoint must be converted first. MTP drafts "
                 "with the model's own head: leave the MTP file blank, or select the first shard or "
                 "mtp-Qwen4-35B-A3B-Q8_0.gguf."),
        "projector_hint": "Select mmproj-BF16.gguf from Qwen4 35B-A3B to accept images.",
        "thinking_hint": ("Auto uses high effort. Gufo maps the levels to Qwen4's low, high and xhigh. "
                          "Clients can override the level per request."),
        # The weights carry the MTP head, so serve needs no draft file for this mode.
        "optional_draft_modes": ("mtp",),
    },
}


def validate_model_settings(settings):
    family = MODEL_FAMILIES[settings["model_family"]]
    if settings["speculative"] not in family["speculative"]:
        raise LocalizedError(
            "{name} does not support {mode} speculative decoding.",
            name=family["label"],
            mode=settings["speculative"],
        )
    if settings["reasoning_effort"] not in family["reasoning_effort"]:
        raise LocalizedError("Unsupported reasoning level for {name}.", name=family["label"])
