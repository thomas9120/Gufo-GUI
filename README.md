# Gufo GUI

Run the [Gufo inference engine](https://github.com/gufo-org/gufo) from your browser on **AMD Strix Halo (gfx1151)**. Install the engine, save model presets, and start a local OpenAI-compatible API.

![Gufo Launcher showing a saved preset, GGUF model selection, and API settings](docs/images/launcher.png)

## Quick start

Install the AMD graphics driver, download a GGUF model or safetensors checkpoint separately, and clone or extract this repository into a writable folder.

| Platform | Open the launcher |
| --- | --- |
| Windows 11 x64 | Double-click `launch-gui.bat`. Accept the Python installation prompt if it appears. |
| Linux | Check the [Linux prerequisites](tools/installer/README.md#platform-prerequisites), then run `bash launch-gui.sh` in the repository folder. |

1. Open [Gufo GUI](http://127.0.0.1:8090/) and keep the terminal open.
2. On first use, choose **Setup → Install Gufo**, review the plan, and click **Continue**. Skip this step if you [already have Gufo](docs/setup.md#using-an-existing-engine).
3. In **Launcher**, select your model family and GGUF file. With **Other / existing configuration**, you can instead select a safetensors checkpoint folder. Save a preset and click **Start Gufo**.
4. In your chat client, set the base URL to `http://127.0.0.1:8080/v1` and the model to `gufo`. If you changed the port or **API model name**, use those values instead.

**Stop** unloads the model. **Exit launcher** closes both the engine and the GUI.

## Documentation

- [Model settings, presets, and speculative decoding](tools/gui/README.md#using-the-gui)
- [Installation, existing engines, and custom forks](docs/setup.md)
- [Updates, repairs, and logs](docs/updates.md)
- [Command-line examples](docs/cli.md) and [installer automation](tools/installer/README.md#plain-mode-and-automation)
- [GUI architecture and development guide](docs/gui-development.md)

Simplified Chinese translation by [@jerrydong1988](https://github.com/jerrydong1988).
