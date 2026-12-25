# Maintainability review — Gufo GUI

*Read-only review, 24 December 2026. No code was changed. Line numbers refer to commit `89aad88`.*

## Scope and baseline

Reviewed: `tools/gui` (Python modules, static JS, Jinja templates), `tools/installer`, `tools/windows`, `tools/linux`, `tests/tools`, `.github/workflows`, `docs` and the root READMEs — about 8,000 lines.

Baseline: `python -m unittest discover -s tests/tools -p "gui_*_test.py"` passes (107 tests, 35 s). The Node DOM suite and the installer/launcher suites were not run.

## Summary

The module-level design is sound: each backend module states its boundary in one line, the frontend has no build step, and persistence and security rules are deliberate and tested. The cost of change comes from four things:

1. Engine and UI knowledge is duplicated across Python, HTML, JS, bash and PowerShell.
2. Three parallel process launchers re-implement spawn flags, Windows Job handling, and tree teardown.
3. The module layout relies on `sys.path` edits, with a gui↔installer import cycle.
4. There is no lint or drift gate.

## What is already working (keep)

- Backend split by responsibility: `settings`, `presets`, `command`, `files`, `launcher_process`, `server`.
- No build step for the frontend: ES modules served directly, tested with jsdom against the real templates.
- Atomic preset writes, and migrations that never rewrite a saved file on load.
- Consistent local-only security model: per-run token, origin check, `TRUSTED_HOSTS`, CSP — all covered by tests.
- Comments that explain *why* rather than *what*.

## Change amplification

| Change | Files touched | Commit |
| --- | --- | --- |
| New speculative mode (DFly) | 10 | `0c2b15b` |
| New model family (NemoChonk Nano) | 8 | `181dd17` |
| Safetensors checkpoint support | 11 | `2b05be9` |
| One numeric engine flag | 4–5, limits written twice | — |

## Tier 1 — protects refactors and makes the next features cheap

### 1. Cheap drift guards (tests only)

**Problem.** Several contracts are kept in sync by hand and nothing fails when they drift.

**Guards to add.**

- **Defaults ↔ controls.** Every scalar key in `DEFAULTS` (all keys except compound fields `provider_options` and `lora_adapters`) has exactly one form control with that `id` in `index.html`. The form relies on this implicitly at `settings-form.js:253`.
- **HTML limits ↔ Python limits.** `min`/`max`/`step` in `index.html` match `INTEGER_LIMITS`/`FLOAT_LIMITS` (accounting explicitly for exclusive-zero fields `top_p` and `repeat_penalty`).
- **Emitted flags ↔ `CORE_CLI_FLAGS` / `ADAPTER_FLAGS`.** Every non-provider flag `build_command` emits is listed in `CORE_CLI_FLAGS` or `ADAPTER_FLAGS` so `provider_options` can never shadow a core launcher setting. Runs in CI with no engine checkout.
- **JS ids ↔ rendered page.** Every literal `$("id")` call in `tools/gui/static/*.js` exists in the rendered page.
- **Dynamic JS i18n literals ↔ `zh-CN.js`.** Every string literal passed to `text()`/`t()` in `tools/gui/static/*.js` has a `zh-CN` entry (currently `gui_dom_test.mjs:13-19` only checks static `data-i18n*` attributes).
- **GUI flags ↔ engine (local).** When `gufo/` is present, every flag the GUI emits still exists in `gufo/src/cli/dispatch/src/` (excluding `*_tests.rs`, since sampling and adapter flags live in `dispatch.rs`, `lora.rs`, and `abi.rs` rather than `serve/` alone) — or against `gufo serve llm --help` when a built binary exists. Skipped when absent, as in CI.
- **Validator parity.** One shared vector table verifies Python (`core.py`) against the platform's shell validator (`common.sh` on Linux, `setup.ps1` on Windows) in the existing cross-platform CI matrix. Note: `core.py` strips whitespace on branches while `setup.ps1` and `common.sh` reject it; the parity table will pin down the intended rule.

**Done when.** Each guard is a test in the existing suites and fails on deliberate drift.

### 2. Minimal lint gate in CI

**Problem.** Nothing catches undefined names, unused imports, or shell bugs before runtime, and upcoming refactors will touch Python, JS, and shell.

**Evidence.**

- No Python, JS, or shell linter runs in `.github/workflows/gui-tests.yml` or `installer-tests.yml`.
- `tools/linux/common.sh:2` already carries a `shellcheck` directive.

**Suggestion.** Add fast, non-reformatting checks in CI: `ruff check --select F,E9` (undefined names, unused imports, syntax) for Python; `shellcheck` for `tools/linux/*.sh` and `launch-gui.sh`; and minimal ESLint (`no-undef`, `no-unused-vars`) for `tools/gui/static/*.js`.

**Done when.** Lint runs in CI with zero formatting churn.

### 3. One table for speculative modes

**Problem.** The same modes are described four times, with mode names hardcoded in multiple JS branches.

**Evidence.**

- `tools/gui/models.py:4-14` — `SPECULATIVE_MODES` (label, `file_field`, `draft_flag`).
- `tools/gui/command.py:16-20` — `DRAFT_MODES` (field, flag, a second label such as "MTP sidecar", omitting `dfly`).
- `tools/gui/templates/index.html:65-81` — four hand-written `data-speculative-file` blocks.
- `tools/gui/static/settings-form.js:517-538` — branches on `spec.file_field === "dfly_model"`, `"dflash_model"`, `"mtp_model"`.
- `tools/gui/static/settings-form.js:576, 618, 639` — hardcoded draft field lists and a `dfly_model`-only assignment (`$("dfly_model").value = migrated.dfly_model`).
- `options_id` is `None` for every mode, so the branch at `settings-form.js:540-543` is dead.

**Suggestion.** One record per mode in `models.py`: id, label, file field, engine flag, picker kind, placeholder keys, optional hint, and optional-draft rule. `command.py` reads it, `index.html` loops over it in Jinja (keeping rendered `data-i18n*` coverage intact), and `settings-form.js` derives placeholders, draft field lists, and extension-draft migration from it instead of matching field names. Remove dead `options_id`.

**Done when.** A new mode is one dict entry plus its translations and tests, with no template or JS special cases.

### 4. One field table for launcher settings

**Problem.** A field's default, limits, CLI flag, core-flag guard, and HTML constraints live in different files and languages.

**Evidence.**

- `tools/gui/settings.py:15` (`PATH_FIELDS`), `:30` (`CORE_CLI_FLAGS`), `:63` (`DEFAULTS`), `:104` (`INTEGER_LIMITS`), `:112` (`FLOAT_LIMITS`), `:117` (`ENUMS`).
- `tools/gui/command.py:10` (`CLI_FIELDS`).
- `tools/gui/templates/index.html:112-168` (`min`, `max`, `step`, `required` attributes).
- `context` max is `2**32 - 1` in Python and `4294967295` in HTML. `top_p` and `repeat_penalty` have a Python "must be greater than zero" rule and an HTML `min="0.000001"` workaround.

**Suggestion.** One `FIELDS` table in Python (name → default, type, min/max, exclusive_min, enum, path, CLI flag) that `DEFAULTS`, limits, enums, `PATH_FIELDS`, and the emitted subset of `CORE_CLI_FLAGS` derive from. Keep the hand-crafted HTML layout, fieldsets, and static `data-i18n` hints in `index.html` (do not dynamically generate "More options" from JS), and render `min`/`max`/`step` attributes directly from `FIELDS` in Jinja (just as `adapter_kinds` is already passed to `render_template`). Note that discontinuous domains such as `--stall-timeout-ms` ("0/off or >= 60000 ms" in `todo.md`) still belong in a per-field validator hook rather than forcing the schema to over-generalize.

**Done when.** Adding a standard numeric flag means one table row, its HTML control with Jinja-rendered bounds, and its translations — without repeating limits or `CORE_CLI_FLAGS`.

## Tier 2 — structural

### 5. Make `tools/gui` and `tools/installer` packages

**Problem.** The layout depends on `sys.path` mutation, and the two trees import each other.

**Evidence.**

- 12 of the 14 Python test files begin with `sys.path.insert` (`linux_launcher_test.py` and `windows_launcher_test.py` do not); `gui_process_test.py` and `installer_test.py` also inject `sys.path` inside inline subprocess snippets.
- `tools/gui/setup_manager.py:16-20` appends `tools/installer` to import a module named `core`.
- `tools/installer/core.py:211-212` inserts `tools/gui` at call time to import `windows_job`.
- Generic top-level names (`settings`, `files`, `command`, `core`) end up on `sys.path`.

**Suggestion.** Add `__init__.py` and use package imports (`tools.gui.*`, `tools.installer.*`). Move the stdlib-only `windows_job.py` to a shared stdlib module (e.g., `tools/shared/` or `tools/process_utils.py`) that both sides import, breaking the gui↔installer cycle while keeping `tools/installer` free of third-party dependencies.

**Cost.** Update `tools/windows/gui.ps1`, `tools/linux/gui.sh`, `tools/installer/main.py`, the `process_gate.py` path at `core.py:214`, the tests (including inline subprocess snippets), and the inline Python fixture in `tests/tools/gui_dom_helpers.mjs:13-26`. Because `docs/cli.md`, `tools/gui/README.md`, and `tools/installer/README.md` document running `python tools/gui/server.py` and `python tools/installer/main.py` directly, either switch launchers and docs to `python -m tools.gui.server` / `python -m tools.installer.main` or keep a minimal direct-script bootstrap only in those two entry points.

**Done when.** No library module or test mutates `sys.path`, and `tools/installer` imports nothing from `tools/gui`.

### 6. Narrow shared process-tree helper (after Item 5)

**Problem.** Three classes re-implement low-level process-tree spawn and teardown.

**Evidence.**

- `tools/gui/launcher_process.py:184` — `ProcessManager` (long-running server daemon, dual locks, HTTP readiness/metrics polling, 8 s graceful stop for GPU memory release).
- `tools/gui/extension_manager.py:171` — `ExtensionJobManager` (async build job, `cmd.exe` wrapper on Windows, `start_new_session` + SIGTERM→SIGKILL on POSIX, 5 s grace).
- `tools/installer/core.py:170` — `Runner` (synchronous blocking `.run()`, `process_gate.py` handshake on Windows so descendants cannot escape the Job before assignment, file + callback streaming, immediate SIGKILL on POSIX cancel).

Notably, `ExtensionJobManager` spawns `cmd.exe` → `vcvars64.bat` → `gufo` → `cmake`/`ninja` on Windows *without* `process_gate.py`, leaving a narrow window where child build tools can start before `WindowsJob.assign()` completes.

**Suggestion.** Once Item 5 provides a shared stdlib module, extract a small `ProcessTree` helper owning only spawn-with-`WindowsJob` (with optional `process_gate` handshake), `terminate(grace_seconds)`, and `close()`. Leave output draining, log buffering, HTTP polling, and state machines in each manager, and keep each manager's intentional shutdown timeout (8 s for GPU server, shorter grace for builds/installer).

**Done when.** Spawn flags, `WindowsJob` + gate setup, and cross-platform tree termination exist once in the shared stdlib module.

### 7. Split and tidy `server.py`

**Problem.** `create_app` is a 370-line closure with repeated payload parsing and ad-hoc exclusion checks.

**Evidence.**

- `tools/gui/server.py:68-440` — 25 routes, `nonlocal` `document`/`running`/`shutting_down`, three locks (`action_lock`, `status_lock`, plus `manager`'s `lifecycle_lock` and `lock`).
- The same JSON body validation repeats with small differences at lines 176-180, 205-207, 229-231, 245-247, 262-264, 279-281, 288-290, and 404-406.
- `_assert_idle_for` (`server.py:160-172`) encodes the "who blocks whom" matrix as nested ifs with six hard-coded messages.
- The browser mirrors part of these rules at `app.js:22`, `setup.js:36`, and `extensions-dialog.js:33` (and does not disable Start/Setup if the Extensions dialog is closed while an extension job is still running; the backend catches it with HTTP 400).

**Suggestion.** Extract a `json_body(allowed, required)` helper, a small `AppState` object, a data-driven exclusion table keyed by `(target, busy resource)`, and a docstring stating the full lock order (`action_lock` → `status_lock` → `manager.lifecycle_lock` → `manager.lock`). Split routes into Flask blueprints or area modules only if `server.py` still feels crowded after removing that boilerplate.

**Done when.** Each route is a few lines, body validation is one call, exclusion rules are data, and the lock hierarchy is documented.

### 8. Separate migration, coercion and cross-field checks

**Problem.** `validate_settings` does everything in one pass and lists retired fields twice.

**Evidence.**

- `tools/gui/settings.py:226-286` — unknown-key rejection, legacy migration, type/range/enum checks, path normalisation, and cross-field rules together.
- `LEGACY_FIELDS` (`settings.py:122`) and the inline `retired` set (`settings.py:231`) list the same retired fields twice. A key added to only the first passes validation and is written into presets.

**Suggestion.** Split into `migrate_legacy()` → table-driven `coerce()` → `check_cross_field()`, with a single `RETIRED_FIELDS` constant (`LEGACY_FIELDS = RETIRED_FIELDS | {"mtp"}`). Keep `build_command` calling `validate_settings` for defense-in-depth before spawning `gufo` (and because tests pass partial dicts directly to `build_command`); the extra validation call costs microseconds.

**Done when.** `validate_settings` is a short composition and retired fields are listed once.

### 9. Share frontend plumbing and split the two big closures

**Problem.** Polling, status badges, and engine constants are duplicated; two modules are ~740-line closures.

**Evidence.**

- Three poll loops: `runtime.js:43` (1 s), `setup.js:521` (600 ms), `extensions-dialog.js:82` (800 ms). In `extensions-dialog.js`, closing the dialog clears `pollTimer` without guarding an already in-flight `api("extensions/job")` request, which can reschedule polling when it resolves.
- Two copies of the same state→badge map: `setup.js:438-447` and `extensions-dialog.js:49-55`.
- `setup.js:5-15` hard-codes `DEFAULT_REPO`, `DEFAULT_BRANCH`, `OFFICIAL_REPO_RE`, `PHASE_ORDER`, and active states. `/api/setup/status` already returns `defaults` and `phases` (`setup_manager.py:212-222`), and `core.py:65` owns `is_official_repository`.
- `settings-form.js` (748 lines) and `setup.js` (733 lines) each hold 60+ `$("id")` lookups in one closure.

**Suggestion.** Extract a `createPoller` helper with cancellation and an in-flight stale-response guard; share the job badge map; take repo/branch defaults and phase order from `/api/setup/status` (and include `is_official` on setup plans so `OFFICIAL_REPO_RE` leaves JS); split `settings-form.js` along its natural seams (adapter rows, provider options, speculative fields) and split `setup.js` (plan review rendering vs overview/job lifecycle). Judge the split by cohesion rather than an arbitrary line-count cap.

**Done when.** There is one guarded poller helper and one job badge map, no repo/branch/phase constants in JS, and `settings-form.js` and `setup.js` are split by responsibility.

## Tier 3 — when touching the area

### 10. Structured errors for parameterized i18n

**Problem.** Chinese translations of parameterized backend errors rely on reverse-parsing English strings with generated regexes.

**Evidence.**

- `tools/gui/static/i18n.js:10-22` — a hard-coded `errorPattern` prefix regex plus patterns compiled from `zh-CN.js`.
- Backend errors are plain English strings (`settings.py`, `command.py`, `presets.py`, `launcher_process.py`), so rewording a parameterized message silently drops its translation.

**Suggestion.** Return `{error, template, params}` (or `{code, message, params}`) incrementally for *parameterized* backend errors so `i18n.js` can translate without `errorPattern` regex matching, while keeping plain English fallback and avoiding a large opaque error-code catalog for static one-off messages. (Static JS `text()`/`t()` coverage belongs in Tier 1, Item 1.)

**Done when.** `i18n.js` no longer needs `errorPattern` regex reverse-parsing to translate parameterized backend errors.

### 11. Installer policy parity and plan schema

**Problem.** The same rules exist in Python, bash, and PowerShell, and the plan contract lives in four places.

**Evidence.**

- Repo and branch validation: `tools/installer/core.py:31-66`, `tools/linux/common.sh:70-116`, `tools/windows/setup.ps1:33-94`.
- Plan JSON produced by `common.sh:29-53` and `setup.ps1:474-509`, validated at `core.py:341-346`, rendered by `setup.js:214-375` and `core.describe_plan`. The Linux plan lacks the `machine` and `space` fields Windows emits, so the renderer probes for both.
- Phase identifiers live in `core.py:25-28`, `setup.js:9`, and as literals in both scripts.
- `gufo-org/gufo` appears across 12 source files.

**Constraint.** The duplication is partly deliberate: the shell scripts must bootstrap a cold machine without Python.

**Suggestion.** One vector table driving validator parity tests (Item 1), one documented plan schema checked against both Windows and Linux producers in tests, and phase order taken from the server rather than `setup.js` (Item 9).

**Done when.** One table drives the validator tests, and one schema check covers both plans.

### 12. Tidy docs and split the monolithic DOM test file

**Problem.** Completed planning notes sit at the repo root, developer docs are buried at the bottom of a long user guide, and almost all DOM tests live in one 2,100-line file.

**Evidence.**

- The root holds `todo.md` (whose first ~30 lines are completed `[x]` checklists) and the fully completed `webui-setup-plan.md`.
- `tools/gui/README.md` mixes a 190-line user guide with 30 lines of development notes.
- `tests/tools/gui_dom_test.mjs` is ~2,100 lines covering i18n, presets, file picker, extensions, adapters, setup view, and settings form in one file (whereas runtime DOM tests are already cleanly separated in `gui_runtime_dom_test.mjs`).

**Suggestion.** Remove or archive `webui-setup-plan.md` out of the root, trim completed checklists from `todo.md`, split `tools/gui/README.md` into a user guide and a short developer map ("how to add a flag / mode / family"), and split `gui_dom_test.mjs` by feature area when touching those tests.

**Done when.** Root only carries active docs, a developer map exists, and DOM tests follow the feature-per-file layout of the Python suite.

## What to leave alone

- The no-build ES-module frontend.
- The stdlib-only installer.
- Atomic preset writes.
- Migrations that never rewrite a saved file on load.
- The local-only security model (token, origin, `TRUSTED_HOSTS`, CSP).

## Suggested order

1. Items 1 & 2 — drift guards and minimal lint gate. Tests and CI checks only, protecting everything below.
2. Item 3 — speculative mode table.
3. Item 4 — field table with Jinja-rendered bounds.
4. Item 5 → Item 6 — package layout and shared stdlib module first, then the narrow `ProcessTree` helper.
5. Remaining Tier 2 items (`server.py`, `settings.py` split, frontend poller & module splits) as features touch those areas.
6. Tier 3 items opportunistically.

## How to verify

```
python -m unittest discover -s tests/tools -p "gui_*_test.py"
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs
python -m unittest discover -s tests/tools -p installer_test.py
python -m unittest discover -s tests/tools -p '*launcher_test.py'
```

The DOM tests need jsdom: `npm install --prefix build/gui-test-js --no-save --package-lock=false jsdom@26.1.0`.
