# Text Adapters (LoRA & Steering Vectors) Plan

Tracking plan for adding upstream Gufo text LoRA adapters (`#1535`–`#1538`, `#1681`, `#1956`–`#1968`, `#2036`–`#2040`) and text steering vectors (`#1978`) to Gufo-GUI while keeping the Launcher interface uncluttered and preserving full backward compatibility with older Gufo builds.

## Decisions

1. **UI placement — collapsible Launcher card + conditional Server runtime controls:**
   - Place adapter launch configuration inside a **collapsible `<details class="card">` ("Text adapters")** in the Launcher form (directly above **More options**), collapsed by default with a dynamic summary pill (e.g., `Off` or `2 configured · apply on start` / `2 configured · start inactive`).
   - Keep the topbar cleanly at `Launcher` | `Setup` so presets, Start/Stop, dirty-state tracking, and Command preview stay unified on one screen without adding a third tab.
   - When the running server reports registered adapters via `GET /lora-adapters`, reveal a compact **Active adapters** panel inside the **Server** card for live default-scale updates (`POST /lora-adapters`) without restarting Gufo. When no adapters are registered (or on older Gufo binaries), the Server card stays visually unchanged.
2. **Unified ordered list for LoRA and steering vectors:**
   - Upstream Gufo assigns 0-based adapter IDs (`0, 1, 2, …`) in a single unified CLI order across `--lora`, `--lora-scaled`, `--steering-ablation`, and `--steering-addition`, and exposes all of them together through `GET/POST /lora-adapters` and per-request `"lora"`.
   - Model `lora_adapters` as a single ordered list of `{path, scale, kind}` entries (`kind`: `"lora"` default, `"steering_ablation"`, `"steering_addition"`), with a companion boolean `lora_init_without_apply` (`--lora-init-without-apply`).
   - Supporting steering kinds in the same schema from day one prevents a future preset migration while keeping the default row simple (`LoRA` + file picker + scale `1`).
3. **Backward compatibility with older Gufo checkouts:**
   - When `lora_adapters` is empty, `build_command()` emits **no** adapter flags (including omitting `--lora-init-without-apply`), so older Gufo builds (such as commit `324bd708`) continue working untouched.
   - `extensions.inspect_executable()` inspects `gufo serve llm --help` (which it already invokes) to report `capabilities.text_lora` and `capabilities.text_steering`. The UI displays an inline warning if adapters are configured against an executable that does not advertise those flags, without locking out presets or command previews.
   - `ProcessManager._watch()` probes `GET /lora-adapters` only when `state == "ready"` and silently treats 404/network errors as unavailable (matching `/props`).
4. **Preserve adapters when changing quantization / main model:**
   - Unlike draft sidecars or `mmproj`, changing `Main model` does **not** wipe `lora_adapters` (users frequently swap between e.g. Q4 and Q8 checkpoints of the same model while keeping the same LoRAs). Users can remove individual rows or clear the list explicitly.
5. **Non-blocking model family guidance:**
   - Annotate curated families in `tools/gui/models.py` (`qwen38_27b`, `qwen38_flash_next`, `qwen4_35b_a3b`, `inkling_2_mini` supported; `deepseek_v4_flash` currently unsupported) to show helpful hints without hard-blocking launch, so future Gufo engine updates work immediately.

---

## Data Model & Upstream Contracts

### Preset Settings Schema (`tools/gui/settings.py`)

Stored per preset (excluded from `LAUNCHER_FIELDS` in `tools/gui/presets.py`, preserved across Export/Import, defaulted automatically when loading older `launcher.json` files without rewriting on load):

```json
{
  "lora_adapters": [
    {
      "path": "C:\\Models\\adapters\\my-lora.gguf",
      "scale": 1.0,
      "kind": "lora"
    }
  ],
  "lora_init_without_apply": false
}
```

- **Max entries:** `MAX_LORA_ADAPTERS = 32` (keeps `launcher.json` and 32 KiB `POST /api/presets` payloads bounded).
- **Entry validation (matching upstream `src/cli/dispatch/src/lora.rs`):**
  - `path`: non-empty single-line string, absolute filesystem path (`Path(value).expanduser().is_absolute()`).
  - `kind`: one of `"lora"`, `"steering_ablation"`, `"steering_addition"` (defaults to `"lora"` if omitted).
  - `scale`: finite `int | float` (negative, zero, and positive values are all valid in Gufo), representable as a finite IEEE-754 float32 (`struct.pack("<f", scale)` does not overflow, and a nonzero input must not underflow to float32 `0.0`).
- **`CORE_CLI_FLAGS` additions:** `--lora`, `--lora-scaled`, `--steering-ablation`, `--steering-addition`, `--lora-init-without-apply` (preventing collision with `provider_options`).

### CLI Flag Emission (`tools/gui/command.py`)

Emit one flag per entry in exact list order so Gufo's 0-based IDs match `#0, #1, …` in the UI:

- `kind == "lora"` and `scale == 1.0` → `--lora <csv_field(path)>`
- `kind == "lora"` and `scale != 1.0` → `--lora-scaled <csv_field(f"{path}:{scale_str}")>`
- `kind == "steering_ablation"` → `--steering-ablation <csv_field(f"{path}:{scale_str}")>`
- `kind == "steering_addition"` → `--steering-addition <csv_field(f"{path}:{scale_str}")>`
- `lora_init_without_apply == True` (when `lora_adapters` is non-empty) → `--lora-init-without-apply`

**CSV quoting rule (`lora.rs` compatibility):** Gufo parses every adapter flag value as a CSV row (even when repeated once per file) and splits `PATH:SCALE` at the last `:`. Whenever a field contains `,` or `"`, wrap the entire field in `"` and double any embedded `"` (`""`). Windows drive letters (`C:\...`) require no special handling.

**File check (`check_files=True`):** Validate every entry with `check_gguf(entry["path"], f"Text adapter #{index}", sharded=False)` (existing single `.gguf` file with `GGUF` magic header).

### Live Runtime Endpoints (`gufo serve llm`)

- `GET /lora-adapters` → `[{"id": 0, "path": "...", "scale": 1.0, "task_name": "...", "prompt_prefix": "...", "steering": "ablation"|"addition" (optional)}]`
- `POST /lora-adapters` → body `[{"id": 0, "scale": 0.5}]` (omitted IDs become `0`; `[]` resets all defaults to stock; invalid ID/duplicate/missing scale returns HTTP 400).

---

## Implementation Checklist

### Phase 1: Backend Settings, Command Builder & Capability Detection
- [ ] **`tools/gui/settings.py`**
  - [ ] Add `--lora`, `--lora-scaled`, `--steering-ablation`, `--steering-addition`, `--lora-init-without-apply` to `CORE_CLI_FLAGS`.
  - [ ] Add `lora_adapters: []` and `lora_init_without_apply: False` to `DEFAULTS`.
  - [ ] Implement `validate_lora_adapters()` (list bounds, strict key set `{"path", "scale", "kind"}`, absolute single-line path, valid `kind`, finite non-underflowing float32 `scale`) and invoke it from `validate_settings()`.
- [ ] **`tools/gui/command.py`**
  - [ ] Add CSV-escaping helper for adapter arguments (handling commas, embedded quotes, and clean float formatting without trailing noise).
  - [ ] Validate each adapter file with `check_gguf(..., sharded=False)` when `check_files=True`.
  - [ ] Emit repeated `--lora` / `--lora-scaled` / `--steering-ablation` / `--steering-addition` flags in exact ID order, plus `--lora-init-without-apply` when enabled with at least one adapter.
- [ ] **`tools/gui/extensions.py`**
  - [ ] Parse `gufo serve llm --help` for `Text adapters:` flags and include `capabilities: {"text_lora": bool, "text_steering": bool}` in `inspect_executable()` output (defaulting both to `False` on older/unavailable binaries).
- [ ] **`tools/gui/models.py`**
  - [ ] Add non-blocking `text_adapters` metadata/hints per family (`qwen38_27b`, `qwen38_flash_next`, `qwen4_35b_a3b`, `inkling_2_mini` supported; `deepseek_v4_flash` unsupported note).

### Phase 2: Live Runtime Polling & Scale Update Proxy
- [ ] **`tools/gui/engine_props.py`**
  - [ ] Add `fetch_lora_adapters(client, url)` (GET `/lora-adapters`, returns validated list or `None` on 404/error) and `post_lora_adapters(client, url, scales)` (POST `/lora-adapters`, surfaces Gufo's HTTP 400 JSON error message as `ValueError`).
- [ ] **`tools/gui/launcher_process.py`**
  - [ ] Track `self.lora_adapters` and active endpoint host/port (`connect_host`, `port`) on `ProcessManager`; clear on start/stop.
  - [ ] Poll `GET /lora-adapters` alongside `/props` in `_watch()` when `state == "ready"`, and expose `"lora_adapters"` in `snapshot()`.
  - [ ] Add `ProcessManager.update_lora_adapters(scales)` to POST updated default scales to the owned running Gufo process (using `urllib.request.ProxyHandler({})` with no shell proxy inheritance) and immediately refresh `self.lora_adapters`.
- [ ] **`tools/gui/server.py`**
  - [ ] Add `POST /api/lora-adapters` (protected by `X-Gufo-Token`, localhost `Origin`, and `action_lock`): validates `{"adapters": [{"id": int, "scale": float}]}` (non-negative unique int IDs, finite float32 scales), calls `manager.update_lora_adapters(...)`, and returns the refreshed status/adapter list.

### Phase 3: Frontend Collapsible Launcher Card & Runtime Controls
- [ ] **`tools/gui/templates/index.html`**
  - [ ] Add `<details id="adapters-card" class="card advanced">` inside `<form id="settings-form">` above **More options**:
    - Summary showing `"Text adapters"` + live summary text (e.g., `None configured` / `{count} configured` / `{count} configured · start inactive`).
    - Capability warning banner (shown when adapters are configured but `extensions.capabilities.text_lora` or `text_steering` is `false`) and family hint line.
    - Ordered adapter list container (`#lora-adapters-list`), **Add adapter** button, and **`--lora-init-without-apply`** checkbox (`#lora_init_without_apply`).
    - Compact usage hint (0-based API IDs follow list order, VRAM stays resident even at scale `0`, MTP/DFlash2 keep stock weights, clients can override per request).
  - [ ] Add a conditional **Active text adapters** block (`#runtime-adapters-section`, `hidden` when empty/unavailable) inside the **Server** card in `tools/gui/templates/index.html`:
    - Displays each registered adapter's `#id`, filename (full path on hover), type badge (`LoRA` / `Ablation` / `Addition`), optional `task_name` / `prompt_prefix` metadata, and editable scale input.
    - **Apply scales** and **Reset to stock (0)** buttons calling `POST /api/lora-adapters`, pausing input overwrites while the user is editing scales.
- [ ] **`tools/gui/static/settings-form.js`**
  - [ ] Update `sameValue()` to recursively compare arrays of plain objects so preset dirty-state and running-vs-form diff detection stay exact.
  - [ ] Exclude `lora_adapters` from `scalarKeys`; manage ordered adapter rows (ID badge `#0, #1, …`, `Kind` select, path input + `data-browse` `data-kind="gguf"` button + filename preview, `Scale` numeric input, move up/down, remove).
  - [ ] Disable `#lora_init_without_apply` (or visually mute it) when no adapters are added, while preserving its saved state cleanly.
  - [ ] Update `valid()` to open `<details id="adapters-card">` automatically if an invalid adapter input fails form submission.
  - [ ] Update `setExtensions()` / `update()` to display capability warnings and family hints.
- [ ] **`tools/gui/static/runtime.js`** (or a dedicated `tools/gui/static/runtime-adapters.js` module)
  - [ ] Render live `state.lora_adapters` in `#runtime-adapters-section`, preserve local unsaved scale edits across 1s status polls, and wire **Apply scales** / **Reset to stock (0)** with busy state and notice feedback.
- [ ] **`tools/gui/static/style.css`**
  - [ ] Style adapter rows (compact responsive grid for `#id`, kind, path + Choose, scale, reorder/remove controls) and the runtime adapters table in both light and dark themes.
- [ ] **`tools/gui/static/locales/zh-CN.js`**
  - [ ] Add Simplified Chinese translations for every new UI label, summary string, hint, warning, and validation message.

### Phase 4: Verification & Automated Tests
- [ ] **Python unit & HTTP tests (`tests/tools/`)**
  - [ ] `gui_engine_alignment_test.py` & `gui_config_test.py`: adapter validation (negative/zero/positive scales, float32 overflow/underflow rejection, non-absolute paths, max count, `CORE_CLI_FLAGS` rejection in `provider_options`), `build_command()` ID ordering, `--lora` vs `--lora-scaled`, `--steering-ablation` / `--steering-addition`, `--lora-init-without-apply`, CSV escaping for commas & quotes, Windows drive letters, GGUF header checks, and empty-list zero-flag compatibility.
  - [ ] `gui_presets_test.py`: preset save/load, older preset migration without rewriting on load, and Export/Import round-trip with `lora_adapters`.
  - [ ] `gui_extensions_test.py`: `--help` capability parsing for both older (no `Text adapters:` section) and current (`--lora-scaled` + `--steering-ablation`) Gufo outputs.
  - [ ] `gui_process_test.py`, `gui_props_test.py`, `gui_server_test.py`: `GET /lora-adapters` polling + 404 fallback, `POST /api/lora-adapters` validation, auth/origin guards, proxy forwarding, and upstream HTTP 400 error propagation.
- [ ] **Frontend DOM & i18n tests (`tests/tools/gui_dom_test.mjs`, `tests/tools/gui_runtime_dom_test.mjs`)**
  - [ ] Adding, editing, reordering, removing adapter rows; ID badges updating in order; `sameSettings()` dirty tracking; collapsed summary pill updates; capability warning banner; preset restore; file picker `gguf` selection into dynamic adapter inputs.
  - [ ] Live runtime adapter rendering, editing scales without poll clobbering, **Apply scales** / **Reset to stock (0)** calls, and full `zh-CN` translation coverage.
- [ ] **Full test run**
  - [ ] Run all Python tests (`tests/tools/*_test.py`) and Node DOM tests (`tests/tools/gui_dom_test.mjs`, `tests/tools/gui_runtime_dom_test.mjs`) and verify everything passes cleanly.
