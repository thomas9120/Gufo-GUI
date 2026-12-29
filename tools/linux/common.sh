# Shared helpers for Linux setup and update. Source this file; it changes nothing by itself.
# shellcheck shell=bash

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
state_file="$root/build/linux-setup.json"
default_repository="https://github.com/gufo-org/gufo.git"
default_branch="main"
repository="$default_repository"
branch="$default_branch"
system_gufo=""
preset="release"
stop_label="Setup"
jobs=4
extension_dirs=()
rocm_cmake_packages=(hip hipblas hipblaslt rocblas)
rocm_headers=(hipcub/hipcub.hpp rocprim/rocprim.hpp rocwmma/rocwmma.hpp)
pkg_modules=(icu-uc icu-i18n libcurl openssl libpng libjpeg libwebp opus)

if [[ -t 1 ]]; then color_info=$'\e[36m' color_good=$'\e[32m' color_bad=$'\e[31m' color_off=$'\e[0m'
else color_info="" color_good="" color_bad="" color_off=""; fi

info() { printf '%s%s%s\n' "$color_info" "$*" "$color_off"; }
success() { printf '%s%s%s\n' "$color_good" "$*" "$color_off"; }

installer_phase() {
  if [[ ${GUFO_INSTALLER_EVENTS:-} == 1 ]]; then
    printf 'GUFO_EVENT {"schema":1,"phase":"%s"}\n' "$1"
  fi
  return 0
}

write_setup_plan() {
  # No Python dependency on a first-time plain setup unless JSON is requested.
  [[ -n ${plan_json:-} ]] || return 0
  [[ -n $python_bin ]] || die "Python 3.10+ is required to export a JSON plan."
  GUFO_SETUP_XRT_DIR="${xrt_dir:-}" "$python_bin" -I - "$plan_json" "$root" "$engine_root" "$repository" "$branch" "$jobs" "$rocm_path" \
    "$git_bin" "$cmake_bin" "$ninja_bin" "$cxx_bin" "$pkg_config_bin" "$python_bin" \
    "$(join_list "${missing_system[@]}")" "${package_manager[0]:-}" "${system_packages[*]}" <<'EOF' || die "Cannot write setup plan."
import json, os, pathlib, shutil, sys
path, root, engine, repository, branch, jobs, rocm, *rest = sys.argv[1:]
tools, missing, manager, packages = rest[:6], rest[6], rest[7], rest[8]
plan = dict(schema=1, root=root, gufoPath=engine, repository=repository, branch=branch, jobs=int(jobs),
            packages=[dict(name=name, path=value, action="reuse" if value else "install")
                      for name, value in zip(("Git", "CMake", "Ninja", "C++ compiler", "pkg-config", "Python"), tools)],
            missing=missing.split(", ") if missing else [],
            rock=dict(path=rocm, action="reuse" if rocm else "install manually"),
            xrt=dict(path=os.environ.get("GUFO_SETUP_XRT_DIR", ""),
                     action="reuse" if os.environ.get("GUFO_SETUP_XRT_DIR") else "install manually"),
            requiresSudo=bool(missing) and os.geteuid() != 0,
            pkexecAvailable=bool(shutil.which("pkexec")) and bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")),
            systemPackages=packages.split() if missing else [], packageManager=manager)
destination = pathlib.Path(path)
destination.parent.mkdir(parents=True, exist_ok=True)
destination.write_text(json.dumps(plan, indent=2), encoding="utf-8")
EOF
}

join_list() {
  local IFS=$'\x1f' items
  items="$*"
  printf '%s' "${items//$'\x1f'/, }"
}

die() {
  printf '\n%s%s stopped: %s%s\n' "$color_bad" "$stop_label" "$*" "$color_off" >&2
  exit 1
}

setup_command() {
  "$@" || die "$1 failed (exit $?). See the output above."
}

github_repo_slug() {
  local url=$1 owner repo
  local re='^https://github\.com/([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)/([A-Za-z0-9._-]+)\.git$'
  if [[ $url =~ $re ]]; then
    owner=${BASH_REMATCH[1]}
    repo=${BASH_REMATCH[3]}
    if [[ $repo != . && $repo != .. ]]; then
      printf '%s/%s\n' "${owner,,}" "${repo,,}"
      return 0
    fi
  fi
  return 1
}

github_remote_slug() {
  local remote=$1 trimmed owner repo
  local re='^(https://github\.com/|ssh://git@github\.com/|git@github\.com:)([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)/([A-Za-z0-9._-]+)$'
  trimmed=${remote%/}
  trimmed=${trimmed%.git}
  if [[ $trimmed =~ $re ]]; then
    owner=${BASH_REMATCH[2]}
    repo=${BASH_REMATCH[4]}
    if [[ $repo != . && $repo != .. ]]; then
      printf '%s/%s\n' "${owner,,}" "${repo,,}"
      return 0
    fi
  fi
  return 1
}

is_official_gufo_repo() {
  local slug
  slug=$(github_repo_slug "$1") && [[ $slug == "gufo-org/gufo" ]]
}

valid_gufo_branch() {
  local name=$1 part
  case $name in
    ""|"@"|[-/.]*|*[/.]|*.lock|*..*|*//*|*/.*|*"@{"*|*[[:cntrl:][:space:]]*|*[\~\^\:\?\*\[]*|*\\*)
      return 1 ;;
  esac
  local IFS=/
  for part in $name; do
    [[ $part != *.lock ]] || return 1
  done
  return 0
}

resolve_gufo_source() {
  local selected_repo=${1:-} selected_branch=${2:-} saved_repo saved_branch saved_slug current_slug
  saved_repo=$(saved_value GufoRepo)
  saved_branch=$(saved_value GufoBranch)
  if [[ -n $selected_repo ]]; then
    github_repo_slug "$selected_repo" >/dev/null || die "--gufo-repo must be a GitHub HTTPS URL like https://github.com/owner/repo.git."
    repository=$selected_repo
  elif [[ $repository == "$default_repository" && -n $saved_repo ]] && github_repo_slug "$saved_repo" >/dev/null; then
    repository=$saved_repo
  else
    github_repo_slug "$repository" >/dev/null || die "--gufo-repo must be a GitHub HTTPS URL like https://github.com/owner/repo.git."
  fi
  current_slug=$(github_repo_slug "$repository")
  saved_slug=$(github_repo_slug "$saved_repo" 2>/dev/null || true)
  if [[ -n $selected_branch ]]; then
    valid_gufo_branch "$selected_branch" || die "--gufo-branch must be a valid Git branch name (for example, main)."
    branch=$selected_branch
  elif [[ $branch == "$default_branch" && -n $saved_branch ]] && valid_gufo_branch "$saved_branch" &&
       { [[ -z $selected_repo ]] || [[ $current_slug == "$saved_slug" ]]; }; then
    branch=$saved_branch
  else
    valid_gufo_branch "$branch" || die "--gufo-branch must be a valid Git branch name (for example, main)."
  fi
}

resolve_engine_root() {
  local selected=$1
  [[ -n $selected ]] || selected=$(saved_value GufoPath)
  [[ -n $selected ]] || selected="$root/gufo"
  engine_root=$(realpath -m -- "$selected")
  [[ $engine_root != "$root" ]] || die "Gufo needs a separate folder from the GUI repository. Use --gufo-path or the default gufo subfolder."
  engine="$engine_root/build/$preset/gufo"
}

saved_value() {
  # Missing or unreadable state means "detect again", just like a first run.
  local python
  python=$(command -v python3) || return 0
  [[ -f $state_file ]] || return 0
  "$python" -I - "$state_file" "$1" 2>/dev/null <<'EOF' || true
import json, sys
value = json.load(open(sys.argv[1], encoding="utf-8-sig")).get(sys.argv[2])
if isinstance(value, str):
    print(value)
EOF
}

save_setup_state() {
  mkdir -p -- "$(dirname -- "$state_file")" || die "Cannot create $(dirname -- "$state_file")."
  "${python_bin:-python3}" -I - "$state_file" GufoPath "$engine_root" GufoRepo "$repository" GufoBranch "$branch" \
    Git "$git_bin" CMake "$cmake_bin" Ninja "$ninja_bin" Python "$python_bin" Rocm "$rocm_path" Xrt "${xrt_dir:-}" <<'EOF' || die "Cannot write $state_file."
import json, os, sys
path, pairs = sys.argv[1], sys.argv[2:]
with open(path + ".tmp", "w", encoding="utf-8") as file:
    json.dump(dict(zip(pairs[::2], pairs[1::2])), file, indent=2)
os.replace(path + ".tmp", path)
EOF
}

version_at_least() {
  printf '%s\n%s\n' "$2" "$1" | sort -V -C
}

find_program() {
  # Usage: find_program MINIMUM CANDIDATE...; prints the first suitable path.
  local minimum=$1 candidate path output
  shift
  for candidate in "$@"; do
    [[ -n $candidate ]] || continue
    path=$(command -v -- "$candidate" 2>/dev/null) || continue
    output=$("$path" --version 2>/dev/null) || continue
    [[ $output =~ ([0-9]+\.[0-9]+(\.[0-9]+)?) ]] || continue
    if version_at_least "${BASH_REMATCH[1]}" "$minimum"; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  return 1
}

find_python() {
  local candidate path
  for candidate in "$@"; do
    [[ -n $candidate ]] || continue
    path=$(command -v -- "$candidate" 2>/dev/null) || continue
    if "$path" -I -c "import struct,sys; assert sys.version_info >= (3,10) and struct.calcsize('P') == 8" 2>/dev/null; then
      printf '%s\n' "$path"
      return 0
    fi
  done
  return 1
}

rocm_missing_parts() {
  # Prints the ROCm development pieces upstream's CMake needs but cannot find under $1.
  local prefix=$1 package header
  for package in "${rocm_cmake_packages[@]}"; do
    [[ -d $prefix/lib/cmake/$package || -d $prefix/lib64/cmake/$package ]] || printf '%s\n' "$package"
  done
  for header in "${rocm_headers[@]}"; do
    [[ -f $prefix/include/$header ]] || printf '%s\n' "${header%%/*}"
  done
}

rocm_hip_compiler() {
  local candidate
  for candidate in "$1/llvm/bin/clang++" "$1/lib/llvm/bin/clang++" "$1/lib64/rocm/llvm/bin/clang++"; do
    if [[ -x $candidate ]]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}

detect_setup_tools() {
  local requested_rocm=$1 candidate
  git_bin=$(find_program 2.0 "$(saved_value Git)" git) || git_bin=""
  cmake_bin=$(find_program 3.21 "$(saved_value CMake)" cmake) || cmake_bin=""
  ninja_bin=$(find_program 1.10 "$(saved_value Ninja)" ninja ninja-build) || ninja_bin=""
  cxx_bin=$(find_program 11 "${CXX:-}" c++ g++ clang++) || cxx_bin=""
  pkg_config_bin=$(find_program 0.2 pkg-config pkgconf) || pkg_config_bin=""
  rustc_bin=$(find_program 1.88 "${CARGO_HOME:-$HOME/.cargo}/bin/rustc" rustc) || rustc_bin=""
  cargo_bin=$(find_program 1.88 "${CARGO_HOME:-$HOME/.cargo}/bin/cargo" cargo) || cargo_bin=""
  xrt_dir=$(find_xrt_config) || xrt_dir=""
  python_bin=$(find_python "$(saved_value Python)" "$root/build/gui-env/bin/python" python3 \
    python3.14 python3.13 python3.12 python3.11 python3.10) || python_bin=""
  missing_system=()
  [[ -n $git_bin ]] || missing_system+=("Git 2+")
  [[ -n $cmake_bin ]] || missing_system+=("CMake 3.21+")
  [[ -n $ninja_bin ]] || missing_system+=("Ninja 1.10+")
  [[ -n $cxx_bin ]] || missing_system+=("C++20 compiler")
  [[ -n $pkg_config_bin ]] || missing_system+=("pkg-config")
  [[ -n $rustc_bin && -n $cargo_bin ]] || missing_system+=("Rust/Cargo 1.88+ (install with rustup)")
  if [[ -z $python_bin ]]; then missing_system+=("64-bit Python 3.10+")
  elif ! "$python_bin" -I -c "import ensurepip, venv" 2>/dev/null; then missing_system+=("Python venv support")
  fi
  if [[ -n $pkg_config_bin ]]; then
    for candidate in "${pkg_modules[@]}"; do
      "$pkg_config_bin" --exists "$candidate" || missing_system+=("$candidate (development files)")
    done
  fi
  for candidate in ffmpeg ffprobe; do
    command -v "$candidate" >/dev/null || missing_system+=("$candidate")
  done
  if [[ -n $requested_rocm && -n $(rocm_missing_parts "$requested_rocm") ]]; then
    die "--rocm must point to a ROCm installation with hipBLAS, hipBLASLt, rocBLAS, hipCUB, rocPRIM and rocWMMA development files."
  fi
  rocm_path=""
  for candidate in "$requested_rocm" "$(saved_value Rocm)" "${ROCM_PATH:-}" "${HIP_PATH:-}" /opt/rocm /usr; do
    if [[ -n $candidate && -d $candidate && -z $(rocm_missing_parts "$candidate") ]]; then
      rocm_path=$(realpath -- "$candidate")
      break
    fi
  done
}

# shellcheck disable=SC2034  # rocm_packages is consumed by setup.sh after sourcing common.sh.
detect_package_manager() {
  if command -v apt-get >/dev/null; then
    package_manager=(apt-get install -y)
    system_packages=(build-essential cmake ninja-build pkg-config git python3 python3-venv libicu-dev
      libcurl4-openssl-dev libssl-dev libpng-dev libjpeg-dev libwebp-dev libopus-dev ffmpeg)
    rocm_packages="hipblas-dev hipblaslt-dev rocblas-dev hipcub-dev rocprim-dev rocwmma-dev"
  elif command -v dnf >/dev/null; then
    package_manager=(dnf install -y)
    system_packages=(gcc-c++ cmake ninja-build pkgconf-pkg-config git python3 libicu-devel libcurl-devel
      openssl-devel libpng-devel libjpeg-turbo-devel libwebp-devel opus-devel ffmpeg-free)
    rocm_packages="rocm-hip-devel hipblas-devel hipblaslt-devel rocblas-devel hipcub-devel rocprim-devel rocwmma-devel"
  elif command -v pacman >/dev/null; then
    package_manager=(pacman -S --needed --noconfirm)
    system_packages=(base-devel cmake ninja pkgconf git python icu curl openssl libpng libjpeg-turbo
      libwebp opus ffmpeg)
    rocm_packages="rocm-hip-sdk hipblas hipblaslt rocblas hipcub rocprim rocwmma"
  else
    package_manager=()
    system_packages=()
    rocm_packages=""
  fi
}

# Set system_gufo only when the gufo package owns the executable.
# shellcheck disable=SC2034  # system_gufo is consumed by setup.sh and update.sh after sourcing common.sh.
detect_system_gufo() {
  local candidate=${1:-/usr/bin/gufo} status owner
  system_gufo=""
  command -v dpkg-query >/dev/null 2>&1 || return 0
  [[ -x $candidate ]] || return 0
  status=$(dpkg-query -W -f='${Status}' gufo 2>/dev/null) || return 0
  # The wanted action can vary (for example, hold); require ok/installed state.
  [[ $status == *" ok installed" ]] || return 0
  owner=$(dpkg-query -S "$candidate" 2>/dev/null) || return 0
  [[ $owner == gufo:* ]] || return 0
  system_gufo=$candidate
}

install_system_packages() {
  local -a elevate=()
  if [[ $(id -u) -ne 0 ]]; then
    if [[ ${GUFO_INSTALLER_ELEVATION:-} == pkexec ]] && command -v pkexec >/dev/null; then
      elevate=(pkexec)
    else
      elevate=(sudo)
      if [[ ${GUFO_INSTALLER_EVENTS:-} == 1 ]]; then elevate+=(-n); fi
    fi
  fi
  info "Installing system packages with ${package_manager[0]}..."
  setup_command "${elevate[@]}" "${package_manager[@]}" "${system_packages[@]}"
}

assert_setup_machine() {
  local cpu
  [[ $(uname -s) == Linux && $(uname -m) == x86_64 ]] || die "Use 64-bit x86 Linux on AMD Strix Halo."
  cpu=$(sed -n 's/^model name[[:space:]]*:[[:space:]]*//p' /proc/cpuinfo 2>/dev/null | head -n 1)
  if ! grep -qiE 'Ryzen[[:space:]]+AI[[:space:]]+MAX' <<<"$cpu"; then
    die "This setup targets AMD Ryzen AI Max (Strix Halo/gfx1151). Detected: ${cpu:-unknown CPU}"
  fi
  printf 'Computer: %s, %s\n' "$cpu" "$(. /etc/os-release 2>/dev/null && printf '%s' "${PRETTY_NAME:-Linux}")"
  if [[ ! -r /dev/kfd || ! -w /dev/kfd ]]; then
    printf 'Warning: this user cannot open /dev/kfd. Add it to the render and video groups, then log out and back in.\n'
  fi
}

assert_engine_stopped() {
  local pid exe
  command -v pgrep >/dev/null || return 0
  for pid in $(pgrep -x gufo); do
    exe=$(readlink "/proc/$pid/exe" 2>/dev/null) || exe=""
    if [[ -z $exe || $exe == "$engine" || $exe == "$engine (deleted)" ]]; then
      die "Gufo is running (PID $pid). Stop it in the launcher before rebuilding it."
    fi
  done
}

assert_gufo_source() {
  local git=$1 top remote head_ref changes expected_slug actual_slug target_label
  expected_slug=$(github_repo_slug "$repository") || die "--gufo-repo must be a GitHub HTTPS URL like https://github.com/owner/repo.git."
  valid_gufo_branch "$branch" || die "--gufo-branch must be a valid Git branch name (for example, main)."
  [[ -e $engine_root/.git ]] || die "No Gufo checkout at $engine_root. Run tools/linux/setup.sh (or Install Gufo in launch-gui.sh) first."
  top=$("$git" -C "$engine_root" rev-parse --show-toplevel) && [[ $(realpath -- "$top") == "$engine_root" ]] ||
    die "GufoPath must be the root of its own Git checkout."
  remote=$("$git" -C "$engine_root" config --get remote.origin.url) || remote=""
  actual_slug=$(github_remote_slug "$remote") || actual_slug=""
  if [[ -z $actual_slug || $actual_slug != "$expected_slug" ]]; then
    if is_official_gufo_repo "$repository"; then
      target_label="official gufo-org/gufo ($repository)"
    else
      target_label="$repository"
    fi
    die "The checkout at $engine_root points to '$remote', not $target_label. Choose a separate folder with --gufo-path; existing checkouts are not converted."
  fi
  head_ref=$("$git" -C "$engine_root" symbolic-ref --quiet HEAD) && [[ $head_ref == "refs/heads/$branch" ]] ||
    die "Check out $branch in $engine_root before setup or update."
  changes=$("$git" -C "$engine_root" status --porcelain --untracked-files=all) && [[ -z $changes ]] ||
    die "The Gufo checkout has local changes or untracked files. Commit, stash or move them before setup/update."
}

initialize_gufo_source() {
  local git=$1
  github_repo_slug "$repository" >/dev/null || die "--gufo-repo must be a GitHub HTTPS URL like https://github.com/owner/repo.git."
  valid_gufo_branch "$branch" || die "--gufo-branch must be a valid Git branch name (for example, main)."
  if [[ ! -e $engine_root ]] || [[ -d $engine_root && ! -e $engine_root/.git && -z $(ls -A -- "$engine_root") ]]; then
    setup_command "$git" clone --branch "$branch" --single-branch "$repository" "$engine_root"
  fi
  assert_gufo_source "$git"
}

loom_hrx_revision() {
  local runtime="$engine_root/src/models/loom/runtime.cmake" line
  local rev_re='^[[:space:]]*set[[:space:]]*\([[:space:]]*GUFO_LOOM_HRX_REVISION[[:space:]]+"?([A-Za-z0-9._-]+)"?[[:space:]]*\)'
  [[ -f $runtime ]] || return 0
  while IFS= read -r line || [[ -n $line ]]; do
    line=${line%$'\r'}
    if [[ $line =~ $rev_re ]]; then
      printf '%s\n' "${BASH_REMATCH[1]}"
      return 0
    fi
  done <"$runtime"
}

clean_stale_loom_build() {
  local target_rev=$1
  local loom_dir="$engine_root/build/$preset/loom"
  local stamp_file="$loom_dir/.gufo-gui-hrx-revision"
  local urlinfo="$loom_dir/src/gufo_loom_runtime-stamp/gufo_loom_runtime-urlinfo.txt"
  local url_re='^url\(s\)=.*/([A-Za-z0-9._-]+)\.tar\.gz[[:space:]]*$'
  local reason="" recorded="" line archive name archive_rev
  [[ -n $target_rev && -d $loom_dir/b ]] || return 0
  if [[ -f $stamp_file ]]; then
    IFS= read -r recorded <"$stamp_file" || true
    recorded=${recorded%$'\r'}
    if [[ -n $recorded && $recorded != "$target_rev" ]]; then
      reason="previous revision $recorded != $target_rev"
    fi
  fi
  if [[ -z $reason && -f $urlinfo ]]; then
    while IFS= read -r line || [[ -n $line ]]; do
      line=${line%$'\r'}
      if [[ $line =~ $url_re ]]; then
        if [[ ${BASH_REMATCH[1]} != "$target_rev" ]]; then
          reason="cached ExternalProject revision ${BASH_REMATCH[1]} != $target_rev"
        fi
        break
      fi
    done <"$urlinfo"
  fi
  if [[ -z $reason && $recorded != "$target_rev" && -d $loom_dir/src ]]; then
    for archive in "$loom_dir/src"/*.tar.gz; do
      [[ -f $archive ]] || continue
      name=$(basename -- "$archive")
      archive_rev=${name%.tar.gz}
      if [[ $archive_rev != "$target_rev" ]]; then
        reason="stale archive $name for target revision $target_rev"
        break
      fi
    done
  fi
  [[ -n $reason ]] || return 0
  info "Cleaning stale Loom runtime build at $loom_dir ($reason)..."
  rm -rf -- "$loom_dir"
}

save_loom_hrx_revision() {
  local target_rev=$1 loom_dir="$engine_root/build/$preset/loom"
  [[ -n $target_rev && -d $loom_dir/b ]] || return 0
  printf '%s\n' "$target_rev" >"$loom_dir/.gufo-gui-hrx-revision"
}

build_gufo() {
  local compiler ext joined="" loom_rev=""
  local -a configure=(--preset "$preset" "-DCMAKE_MAKE_PROGRAM=$ninja_bin" -DGUFO_ENABLE_WARNINGS=OFF
    "-DCMAKE_PREFIX_PATH=$rocm_path")
  [[ -f $engine_root/CMakePresets.json ]] || die "Missing upstream CMakePresets.json in $engine_root. Update official Gufo main first."
  require_engine_toolchains
  configure+=("-DXRT_DIR=$xrt_dir")
  if (( ${#extension_dirs[@]} )); then
    for ext in "${extension_dirs[@]}"; do
      [[ -d $ext ]] || die "Extension source folder not found: $ext"
      joined+="${joined:+;}$(realpath -- "$ext")"
    done
  fi
  configure+=("-DGUFO_EXTENSION_DIRS=$joined")
  # A system Clang found first cannot compile HIP for gfx1151.
  if compiler=$(rocm_hip_compiler "$rocm_path"); then configure+=("-DCMAKE_HIP_COMPILER=$compiler"); fi
  loom_rev=$(loom_hrx_revision)
  clean_stale_loom_build "$loom_rev"
  (
    cd -- "$engine_root" &&
      PATH="$(dirname -- "$cargo_bin"):$(dirname -- "$rustc_bin"):$rocm_path/bin:$PATH" "$cmake_bin" "${configure[@]}" &&
      PATH="$(dirname -- "$cargo_bin"):$(dirname -- "$rustc_bin"):$rocm_path/bin:$PATH" "$cmake_bin" --build --preset "$preset" --target gufo --parallel "$jobs"
  ) || die "Official Gufo build failed (exit $?). See the compiler output above."
  [[ -x $engine ]] || die "The build completed without producing build/$preset/gufo."
  save_loom_hrx_revision "$loom_rev"
}

update_installed_extensions() {
  local store installed_json count
  store="${GUFO_EXTENSIONS_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/gufo/extensions}"
  installed_json="$store/installed.json"
  [[ -f $installed_json && -n ${python_bin:-} ]] || return 0
  count=$("$python_bin" -I - "$installed_json" 2>/dev/null <<'EOF' || printf '0'
import json, sys
doc = json.load(open(sys.argv[1], encoding="utf-8"))
exts = doc.get("extensions") if isinstance(doc, dict) and doc.get("schema") == 1 else []
print(len(exts) if isinstance(exts, list) else 0)
EOF
)
  (( count > 0 )) || return 0
  info "Updating installed Gufo extension modules ($count)..."
  PATH="$(dirname -- "$git_bin"):$(dirname -- "$cmake_bin"):$(dirname -- "$ninja_bin"):$rocm_path/bin:$PATH" \
    setup_command "$engine" extension update
}

find_xrt_config() {
  local candidate
  for candidate in "${XRT_DIR:-}" "$(saved_value Xrt)" "${XILINX_XRT:-}/share/cmake/XRT" /opt/xilinx/xrt/share/cmake/XRT; do
    if [[ -f $candidate/XRTConfig.cmake || -f $candidate/xrt-config.cmake ]]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}

require_engine_toolchains() {
  [[ -n $rustc_bin && -n $cargo_bin ]] || die "Install Rust/Cargo 1.88+ with rustup (https://rustup.rs), then rerun setup. Gufo uses rust-toolchain.toml to select its pinned toolchain."
  xrt_dir=$(find_xrt_config) || die "Install XRT with the amdxdna plugin first (https://github.com/gufo-org/gufo/blob/main/docs/install.md). Set XRT_DIR to its share/cmake/XRT directory for a nonstandard installation."
}

verify_engine() {
  info "Checking the built executable and GPU (no model is loaded)..."
  setup_command "$engine" --version
  setup_command "$engine" diagnose --section gpu
}

assert_setup_space() {
  local required=$1 path free mount
  local -A seen=()
  for path in "$root" "$engine_root"; do
    while [[ ! -e $path ]]; do path=$(dirname -- "$path"); done
    read -r free mount < <(df -Pk -- "$path" | awk 'NR == 2 { print $4, $6 }')
    [[ -n $mount && -z ${seen[$mount]:-} ]] || continue
    seen[$mount]=1
    printf '  Free space on %s: %s GiB\n' "$mount" "$(awk -v k="$free" 'BEGIN { printf "%.1f", k / 1048576 }')"
    (( free >= required * 1048576 )) || die "Keep at least $required GiB free for setup/build files (models need additional space)."
  done
}
