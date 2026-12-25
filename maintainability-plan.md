# Maintainability Implementation Plan — Gufo GUI

Execution plan derived from `maintainability-review.md` (baseline commit `89aad88`). Each phase is scoped to land as an independent, green PR/commit with zero behavioral regressions.

## Non-negotiable constraints

- **Keep the no-build ES-module frontend** (`tools/gui/static/*.js`, served directly and tested in jsdom against Flask-rendered templates).
- **Keep `tools/installer/` 100% stdlib-only** with zero imports from `tools/gui/`.
- **Preserve persistence & migration guarantees**: atomic writes (`save_document`) and read-only legacy migrations (never rewrite saved presets on load).
- **Preserve the local-only security model**: per-run `X-Gufo-Token`, `Origin` check, `TRUSTED_HOSTS`, CSP, and `MAX_CONTENT_LENGTH` limits.
- **Preserve existing CLI & launcher entry points**: `launch-gui.bat`, `launch-gui.sh`, `python tools/gui/server.py`, and `python tools/installer/main.py` continue to work.
- **Keep `build_command` defensive**: continue calling `validate_settings` inside `build_command` (defense-in-depth before spawning `gufo`, and preserves partial-dict test ergonomics).

---

## Tier 1 — Protect refactors and make upcoming features cheap

### Phase 1: Drift guards (tests only)

**Goal.** Lock down cross-file contracts before changing any production code.

**Files to create / modify:**
- Create `tests/tools/gui_contracts_test.py`
- Create `tests/tools/installer_vectors.json` (shared repo/branch parity test vectors)
- Modify `tests/tools/gui_dom_test.mjs`
- Modify `tests/tools/installer_test.py`, `tests/tools/linux_launcher_test.py`, `tests/tools/windows_launcher_test.py`

**Checklist:**
- [x] **Defaults ↔ HTML controls** (`gui_contracts_test.py`): Render `/` via Flask `test_client()`, parse form controls with `html.parser`, and assert every scalar key in `DEFAULTS` (all keys except `provider_options` and `lora_adapters`) maps to exactly one `<input>`/`<select>` with that `id`.
- [x] **HTML bounds ↔ Python limits** (`gui_contracts_test.py`): Assert every key in `INTEGER_LIMITS` has `step="1"` and exact `min`/`max` attributes in rendered `index.html`; assert every key in `FLOAT_LIMITS` has `step="any"`, exact `max`, and exact `min` (with an explicit set for exclusive-zero fields `top_p` and `repeat_penalty` currently using `0.000001`).
- [x] **Emitted flags ↔ `CORE_CLI_FLAGS` / `ADAPTER_FLAGS`** (`gui_contracts_test.py`): Run `build_command` across combinations that exercise every non-provider flag (cache RAM/disk, reasoning effort/budget, projector, each native speculative mode, LoRA/steering/inactive adapters) and assert every emitted `--flag` is in `CORE_CLI_FLAGS | ADAPTER_FLAGS`. Runs in CI with no engine checkout.
- [x] **Local engine flag parity** (`gui_contracts_test.py`): When `gufo/src/cli/dispatch/src/` exists, scan non-test `.rs` files (excluding `*_tests.rs`) and `gufo/src/ext/options.cpp` and assert every emitted GUI flag appears in upstream sources. Skip cleanly with `unittest.skipUnless` when `gufo/` is absent (CI).
- [x] **Static JS `$("id")` ↔ rendered HTML** (`gui_dom_test.mjs`): Scan `tools/gui/static/*.js` for string-literal `$("...")` calls and assert every referenced ID exists in the rendered DOM.
- [x] **Dynamic JS `text()`/`t()` literals ↔ `zh-CN.js`** (`gui_dom_test.mjs`): Scan `tools/gui/static/*.js` for string-literal first arguments to `t("...")`, `text(el, "...")`, `option("...", ...)`, and `notice("...")` and assert every key exists in `tools/gui/static/locales/zh-CN.js`. Add any missing `zh-CN` entries surfaced by the new guard.
- [x] **Validator parity table** (`installer_vectors.json` + `installer_test.py` / `linux_launcher_test.py` / `windows_launcher_test.py`): Define canonical valid/invalid repo URLs and branch names once in JSON and verify Python (`github_repo_slug`, `is_official_repository`, `validate_repository`, `validate_branch`) plus the host platform's shell implementation (`common.sh` on Linux, `setup.ps1` on Windows). Kept Phase 1 strictly tests-only (input-trimming policy alignment across Python/PowerShell/bash can be decided in Phase 9 if desired).

**Verify:**
```sh
python -m unittest discover -s tests/tools -p "gui_*_test.py" -v
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs
python -m unittest discover -s tests/tools -p installer_test.py -v
python -m unittest discover -s tests/tools -p "*launcher_test.py" -v
```

---

### Phase 2: Minimal lint gate in CI

**Goal.** Catch undefined names, unused imports, and shell bugs in CI without reformatting the repository.

**Files to create / modify:**
- Create `eslint.config.mjs` (minimal, scoped to `tools/gui/static/*.js`, rules: `no-undef`, `no-unused-vars`, browser globals)
- Modify `.github/workflows/gui-tests.yml`
- Modify `.github/workflows/installer-tests.yml`

**Checklist:**
- [x] Add a `ruff check --select F,E9 tools/ tests/tools/` step to `gui-tests.yml` (on `ubuntu-latest` to avoid duplicate runner time, or both OSes). Fix any existing `F`/`E9` violations cleanly without reformatting.
- [x] Add an ESLint step (`no-undef`, `no-unused-vars`) over `tools/gui/static/**/*.js` in `gui-tests.yml` (installing `eslint` alongside `jsdom` in `build/gui-test-js` with `--ignore-scripts --no-save --package-lock=false`). Fix any existing warnings/errors.
- [x] Add a `shellcheck` step on `ubuntu-latest` in `installer-tests.yml` covering `launch-gui.sh` and `tools/linux/*.sh` (`common.sh`, `gui.sh`, `setup.sh`, `update.sh`). Fix or document any pre-existing shellcheck findings.

**Verify:**
```sh
python -m ruff check --select F,E9 tools/ tests/tools/
node build/gui-test-js/node_modules/eslint/bin/eslint.js tools/gui/static
shellcheck -x -P tools/linux -S warning launch-gui.sh tools/linux/*.sh
```

---

### Phase 3: Unified speculative mode table

**Goal.** Make adding a speculative decoding mode a single dict entry (plus translations and tests), eliminating duplicate tables and JS field-name branches.

**Files to modify:**
- `tools/gui/models.py`
- `tools/gui/settings.py`
- `tools/gui/command.py`
- `tools/gui/server.py`
- `tools/gui/templates/index.html`
- `tools/gui/static/settings-form.js`
- `tests/tools/gui_config_test.py` / `tests/tools/gui_engine_alignment_test.py` / `tests/tools/gui_dom_test.mjs`

**Checklist:**
- [x] Expand `SPECULATIVE_MODES` in `tools/gui/models.py` so each non-`off` entry holds all mode metadata:
  - `label`, `file_field`, `field_label`, `aria_label`, `flag` (native CLI flag, e.g. `--mtp-model`) or `draft_flag` (extension option, e.g. `--dfly-model`)
  - `path_kind` (`"gguf"` or `"path"`), `placeholder`, `optional_placeholder` (optional), `safetensors_placeholder` (optional)
  - `field_hint` (optional, e.g. DFlash2's adaptive defaults note), `draft_hint` (optional)
  - Remove dead `options_id` from every entry and remove the dead branch at `settings-form.js:540-543`.
- [x] Derive speculative file fields in `tools/gui/settings.py` (`PATH_FIELDS`) from `SPECULATIVE_MODES` instead of listing `mtp_model`, `dflash_model`, `dfly_model`, `dspark_model` by hand.
- [x] Delete `DRAFT_MODES` in `tools/gui/command.py` and read `file_field`, `flag`, `draft_flag`, and `field_label` directly from `SPECULATIVE_MODES`.
- [x] Pass `modes=SPECULATIVE_MODES` from `server.py:index()` to `render_template("index.html", ...)` and replace the four hand-written `data-speculative-file` blocks at `index.html:65-81` with a Jinja loop over `modes.items()` (skipping `file_field is none`). Verify rendered `data-i18n*` attributes remain identical so `zh-CN.js` coverage stays green.
- [x] Replace hardcoded mode field checks in `tools/gui/static/settings-form.js`:
  - Lines `517-538`: compute placeholders from `spec.placeholder` / `spec.optional_placeholder` / `spec.safetensors_placeholder`.
  - Line `576` & line `639`: build the draft-file field list dynamically from `Object.values(modes).map(m => m.file_field).filter(Boolean)`.
  - Line `618`: generalize `$("dfly_model").value = migrated.dfly_model` to iterate over all extension-backed modes in `modes`.

**Verify:**
- Run the full Python GUI suite (including Phase 1's drift guards) and `gui_dom_test.mjs`.

---

### Phase 4: Unified launcher field table + Jinja constraints

**Goal.** Single source of truth in Python for field defaults, bounds, types, paths, enums, and core CLI flags — rendered directly into `index.html` bounds via Jinja while keeping hand-crafted HTML layout and static i18n hints.

**Files to modify:**
- `tools/gui/settings.py`
- `tools/gui/command.py`
- `tools/gui/server.py`
- `tools/gui/templates/index.html`
- `tests/tools/gui_contracts_test.py`

**Checklist:**
- [x] Introduce a `FieldSpec` dataclass (or typed dict table) `FIELDS` in `tools/gui/settings.py` covering every launcher setting:
  - `default` (or callable default for runtime values like `executable`, `models_dir`, `cache_disk_dir`)
  - `kind` (`"int"`, `"float"`, `"bool"`, `"str"`, `"enum"`, `"path"`, `"adapters"`, `"provider_options"`)
  - `min`, `max`, `exclusive_min=False`, `choices=None`
  - `cli_flag=None` (for straightforward `--flag value` fields) and `cli_flags=()` (for multi-flag or special fields like `cache_disk`, `cache_ram_off`, `reasoning_budget`)
- [x] Keep backward-compatible derived views (`DEFAULTS`, `INTEGER_LIMITS`, `FLOAT_LIMITS`, `ENUMS`, `PATH_FIELDS`) computed from `FIELDS` so existing callers and tests stay intact.
- [x] Derive the emitted portion of `CORE_CLI_FLAGS` from `FIELDS` + `SPECULATIVE_MODES`, keeping only intentionally reserved/legacy flags (`-h`, `--help`, `-m`, `--draft-tokens`, `--min-draft-tokens`, `--draft-policy`) in a small `RESERVED_CLI_FLAGS` constant.
- [x] Derive `CLI_FIELDS` in `tools/gui/command.py` from `FIELDS` (all entries with simple `cli_flag` emission).
- [x] Add a small helper in `settings.py` (e.g. `html_bounds(name)`) returning `min`, `max`, `step` (mapping `exclusive_min=True` to `"0.000001"` in one place), pass it to `index.html` from `server.py`, and render `min`/`max`/`step` attributes in `index.html` from it instead of hardcoding `4294967295`, `2147483647`, `9007199254740991`, `0.000001`, etc.
- [x] Keep hand-crafted HTML layout, fieldsets, and `data-i18n` hints intact — do **not** generate "More options" inputs from JS.
- [x] Leave room in validation for per-field predicates (e.g. `max_tokens != 0`, and future discontinuous rules like `--stall-timeout-ms` from `todo.md`).

**Verify:**
- Run the full Python GUI suite (Phase 1's HTML-bounds and `CORE_CLI_FLAGS` guards verify zero drift) and `gui_dom_test.mjs`.

---

## Tier 2 — Structural improvements

### Phase 5: Package layout & shared stdlib module

**Goal.** Eliminate `sys.path` mutations across library and test code, and break the `tools/gui` ↔ `tools/installer` import cycle while keeping `tools/installer` stdlib-only.

**Files to create / modify:**
- Create `tools/__init__.py`, `tools/gui/__init__.py`, `tools/installer/__init__.py`, `tools/shared/__init__.py`
- Move `tools/gui/windows_job.py` → `tools/shared/windows_job.py`
- Move `tools/installer/process_gate.py` → `tools/shared/process_gate.py` (or keep in `tools/shared/` alongside `windows_job.py`)
- Update imports in `tools/gui/*.py`, `tools/installer/*.py`
- Update entry points / launchers: `tools/windows/gui.ps1`, `tools/linux/gui.sh`, `tools/gui/server.py`, `tools/installer/main.py`
- Update `tests/tools/*_test.py` (12 files + inline subprocess snippets in `gui_process_test.py` and `installer_test.py`) and `tests/tools/gui_dom_helpers.mjs:13-26`
- Update docs if invocation changes (`docs/cli.md`, `tools/gui/README.md`, `tools/installer/README.md`)

**Checklist:**
- [ ] Create `__init__.py` files for `tools`, `tools/shared`, `tools/gui`, and `tools/installer`.
- [ ] Move `windows_job.py` (and `process_gate.py`) into `tools/shared/` (stdlib-only; zero third-party imports).
- [ ] Convert all internal imports in `tools/gui/*.py` to package imports (`from tools.gui.settings import ...`, `from tools.installer import core as installer_core`, `from tools.shared.windows_job import WindowsJob`) and remove the `sys.path.append(_INSTALLER_DIR)` block in `tools/gui/setup_manager.py:16-20`.
- [ ] Convert `tools/installer/core.py` and `tools/installer/main.py` to package imports (`from tools.shared.windows_job import WindowsJob`, `from tools.installer.core import ...`) and remove the runtime `sys.path.insert(0, str(ROOT / "tools/gui"))` at `core.py:211-212`.
- [ ] Keep direct-script invocations working:
  - Switch `tools/windows/gui.ps1` and `tools/linux/gui.sh` to invoke `python -m tools.gui.server` and `python -m tools.installer.main` (with `cwd` or `PYTHONPATH` at repo root).
  - Add a tiny `if __package__ in (None, ""):` repo-root bootstrap **only** in the `if __name__ == "__main__"` entry points (`tools/gui/server.py` and `tools/installer/main.py`) so documented `python tools/gui/server.py` and `python tools/installer/main.py` commands never break for users.
- [ ] Remove `sys.path.insert` from all 12 Python test files (running `python -m unittest discover -s tests/tools ...` from repo root puts repo root on `sys.path` automatically) and update `tests/tools/gui_dom_helpers.mjs` to import `tools.gui.server` / `tools.gui.launcher_process`.
- [ ] Add a contract test in `gui_contracts_test.py` verifying no file under `tools/installer/` or `tools/shared/` imports `tools.gui` or third-party packages (AST check).

**Verify:**
- Run all 4 test suites (Python GUI, Node DOM, installer, platform launchers), plus test direct invocation (`python tools/installer/main.py --help` and `python tools/gui/server.py --help`).

---

### Phase 6: Narrow shared `ProcessTree` helper

**Goal.** Deduplicate OS-specific spawn flags, `WindowsJob` + gate setup, and cross-platform tree termination without over-abstracting the three managers' state machines. Depends on Phase 5.

**Files to create / modify:**
- Create `tools/shared/process_tree.py` (stdlib-only)
- Modify `tools/gui/launcher_process.py` (`ProcessManager`)
- Modify `tools/gui/extension_manager.py` (`ExtensionJobManager`)
- Modify `tools/installer/core.py` (`Runner`)
- Add unit tests in `tests/tools/gui_process_test.py` and/or `tests/tools/installer_test.py`

**Checklist:**
- [ ] Implement a focused `ProcessTree` helper in `tools/shared/process_tree.py`:
  - `spawn(command, *, cwd, env=None, no_window=True, new_session=False, use_gate=False)` — creates `WindowsJob` on Windows, optionally wraps via `tools/shared/process_gate.py` so child processes cannot escape the job before `assign()`, cleans up handle + process on failure.
  - `terminate(grace_seconds=5.0, kill_timeout=3.0)` — terminates Windows Job (or `killpg`/child `SIGTERM` → wait `grace_seconds` → `SIGKILL` on POSIX; `grace_seconds=0` for immediate kill).
  - `close()` — idempotently closes `WindowsJob` handle and clears references.
  - Expose `.process` (`Popen`) so callers retain their own output draining, log deques, HTTP polling, and lock discipline.
- [ ] Adopt `ProcessTree` in `Runner` (`tools/installer/core.py`) with `use_gate=True`, `new_session=True`, `grace_seconds=0`.
- [ ] Adopt `ProcessTree` in `ExtensionJobManager` (`tools/gui/extension_manager.py`) with `use_gate=True` (fixing the current Windows `cmd.exe`/`vcvars64.bat` pre-assign window), `new_session=True`, `grace_seconds=5.0`.
- [ ] Adopt `ProcessTree` in `ProcessManager` (`tools/gui/launcher_process.py`) keeping its `grace_seconds=8.0` GPU-memory shutdown grace and `lifecycle_lock`/`lock` separation.

**Verify:**
- Run `gui_process_test.py`, `gui_extensions_test.py`, `gui_setup_test.py`, and `installer_test.py` on both Windows and Linux (CI).

---

### Phase 7: Tidy `server.py` and split `validate_settings`

**Goal.** Eliminate repeated JSON request boilerplate and clarify lock ordering in `server.py`; make `validate_settings` a readable 3-step pipeline with one retired-field list.

**Files to modify:**
- `tools/gui/server.py`
- `tools/gui/settings.py`
- `tests/tools/gui_server_test.py`, `tests/tools/gui_config_test.py`

**Checklist:**
- [ ] **`tools/gui/settings.py`**:
  - Replace duplicated `LEGACY_FIELDS` / inline `retired` with `RETIRED_FIELDS` and `LEGACY_FIELDS = RETIRED_FIELDS | {"mtp"}`.
  - Split `validate_settings` into:
    1. `migrate_legacy(values)` — strips `RETIRED_FIELDS`, migrates `mtp` bool → `speculative`, migrates `preserve_thinking` bool → `"on"`/`"off"`.
    2. `coerce_fields(values)` — table-driven checks using `FIELDS` (types, bounds, enums, paths, `provider_options`, `lora_adapters`).
    3. `check_cross_field(result)` — IPv4 `host`, `max_tokens != 0`, `repeat_penalty > 0`, `top_p > 0`, non-empty `served_model_name`, `cache_disk` → `cache_disk_dir`, and `validate_model_settings(result)`.
  - Keep `command.py:build_command` calling `validate_settings`.
- [ ] **`tools/gui/server.py`**:
  - Introduce a small `AppState` class holding `document`, `load_error`, `running`, `shutting_down`, `action_lock`, `status_lock`, and managers (replacing `nonlocal` variables in `create_app`).
  - Document the lock acquisition order in a module/class docstring: `action_lock` → `status_lock` → `manager.lifecycle_lock` → `manager.lock`.
  - Add a `json_body(*, allowed=None, required=(), allow_empty=False, error="Invalid request.")` helper and replace the 8 repeated payload checks in `create_app`.
  - Replace the nested `if`s in `_assert_idle_for` (`server.py:160-172`) with a small exclusion table mapping `(target, busy_resource) -> error message`.
  - Optional: if `create_app` is still long after these extractions, group route registration into cohesive helpers or blueprints (`presets`, `extensions`, `setup`, `runtime`).

**Verify:**
- Run `gui_config_test.py`, `gui_engine_alignment_test.py`, `gui_presets_test.py`, `gui_server_test.py`, `gui_extensions_test.py`, `gui_setup_test.py`.

---

### Phase 8: Frontend plumbing & splitting the two large closures

**Goal.** Fix polling cancellation races, remove duplicated backend constants from JS, and break `settings-form.js` and `setup.js` along natural responsibility seams.

**Files to create / modify:**
- Create `tools/gui/static/poller.js` (`createPoller` + shared `JOB_STATUS_BADGES` map)
- Create `tools/gui/static/adapter-rows.js` (adapter row DOM creation/reading/summary extracted from `settings-form.js`)
- Create `tools/gui/static/provider-options.js` (dynamic extension options rendering/reading extracted from `settings-form.js`)
- Create `tools/gui/static/setup-plan.js` (plan review & phase rendering extracted from `setup.js`)
- Modify `tools/gui/setup_manager.py` (include `is_official` on setup plans; expose `phase_order` list alongside `phases` dict in `/api/setup/status`)
- Modify `tools/gui/static/settings-form.js`, `tools/gui/static/setup.js`, `tools/gui/static/extensions-dialog.js`, `tools/gui/static/runtime.js`, `tools/gui/static/app.js`

**Checklist:**
- [ ] Create `tools/gui/static/poller.js` exporting `createPoller(fn, intervalMs)`:
  - Tracks a monotonic generation counter + `stopped` flag so an in-flight `await` resolving after `stop()` or restart is discarded and cannot reschedule polling.
  - Export shared `JOB_STATUS_BADGES` (`idle`, `planning`, `plan_ready`, `running`, `succeeded`, `failed`, `cancelled`, `restarting`) used by both `setup.js` and `extensions-dialog.js`.
- [ ] Adopt `createPoller` in `runtime.js`, `setup.js`, and `extensions-dialog.js` (fixing the closed-dialog in-flight poll race in `extensions-dialog.js`).
- [ ] Expose `is_official` on setup plans and `phase_order` from `/api/setup/status` (`setup_manager.py`), then delete `DEFAULT_REPO`, `DEFAULT_BRANCH`, `OFFICIAL_REPO_RE`, and `PHASE_ORDER` from `tools/gui/static/setup.js`.
- [ ] Expose `isRunning()` on `extensionsDialog` so `app.js` / `setup.js` can also disable Start/Setup while a background extension task is running with the modal closed (matching backend `_assert_idle_for`).
- [ ] Split `tools/gui/static/settings-form.js` by cohesion:
  - Move adapter row DOM & summary logic to `adapter-rows.js`.
  - Move extension summary & provider-option rendering/reading to `provider-options.js`.
  - Keep `settings-form.js` focused on form orchestration, family/mode transitions, and `values()`/`apply()`/`valid()`.
- [ ] Split `tools/gui/static/setup.js` by cohesion:
  - Move `renderPlan` and `renderPhases` to `setup-plan.js`.
  - Keep `setup.js` focused on overview, options form, job lifecycle, and log viewer.

**Verify:**
- Run `node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs`, `gui_setup_test.py`, and ESLint.

---

## Tier 3 — Opportunistic cleanups

### Phase 9: Parameterized i18n errors, installer plan schema, docs, and DOM test split

Each sub-item is independent and can be tackled whenever touching that area:

- [ ] **Parameterized backend i18n errors** (`settings.py`, `files.py`, `presets.py`, `server.py`, `api.js`, `i18n.js`):
  - Define a lightweight `LocalizedError(ValueError)` carrying `(template, params)` (whose `str()` formats the English message so all existing Python callers and tests still see the exact English string).
  - Return `{error, template, params}` from `server.py`'s error handler when raised, pass `template`/`params` through `api.js`, and translate directly in `i18n.js` without `errorPattern` regex reverse-parsing.
  - Migrate parameterized errors incrementally (`settings.py` range/field errors, `files.py` shard errors, `presets.py` load errors), then delete `errorPattern` from `i18n.js` once unused.
- [ ] **Shared installer plan schema check** (`tests/tools/installer_test.py`, `linux_launcher_test.py`, `windows_launcher_test.py`):
  - Add a shared `assert_valid_plan(plan, *, platform)` validator function checking required schema-1 keys (`schema`, `root`, `gufoPath`, `repository`, `branch`, `jobs`, `packages`, `missing`, `rock`, `xrt`) and documented platform-specific optional fields (`machine`, `space`, `vcpkg` on Windows; `requiresSudo`, `pkexecAvailable`, `systemPackages`, `packageManager` on Linux).
- [ ] **Docs & backlog cleanup**:
  - Remove or archive `webui-setup-plan.md` from repo root (all tasks complete).
  - Trim completed `[x]` Phase 1 & Phase 2 Gufo Extensions checklists from `todo.md` so it stays a focused active backlog.
  - Split `tools/gui/README.md` into a user guide and a concise developer guide (e.g., `docs/gui-development.md`: architecture map + "How to add a flag / speculative mode / model family").
- [ ] **Split `tests/tools/gui_dom_test.mjs` (~2,100 lines)**:
  - Break into feature-aligned test modules imported by `gui_dom_test.mjs` (or discovered via `node --test`), e.g. `gui_i18n_dom_test.mjs`, `gui_presets_dom_test.mjs`, `gui_extensions_dom_test.mjs`, `gui_adapters_dom_test.mjs`, `gui_setup_dom_test.mjs` — matching `gui_runtime_dom_test.mjs` and the `gui_*_test.py` layout.

---

## Full verification checklist (run after each phase)

```sh
# Python GUI unit & HTTP tests
python -m unittest discover -s tests/tools -p "gui_*_test.py" -v

# Node jsdom UI & i18n tests (requires build/gui-test-js/node_modules/jsdom)
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs

# Installer & platform launcher suites
python -m unittest discover -s tests/tools -p installer_test.py -v
python -m unittest discover -s tests/tools -p "*launcher_test.py" -v

# Lint gate (from Phase 2 onward)
ruff check --select F,E9 tools/ tests/tools/
npx --prefix build/gui-test-js eslint tools/gui/static
shellcheck launch-gui.sh tools/linux/*.sh
```
