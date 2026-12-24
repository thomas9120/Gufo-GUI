# Local Gufo launcher

This browser control panel manages one official Gufo `serve llm` process and
includes a built-in **Setup** tab to install, update, or repair the engine
(including custom GitHub forks) and update Gufo-GUI. Run
[launch-gui.bat](../../launch-gui.bat) on Windows or `bash launch-gui.sh` on
Linux. See the [main README](../../README.md) for prerequisites and the quick start.
See also [custom engine folders](../../docs/setup.md#folders-and-custom-sources),
[updates](../../docs/updates.md), and [command-line options](../../docs/cli.md).

## Using the GUI

Thinking budget is saved per preset and maps to `--reasoning-budget`.
Use `-1` for no separate thinking limit, `0` to skip thinking, or a positive
token budget. Max output tokens includes both thinking and the final answer;
reserve enough room for the answer. Clients can override these server defaults.
Older presets retain unlimited thinking until a budget is explicitly saved.

1. Choose a models folder and select a main GGUF. Browse subfolders or paste
   an absolute path. For split GGUF models, select the first shard. With
   **Other / existing configuration**, select a safetensors checkpoint folder
   instead of an individual `.safetensors` shard; it must contain `config.json`
   and the weights.
2. Choose a model family. Leave speculative decoding **Off** or select a
   supported mode and its matching file. In the generic family, **DFlash2** can
   also use a safetensors checkpoint folder when your extension supports it.
   Gufo checks compatibility at load time.
   - **MTP** supports Flash-Next, NemoChonk Nano 95B-A7B, Qwen4 35B-A3B, and
     extension or custom models under **Other / existing configuration**.
     The sidecar is optional for Qwen4 35B-A3B and **Other / existing
     configuration** (leave it blank to use a model's built-in MTP head).
   - **DFlash2** supports Qwen4 35B-A3B, Qwen3.8-27B and Inkling 2 Mini
     on current Gufo builds.
   - **DSpark** supports DeepSeek V4.1 Flash and, on older Gufo builds
     with Inkling DSpark support, Inkling 2 Mini.
   - **DFly** appears for extension or custom models when the selected
     executable's `hy4flash` extension advertises it. Select a DFly2 or DFly2.1
     safetensors file or checkpoint directory. The GUI maps this mode to the
     extension's `--dfly-model` option with native speculative decoding Off.
3. Optionally select a vision projector. Gufo can auto-discover projectors
   for some models. An incompatible projector can fail during model loading.
4. Check the executable. New presets default to the official checkout's
   `build/windows-release/gufo.exe`. Saved selections are preserved.
   Keep the executable beside its runtime libraries. The launcher inspects
   the selected executable locally for loaded Gufo extensions and surfaces
   any other extension-declared `serve` options (such as integer flags) under
   **Extension options**, saved per preset. DFly has a dedicated draft field
   beside **Speculative decoding**; older presets can still use its legacy
   `--dfly-model` entry in **Extension options**.
   Use **Manage…** while the server is stopped to browse the extension registry
   or install, update, and remove modules (Git URLs must be pinned to a commit
   or tag and require explicit trust confirmation).
5. Adjust settings, Save preset (or Save as for a new name), then Start Gufo.
   Wait for Ready before connecting your API client.

For a safetensors extension, select the checkpoint directory as the main model
and, if the extension supports a safetensors **DFlash2** draft, select the draft
checkpoint directory in the **DFlash2 draft** field. Leave **Vision projector**
blank when vision weights are already included in the checkpoint directory.

For **Hy4 Flash** or **Hy4.1 Flash** with the `hy4flash` extension, choose
**Other / existing configuration**, select **DFly**, and choose the matching
DFly2 or DFly2.1 checkpoint. `--dfly-draft-tokens` remains available under
**Extension options** to cap the draft length.

The GUI defaults to 32K context, one session, a 2,048-token output limit,
temperature 1, top-p 0.95, top-k 20, and min-p 0. Choose settings appropriate
for your model and available memory. Thinking and reasoning controls set
server defaults; clients can override generation defaults per request.

For **DeepSeek V4.1 Flash**, select the first shard of a 1214 GGUF—such as
`DeepSeek-V4.1-Flash-1214-UD-IQ2_XXS-00001-of-00006.gguf` (6 shards, Strix Halo
128 GiB), `DeepSeek-V4.1-Flash-1214-UD-Q2_K_XL-00001-of-00007.gguf` (7 shards),
or `DeepSeek-V4.1-Flash-1214-UD-Q4_K_XL-00001-of-00009.gguf` (9 shards)—as the
main model and add `mmproj-BF16.gguf` to accept images. For **DSpark**, select
`DeepSeek-V4.1-Flash-1214-DSpark-draft-Q2K-Q4K.gguf` in the support model field.
Extension-declared streaming options (`--stream-experts` and
`--expert-cache-bytes`) appear under **Extension options** when the built-in
`deepseek41flash` extension is present. Thinking defaults to `high` effort
(`auto`); set Thinking to Off to disable it or lower the level to shorten it.
See [Gufo's DeepSeek V4.1 Flash guide](https://github.com/gufo-org/gufo/blob/main/docs/models/deepseek-v4.1-flash.md).

For **Inkling 2 Mini**, select `Inkling-2-Mini-UD-Q4_K_XL.gguf` as the main
model and add `mmproj-BF16.gguf` to accept images. For DFlash2, select
`Inkling-2-Mini-DFlash2-Q4_K_M.gguf` in the draft field. With an older Gufo build
that supports Inkling DSpark, select `dspark-Inkling-2-Mini-Q8_0.gguf` in the
support model field. If you upgrade Gufo while using an Inkling DSpark preset,
select DFlash2 and its matching GGUF, then save the preset. **Use family
defaults** sets the API name to `inkling-2-mini`, selects the native 1,048,576-token
context (`0`), enables the model's default high thinking effort, and sets
temperature 1, top-k 0, top-p 1, and min-p 0. **Lowest effort** can still
produce a short thought. See [Gufo's Inkling 2 Mini guide](https://github.com/gufo-org/gufo/blob/main/docs/models/inkling-2-mini.md).

**NemoChonk Nano 95B-A7B** requires a Gufo build with the `nemochonk-nano`
provider (included on Linux and Windows in current Gufo builds).

1. Keep both shards from [Unsloth's UD-Q4_K_XL folder](https://huggingface.co/unsloth/NemoChonk-Nano-95B-A7B-Preview-GGUF/tree/main/UD-Q4_K_XL)
   together. Select `NemoChonk-Nano-95B-A7B-Preview-UD-Q4_K_XL-00001-of-00002.gguf`
   as the main model and add `mmproj-BF16.gguf` from the same repository to
   accept images.
2. Leave speculative decoding **Off**, or select **MTP** and choose
   `mtp-NemoChonk-Nano-95B-A7B-Preview-Q8_0.gguf` from the same repository.
3. **Use family defaults** sets the API name to `nemochonk-nano-95b-a7b-q4`,
   temperature to 1, top-k to 0, top-p to 1, and min-p to 0.005. Thinking
   defaults to high. Gufo maps minimal and low to low, medium and high to
   high, and xhigh and max to max. **Lowest effort** still allows reasoning.
   See [Gufo's NemoChonk Nano guide](https://github.com/gufo-org/gufo/blob/main/docs/models/nemochonk-nano.md).

For **Qwen4 35B-A3B**, select `Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf`
as the main model and add `mmproj-BF16.gguf` to accept images. For **DFlash2**,
select a converted DFlash2 GGUF such as `Qwen4-35B-A3B-DFlash2-Q4_K_M.gguf`
(from `gufo-org/Qwen4-35B-A3B-DFlash2-GGUF`). Gufo's loader reads only GGUF
drafts, so convert RadixArk's safetensors checkpoint with
`tools/models/qwen4_35b_a3b/convert_dflash2.py` and quantize it first. The
weights also carry the model's MTP head, so **MTP** needs no draft file: leave
the MTP file blank, or select the first shard or `MTP/mtp-Qwen4-35B-A3B-Q8_0.gguf`.
**Use family defaults** sets the API name to `qwen4-35b-a3b-q4`, keeps the
model's default thinking (high effort), and sets temperature 1, top-p 0.95,
top-k 20, and min-p 0. Gufo maps the reasoning levels to the model's `low`,
`high` and `xhigh`. See
[Gufo's Qwen4 35B-A3B guide](https://github.com/gufo-org/gufo/blob/main/docs/models/qwen4-35b-a3b.md).

The API defaults to `http://127.0.0.1:8080/v1` with model name `gufo`.
The launcher listens only on localhost at port 8090. Changing the engine's
API bind address to `0.0.0.0` permits LAN access; clients use the PC's LAN
address and Windows Firewall must allow the API port. This GUI does not
configure API authentication. See the upstream
[server documentation](https://github.com/gufo-org/gufo/blob/main/docs/server.md).
Use different ports for the engine and GUI.

Settings and named presets are saved explicitly in
`%LOCALAPPDATA%\Gufo\launcher.json`. Start uses the current form without saving.
Load preset restores a saved configuration. Export and Import provide JSON
backups. The GUI shares the original Windows launcher's settings location;
select and save the official executable when migrating existing presets.

Stop unloads the owned engine. Exit closes both processes. Closing the terminal
also stops the engine on Windows through its job object. A selected model is
not loaded until Start is clicked. Runtime identity, capabilities and metrics
come from the running engine; unavailable observations appear as dashes.

Live prefill and generation show token-counter changes divided by wall time
between polls, across all requests and excluding cached prompt tokens. Counters
advance after processing chunks return, so short prefills may fall between polls.
The live cards show a dash while idle. Completed prefill and generation retain
the engine's latest nonzero measured processing speeds. Upstream's cumulative
prefill-time counter updates at request completion and cannot measure live
processing speed while a request is still running.

Reasoning effort accepts Auto, minimal, low, medium, high, xhigh and max;
Gufo maps these levels to the selected model's capabilities. Preserve reasoning
offers Auto (model default), On and Off. Existing presets' checkbox values
migrate to On or Off. RAM caching can be disabled explicitly, sized automatically
(0 GiB), or given a positive size; disk caching remains independent.

More options exposes sessions, penalties and continuation cache settings.
Gufo manages draft lengths automatically; retired draft-token preset values are
ignored without rewriting the preset on load. Disk caching is off
by default. Start checks filesystem paths, GGUF magic, split-file presence,
safetensors checkpoint metadata and numeric inputs; it cannot guarantee model
compatibility or available VRAM.
The command preview shows the native argument list. Logs retain 300 lines.

**Text adapters** are saved per preset as an ordered list of LoRA adapters and
steering-vector ablations or additions, each with a GGUF path and scale. Rows
keep their order in the engine argument list, which assigns adapter IDs across
all kinds. Gufo loads and validates adapter compatibility with the base model
when the server starts; an incompatible file fails the load. Registered
adapters stay resident in memory alongside the model for the life of the
server, including when their default scale is zero, so leave room for them in
memory planning. **Start with adapters inactive** registers the files with all
default scales zero while preserving the scales saved in the preset.
Older presets may still contain adapter flags in **Extension options**; those
flags keep their previous argument order and cannot be combined with adapter
rows in one launch. Use **Configured in Extension options** notices to remove
them before switching to rows.

Clients can override the server's default adapter selection per request with
the `lora` field on Chat Completions, Responses and raw completions: a
nonempty list replaces the defaults for that request, while an omitted or
empty list inherits the server defaults. To select stock for a request, send a
nonempty list with a registered ID at scale zero. Gufo caches prompts per
adapter selection and validates more strictly than llama-server (unknown or
duplicate IDs return an error). While a server is ready, the **Server** card's
**Active adapters** panel shows the registered files and lets you edit their
live default scales, apply the complete list, reset every default to zero, or
refresh changes made by other clients. Applying replaces all live defaults for
future requests only; it never edits the preset, the next launch or the
command preview, and live defaults are not persisted across restarts.

## Development

The launcher requires 64-bit Python 3.10+ and the packages in requirements.txt.
`tools/windows/gui.ps1 -PrepareOnly` (or `tools/linux/gui.sh --prepare-only` on
Linux) creates the isolated `build/gui-env`.
To run directly, install the requirements in your environment and use
`python tools/gui/server.py`. The backend also supports POSIX paths.

```powershell
.\build\gui-env\Scripts\python.exe -m unittest discover -s tests/tools -p "*_test.py"
npm install --prefix build/gui-test-js --no-save --package-lock=false jsdom@26.1.0
node --experimental-vm-modules --test tests/tools/gui_dom_test.mjs tests/tools/gui_runtime_dom_test.mjs
```

The Python tests cover persistence, command validation, filesystem selection,
real child processes, local HTTP controls, default executable discovery and
the Windows and Linux source/build scripts. Script tests run on their own
platform with temporary checkouts and simulated builds; they do not install
prerequisites or load models.
DOM tests use Flask-rendered templates. Set `GUI_TEST_PYTHON` if the test Python
is outside `build/gui-env`. DOM tests verify interactions, not browser layout.

GitHub Actions runs [GUI checks](../../.github/workflows/gui-tests.yml) on
Windows and Ubuntu for changes to GUI code, GUI tests, assets, or the workflow.
The jobs use Python 3.10 and Node 22, run the `gui_*_test.py` backend suite,
and run `gui_dom_test.mjs` (which also imports the runtime DOM tests).
These checks use temporary settings and fake engine processes, without model
weights or a GPU. Installer and platform-launcher checks remain in their
separate workflow. The GUI workflow can also be started manually.

The GUI was extracted from thomas9120/gufo-windows at commit
`134ccfa0a05645be6fd1d5b6b6e4a871c17d49d8`, under the MIT license.
Backend modules keep settings, presets, command construction, filesystem access,
HTTP controls and process lifetime separate. Browser modules cover form editing,
presets, file picking, runtime display, themes and English/Chinese localization.
