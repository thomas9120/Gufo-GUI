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

- [ ] In [settings-form.js](tools/gui/static/settings-form.js), read rows in DOM order and restore them on preset load. Exclude `lora_adapters` from `scalarKeys`. Use the existing checkbox handling for `lora_init_without_apply`.
- [ ] Default new rows to LoRA and scale `1`. Require a path and a numeric scale with `step="any"`. Reuse the [file picker](tools/gui/static/file-picker.js) with a unique input ID, `data-browse` and `data-kind="gguf"`. Show the filename and keep the full path editable.
- [ ] Renumber from `#0` after moves and removals. Trigger the existing edit and preview flow for structural changes. Preserve rows across main model, quantization and family changes. Disable the inactive checkbox while empty and retain its saved value.
- [ ] Extend `sameValue()` to compare arrays in order and objects by key and value. Editing a row must never mutate the saved preset or launch record. Reverting edits must clear the dirty indicator.
- [ ] Capture `invalid` on the form and open the input’s nearest `<details>`. This covers native Start validation and `form.valid()` during Save. Identify the row and field in validation errors.
- [ ] Use one hint, “Adapters must match your base model. Gufo checks compatibility when loading.” Leave [models.py](tools/gui/models.py) unchanged. Put details about memory residency and per-request overrides in the [launcher guide](tools/gui/README.md).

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

- [ ] Validate up to 32 rows and return fresh normalized entries. Require `path` and `scale`. Default missing `kind` to `lora`. Reject unknown keys and kinds. Expand `~` and store the resulting absolute, nonempty, single-line path.
- [ ] Share one scale validator between launch and live updates. Accept negative, zero and positive numbers. Reject booleans, non-numbers, nonfinite values, float32 overflow and nonzero values that round to float32 zero. Check with `struct.pack` and `struct.unpack`. Preserve the original number for preset editing.
- [ ] Treat 32 as a usability limit. [server.py](tools/gui/server.py) limits ordinary requests to 32 KiB and imports to 1 MiB. Keep these limits and return a clear HTTP 413 message identifying the operation and limit. Test UTF-8 request sizes for preview, start, save and import. Warn on export if the compact import request would exceed the import limit, while still allowing the backup download.

### Existing adapter flags in Extension options

Older presets may already store adapter flags in `provider_options`. [Preset validation](tools/gui/presets.py) checks every preset together, so rejecting a previously accepted flag can prevent the entire document from loading.

- [ ] Define the five flags below once as `ADAPTER_FLAGS`. Exclude them from newly discovered extension controls alongside `CORE_CLI_FLAGS`. Keep them out of the unconditional rejection in `validate_provider_options()`.
- [ ] Preserve existing values through load, save, export and import. When only legacy flags are present, retain the existing provider argument order and behavior. Show **Configured in Extension options** with instructions to remove those flags before switching to rows. Allow removal of the legacy checkbox as well as text values.
- [ ] If both sources contain adapter flags, keep the preset readable and editable. Block preview and launch with a message naming the conflicting flags. Never merge, reorder, silently drop or guess how to convert legacy CSV values.

### Command construction and executable support

In [command.py](tools/gui/command.py), emit one flag and one argument per row in list order. Gufo assigns IDs across all kinds in that order. Keep duplicate paths and zero-scale entries.

| Kind | Scale | Flag | CSV field before escaping |
| --- | --- | --- | --- |
| `lora` | `1` | `--lora` | `PATH` |
| `lora` | Any other | `--lora-scaled` | `PATH:SCALE` |
| `steering_ablation` | Any | `--steering-ablation` | `PATH:SCALE` |
| `steering_addition` | Any | `--steering-addition` | `PATH:SCALE` |

- [ ] Append `--lora-init-without-apply` only for a nonempty list with the checkbox enabled. It sets all initial defaults to zero while preserving the configured scales. An empty list emits no new flags.
- [ ] Use a round-trip-safe numeric string. Form the whole field first, then CSV-quote it if it contains a comma or double quote. Double embedded quotes. Gufo splits at the last colon, preserving Windows drive letters. Pass the result as one argv element and leave shell display quoting to the existing preview code.
- [ ] On Start only, call `check_gguf(path, f"Text adapter #{index}", sharded=False)` for each row. This checks the file, suffix and header. Gufo validates the contents against the model.
- [ ] In [extensions.py](tools/gui/extensions.py), parse the existing `serve llm --help` result and cache `adapter_flags` with the other inspection data. Return the exact advertised adapter flags, an empty list for successful help with none, or `null` if inspection failed or was skipped. Run no additional subprocess.
- [ ] Show capability warnings only when adapter flags would be emitted. List just the required flags missing from help. A LoRA-only preset needs no steering support. If inspection failed, say support is unverified. Capability warnings never block Save, preview or Start.

### Phase 1 acceptance tests

- [ ] **Settings and command** — cover mixed kinds, repeated paths, zero and negative scales, float32 boundaries, invalid rows, CSV punctuation, Windows paths, GGUF checks, inactive startup and unchanged argv with no adapters.
- [ ] **Presets and extensions** — round-trip through save and backup, load old documents without rewriting, include a legacy flag in an unselected preset, test mixed-source conflicts, oversized requests and current, partial, older and unavailable help output.
- [ ] **Launcher DOM** — add, browse, edit, reorder, remove, restore, change model, undo edits, verify summary and warnings, and open a collapsed invalid row on both Start and Save.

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

- [ ] Keep adapter requests out of `ProcessManager._watch()` and the one-second status payload. No background adapter timer or second backend cache. Changes from other clients appear on Refresh. Explain that Apply replaces all live defaults.
- [ ] Hide the panel for an empty list or HTTP 404. On a transient read failure, offer Refresh without automatic retries. Preserve edits if a write fails. If the write succeeded but reloading failed, say so and offer Refresh without resending the write.
- [ ] Reuse the existing busy and notice handling. Live changes affect future requests only. They must leave preset values, dirty state, command preview and `running.settings` untouched.

### Launcher API and Gufo contract

- [ ] Add `GET /api/lora-adapters?pid=…` and `POST /api/lora-adapters` in [server.py](tools/gui/server.py). Reuse the existing token and origin checks. Serialize with `action_lock` and verify the owned child is alive, ready and matches the expected PID before forwarding. Reject stale requests with HTTP 409.
- [ ] In [ProcessManager](tools/gui/launcher_process.py), derive Gufo’s root `/lora-adapters` URL by removing the trailing `/v1` from `base_url`. Never accept an endpoint from the browser. Use the existing proxy-free local HTTP pattern, bounded reads and short timeouts. Keep network I/O outside the manager’s state lock.
- [ ] Validate the GET listing and return the PID and rows. Gufo provides `id`, `path`, `scale` and optional `steering` (`ablation` or `addition`). An absent `steering` means LoRA. Render engine strings as text.
- [ ] Require a positive integer PID and an explicit `adapters` array on POST. Never default a missing array to a reset. Require unique nonnegative integer IDs and validate each scale with the shared helper. Reject booleans. Forward only the array to Gufo and surface Gufo’s HTTP 400 message.
- [ ] Return Gufo’s `{"success":true}` acknowledgment to the browser. The panel then issues one GET for the same PID, so it can report a refresh failure separately from a failed write.

**Apply always sends the complete list.** Gufo sets omitted IDs to zero. If the user changes only adapter `#0` and `#1` should stay at `0.8`, send this launcher request.

```json
{"pid": 1234, "adapters": [{"id": 0, "scale": 0.5}, {"id": 1, "scale": 0.8}]}
```

**Reset** sends `{"pid":1234,"adapters":[]}`. Gufo receives `[]` and sets every default to zero. Files stay registered. In an individual text generation request, `"lora":[]` instead inherits the server defaults.

### Phase 2 acceptance tests

- [ ] **Process and HTTP** — verify zero adapter traffic without files, one initial fetch per ready PID, no periodic GETs, correct root URL, proxy bypass, token and origin checks, stale PID rejection, invalid entries, upstream 400, empty list, 404 and timeout handling.
- [ ] **Runtime DOM** — edit one of two scales and verify both are posted, reset with `[]`, refresh after external changes, preserve edits across status polls and failed writes, and handle a successful write followed by a failed read.
- [ ] **Lifecycle** — restart with a different file at the same ID. Reject a stale tab’s write and ignore late responses. Verify live changes never dirty the preset or alter the next launch.

## Verification for each phase

- [ ] Keep controls responsive in light and dark themes. Add [Simplified Chinese translations](tools/gui/static/locales/zh-CN.js) and test new labels, warnings and errors as each phase lands.
- [ ] Extend the existing [GUI tests](tests/tools/) with fake engines and temporary presets. Run the focused tests during development, then the full suite from the repository root with the [GUI test environment](tools/gui/README.md) active. The DOM entry point imports the runtime tests.

```sh
python -m unittest discover -s tests/tools -p "*_test.py"
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs
```
