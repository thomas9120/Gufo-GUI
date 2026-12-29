#!/usr/bin/env bash
# Fast-forward the configured Gufo engine branch and rebuild; the standalone GUI stays separate.
set -o pipefail
# shellcheck source=common.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/common.sh"
stop_label="Update"

update_usage() {
  cat <<'EOF'
Usage: tools/linux/update.sh [options]
  --gufo-path PATH      Separate Gufo checkout folder (default: the folder saved by setup)
  --gufo-repo URL       GitHub HTTPS engine repository URL (default: saved or official gufo-org/gufo)
  --gufo-branch NAME    Engine Git branch to update (default: saved or main)
  --rocm PATH           ROCm installation prefix (default: the saved or detected prefix)
  --extension-dir PATH  Compiled-in extension source directory (repeatable)
  --jobs N              Parallel build jobs, 1-64 (default: 4)
  --check-only          Inspect prerequisites and source without updating
  --plan-json PATH      Write the machine-readable plan with --check-only
EOF
}

parse_update_args() {
  gufo_path="" gufo_repo="" gufo_branch="" rocm="" jobs=4 check_only=0 plan_json=""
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
      -h|--help) update_usage; exit 0 ;;
      *) update_usage >&2; die "Unknown option: $1" ;;
    esac
    shift
  done
  [[ $jobs =~ ^[0-9]+$ ]] && (( jobs >= 1 && jobs <= 64 )) || die "--jobs must be from 1 to 64."
}

run_linux_update() {
  parse_update_args "$@"
  installer_phase inspect
  resolve_engine_root "$gufo_path"
  resolve_gufo_source "$gufo_repo" "$gufo_branch"
  detect_system_gufo
  if [[ -n $system_gufo && $engine_root == "$root/gufo" &&
        $repository == "$default_repository" && $branch == "$default_branch" ]]; then
    die "Debian package Gufo detected at $system_gufo. Use 'sudo apt update && sudo apt upgrade' instead; Git-based updates are disabled for the default checkout."
  fi
  detect_setup_tools "$rocm"
  require_engine_toolchains
  [[ -n $rocm_path ]] || missing_system+=("ROCm development files")
  if (( ${#missing_system[@]} )); then
    die "Build prerequisites are missing ($(join_list "${missing_system[@]}")). Run tools/linux/setup.sh (or Install Gufo in launch-gui.sh) first."
  fi
  assert_engine_stopped
  assert_gufo_source "$git_bin"
  if (( check_only )); then
    detect_package_manager
    write_setup_plan
    printf 'Preview only; update will fast-forward %s (%s), rebuild, and verify GPU startup.\n' "$repository" "$branch"
    return 0
  fi
  installer_phase source
  info "Updating Gufo ($branch) from $repository at $engine_root..."
  setup_command "$git_bin" -C "$engine_root" pull --ff-only --no-rebase --no-autostash "$repository" "refs/heads/$branch"
  assert_engine_stopped
  save_setup_state
  installer_phase build
  build_gufo
  installer_phase verify
  verify_engine
  update_installed_extensions
  installer_phase complete
  printf '\n'
  success "Update complete: $engine"
  printf 'Run ./launch-gui.sh. Saved presets are preserved.\n'
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  run_linux_update "$@"
fi
