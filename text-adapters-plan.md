# Text adapters for Gufo-GUI

Add LoRA adapters and steering vectors to the existing Launcher in two independently usable phases.

1. **Launch support.** Configure an ordered list in a preset, preview the command, and start Gufo. This phase works without any new runtime requests.
2. **Live scales.** Change the running server’s default scales without restarting it. Keep these changes separate from the preset and next-launch form.

Keep the Launcher and Setup tabs, current dependencies, and existing preset format. A launch without adapters must produce the same command and engine traffic as today.

Upstream references include Gufo LoRA changes #1535–#1538, #1681, #1956–#1968 and #2036–#2040, and steering vectors in #1978. See the [CLI parser](gufo/src/cli/dispatch/src/lora.rs), [HTTP routes](gufo/src/serving/api/api_routes.cpp) and [text adapter contract](gufo/docs/internal/server.md#text-adapters) in the local Gufo checkout.

## Phase 1 — Configure and launch

### Launcher

Place a collapsed **Text adapters** card immediately above **More options** in [index.html](tools/gui/templates/index.html). Show **Off**, **2 configured**, or **2 configured · start inactive** in the summary. Keep warnings visible in the summary when the card is closed.

```
Text adapters                                      2 configured
#0  LoRA       my-style.gguf     Choose    1.0    ↑  ↓  Remove
#1  Addition   direction.gguf    Choose    0.5    ↑  ↓  Remove

+ Add adapter
☐ Start with adapters inactive
```

- [x] In [settings-form.js](tools/gui/static/settings-form.js), read rows in DOM order and restore them on preset load. Exclude `lora_adapters` from `scalarKeys`. Use the existing checkbox handling for `lora_init_without_apply`.
- [x] Default new rows to LoRA and scale `1`. Require a path and a numeric scale with `step="any"`. Reuse the [file picker](tools/gui/static/file-picker.js) with a unique input ID, `data-browse` and `data-kind="gguf"`. Show the filename and keep the full path editable.
- [x] Renumber from `#0` after moves and removals. Trigger the existing edit and preview flow for structural changes. Preserve rows across main model, quantization and family changes. Disable the inactive checkbox while empty and retain its saved value.
- [x] Extend `sameValue()` to compare arrays in order and objects by key and value. Editing a row must never mutate the saved preset or launch record. Reverting edits must clear the dirty indicator.
- [x] Capture `invalid` on the form and open the input’s nearest `<details>`. This covers native Start validation and `form.valid()` during Save. Identify the row and field in validation errors.
- [x] Use one hint, “Adapters must match your base model. Gufo checks compatibility when loading.” Leave [models.py](tools/gui/models.py) unchanged. Put details about memory residency and per-request overrides in the [launcher guide](tools/gui/README.md).

### Presets and validation

Add `lora_adapters: []` and `lora_init_without_apply: false` to [settings.py](tools/gui/settings.py) defaults. Both belong to the preset. Leave `LAUNCHER_FIELDS` and document versions unchanged. Older presets acquire defaults in memory without a write on load.

Example preset fragment

```json
{
  "lora_adapters": [
    {"path": "C:\\Models\\my-style.gguf", "scale": 1, "kind": "lora"},
    {"path": "C:\\Models\\direction.gguf", "scale": 0.5, "kind": "steering_addition"}
  ],
  "lora_init_without_apply": false
}
```

- [x] Validate up to 32 rows and return fresh normalized entries. Require `path` and `scale`. Default missing `kind` to `lora`. Reject unknown keys and kinds. Expand `~` and store the resulting absolute, nonempty, single-line path.
- [x] Share one scale validator between launch and live updates. Accept negative, zero and positive numbers. Reject booleans, non-numbers, nonfinite values, float32 overflow and nonzero values that round to float32 zero. Check with `struct.pack` and `struct.unpack`. Preserve the original number for preset editing.
- [x] Treat 32 as a usability limit. [server.py](tools/gui/server.py) limits ordinary requests to 32 KiB and imports to 1 MiB. Keep these limits and return a clear HTTP 413 message identifying the operation and limit. Test UTF-8 request sizes for preview, start, save and import. Warn on export if the compact import request would exceed the import limit, while still allowing the backup download.

### Existing adapter flags in Extension options

Older presets may already store adapter flags in `provider_options`. [Preset validation](tools/gui/presets.py) checks every preset together, so rejecting a previously accepted flag can prevent the entire document from loading.

- [x] Define the five flags below once as `ADAPTER_FLAGS`. Exclude them from newly discovered extension controls alongside `CORE_CLI_FLAGS`. Keep them out of the unconditional rejection in `validate_provider_options()`.
- [x] Preserve existing values through load, save, export and import. When only legacy flags are present, retain the existing provider argument order and behavior. Show **Configured in Extension options** with instructions to remove those flags before switching to rows. Allow removal of the legacy checkbox as well as text values.
- [x] If both sources contain adapter flags, keep the preset readable and editable. Block preview and launch with a message naming the conflicting flags. Never merge, reorder, silently drop or guess how to convert legacy CSV values.

### Command construction and executable support

In [command.py](tools/gui/command.py), emit one flag and one argument per row in list order. Gufo assigns IDs across all kinds in that order. Keep duplicate paths and zero-scale entries.

| Kind | Scale | Flag | CSV field before escaping |
| --- | --- | --- | --- |
| `lora` | `1` | `--lora` | `PATH` |
| `lora` | Any other | `--lora-scaled` | `PATH:SCALE` |
| `steering_ablation` | Any | `--steering-ablation` | `PATH:SCALE` |
| `steering_addition` | Any | `--steering-addition` | `PATH:SCALE` |

- [x] Append `--lora-init-without-apply` only for a nonempty list with the checkbox enabled. It sets all initial defaults to zero while preserving the configured scales. An empty list emits no new flags.
- [x] Use a round-trip-safe numeric string. Form the whole field first, then CSV-quote it if it contains a comma or double quote. Double embedded quotes. Gufo splits at the last colon, preserving Windows drive letters. Pass the result as one argv element and leave shell display quoting to the existing preview code.
- [x] On Start only, call `check_gguf(path, f"Text adapter #{index}", sharded=False)` for each row. This checks the file, suffix and header. Gufo validates the contents against the model.
- [x] In [extensions.py](tools/gui/extensions.py), parse the existing `serve llm --help` result and cache `adapter_flags` with the other inspection data. Return the exact advertised adapter flags, an empty list for successful help with none, or `null` if inspection failed or was skipped. Run no additional subprocess.
- [x] Show capability warnings only when adapter flags would be emitted. List just the required flags missing from help. A LoRA-only preset needs no steering support. If inspection failed, say support is unverified. Capability warnings never block Save, preview or Start.

### Phase 1 acceptance tests

- [x] **Settings and command** — cover mixed kinds, repeated paths, zero and negative scales, float32 boundaries, invalid rows, CSV punctuation, Windows paths, GGUF checks, inactive startup and unchanged argv with no adapters.
- [x] **Presets and extensions** — round-trip through save and backup, load old documents without rewriting, include a legacy flag in an unselected preset, test mixed-source conflicts, oversized requests and current, partial, older and unavailable help output.
- [x] **Launcher DOM** — add, browse, edit, reorder, remove, restore, change model, undo edits, verify summary and warnings, and open a collapsed invalid row on both Start and Save.

## Phase 2 — Adjust live defaults

Inside **Server**, show **Active adapters** for a ready process with registered adapters, including those at scale zero. Show ID, filename with full path on hover, kind and editable scale. Provide **Apply scales**, **Reset to stock (0)** and **Refresh**. Omit task and prompt metadata.

### Fetch only when needed

Use the existing status changes in [runtime.js](tools/gui/static/runtime.js) to detect a ready launch. Read `state.running.settings`, since the user may already be editing a different preset. Keep the displayed rows and pending edits local to the panel.

| Event | Behavior |
| --- | --- |
| Launch without adapter files | Skip adapter requests and hide the panel. |
| First ready status for an adapter launch | Fetch once per tab for that PID. Include legacy file flags. |
| Routine status polls | Leave rows, focus and unsaved edits untouched. |
| Refresh | Fetch current defaults, confirming before discarding unsaved edits. |
| Apply or Reset | POST once, then GET the authoritative list on success. |
| Stop, failure or PID change | Clear rows and edits. Ignore late responses from the previous process. |
| Launcher disconnected | Disable writes until the current process is verified again. |

- [x] Keep adapter requests out of `ProcessManager._watch()` and the one-second status payload. No background adapter timer or second backend cache. Changes from other clients appear on Refresh. Explain that Apply replaces all live defaults.
- [x] Hide the panel for an empty list or HTTP 404. On a transient read failure, offer Refresh without automatic retries. Preserve edits if a write fails. If the write succeeded but reloading failed, say so and offer Refresh without resending the write.
- [x] Reuse the existing busy and notice handling. Live changes affect future requests only. They must leave preset values, dirty state, command preview and `running.settings` untouched.

### Launcher API and Gufo contract

- [x] Add `GET /api/lora-adapters?pid=…` and `POST /api/lora-adapters` in [server.py](tools/gui/server.py). Reuse the existing token and origin checks. Serialize with `action_lock` and verify the owned child is alive, ready and matches the expected PID before forwarding. Reject stale requests with HTTP 409.
- [x] In [ProcessManager](tools/gui/launcher_process.py), derive Gufo’s root `/lora-adapters` URL by removing the trailing `/v1` from `base_url`. Never accept an endpoint from the browser. Use the existing proxy-free local HTTP pattern, bounded reads and short timeouts. Keep network I/O outside the manager’s state lock.
- [x] Validate the GET listing and return the PID and rows. Gufo provides `id`, `path`, `scale` and optional `steering` (`ablation` or `addition`). An absent `steering` means LoRA. Render engine strings as text.
- [x] Require a positive integer PID and an explicit `adapters` array on POST. Never default a missing array to a reset. Require unique nonnegative integer IDs and validate each scale with the shared helper. Reject booleans. Forward only the array to Gufo and surface Gufo’s HTTP 400 message.
- [x] Return Gufo’s `{"success":true}` acknowledgment to the browser. The panel then issues one GET for the same PID, so it can report a refresh failure separately from a failed write.

**Apply always sends the complete list.** Gufo sets omitted IDs to zero. If the user changes only adapter `#0` and `#1` should stay at `0.8`, send this launcher request.

```json
{"pid": 1234, "adapters": [{"id": 0, "scale": 0.5}, {"id": 1, "scale": 0.8}]}
```

**Reset** sends `{"pid":1234,"adapters":[]}`. Gufo receives `[]` and sets every default to zero. Files stay registered. In an individual text generation request, `"lora":[]` instead inherits the server defaults.

### Phase 2 acceptance tests

- [x] **Process and HTTP** — verify zero adapter traffic without files, one initial fetch per ready PID, no periodic GETs, correct root URL, proxy bypass, token and origin checks, stale PID rejection, invalid entries, upstream 400, empty list, 404 and timeout handling.
- [x] **Runtime DOM** — edit one of two scales and verify both are posted, reset with `[]`, refresh after external changes, preserve edits across status polls and failed writes, and handle a successful write followed by a failed read.
- [x] **Lifecycle** — restart with a different file at the same ID. Reject a stale tab’s write and ignore late responses. Verify live changes never dirty the preset or alter the next launch.

## Verification for each phase

- [x] Keep controls responsive in light and dark themes. Add [Simplified Chinese translations](tools/gui/static/locales/zh-CN.js) and test new labels, warnings and errors as each phase lands.
- [x] Extend the existing [GUI tests](tests/tools/) with fake engines and temporary presets. Run the focused tests during development, then the full suite from the repository root with the [GUI test environment](tools/gui/README.md) active. The DOM entry point imports the runtime tests.

```sh
python -m unittest discover -s tests/tools -p "*_test.py"
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs
```

## Implementation notes

- **Settings and command.** `ADAPTER_FLAGS`, `ADAPTER_KINDS`, `MAX_TEXT_ADAPTERS`, and the shared `validate_adapter_scale()` live in [settings.py](tools/gui/settings.py). Rows are numbered from `Text adapter #0`. The launcher renders the command’s flag definitions into the page for [adapter-options.js](tools/gui/static/adapter-options.js) to share between the form and the live panel. Scale validation uses little-endian `struct.pack`/`struct.unpack` and returns the original numeric value so presets keep unrounded numbers. `command.adapter_argument()` handles list-order flags, last-colon-safe Windows paths, CSV quoting, and round-trip-safe scale text. Mixed legacy/row sources validate and save normally; `build_command()` raises before preview/launch and names every legacy adapter flag in `provider_options`.
- **Presets and extensions.** `lora_adapters` and `lora_init_without_apply` are validated in memory on load and included in saved/new presets; `LAUNCHER_FIELDS`, document versions, and export/import versions are unchanged. Legacy adapter flags remain accepted in `provider_options`, appear as removable unknown controls under Extension options, and keep their previous provider-argument order when no rows exist. [extensions.py](tools/gui/extensions.py) caches `adapter_flags` alongside other inspection data: `[]` for successful help without adapter flags, `null` for failed/skipped help. Manifests and help text cannot discover the five adapter flags as extension controls.
- **HTTP limits and export warning.** [server.py](tools/gui/server.py) supplies the browser with the 32 KiB ordinary request limit and 1 MiB import limit. The browser checks the compact UTF-8 payload before uploading and identifies the operation and limit for oversized requests. Flask independently enforces both limits. Waitress retains a 2 MiB transport cap. The browser reads `X-Gufo-Export-Warning` to warn when a backup exceeds the import limit and still downloads it.
- **Live adapter API and process handling.** `GET /api/lora-adapters?pid=…` returns `{"pid": …, "adapters": [...]}` with normalized `id`, `path`, `scale`, and optional `steering` (`ablation`/`addition`), omitting `task_name`/`prompt_prefix`. `POST /api/lora-adapters` requires exactly `pid` and an explicit `adapters` array of unique nonnegative integer IDs with `id`/`scale` entries, forwards only the array, and returns Gufo's `{"success": true}` acknowledgment. [launcher_process.py](tools/gui/launcher_process.py) exposes `get_lora_adapters()` / `post_lora_adapters()` with `AdapterRequestError` statuses (`409` stale, `404` missing GET route, `400` upstream rejection message surfaced, `502` other upstream/listing failures, `504` timeout), proxy-free local HTTP, bounded reads, and a 2-second timeout; no adapter traffic is added to `_watch()` or status snapshots.
- **Live panel.** [live-adapters.js](tools/gui/static/live-adapters.js) is wired through [runtime.js](tools/gui/static/runtime.js) status transitions. It keeps per-tab attempted PID tracking, clears on stop/failure/PID change, invalidates late responses with an epoch + PID check, disables `Apply`/`Reset` while disconnected until ready status re-verifies the same PID, and preserves local edits across routine polls and failed writes. Apply and Reset ignore late successes and errors from a previous process. Refresh cancels pending confirmations on process changes and uses the `#adapters-refresh-dialog` confirmation only when scales differ from the authoritative list. Successful writes followed by failed reloads report a distinct message and Refresh only issues GET. Panel actions run inside the app's existing `action()` busy/notice wrapper and never call form edit/preview callbacks.
- **Translations and styling.** All new template `data-i18n` keys, dynamic field/warning/error patterns, dialogs, and panels have Simplified Chinese entries in [zh-CN.js](tools/gui/static/locales/zh-CN.js). `i18n.js` matches placeholder-bearing error/field patterns (not generic templates like `{state}: {name}`) so server and validation messages translate without touching raw engine text. New adapter controls use existing theme variables and responsive breakpoints.
- **Tests.** Backend coverage is in the new [gui_adapters_test.py](tests/tools/gui_adapters_test.py) (settings, command/CSV/GGUF, presets/export/413s, extension help capability variants, real local HTTP manager behavior, stale/upstream errors, `_watch` zero traffic). Launcher warnings/rows/DOM behavior is covered in [gui_dom_test.mjs](tests/tools/gui_dom_test.mjs), and active-adapter panel lifecycle/busy/isolation behavior in [gui_runtime_dom_test.mjs](tests/tools/gui_runtime_dom_test.mjs). The Windows run passed 134 Python tests and skipped 14 platform-specific tests. All 53 DOM tests passed, including the runtime tests. The narrow-screen test checks computed visibility in jsdom. It does not measure layout in a browser. `tools/gui/models.py` and the Gufo checkout were not modified.
