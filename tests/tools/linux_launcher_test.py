"""Exercise Linux setup/update with real temporary Git repos and simulated builds."""

import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
from tests.tools.installer_plan_schema import assert_valid_plan


@unittest.skipUnless(os.name == "posix" and shutil.which("bash"), "Linux scripts require bash on POSIX")
class LinuxLauncherTest(unittest.TestCase):
    def test_update_preview_exports_plan_without_pulling_and_emits_structured_events(self):
        self.run_bash(r'''
resolve_engine_root() { :; }
assert_engine_stopped() { :; }
assert_gufo_source() { :; }
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja cxx_bin=/tools/c++
  pkg_config_bin=/tools/pkg-config python_bin=$(command -v python3) rocm_path=/opt/rocm missing_system=()
}
setup_command() { fail 'Preview must not execute commands'; }
run_linux_update --check-only --plan-json "$root/plan & space.json"
[[ ! -e $state_file ]] || fail 'Preview saved state'
python3 - "$root/plan & space.json" <<'PY'
import json, sys
plan = json.load(open(sys.argv[1]))
assert plan['repository'] == 'https://github.com/gufo-org/gufo.git'
assert plan['branch'] == 'main'
assert plan['schema'] == 1 and plan['requiresSudo'] is False
assert plan['packages'][0]['action'] == 'reuse'
PY
export GUFO_INSTALLER_EVENTS=1
[[ $(installer_phase build) == 'GUFO_EVENT {"schema":1,"phase":"build"}' ]] || fail 'Invalid event'
''', script="update.sh")
        plan = json.loads((self.root / "plan & space.json").read_text(encoding="utf-8"))
        assert_valid_plan(plan, platform="linux")

    def test_system_gufo_detection_requires_package_ownership(self):
        candidate = self.root / "system gufo"
        candidate.write_text("#!/bin/sh\n", encoding="utf-8")
        candidate.chmod(0o755)
        dpkg = self.root / "dpkg-query"
        dpkg.write_text(
            "#!/bin/sh\n"
            "if [ \"$1\" = -W ]; then printf '%s' \"${TEST_STATUS:-install ok installed}\"; exit 0; fi\n"
            "if [ \"$1\" = -S ]; then printf '%s: %s\\n' \"${TEST_OWNER:-gufo}\" \"$2\"; exit 0; fi\n"
            "exit 1\n",
            encoding="utf-8",
        )
        dpkg.chmod(0o755)
        self.run_bash(f"""
export PATH={shlex.quote(str(self.root))}:$PATH
export TEST_STATUS='install ok installed' TEST_OWNER=gufo
detect_system_gufo {shlex.quote(str(candidate))}
[[ $system_gufo == {shlex.quote(str(candidate))} ]] || fail 'Package-owned binary was not detected'
TEST_STATUS='hold ok installed'
detect_system_gufo {shlex.quote(str(candidate))}
[[ $system_gufo == {shlex.quote(str(candidate))} ]] || fail 'Held package was not detected'
TEST_STATUS='deinstall ok config-files'
detect_system_gufo {shlex.quote(str(candidate))}
[[ -z $system_gufo ]] || fail 'Removed package was detected'
TEST_STATUS='install ok installed' TEST_OWNER=other
detect_system_gufo {shlex.quote(str(candidate))}
[[ -z $system_gufo ]] || fail 'Unowned binary was detected'
""", script="common.sh")

    def test_apt_package_blocks_default_git_update_but_preserves_custom_source(self):
        self.run_bash(r'''
detect_system_gufo() { system_gufo=/usr/bin/gufo; }
resolve_engine_root() { :; }
resolve_gufo_source() { :; }
engine_root="$root/gufo"
detect_setup_tools() { fail 'APT guard did not run before toolchain detection'; }
reject '*apt update*apt upgrade*' run_linux_update --check-only
engine_root="$root/custom source"
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja python_bin=$(command -v python3)
  rocm_path=/opt/rocm missing_system=()
}
require_engine_toolchains() { :; }
assert_engine_stopped() { :; }
assert_gufo_source() { :; }
save_setup_state() { :; }
build_gufo() { events+=("build"); }
verify_engine() { :; }
update_installed_extensions() { :; }
events=()
setup_command() { events+=("$*"); }
run_linux_update >/dev/null
[[ ${events[0]} == *' pull '* ]] || fail 'Custom source update was blocked'
engine_root="$root/gufo"
repository=https://github.com/example/custom-fork.git
branch=dev
events=()
run_linux_update >/dev/null
[[ ${events[0]} == *' pull '* ]] || fail 'Custom fork/branch update was blocked'
[[ ${events[0]} == *'https://github.com/example/custom-fork.git refs/heads/dev'* ]] || fail 'Custom fork/branch was not preserved'
''', script="update.sh")

    def test_setup_plan_includes_apt_guidance(self):
        self.run_bash(r'''
detect_system_gufo() { system_gufo=/usr/bin/gufo; }
resolve_engine_root() { :; }
resolve_gufo_source() { :; }
assert_setup_machine() { :; }
assert_engine_stopped() { :; }
assert_setup_space() { :; }
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja cxx_bin=/tools/c++
  pkg_config_bin=/tools/pkg-config python_bin=$(command -v python3) rocm_path=/opt/rocm missing_system=()
}
detect_package_manager() { package_manager=(apt-get install -y); system_packages=(); }
engine_root="$root/gufo"
run_linux_setup --check-only >"$root/apt-setup.out"
grep -q 'Debian package.*apt upgrade' "$root/apt-setup.out" || fail 'Missing APT update guidance'
grep -q 'Build Gufo' "$root/apt-setup.out" || fail 'Setup source plan was changed'
[[ ! -e $state_file ]] || fail 'APT preview wrote state'
engine_root="$root/custom source"
run_linux_setup --check-only >"$root/custom-apt-setup.out"
! grep -q 'Debian package' "$root/custom-apt-setup.out" || fail 'APT guidance was shown for a custom source'
engine_root="$root/gufo"
repository=https://github.com/example/custom-fork.git
branch=dev
run_linux_setup --check-only >"$root/custom-fork-apt-setup.out"
! grep -q 'Debian package' "$root/custom-fork-apt-setup.out" || fail 'APT guidance was shown for a custom fork/branch'
''')

    def test_toolchain_preflight_requires_rust_and_accepts_custom_xrt(self):
        self.run_bash(f"test_root=$root; source {shlex.quote(str(ROOT / 'tools/linux/common.sh'))}; root=$test_root\n" + r'''
rustc_bin='' cargo_bin=''
reject '*Install Rust/Cargo*' require_engine_toolchains
rustc_bin=/tools/rustc cargo_bin=/tools/cargo
export XRT_DIR="$root/custom XRT/share/cmake/XRT"
mkdir -p "$XRT_DIR"
touch "$XRT_DIR/XRTConfig.cmake"
require_engine_toolchains
[[ $xrt_dir == "$XRT_DIR" ]] || fail 'Custom XRT was ignored'
[[ " ${pkg_modules[*]} " == *' opus '* ]] || fail 'Missing opus dependency'
[[ " ${pkg_modules[*]} " != *' sndfile '* ]] || fail 'Retired dependency'
''')

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="gufo launcher & spaces ")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()

    def run_bash(self, body, script="setup.sh"):
        test = self.root / "test.sh"
        test.write_text(
            f"source {shlex.quote(str(ROOT / 'tools/linux' / script))}\n"
            f"root={shlex.quote(str(self.root))}\n"
            "engine_root=\"$root/official & engine\"\n"
            "engine=\"$engine_root/build/release/gufo\"\n"
            "state_file=\"$root/build/linux-setup.json\"\n"
            "require_engine_toolchains() { xrt_dir=/test/xrt; cargo_bin=/usr/bin/cargo; rustc_bin=/usr/bin/rustc; }\n"
            "fail() { printf 'ASSERTION: %s\\n' \"$*\" >&2; exit 99; }\n"
            "reject() {  # reject PATTERN COMMAND...\n"
            "  local pattern=$1 output; shift\n"
            "  output=$( (\"$@\") 2>&1 ) && fail \"Expected rejection: $*\"\n"
            "  [[ $output == $pattern ]] || fail \"Unexpected message: $output\"\n"
            "}\n" + body,
            encoding="utf-8",
        )
        result = subprocess.run(["bash", str(test)], cwd=self.root, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def test_source_guard_accepts_upstream_and_rejects_fork_dirty_detached_and_wrong_branch(self):
        self.run_bash(r'''
commit() { git -C "$engine_root" -c user.name=Test -c user.email=test@example.com commit -q "$@"; }
git init -q -b main "$engine_root"
commit --allow-empty -m initial
git -C "$engine_root" remote add origin "$repository"
assert_gufo_source git
git -C "$engine_root" remote set-url origin https://github.com/thomas9120/gufo-windows.git
reject '*not official*' assert_gufo_source git
git -C "$engine_root" remote set-url origin "$repository"
printf 'keep this file\n' >"$engine_root/local.txt"
reject '*local changes*' assert_gufo_source git
[[ $(cat "$engine_root/local.txt") == 'keep this file' ]] || fail 'Local file was changed'
git -C "$engine_root" add local.txt
commit -m local
git -C "$engine_root" checkout -q -b other
reject '*Check out main*' assert_gufo_source git
git -C "$engine_root" checkout -q --detach
reject '*Check out main*' assert_gufo_source git
''')

    def test_custom_fork_repo_and_branch_validation_guard_clone_and_update(self):
        self.run_bash(r'''
fork_repo='https://github.com/alice/my_gufo-fork.git'
fork_branch='feat/custom-arch'

for bad_repo in \
  'https://github.com/alice/gufo' \
  'http://github.com/alice/gufo.git' \
  'git@github.com:alice/gufo.git' \
  'https://gitlab.com/alice/gufo.git' \
  '--upload-pack=evil' \
  'https://github.com/alice/...git'; do
  reject '*--gufo-repo must be a GitHub HTTPS URL*' resolve_gufo_source "$bad_repo" ''
done
for bad_branch in '-bad' 'bad branch' 'bad..branch' 'feat.lock' 'feat/' '@'; do
  reject '*--gufo-branch must be a valid Git branch name*' resolve_gufo_source '' "$bad_branch"
done

commit() { git -C "$engine_root" -c user.name=Test -c user.email=test@example.com commit -q "$@"; }
repository=$fork_repo
branch=$fork_branch
git init -q -b "$fork_branch" "$engine_root"
commit --allow-empty -m initial
git -C "$engine_root" remote add origin "$fork_repo"
git -C "$engine_root" tag "$fork_branch"
assert_gufo_source git
git -C "$engine_root" remote set-url origin 'git@github.com:Alice/My_Gufo-Fork.git'
assert_gufo_source git
git -C "$engine_root" remote set-url origin "$default_repository"
reject "*not $fork_repo*Choose a separate folder*" assert_gufo_source git
git -C "$engine_root" remote set-url origin "$fork_repo"
git -C "$engine_root" checkout -q -b main
reject "*Check out $fork_branch*" assert_gufo_source git

engine_root="$root/fresh fork"
calls=()
setup_command() { calls+=("$*"); }
assert_gufo_source() { :; }
initialize_gufo_source git
[[ ${calls[0]} == "git clone --branch $fork_branch --single-branch $fork_repo $engine_root" ]] || fail "Wrong fork clone: ${calls[0]}"
''')
        self.run_bash(r'''
fork_repo='https://github.com/alice/gufo.git'
other_repo='https://github.com/bob/gufo.git'
python_bin=$(command -v python3)
git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja rocm_path=/opt/rocm xrt_dir=/test/xrt
repository=$fork_repo
branch=dev
save_setup_state
repository=$default_repository
branch=$default_branch
events=()
resolve_engine_root() { :; }
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja python_bin=$(command -v python3)
  rocm_path=/opt/rocm missing_system=()
}
assert_engine_stopped() { :; }
assert_gufo_source() { :; }
build_gufo() { events+=("build $engine_root"); }
setup_command() { events+=("$*"); }
run_linux_update --check-only --plan-json "$root/fork-plan.json" >/dev/null
python3 - "$root/fork-plan.json" "$fork_repo" <<'PY'
import json, sys
plan = json.load(open(sys.argv[1]))
assert plan['repository'] == sys.argv[2] and plan['branch'] == 'dev', plan
PY
repository=$default_repository
branch=$default_branch
run_linux_update >/dev/null
[[ ${events[0]} == "/tools/git -C $engine_root pull --ff-only --no-rebase --no-autostash $fork_repo refs/heads/dev" ]] ||
  fail "Updater pulled wrong fork/branch: ${events[0]}"
[[ $(saved_value GufoRepo) == "$fork_repo" && $(saved_value GufoBranch) == dev ]] || fail 'Fork repo/branch not saved'

repository=$default_repository
branch=$default_branch
resolve_gufo_source "$other_repo" ''
[[ $repository == "$other_repo" && $branch == main ]] || fail "Expected main after repo switch, got $repository ($branch)"
''', script="update.sh")
        plan = json.loads((self.root / "fork-plan.json").read_text(encoding="utf-8"))
        assert_valid_plan(plan, platform="linux")

    def test_clone_uses_official_main_and_preserves_existing_folders(self):
        self.run_bash(r'''
calls=()
setup_command() { calls+=("$*"); }
assert_gufo_source() { :; }
initialize_gufo_source git
[[ ${calls[0]} == "git clone --branch main --single-branch $repository $engine_root" ]] || fail "Wrong clone: ${calls[0]}"
mkdir -p "$engine_root/.git"
calls=()
initialize_gufo_source git
(( ${#calls[@]} == 0 )) || fail 'Existing source was cloned over'
''')

    def test_preview_changes_nothing_and_setup_orders_clone_before_build(self):
        self.run_bash(r'''
events=()
resolve_engine_root() { :; }
assert_setup_machine() { :; }
assert_setup_space() { :; }
assert_engine_stopped() { :; }
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja cxx_bin=/tools/c++
  pkg_config_bin=/tools/pkg-config python_bin=$(command -v python3) rocm_path=/opt/rocm missing_system=()
}
install_system_packages() { fail 'Unexpected installation'; }
initialize_gufo_source() { events+=(clone); }
build_gufo() { events+=("build $engine_root"); }
setup_command() { events+=("$*"); }
run_linux_setup --check-only --plan-json "$root/setup-plan.json"
(( ${#events[@]} == 0 )) || fail "Preview ran: ${events[*]}"
[[ ! -e $state_file ]] || fail 'Preview wrote setup state'
run_linux_setup --yes --no-launch >/dev/null
[[ ${events[0]} == clone && ${events[1]} == "build $engine_root" ]] || fail "Wrong order: ${events[*]}"
[[ ${events[3]} == "$engine diagnose --section gpu" ]] || fail 'GPU was not checked'
[[ ${events[4]} == *"gui.sh --python"*"--prepare-only" ]] || fail 'GUI was not prepared'
[[ $(saved_value GufoPath) == "$engine_root" ]] || fail 'Custom source path not saved'
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin="" cxx_bin=/tools/c++
  pkg_config_bin=/tools/pkg-config python_bin=$(command -v python3) rocm_path="" missing_system=(Ninja)
}
detect_package_manager() {
  package_manager=(apt-get install -y)
  system_packages=(ninja-build)
}
run_linux_setup --check-only --plan-json "$root/setup-missing-plan.json" >/dev/null
''')
        plan = json.loads((self.root / "setup-plan.json").read_text(encoding="utf-8"))
        assert_valid_plan(plan, platform="linux")
        missing_plan = json.loads((self.root / "setup-missing-plan.json").read_text(encoding="utf-8"))
        assert_valid_plan(missing_plan, platform="linux")
        self.assertEqual(missing_plan["missing"], ["Ninja"])
        self.assertEqual(missing_plan["systemPackages"], ["ninja-build"])
        self.assertEqual(missing_plan["packageManager"], "apt-get")
        self.assertEqual(missing_plan["rock"]["action"], "install manually")

    def test_setup_stops_before_changes_without_rocm(self):
        self.run_bash(r'''
assert_setup_machine() { :; }
assert_setup_space() { :; }
detect_setup_tools() { git_bin=/tools/git rocm_path="" missing_system=(); }
initialize_gufo_source() { fail 'Cloned without ROCm'; }
reject '*ROCm development files were not found*' run_linux_setup --yes --no-launch --gufo-path "$engine_root"
[[ ! -e $state_file ]] || fail 'State was written without ROCm'
''')

    def test_update_fast_forwards_only_engine_and_stops_before_build_on_pull_failure(self):
        self.run_bash(r'''
events=()
resolve_engine_root() { :; }
detect_setup_tools() {
  git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja python_bin=$(command -v python3)
  rocm_path=/opt/rocm missing_system=()
}
assert_engine_stopped() { :; }
assert_gufo_source() { :; }
build_gufo() { events+=("build $engine_root"); }
setup_command() { events+=("$*"); }
run_linux_update >/dev/null
[[ ${events[0]} == "/tools/git -C $engine_root pull --ff-only --no-rebase --no-autostash $repository refs/heads/main" ]] ||
  fail "Updater pulled the wrong source: ${events[0]}"
[[ ${events[1]} == "build $engine_root" ]] || fail 'Updater rebuilt the wrong source'
setup_command() { die 'simulated pull failure'; }
build_gufo() { fail 'Build continued after failed pull'; }
reject '*pull failure*' run_linux_update
detect_setup_tools() { git_bin=/tools/git rocm_path="" missing_system=(); }
reject '*prerequisites are missing (ROCm*tools/linux/setup.sh*' run_linux_update
''', script="update.sh")

    def test_build_passes_release_preset_and_rocm_and_propagates_failure(self):
        tools = self.root / "tools & spaces"
        rocm = self.root / "rocm prefix"
        (rocm / "llvm/bin").mkdir(parents=True)
        compiler = rocm / "llvm/bin/clang++"
        compiler.write_text("#!/bin/sh\n")
        compiler.chmod(0o755)
        tools.mkdir()
        log = tools / "calls.jsonl"
        cmake = tools / "cmake"
        cmake.write_text("#!/usr/bin/env python3\nimport json, os, sys\nfrom pathlib import Path\n"
                         f"with open({str(log)!r}, 'a') as f: f.write(json.dumps([os.getcwd()] + sys.argv[1:]) + '\\n')\n"
                         "if '--build' in sys.argv:\n"
                         "    Path('build/release').mkdir(parents=True, exist_ok=True)\n"
                         "    Path('build/release/gufo').touch(mode=0o755)\n"
                         "sys.exit(int(os.environ.get('TEST_FAIL', '0')))\n", encoding="utf-8")
        cmake.chmod(0o755)
        body = (f"cmake_bin={shlex.quote(str(cmake))} ninja_bin=/tools/ninja rocm_path={shlex.quote(str(rocm))} jobs=3\n"
                "mkdir -p \"$engine_root\" && printf '{}' >\"$engine_root/CMakePresets.json\"\n")
        self.run_bash(body + "build_gufo\n")
        calls = [json.loads(line) for line in log.read_text().splitlines()]
        source = str(self.root / "official & engine")
        self.assertEqual(calls, [[source, "--preset", "release", "-DCMAKE_MAKE_PROGRAM=/tools/ninja",
                                  "-DGUFO_ENABLE_WARNINGS=OFF", f"-DCMAKE_PREFIX_PATH={rocm}", "-DXRT_DIR=/test/xrt",
                                  "-DGUFO_EXTENSION_DIRS=", f"-DCMAKE_HIP_COMPILER={compiler}"],
                                 [source, "--build", "--preset", "release", "--target", "gufo", "--parallel", "3"]])
        log.unlink()
        self.run_bash(body + "export TEST_FAIL=7\nreject '*build failed (exit 7)*' build_gufo\n")
        self.assertEqual(len(log.read_text().splitlines()), 1, "Build ran after configure failed")

    def test_build_cleans_stale_loom_build_on_hrx_revision_change(self):
        old_rev = "0cd370f2baaa0cfef47cc23007f1a109906f8a52"
        new_rev = "e2c41a720363911c04606ce0f4417e2d55630352"
        tools = self.root / "tools & loom"
        rocm = self.root / "rocm prefix"
        (rocm / "llvm/bin").mkdir(parents=True)
        compiler = rocm / "llvm/bin/clang++"
        compiler.write_text("#!/bin/sh\n", encoding="utf-8")
        compiler.chmod(0o755)
        tools.mkdir()
        state_log = tools / "loom-before-cmake.json"
        cmake = tools / "cmake"
        cmake.write_text(
            "#!/usr/bin/env python3\nimport json, os, sys\nfrom pathlib import Path\n"
            "if '--build' not in sys.argv:\n"
            f"    Path({str(state_log)!r}).write_text(json.dumps({{'stale_exists': Path('build/release/loom/b/stale.o').exists(), 'keep_exists': Path('build/release/loom/b/keep.o').exists(), 'cache_exists': Path('build/release/CMakeCache.txt').exists()}}))\n"
            "else:\n"
            "    if os.environ.get('TEST_CREATE_LOOM_BUILD', '1') == '1':\n"
            "        Path('build/release/loom/b').mkdir(parents=True, exist_ok=True)\n"
            "    Path('build/release/gufo').touch(mode=0o755)\n",
            encoding="utf-8",
        )
        cmake.chmod(0o755)
        source = self.root / "official & engine"
        runtime_cmake = source / "src/models/loom/runtime.cmake"
        runtime_cmake.parent.mkdir(parents=True)
        (source / "CMakePresets.json").write_text("{}", encoding="utf-8")
        runtime_cmake.write_text(f"set(GUFO_LOOM_HRX_REVISION {new_rev})\n", encoding="utf-8")
        build_dir = source / "build/release"
        build_dir.mkdir(parents=True)
        (build_dir / "CMakeCache.txt").write_text("# outer build cache\n", encoding="utf-8")
        loom = build_dir / "loom"

        def run_build(extra_env=""):
            self.run_bash(
                f"{extra_env}cmake_bin={shlex.quote(str(cmake))} ninja_bin=/tools/ninja rocm_path={shlex.quote(str(rocm))} jobs=2\n"
                "build_gufo\n"
            )
            return json.loads(state_log.read_text(encoding="utf-8"))

        # 1. Pre-existing v0.2.0 build detected via ExternalProject urlinfo.txt -> cleaned.
        (loom / "b").mkdir(parents=True)
        (loom / "b/stale.o").write_text("old", encoding="utf-8")
        urlinfo = loom / "src/gufo_loom_runtime-stamp/gufo_loom_runtime-urlinfo.txt"
        urlinfo.parent.mkdir(parents=True)
        urlinfo.write_text(f"url(s)=https://github.com/ROCm/hrx-system/archive/{old_rev}.tar.gz\n", encoding="utf-8")
        seen = run_build()
        self.assertFalse(seen["stale_exists"])
        self.assertTrue(seen["cache_exists"])
        self.assertEqual((loom / ".gufo-gui-hrx-revision").read_text(encoding="utf-8").strip(), new_rev)

        # 2. Matching revision -> preserved for incremental rebuild.
        (loom / "b/keep.o").write_text("keep", encoding="utf-8")
        urlinfo.parent.mkdir(parents=True, exist_ok=True)
        urlinfo.write_text(f"url(s)=https://github.com/ROCm/hrx-system/archive/{new_rev}.tar.gz\n", encoding="utf-8")
        seen = run_build()
        self.assertTrue(seen["keep_exists"])

        # 3. Interrupted build on target revision (no stamp yet, only target archive) -> preserved.
        (loom / ".gufo-gui-hrx-revision").unlink()
        (loom / f"src/{new_rev}.tar.gz").write_text("new", encoding="utf-8")
        seen = run_build()
        self.assertTrue(seen["keep_exists"])

        # 4. Retry after failed prior upgrade (urlinfo already updated, old archive still in loom/src) -> cleaned.
        (loom / ".gufo-gui-hrx-revision").unlink()
        (loom / "b/stale.o").write_text("old", encoding="utf-8")
        (loom / f"src/{old_rev}.tar.gz").write_text("old", encoding="utf-8")
        seen = run_build()
        self.assertFalse(seen["stale_exists"])
        self.assertEqual((loom / ".gufo-gui-hrx-revision").read_text(encoding="utf-8").strip(), new_rev)

        # 5. Recorded stamp mismatch (even without urlinfo.txt) -> cleaned.
        (loom / "b/stale.o").write_text("old", encoding="utf-8")
        (loom / ".gufo-gui-hrx-revision").write_text(f"{old_rev}\n", encoding="utf-8")
        seen = run_build()
        self.assertFalse(seen["stale_exists"])
        self.assertEqual((loom / ".gufo-gui-hrx-revision").read_text(encoding="utf-8").strip(), new_rev)

        # 6. No-op when loom/b is absent (e.g. pkg-config or excluded extension) or runtime.cmake is absent.
        shutil.rmtree(loom)
        run_build("export TEST_CREATE_LOOM_BUILD=0\n")
        self.assertFalse(loom.exists())
        runtime_cmake.unlink()
        run_build("export TEST_CREATE_LOOM_BUILD=0\n")

    def test_all_entrypoints_work_from_other_directory_and_forward_quoted_paths(self):
        for wrapper, script, message in (("launch-gui.sh", "gui.sh", "launcher stopped"),):
            with self.subTest(wrapper=wrapper):
                checkout = self.root / wrapper
                fake = checkout / "tools/linux" / script
                fake.parent.mkdir(parents=True)
                fake.write_text('printf "VALUE=%s\\n" "$2"\nexit "${TEST_EXIT:-0}"\n')
                shutil.copy2(ROOT / wrapper, checkout / wrapper)
                selected = str(self.root / "selected & path")
                result = subprocess.run([str(checkout / wrapper), "--option", selected], cwd=self.root,
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn(f"VALUE={selected}", result.stdout)
                result = subprocess.run([str(checkout / wrapper)], cwd=self.root, env=os.environ | {"TEST_EXIT": "5"},
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 5)
                self.assertIn(message, result.stdout)

    def test_extension_dirs_and_post_update_extension_rebuild(self):
        ext_dir = self.root / "hy4-ext"
        ext_dir.mkdir()
        self.run_bash(r'''
events=()
setup_command() { events+=("$*"); }
python_bin=$(command -v python3)
git_bin=/tools/git cmake_bin=/tools/cmake ninja_bin=/tools/ninja rocm_path=/opt/rocm
export GUFO_EXTENSIONS_DIR="$root/ext-store"
update_installed_extensions
(( ${#events[@]} == 0 )) || fail "Ran update without installed.json: ${events[*]}"
mkdir -p "$GUFO_EXTENSIONS_DIR"
printf '{"schema":1,"extensions":[{"name":"hy4flash","version":"0.1.0"}]}\n' >"$GUFO_EXTENSIONS_DIR/installed.json"
update_installed_extensions
(( ${#events[@]} == 1 )) || fail "Expected 1 update call, got ${#events[@]}"
[[ ${events[0]} == *"$engine extension update" ]] || fail "Unexpected update call: ${events[0]}"
parse_setup_args --extension-dir "$root/hy4-ext"
(( ${#extension_dirs[@]} == 1 )) && [[ ${extension_dirs[0]} == "$root/hy4-ext" ]] || fail "Extension dir not parsed"
''')

    def test_gui_launcher_update_flag_and_reexec_on_exit_42(self):
        checkout = self.root / "gui launcher"
        (checkout / "tools/linux").mkdir(parents=True)
        (checkout / "tools/installer").mkdir(parents=True)
        (checkout / "tools/gui").mkdir(parents=True)
        for pkg in ("tools", "tools/installer", "tools/gui"):
            (checkout / pkg / "__init__.py").write_text("", encoding="utf-8")
        shutil.copy2(ROOT / "tools/linux/gui.sh", checkout / "tools/linux/gui.sh")

        # 1. --update-gui invokes stdlib tools/installer/main.py without touching build/gui-env.
        update_log = checkout / "update-args.json"
        (checkout / "tools/installer/main.py").write_text(
            "import json, sys\nfrom pathlib import Path\n"
            f"Path({str(update_log)!r}).write_text(json.dumps(sys.argv[1:]), encoding='utf-8')\n",
            encoding="utf-8",
        )
        result = subprocess.run(
            ["bash", str(checkout / "tools/linux/gui.sh"), "--update-gui", "--yes", "--python", shutil.which("python3")],
            cwd=checkout, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(json.loads(update_log.read_text(encoding="utf-8")), ["--action", "update-gui", "--yes"])
        self.assertFalse((checkout / "build/gui-env").exists())

        # 2. Exit code 42 re-execs the updated gui.sh from disk with --no-browser.
        venv_dir = checkout / "build/gui-env"
        subprocess.run([shutil.which("python3"), "-m", "venv", "--without-pip", str(venv_dir)],
                       check=True, capture_output=True, timeout=30)
        site_packages = next((venv_dir / "lib").glob("python*/site-packages"))
        (site_packages / "flask.py").write_text("", encoding="utf-8")
        (site_packages / "waitress.py").write_text("", encoding="utf-8")
        req = checkout / "tools/gui/requirements.txt"
        req.write_text("# test\n", encoding="utf-8")
        import hashlib
        (venv_dir / "gufo-requirements.sha256").write_text(
            hashlib.sha256(req.read_bytes()).hexdigest() + "\n", encoding="utf-8",
        )
        relaunch_log = checkout / "relaunch.txt"
        replacement_gui = f"#!/usr/bin/env bash\nprintf 'UPDATED|%s\\n' \"$*\" >{shlex.quote(str(relaunch_log))}\nexit 0\n"
        (checkout / "tools/gui/server.py").write_text(
            "import os, sys\nfrom pathlib import Path\n"
            "assert os.environ.get('GUFO_LAUNCHER_MANAGED') == '1'\n"
            f"Path({str(checkout / 'tools/linux/gui.sh')!r}).write_text({replacement_gui!r}, encoding='utf-8')\n"
            "sys.exit(42)\n",
            encoding="utf-8",
        )
        result = subprocess.run(
            ["bash", str(checkout / "tools/linux/gui.sh"), "--port", "8095", "--config", str(checkout / "cfg.json"), "--no-browser"],
            cwd=checkout, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(
            relaunch_log.read_text(encoding="utf-8").strip(),
            f"UPDATED|--port 8095 --no-browser --config {checkout / 'cfg.json'}",
        )

    def test_repo_and_branch_validators_match_shared_parity_vectors(self):
        vectors_path = ROOT / "tests/tools/installer_vectors.json"
        self.run_bash(
            f"vectors_file={shlex.quote(str(vectors_path))}\n"
            + r'''
while IFS= read -r -d '' kind && IFS= read -r -d '' expected && IFS= read -r -d '' value; do
  case $kind in
    valid_repo)
      expected_slug=${expected%%|*}
      expected_official=${expected#*|}
      slug=$(github_repo_slug "$value") || fail "Expected valid repo URL: $value"
      [[ $slug == "$expected_slug" ]] || fail "Repo slug mismatch for $value: got '$slug', expected '$expected_slug'"
      if [[ $expected_official == true ]]; then
        is_official_gufo_repo "$value" || fail "Expected official repo: $value"
      else
        ! is_official_gufo_repo "$value" || fail "Expected non-official repo: $value"
      fi
      ;;
    invalid_repo)
      ! github_repo_slug "$value" >/dev/null || fail "Expected invalid repo URL: $value"
      ! is_official_gufo_repo "$value" || fail "Invalid repo URL must not be official: $value"
      ;;
    valid_branch)
      valid_gufo_branch "$value" || fail "Expected valid branch: $value"
      ;;
    invalid_branch)
      ! valid_gufo_branch "$value" || fail "Expected invalid branch: $value"
      ;;
  esac
done < <(python3 - "$vectors_file" <<'PY'
import json, sys
data = json.loads(open(sys.argv[1], encoding="utf-8").read())
out = sys.stdout.write
for entry in data["repositories"]["valid"]:
    out(f"valid_repo\0{entry['slug']}|{'true' if entry['official'] else 'false'}\0{entry['url']}\0")
for url in data["repositories"]["invalid"]:
    out(f"invalid_repo\0-\0{url}\0")
for branch in data["branches"]["valid"]:
    out(f"valid_branch\0-\0{branch}\0")
for branch in data["branches"]["invalid"]:
    out(f"invalid_branch\0-\0{branch}\0")
PY
)
! github_repo_slug "" >/dev/null || fail "Empty repo URL must be rejected"
! valid_gufo_branch "" || fail "Empty branch must be rejected"
''')


if __name__ == "__main__":
    unittest.main()
