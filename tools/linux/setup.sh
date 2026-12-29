#!/usr/bin/env bash
# Guided source setup. Source this file to exercise helpers without installing anything.
set -o pipefail
# shellcheck source=common.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"

setup_usage() {
  cat <<'EOF'
Usage: tools/linux/setup.sh [options]
  --gufo-path PATH      Separate Gufo checkout folder (default: ./gufo or the saved folder)
  --gufo-repo URL       GitHub HTTPS engine repository URL (default: https://github.com/gufo-org/gufo.git)
  --gufo-branch NAME    Engine Git branch to clone and update (default: main)
  --rocm PATH           ROCm installation prefix (default: detect /opt/rocm or /usr)
  --extension-dir PATH  Compiled-in extension source directory (repeatable)
  --jobs N              Parallel build jobs, 1-64 (default: 4)
  --check-only          Show the plan without installing or building
  --plan-json PATH      Write the machine-readable plan with --check-only
  --yes                 Accept the plan without asking
  --no-launch           Do not open the launcher when setup completes
EOF
}

parse_setup_args() {
  gufo_path="" gufo_repo="" gufo_branch="" rocm="" jobs=4 check_only=0 assume_yes=0 no_launch=0 plan_json=""
  extension_dirs=()
  while (( $# )); do
    case $1 in
      --gufo-path) [[ $# -ge 2 ]] || die "$1 needs a value."; gufo_path=$2; shift ;;
      --gufo-repo) [[ $# -ge 2 ]] || die "$1 needs a value."; gufo_repo=$2; shift ;;
      --gufo-branch) [[ $# -ge 2 ]] || die "$1 needs a value."; gufo_branch=$2; shift ;;
      --rocm) [[ $# -ge 2 ]] || die "$1 needs a value."; rocm=$2; shift ;;
      --extension-dir) [[ $# -ge 2 ]] || die "$1 needs a value."; extension_dirs+=("$2"); shift ;;
      --jobs) [[ $# -ge 2 ]] || die "$1 needs a value."; jobs=$2; shift ;;
      --check-only) check_only=1 ;;
      --plan-json) [[ $# -ge 2 ]] || die "$1 needs a value."; plan_json=$2; shift ;;
      --yes|-y) assume_yes=1 ;;
      --no-launch) no_launch=1 ;;
      -h|--help) setup_usage; exit 0 ;;
      *) setup_usage >&2; die "Unknown option: $1" ;;
    esac
    shift
  done
  [[ $jobs =~ ^[0-9]+$ ]] && (( jobs >= 1 && jobs <= 64 )) || die "--jobs must be from 1 to 64."
}

print_setup_plan() {
  local tool source_label="Custom fork source"
  if is_official_gufo_repo "$repository"; then source_label="Official source"; fi
  printf '\n'
  info "Gufo setup plan"
  if [[ -n $system_gufo && $engine_root == "$root/gufo" &&
        $repository == "$default_repository" && $branch == "$default_branch" ]]; then
    printf '  Debian package: %s; use sudo apt update && sudo apt upgrade for engine updates.\n' "$system_gufo"
    printf '  Select %s in Launcher to use it; install gufo-extension-sdk for extensions.\n' "$system_gufo"
  fi
  printf '  %s: %s (%s) -> %s\n' "$source_label" "$repository" "$branch" "$engine_root"
  for tool in "Git:$git_bin" "CMake:$cmake_bin" "Ninja:$ninja_bin" "C++ compiler:$cxx_bin" "pkg-config:$pkg_config_bin" "Python:$python_bin"; do
    [[ -z ${tool#*:} ]] || printf '  Reuse %s: %s\n' "${tool%%:*}" "${tool#*:}"
  done
  if (( ${#missing_system[@]} )); then
    printf '  Missing: %s\n' "$(join_list "${missing_system[@]}")"
    if (( ${#package_manager[@]} )); then
      printf '  Install with %s: %s\n' "${package_manager[0]}" "${system_packages[*]}"
    fi
  fi
  if [[ -n $rocm_path ]]; then
    printf '  Reuse ROCm: %s%s\n' "$rocm_path" "$( [[ -f $rocm_path/.info/version ]] && printf ' (%s)' "$(head -n 1 "$rocm_path/.info/version")")"
  else
    printf '  ROCm: not found. Upstream qualifies ROCm 7.2.3 with hipBLAS, hipBLASLt, rocBLAS, hipCUB, rocPRIM and rocWMMA.\n'
  fi
  printf '  Rust/Cargo 1.88+ (rustup) and XRT with amdxdna must be installed separately; see README.md.\n'
  printf '  XRT SDK: %s\n' "${xrt_dir:-not found; install manually}"
  printf '  Build Gufo (%s preset), verify GPU startup, prepare the GUI. Existing GUI settings are preserved.\n' "$preset"
}

require_rocm() {
  [[ -z $rocm_path ]] || return 0
  printf '\nInstall ROCm first: https://rocm.docs.amd.com/projects/install-on-linux/en/latest/\n'
  [[ -z $rocm_packages ]] || printf 'Development packages for this distribution: %s\n' "$rocm_packages"
  printf 'For a nonstandard prefix, rerun with --rocm PATH.\n'
  die "ROCm development files were not found."
}

run_linux_setup() {
  local log answer fresh=5
  parse_setup_args "$@"
  installer_phase inspect
  resolve_engine_root "$gufo_path"
  resolve_gufo_source "$gufo_repo" "$gufo_branch"
  assert_setup_machine
  assert_engine_stopped
  detect_setup_tools "$rocm"
  detect_package_manager
  detect_system_gufo
  if [[ -n $git_bin && -e $engine_root/.git ]]; then assert_gufo_source "$git_bin"; fi
  print_setup_plan
  [[ -e $engine_root/build/$preset ]] || fresh=25
  assert_setup_space "$fresh"
  if (( check_only )); then
    write_setup_plan
    printf 'Preview only; nothing installed or changed.\n'
    return 0
  fi
  require_rocm
  require_engine_toolchains
  if (( ${#missing_system[@]} )) && (( ! ${#package_manager[@]} )); then
    die "Install the missing tools listed above with your package manager, then rerun setup (tools/linux/setup.sh)."
  fi
  if (( ! assume_yes )); then
    read -r -p "Continue with this plan? Package installation may ask for your sudo password [y/N] " answer || answer=""
    if [[ ! $answer =~ ^([yY]|[yY][eE][sS])$ ]]; then
      printf 'Setup cancelled. Nothing installed.\n'
      return 0
    fi
  fi
  mkdir -p -- "$root/build" || die "Cannot create $root/build."
  log="$root/build/setup-$(date +%Y%m%d-%H%M%S).log"
  exec 3>&1 4>&2
  exec > >(tee -a -- "$log") 2>&1
  printf 'Detailed setup log: %s\n' "$log"
  installer_phase tools
  if (( ${#missing_system[@]} )); then
    install_system_packages
    hash -r
    detect_setup_tools "$rocm"
    if (( ${#missing_system[@]} )); then
      die "Still unavailable after installation: $(join_list "${missing_system[@]}"). Install them manually, then rerun setup (tools/linux/setup.sh)."
    fi
  fi
  save_setup_state
  installer_phase source
  initialize_gufo_source "$git_bin"
  assert_engine_stopped
  info "Building Gufo. The first build can take a while..."
  installer_phase build
  build_gufo
  installer_phase verify
  verify_engine
  update_installed_extensions
  if [[ ${GUFO_SKIP_GUI_PREPARE:-} != 1 ]]; then
    installer_phase gui
    setup_command bash "$root/tools/linux/gui.sh" --python "$python_bin" --prepare-only
  fi
  printf '\n'
  success "Setup complete. Next time, run ./launch-gui.sh."
  installer_phase complete
  printf 'Select your model files in the GUI and save. Existing saved executable selections are unchanged; new settings default to %s.\n' "$engine"
  exec 1>&3 2>&4 3>&- 4>&-
  if (( ! no_launch )); then exec bash "$root/tools/linux/gui.sh"; fi
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  run_linux_setup "$@"
fi
