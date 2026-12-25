#!/usr/bin/env bash
# Start the local web launcher (and built-in Setup view). The first run creates an isolated venv.
set -euo pipefail

main() {
  local port=8090 config="" no_browser=0 open_setup=0 update_gui=0 yes_flag=0 python="python3" explicit_python=0 prepare_only=0
  while (( $# )); do
    case $1 in
      --port|--config|--python)
        if [[ $# -lt 2 ]]; then printf '%s needs a value.\n' "$1" >&2; exit 2; fi
        case $1 in
          --port) port=$2 ;;
          --config) config=$2 ;;
          --python) python=$2; explicit_python=1 ;;
        esac
        shift ;;
      --no-browser) no_browser=1 ;;
      --open-setup) open_setup=1 ;;
      --update-gui) update_gui=1 ;;
      --yes) yes_flag=1 ;;
      --prepare-only) prepare_only=1 ;;
      -h|--help)
        printf 'Usage: launch-gui.sh [--port N] [--config PATH] [--no-browser] [--open-setup] [--update-gui] [--yes] [--python PATH] [--prepare-only]\n'
        exit 0 ;;
      *) printf 'Unknown option: %s\n' "$1" >&2; exit 2 ;;
    esac
    shift
  done

  local root environment venv_python requirements stamp state_file saved
  root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
  environment="$root/build/gui-env"
  venv_python="$environment/bin/python"
  requirements="$root/tools/gui/requirements.txt"
  stamp="$environment/gufo-requirements.sha256"
  state_file="$root/build/linux-setup.json"

  if (( ! explicit_python )) && [[ -f $state_file ]]; then
    saved=$("$python" -I -c "import json,sys; print(json.load(open(sys.argv[1], encoding='utf-8-sig')).get('Python') or '')" \
      "$state_file" 2>/dev/null) || saved=""
    if [[ -n $saved && -x $saved ]]; then python=$saved; fi
  fi

  if (( update_gui )); then
    export PYTHONPATH="${root}${PYTHONPATH:+:$PYTHONPATH}"
    local update_args=(-m tools.installer.main --action update-gui)
    if (( yes_flag )); then update_args+=(--yes); fi
    exec "$python" "${update_args[@]}"
  fi

  if [[ ! -x $venv_python ]]; then
    printf 'Creating the Gufo launcher environment (Python 3.10+ required)...\n'
    "$python" -I -c "import struct,sys; assert sys.version_info >= (3,10) and struct.calcsize('P') == 8, '64-bit Python 3.10+ is required'"
    if ! "$python" -m venv "$environment"; then
      printf 'Cannot create %s. On Debian/Ubuntu, install python3-venv first.\n' "$environment" >&2
      exit 1
    fi
  fi

  ensure_gui_dependencies() {
    local hash installed_hash="" dependencies_ready=0
    hash=$(sha256sum -- "$requirements" | cut -d ' ' -f 1)
    if [[ -f $stamp ]]; then installed_hash=$(tr -d '[:space:]' <"$stamp"); fi
    if [[ $installed_hash == "$hash" ]] && "$venv_python" -c "import flask, waitress" 2>/dev/null; then
      dependencies_ready=1
    fi
    if (( ! dependencies_ready )); then
      # A matching stamp does not guarantee that the installed packages are intact.
      rm -f -- "$stamp"
      # A cancelled first-time venv creation may leave Python present without pip.
      "$venv_python" -m ensurepip --upgrade
      "$venv_python" -m pip install --force-reinstall -r "$requirements"
      "$venv_python" -c "import flask, waitress"
      printf '%s\n' "$hash" >"$stamp"
    fi
  }

  ensure_gui_dependencies
  if (( prepare_only )); then exit 0; fi

  export GUFO_LAUNCHER_MANAGED=1
  export PYTHONPATH="${root}${PYTHONPATH:+:$PYTHONPATH}"
  local arguments=(-m tools.gui.server --port "$port")
  if [[ -n $config ]]; then arguments+=(--config "$config"); fi
  if (( no_browser )); then arguments+=(--no-browser); fi
  if (( open_setup && ! no_browser )); then arguments+=(--open-setup); fi
  local code=0
  set +e
  "$venv_python" "${arguments[@]}"
  code=$?
  set -e
  if [[ $code -eq 42 ]]; then
    printf 'Gufo-GUI updated. Refreshing dependencies and restarting launcher...\n'
    local relaunch_args=(--port "$port" --no-browser)
    if [[ -n $config ]]; then relaunch_args+=(--config "$config"); fi
    if (( explicit_python )); then relaunch_args+=(--python "$python"); fi
    exec bash "$root/tools/linux/gui.sh" "${relaunch_args[@]}"
  fi
  exit "$code"
}

main "$@"
