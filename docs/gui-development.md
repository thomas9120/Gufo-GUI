# Gufo GUI Development Guide

Architecture map, extension recipes, and local test commands for contributors
working on the browser launcher (`tools/gui/`) and shared stdlib helpers
(`tools/shared/`, `tools/installer/`). For end-user instructions, see the
[Local Gufo launcher guide](../tools/gui/README.md).

## Prerequisites and running locally

The launcher requires 64-bit Python 3.10+ and the packages in
`tools/gui/requirements.txt`. Create the isolated `build/gui-env` with:

- Windows: `tools/windows/gui.ps1 -PrepareOnly`
- Linux: `bash tools/linux/gui.sh --prepare-only`

To run directly from your own Python environment:

```sh
python -m tools.gui.server
# Direct script invocation also works:
python tools/gui/server.py
```

The backend supports both Windows and POSIX paths.

## Architecture map

| Layer | Modules | Responsibilities |
| --- | --- | --- |
| **Shared stdlib** (`tools/shared/`) | `windows_job.py`, `process_gate.py`, `process_tree.py` | 100% stdlib-only OS process-tree spawning, Windows Job containment, and cross-platform termination. Zero imports from `tools/gui/`. |
| **Installer** (`tools/installer/`) | `core.py`, `main.py` | 100% stdlib-only setup/update core, option persistence, schema-1 plan validation, and headless CLI. Zero imports from `tools/gui/`. |
| **GUI backend** (`tools/gui/`) | `models.py` | Curated `MODEL_FAMILIES`, `REASONING_LEVELS`, `SPECULATIVE_MODES`, and family/mode validation. |
| | `settings.py` | Single source of truth `FIELDS` (`FieldSpec`), derived `DEFAULTS`/`INTEGER_LIMITS`/`FLOAT_LIMITS`/`ENUMS`/`PATH_FIELDS`/`CORE_CLI_FLAGS`, `html_bounds()`, legacy migrations, and 3-step `validate_settings()`. |
| | `command.py` | Translates validated settings + extension metadata into `gufo serve ... llm ...` argv. |
| | `files.py` | Directory browser and GGUF / safetensors shard & metadata checks. |
| | `presets.py` | Version-2 named presets, atomic `save_document()`, read-only legacy migrations, and backup export/import. |
| | `errors.py` | `LocalizedError(ValueError)` and `localized()` for structured `{error, template, params}` payloads that still format to plain English via `str()`. |
| | `extensions.py`, `extension_manager.py` | Local extension/provider option discovery (`gufo diagnose` / `--help`) and background `gufo extension` job execution. |
| | `engine_props.py`, `launcher_process.py` | `ProcessManager`: owns the running `gufo` child, streams logs, polls `/ready`, `/metrics`, `/props`, and proxies `/lora-adapters`. |
| | `setup_manager.py` | `SetupJobManager`: async plan/execute/cancel/logs wrapper around `tools.installer.core`. |
| | `server.py` | Flask HTTP API, local-only security (`X-Gufo-Token`, `Origin`, `TRUSTED_HOSTS`, CSP, payload limits), `AppState`, and mutual exclusion across server/extensions/setup jobs. |
| **Templates** (`tools/gui/templates/`) | `index.html`, `presets.html`, `preset-dialogs.html`, `runtime-identity.html`, `busy-dialog.html`, `extensions-dialog.html`, `setup-view.html` | Hand-crafted Jinja templates; numeric `min`/`max`/`step` bounds and speculative file inputs are rendered from Python tables (`field_bounds`, `modes`). |
| **Frontend ES modules** (`tools/gui/static/`) | `app.js`, `api.js`, `i18n.js`, `poller.js`, `dialogs.js`, `theme.js`, `locales/zh-CN.js` | No-build browser ES modules, guarded async polling, structured i18n formatting, and theme toggle. |
| | `settings-form.js`, `adapter-rows.js`, `provider-options.js`, `adapter-options.js`, `presets.js`, `file-picker.js` | Form orchestration, text adapter rows, extension provider options, preset lifecycle, and file browser dialog. |
| | `runtime.js`, `runtime-metrics.js`, `runtime-identity.js`, `live-adapters.js`, `busy-actions.js` | Live engine polling, throughput metrics, engine identity/capabilities, live adapter scaling, and stop/exit confirmations. |
| | `setup.js`, `setup-plan.js`, `extensions-dialog.js` | Setup view, plan review & phase stepper, and Extensions manager modal. |

### Architectural invariants

- **No-build frontend**: `tools/gui/static/*.js` files are served directly as native ES modules and tested in Node `jsdom` against Flask-rendered HTML.
- **Stdlib boundary**: `tools/shared/` and `tools/installer/` must stay 100% stdlib-only and never import `tools.gui` (enforced by AST tests in `tests/tools/gui_contracts_test.py`).
- **Lock acquisition order** (`tools/gui/server.py:AppState`): `action_lock` → `status_lock` → `manager.lifecycle_lock` → `manager.lock`. Never invert this order.
- **Read-only legacy migrations**: Older preset files are migrated in memory on load and never rewritten until the user explicitly saves.

## Common contributor recipes

### How to add a CLI flag / launcher setting

1. **Define the field** in `FIELDS` (`tools/gui/settings.py`) with its `FieldSpec` (`default`, `kind`, `min`/`max`/`exclusive_min`/`choices`, and `cli_flag` or `cli_flags`).
   - Straightforward `--flag value` fields set `cli_flag="--..."` and are picked up automatically by `command.py:CLI_FIELDS` and `CORE_CLI_FLAGS`.
   - Conditional or multi-flag fields set `cli_flags=("--...",)` and add emission logic in `tools/gui/command.py:build_command()`.
   - Add any cross-field rules to `check_cross_field()` in `tools/gui/settings.py`.
2. **Add the HTML control** inside `#settings-form` in `tools/gui/templates/index.html` with matching `id` and `name`. For numeric inputs, render bounds with `{{ number_bounds('<field_name>') }}` so HTML attributes cannot drift from Python limits.
3. **Add translations** in `tools/gui/static/locales/zh-CN.js` for the control's label, hint, and field key (used in validation notices).
4. **Add tests** in `tests/tools/gui_config_test.py` (validation + command emission) and the relevant DOM test module under `tests/tools/`. Drift guards in `tests/tools/gui_contracts_test.py` and `tests/tools/gui_i18n_dom_test.mjs` (imported by `tests/tools/gui_dom_test.mjs`) verify `DEFAULTS` ↔ HTML controls, HTML bounds ↔ Python limits, emitted flags ↔ `CORE_CLI_FLAGS`, and `zh-CN.js` coverage automatically.

### How to add a speculative decoding mode

1. **Add one entry** to `SPECULATIVE_MODES` in `tools/gui/models.py` (`label`, `file_field`, `field_label`, `aria_label`, `flag` for native CLI flags or `draft_flag` for extension-backed drafters, `path_kind`, and optional placeholders/hints).
   - `settings.py:FIELDS` (`PATH_FIELDS`, `DEFAULTS`, `CORE_CLI_FLAGS`), `command.py`, `index.html`'s Jinja speculative loop, and `settings-form.js` all derive from `SPECULATIVE_MODES` automatically.
2. **Enable the mode** in the relevant `MODEL_FAMILIES` entries in `tools/gui/models.py` (`speculative`, plus `optional_draft_modes` or `safetensors_draft_modes` if applicable).
3. **Add translations** in `tools/gui/static/locales/zh-CN.js` for the mode's label, field label, aria-label, placeholders, hints, and `file_field` name.
4. **Add tests** covering validation, command generation, and form/preset restoration.

### How to add a model family

1. **Add one entry** to `MODEL_FAMILIES` in `tools/gui/models.py` (`label`, `speculative`, `reasoning_effort`, `defaults`, `hint`, and optional `provider`, `projector_hint`, `thinking_hint`, `thinking_off_label`, `draft_hints`, `weight_formats`, `optional_draft_modes`, `safetensors_draft_modes`, `text_only`).
2. **Add translations** in `tools/gui/static/locales/zh-CN.js` for the family label and any new hint strings.
3. **Document model guidance** in `tools/gui/README.md` if users need specific shard or projector instructions.
4. **Add tests** in `tests/tools/gui_config_test.py` and the DOM suite.

### How to add a localized backend error

1. Raise `LocalizedError("English template with {param}.", param=value)` from `tools/gui/errors.py` (or use `localized(...)` for nested fragments such as adapter row labels). Python callers still see the exact formatted English string via `str(exc)`, while HTTP handlers return `{error, template, params}`.
2. Add the exact English template string to `tools/gui/static/locales/zh-CN.js`. `tests/tools/gui_contracts_test.py` checks every `LocalizedError` / `localized` template literal against `zh-CN.js`.

## Running tests and linters

```powershell
# Python GUI unit, contract, and HTTP tests
.\build\gui-env\Scripts\python.exe -m unittest discover -s tests/tools -p "gui_*_test.py" -v

# Installer and platform launcher tests
.\build\gui-env\Scripts\python.exe -m unittest discover -s tests/tools -p installer_test.py -v
.\build\gui-env\Scripts\python.exe -m unittest discover -s tests/tools -p "*launcher_test.py" -v

# Node jsdom UI & i18n tests (install jsdom + eslint together into build/gui-test-js)
npm install --prefix build/gui-test-js --ignore-scripts --no-save --package-lock=false jsdom@26.1.0 eslint@10.17.0
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs

# Linters (also enforced in CI)
python -m ruff check --select F,E9 tools/ tests/tools/
node build/gui-test-js/node_modules/eslint/bin/eslint.js tools/gui/static
shellcheck -x -P tools/linux -S warning launch-gui.sh tools/linux/*.sh
```

DOM tests render real Flask templates; set `GUI_TEST_PYTHON` if your Python
interpreter is outside `build/gui-env`. DOM tests verify interactions and
translations, not browser layout. Platform script tests run on their own OS
with temporary checkouts and simulated builds; they never install prerequisites
or load model weights.

GitHub Actions runs [GUI checks](../.github/workflows/gui-tests.yml) and
[Installer checks](../.github/workflows/installer-tests.yml) on Windows and
Ubuntu using temporary settings and fake engine processes. Both workflows can
also be triggered manually.

## Origin

The GUI was extracted from `thomas9120/gufo-windows` at commit
`134ccfa0a05645be6fd1d5b6b6e4a871c17d49d8`, under the MIT license.
