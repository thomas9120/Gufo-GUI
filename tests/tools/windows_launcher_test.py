"""Exercise setup/update with real temporary Git repos and simulated builds."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
from tests.tools.installer_plan_schema import assert_valid_plan


def quote(value):
    return "'" + str(value).replace("'", "''") + "'"


@unittest.skipUnless(os.name == "nt", "Windows scripts require Windows")
class WindowsLauncherTest(unittest.TestCase):
    def test_xrt_download_is_verified_and_reuses_managed_sdk(self):
        self.run_ps(r'''
$calls = [Collections.Generic.List[object]]::new()
function Get-VerifiedDownload($Url, $Destination, $Sha256) { $calls.Add(@($Url, $Destination, $Sha256)) }
function Invoke-SetupCommand($File, $Arguments) {
  $config = Join-Path $Arguments[3] 'xrt_sdk/xrt/share/cmake/XRT'
  New-Item -ItemType Directory -Force -Path $config | Out-Null
  Set-Content -LiteralPath (Join-Path $config 'XRTConfig.cmake') -Value '# fixture'
}
$config = Install-SetupXrt
Assert ($calls[0][0] -eq 'https://github.com/Xilinx/XRT/releases/download/2.21.75/xrt_windows_sdk.zip') 'Wrong SDK'
Assert ($calls[0][2] -eq 'ccc244c2c423588972ade76142cdc01049477aaa39a35be97e782b97eb7c5295') 'Missing SDK hash'
Assert (Test-Path -LiteralPath (Join-Path $config 'XRTConfig.cmake')) 'No SDK configuration'
function Find-VisualStudio { return '' }
function Find-Program { return '' }
function Test-WindowsSdk { return $false }
Save-SetupTools ([pscustomobject]@{Xrt=$config})
$tools = Get-SetupTools
Assert ([IO.Path]::GetFullPath($tools.Xrt) -eq [IO.Path]::GetFullPath($config)) "Managed SDK was not rediscovered: actual=$($tools.Xrt), expected=$config"
''')

    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="gufo launcher & spaces ")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve()
        self.environment = {key: value for key, value in os.environ.items() if key.lower() != "psmodulepath"}

    def run_ps(self, body):
        for index, name in enumerate(("powershell.exe", "pwsh.exe")):
            shell = shutil.which(name)
            if not shell:
                continue
            with self.subTest(shell=name):
                case = self.root / str(index)
                case.mkdir()
                script = case / "test.ps1"
                script.write_text(
                    f". {quote(ROOT / 'tools/windows/setup.ps1')}\n"
                    f"$root = {quote(case)}\n"
                    "$engineRoot = Join-Path $root 'official & engine'\n"
                    "$stateFile = Join-Path $root 'build/windows-setup.json'\n"
                    "$deps = Join-Path $root 'dependencies'\n"
                    "$ErrorActionPreference = 'Stop'\n"
                    "function Assert($ok, $message) { if (-not $ok) { throw $message } }\n"
                    "function Reject($action, $message) {\n"
                    "  try { & $action } catch { Assert ($_.Exception.Message -like $message) $_; return }; throw 'Expected rejection'\n"
                    "}\n" + body,
                    encoding="utf-8-sig",
                )
                result = subprocess.run([shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(script)],
                                        cwd=self.root, env=self.environment, capture_output=True, text=True, timeout=60)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def assert_generated_plans(self, filename="plan.json"):
        found = 0
        for index, name in enumerate(("powershell.exe", "pwsh.exe")):
            if not shutil.which(name):
                continue
            plan_path = self.root / str(index) / filename
            self.assertTrue(plan_path.is_file(), f"Expected plan JSON at {plan_path}")
            plan = json.loads(plan_path.read_text(encoding="utf-8-sig"))
            assert_valid_plan(plan, platform="windows")
            found += 1
        self.assertGreater(found, 0)

    def test_source_guard_accepts_upstream_and_rejects_fork_dirty_detached_and_wrong_branch(self):
        self.run_ps(r'''
$git = (Get-Command git.exe).Source
Invoke-SetupCommand $git @('init', '-b', 'main', $engineRoot)
Invoke-SetupCommand $git @('-C', $engineRoot, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'initial')
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'add', 'origin', $repository)
Assert-GufoSource $git
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'set-url', 'origin', 'https://github.com/thomas9120/gufo-windows.git')
Reject { Assert-GufoSource $git } '*not official*'
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'set-url', 'origin', $repository)
Set-Content -LiteralPath (Join-Path $engineRoot 'local.txt') -Value 'keep this file'
Reject { Assert-GufoSource $git } '*local changes*'
Assert ((Get-Content -LiteralPath (Join-Path $engineRoot 'local.txt')) -eq 'keep this file') 'Local file was changed'
Invoke-SetupCommand $git @('-C', $engineRoot, 'add', 'local.txt')
Invoke-SetupCommand $git @('-C', $engineRoot, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'local')
Invoke-SetupCommand $git @('-C', $engineRoot, 'checkout', '-b', 'other')
Reject { Assert-GufoSource $git } '*Check out main*'
Invoke-SetupCommand $git @('-C', $engineRoot, 'checkout', '--detach')
Reject { Assert-GufoSource $git } '*Check out main*'
''')

    def test_custom_fork_repo_and_branch_validation_guard_clone_and_update(self):
        self.run_ps(r'''
$git = (Get-Command git.exe).Source
$forkRepo = 'https://github.com/alice/my_gufo-fork.git'
$forkBranch = 'feat/custom-arch'

# Invalid repo URLs and branch names are rejected.
foreach ($badRepo in @('https://github.com/alice/gufo', 'http://github.com/alice/gufo.git',
                       'git@github.com:alice/gufo.git', 'https://gitlab.com/alice/gufo.git',
                       '--upload-pack=evil', 'https://github.com/alice/...git')) {
  Reject { Assert-GufoRepoUrl $badRepo } '*-GufoRepo must be a GitHub HTTPS URL*'
}
foreach ($badBranch in @('-bad', 'bad branch', 'bad..branch', 'feat.lock', 'feat/', '@')) {
  Reject { Assert-GufoBranchName $badBranch } '*-GufoBranch must be a valid Git branch name*'
}

# Source guard accepts the configured fork (HTTPS or SSH) on its configured branch,
# and rejects mismatched checkouts (including official gufo-org/gufo) without converting them.
$repository = $forkRepo
$branch = $forkBranch
Invoke-SetupCommand $git @('init', '-b', $forkBranch, $engineRoot)
Invoke-SetupCommand $git @('-C', $engineRoot, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'initial')
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'add', 'origin', $forkRepo)
Assert-GufoSource $git
$branch = 'feat/Custom-Arch'
Reject { Assert-GufoSource $git } '*Check out feat/Custom-Arch*'
$branch = $forkBranch
Invoke-SetupCommand $git @('-C', $engineRoot, 'tag', $forkBranch)
Assert-GufoSource $git
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'set-url', 'origin', 'git@github.com:Alice/My_Gufo-Fork.git')
Assert-GufoSource $git
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'set-url', 'origin', $defaultRepository)
Reject { Assert-GufoSource $git } "*not $forkRepo*Choose a separate folder*"
Invoke-SetupCommand $git @('-C', $engineRoot, 'remote', 'set-url', 'origin', $forkRepo)
Invoke-SetupCommand $git @('-C', $engineRoot, 'checkout', '-b', 'main')
Reject { Assert-GufoSource $git } "*Check out $forkBranch*"

# Clone uses the configured fork and branch.
$engineRoot = Join-Path $root 'fresh fork'
$calls = [Collections.Generic.List[object]]::new()
function Invoke-SetupCommand($File, $Arguments) { $calls.Add(@($Arguments)) }
function Assert-GufoSource { }
Initialize-GufoSource 'git.exe'
Assert (($calls[0] -join '|') -eq "clone|--branch|$forkBranch|--single-branch|$forkRepo|$engineRoot") "Wrong fork clone: $($calls[0] -join '|')"
''')

    def test_saved_fork_repo_and_branch_are_reused_by_update_and_reset_on_repo_switch(self):
        self.run_ps(f". {quote(ROOT / 'tools/windows/update.ps1')}\n" + r'''
$root = Split-Path -Parent $PSCommandPath
$engineRoot = Join-Path $root 'fork & engine'
$stateFile = Join-Path $root 'build/windows-setup.json'
$forkRepo = 'https://github.com/alice/gufo.git'
$otherRepo = 'https://github.com/bob/gufo.git'
$vcpkgPath = Join-Path $root 'vcpkg'
New-Item -ItemType Directory -Path (Split-Path $stateFile), $vcpkgPath -Force | Out-Null
Set-Content -LiteralPath (Join-Path $vcpkgPath 'vcpkg.exe') -Value 'fixture'
Save-SetupTools ([pscustomobject]@{GufoPath=$engineRoot; GufoRepo=$forkRepo; GufoBranch='dev'})
$events = [Collections.Generic.List[object]]::new()
function Get-SetupTools {
  [pscustomobject]@{Git='C:\tools\git.exe'; VS='C:\vs'; CMake='C:\tools\cmake.exe';
    Ninja='C:\tools\ninja.exe'; Python='C:\python\python.exe'; Rust='C:\cargo\rustc.exe';
    Xrt='C:\xrt'; Rocm='C:\rock'; Vcpkg=$vcpkgPath; GufoPath=$engineRoot; GufoRepo=$repository; GufoBranch=$branch}
}
function Assert-EngineStopped { }
function Assert-GufoSource { }
function Initialize-SetupVcpkg { return $vcpkgPath }
function Invoke-SetupCommand($File, $Arguments) { $events.Add(@($Arguments)) }
function Get-CimInstance { [pscustomobject]@{Name='Test'; Caption='Test'; BuildNumber=22000; TotalVisibleMemorySize=1GB} }
$PlanJson = Join-Path $root 'plan.json'
$CheckOnly = $true
Invoke-WindowsUpdate
$plan = Get-Content -LiteralPath $PlanJson -Raw | ConvertFrom-Json
Assert ($plan.repository -eq $forkRepo -and $plan.branch -eq 'dev') "Plan missed saved fork: $($plan.repository) ($($plan.branch))"
$CheckOnly = $false
Invoke-WindowsUpdate
Assert (($events[0] -join '|') -eq "-C|$engineRoot|pull|--ff-only|--no-rebase|--no-autostash|$forkRepo|refs/heads/dev") "Updater pulled wrong fork/branch: $($events[0] -join '|')"
$state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
Assert ($state.GufoRepo -eq $forkRepo -and $state.GufoBranch -eq 'dev') 'Saved state lost fork repo/branch'

# Switching to a different explicit repo without -GufoBranch defaults branch back to main.
$GufoRepo = $otherRepo
$explicitGufoRepo = $true
$GufoBranch = ''
$explicitGufoBranch = $false
$repository = $defaultRepository
$branch = $defaultBranch
Resolve-GufoSource
Assert ($repository -eq $otherRepo -and $branch -eq 'main') "Expected main after repo switch, got $repository ($branch)"
''')
        self.assert_generated_plans()

    def test_clone_uses_official_main_and_preserves_existing_folders(self):
        self.run_ps(r'''
$calls = [Collections.Generic.List[object]]::new()
function Invoke-SetupCommand($File, $Arguments) { $calls.Add(@($Arguments)) }
function Assert-GufoSource { }
Initialize-GufoSource 'git.exe'
Assert (($calls[0] -join '|') -eq "clone|--branch|main|--single-branch|$repository|$engineRoot") 'Wrong clone source'
New-Item -ItemType Directory -Path (Join-Path $engineRoot '.git') -Force | Out-Null
$calls.Clear()
Initialize-GufoSource 'git.exe'
Assert ($calls.Count -eq 0) 'Existing source was cloned over'
''')

    def test_setup_and_update_preserve_positional_tool_paths(self):
        setup = quote(ROOT / "tools/windows/setup.ps1")
        update = quote(ROOT / "tools/windows/update.ps1")
        self.run_ps(f"$scripts = @({setup}, {update})\n" + r'''
$path = Join-Path $root 'engine choice'
$rocmPath = Join-Path $root 'ROCm choice'
$vcpkgPath = Join-Path $root 'vcpkg choice'
foreach ($script in $scripts) {
  . $script $path $rocmPath $vcpkgPath -CheckOnly
  Assert ($GufoPath -eq $path -and $Rocm -eq $rocmPath -and $Vcpkg -eq $vcpkgPath) "Legacy positional paths changed in $script"
  Assert ($CheckOnly) "CheckOnly switch was lost in $script"
}
''')

    def test_preview_no_changes_and_setup_orders_clone_before_manifest_and_build(self):
        self.run_ps(r'''
$Yes = $true; $NoLaunch = $true
$events = [Collections.Generic.List[string]]::new()
function Assert-SetupMachine { }
function Assert-SetupSpace { }
function Assert-EngineStopped { }
function Get-SetupTools {
  [pscustomobject]@{Git='C:\tools\git.exe'; VS='C:\vs'; CMake='C:\tools\cmake.exe';
    Ninja='C:\tools\ninja.exe'; Python='C:\python\python.exe'; Rust='C:\cargo\rustc.exe'; Xrt='C:\xrt'; Rocm='C:\rock'; Vcpkg='C:\vcpkg'; GufoPath=$engineRoot}
}
function Initialize-GufoSource { $events.Add('clone') }
function Initialize-SetupVcpkg { $events.Add('vcpkg'); return 'C:\vcpkg' }
function Invoke-SetupCommand($File, $Arguments) { $events.Add("$File $Arguments") }
function Install-SetupPackage { throw 'Unexpected installation' }
function Install-SetupRock { throw 'Unexpected download' }
$CheckOnly = $true
$PlanJson = Join-Path $root 'plan.json'
function Get-CimInstance { [pscustomobject]@{Name='Test'; Caption='Test'; BuildNumber=22000; TotalVisibleMemorySize=1GB} }
Invoke-WindowsSetup
Assert ($events.Count -eq 0) 'Preview ran a command'
Assert (-not (Test-Path -LiteralPath $stateFile)) 'Preview wrote setup state'
$plan = Get-Content -LiteralPath $PlanJson -Raw | ConvertFrom-Json
Assert ($plan.repository -eq $repository -and $plan.gufoPath -eq $engineRoot) 'Plan omitted official source'
$CheckOnly = $false
Invoke-WindowsSetup
Assert ($events[0] -eq 'clone' -and $events[1] -eq 'vcpkg') 'Manifest read before clone'
$build = @($events | Where-Object { $_ -like '*build.ps1*' })
Assert ($build.Count -eq 1 -and $build[0].Contains("-GufoPath $engineRoot")) 'Build missed engine path'
Assert (@($events | Where-Object { $_ -like '*windows-release\gufo.exe diagnose*' }).Count -eq 1) 'GPU was not checked'
$state = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
Assert ($state.GufoPath -eq $engineRoot) 'Custom source path not saved'
''')
        self.assert_generated_plans()

    def test_update_rebuilds_installed_extensions_only_when_present(self):
        self.run_ps(r'''
$calls = [Collections.Generic.List[object]]::new()
function Invoke-SetupCommand($File, $Arguments) { $calls.Add(@($File, ($Arguments -join '|'))) }
$extStore = Join-Path $root 'ext-store'
$env:GUFO_EXTENSIONS_DIR = $extStore
$tools = [pscustomobject]@{VS='C:\vs'; Rocm='C:\rock'; Vcpkg='C:\vcpkg'; Xrt='C:\xrt'}
Update-InstalledExtensions 'C:\gufo\gufo.exe' $tools
Assert ($calls.Count -eq 0) 'Ran extension update without installed.json'
New-Item -ItemType Directory -Path $extStore -Force | Out-Null
Set-Content -LiteralPath (Join-Path $extStore 'installed.json') -Value '{"schema":1,"extensions":[{"name":"hy4flash","version":"0.1.0"}]}'
Update-InstalledExtensions 'C:\gufo\gufo.exe' $tools
Assert ($calls.Count -eq 1) "Expected one extension update call, got $($calls.Count)"
Assert ($calls[0][1] -like '*update*') "Unexpected update args: $($calls[0][1])"
''')

    def test_update_fast_forwards_only_engine_and_stops_before_build_on_pull_failure(self):
        self.run_ps(f". {quote(ROOT / 'tools/windows/update.ps1')}\n" + r'''
$root = Split-Path -Parent $PSCommandPath
$engineRoot = Join-Path $root 'official & engine'
$stateFile = Join-Path $root 'build/windows-setup.json'
New-Item -ItemType Directory -Path (Split-Path $stateFile) -Force | Out-Null
$vcpkgPath = Join-Path $root 'vcpkg'
New-Item -ItemType Directory -Path $vcpkgPath | Out-Null
Set-Content -LiteralPath (Join-Path $vcpkgPath 'vcpkg.exe') -Value 'fixture'
$events = [Collections.Generic.List[object]]::new()
function Get-SetupTools {
  [pscustomobject]@{Git='C:\tools\git.exe'; VS='C:\vs'; CMake='C:\tools\cmake.exe';
    Ninja='C:\tools\ninja.exe'; Python='C:\python\python.exe'; Rust='C:\cargo\rustc.exe'; Xrt='C:\xrt'; Rocm='C:\rock'; Vcpkg=$vcpkgPath; GufoPath=$engineRoot}
}
function Assert-EngineStopped { }
function Assert-GufoSource { }
function Initialize-SetupVcpkg { return $vcpkgPath }
function Invoke-SetupCommand($File, $Arguments) { $events.Add(@($Arguments)) }
Invoke-WindowsUpdate
Assert (($events[0] -join '|') -eq "-C|$engineRoot|pull|--ff-only|--no-rebase|--no-autostash|$repository|refs/heads/main") 'Updater pulled the wrong source'
Assert (($events[1] -join '|').Contains("-GufoPath|$engineRoot")) 'Updater rebuilt the wrong source'
$events.Clear()
function Invoke-SetupCommand { throw 'simulated pull failure' }
Reject { Invoke-WindowsUpdate } '*pull failure*'
Assert ($events.Count -eq 0) 'Build continued after failed pull'
''')

    def test_build_batch_preserves_quoted_tool_paths_and_propagates_failure(self):
        tools = self.root / "tools & spaces"
        tools.mkdir()
        recorder = tools / "record.py"
        log = tools / "calls.jsonl"
        recorder.write_text("import json, os, sys\nfrom pathlib import Path\n"
                            "assert os.environ['HIP_PATH'] == 'selected HIP'\n"
                            "assert os.environ['VCPKG_ROOT'] == 'selected vcpkg'\n"
                            "with Path(os.environ['TEST_LOG']).open('a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')\n"
                            "sys.exit(int(os.environ.get('TEST_FAIL', '0')))\n", encoding="utf-8")
        vcvars = tools / "vcvars64.bat"
        vcvars.write_text('@echo off\nset "VCPKG_ROOT=wrong"\nset "HIP_PATH=wrong"\nexit /b 0\n')
        cmake = tools / "cmake.cmd"
        cmake.write_text(f'@echo off\n"{sys.executable}" "{recorder}" %*\nexit /b %errorlevel%\n')
        shell = tools / "fake powershell.cmd"
        shell.write_text('@echo off\nexit /b 0\n')
        environment = self.environment | {"GUFO_VCVARS": str(vcvars), "GUFO_CMAKE": str(cmake),
                                          "XRT_DIR": str(tools / "XRT"), "GUFO_NINJA": str(tools / "ninja.exe"), "GUFO_BUILD_JOBS": "3", "TEST_LOG": str(log),
                                          "HIP_PATH": "selected HIP", "VCPKG_ROOT": "selected vcpkg"}
        environment.update(GUFO_POWERSHELL=str(shell), GUFO_BUILD_DIR=str(tools))
        def run():
            return subprocess.run([os.environ["COMSPEC"], "/d", "/c", str(ROOT / "tools/windows/build-upstream.cmd")],
                                  env=environment, cwd=self.root, capture_output=True, text=True, timeout=30)
        result = run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        calls = [json.loads(line) for line in log.read_text().splitlines()]
        self.assertEqual(calls, [["--preset", "windows-release",
                                 "-UCURL_DIR", "-UZLIB_INCLUDE_DIR", "-UZLIB_LIBRARY_RELEASE", "-UZLIB_LIBRARY_DEBUG",
                                 f"-DGUFO_CARGO_TARGET_DIR={tools / 'cargo'}",
                                 "-DCMAKE_MAKE_PROGRAM=" + environment["GUFO_NINJA"], "-DXRT_DIR=" + environment["XRT_DIR"],
                                 "-DGUFO_ENABLE_WARNINGS=OFF", "-DGUFO_EXTENSION_DIRS="],
                                ["--build", "--preset", "windows-release", "--target", "gufo", "--parallel", "3"]])
        environment["TEST_FAIL"] = "7"
        self.assertEqual(run().returncode, 7)
        self.assertEqual(len(log.read_text().splitlines()), 3, "Build ran after configure failed")

    def test_update_preview_exports_plan_without_pulling_and_emits_structured_events(self):
        self.run_ps(f". {quote(ROOT / 'tools/windows/update.ps1')}\n" + r'''
$root = Split-Path -Parent $PSCommandPath
$engineRoot = Join-Path $root 'official & engine'
$stateFile = Join-Path $root 'build/windows-setup.json'
$vcpkgPath = Join-Path $root 'vcpkg'
New-Item -ItemType Directory -Path $vcpkgPath | Out-Null
Set-Content -LiteralPath (Join-Path $vcpkgPath 'vcpkg.exe') -Value 'fixture'
function Get-SetupTools {
  [pscustomobject]@{Git='git.exe'; VS='vs'; CMake='cmake'; Ninja='ninja'; Python='python'; Rust='C:\cargo\rustc.exe'; Xrt='C:\xrt'; Rocm='rock'; Vcpkg=$vcpkgPath}
}
function Assert-EngineStopped { }
function Assert-GufoSource { }
function Invoke-SetupCommand { throw 'Preview must not execute commands' }
function Get-CimInstance { [pscustomobject]@{Name='Test'; Caption='Test'; BuildNumber=22000; TotalVisibleMemorySize=1GB} }
$CheckOnly = $true
$PlanJson = Join-Path $root 'plan.json'
Invoke-WindowsUpdate
$plan = Get-Content -LiteralPath $PlanJson -Raw | ConvertFrom-Json
Assert ($plan.repository -eq $repository) 'Update plan omitted official source'
Assert (-not (Test-Path -LiteralPath $stateFile)) 'Preview saved state'
$env:GUFO_INSTALLER_EVENTS = '1'
$line = (Write-InstallerPhase 'build' 6>&1 | Out-String).Trim()
Assert ($line.StartsWith('GUFO_EVENT ')) 'Missing event prefix'
$event = $line.Substring(11) | ConvertFrom-Json
Assert ($event.schema -eq 1 -and $event.phase -eq 'build') 'Invalid event'
''')
        self.assert_generated_plans()

    def test_reused_vcpkg_fetches_a_new_manifest_baseline(self):
        self.run_ps(r'''
$git = (Get-Command git.exe).Source
$vcpkgPath = Join-Path $root 'vcpkg'
Invoke-SetupCommand $git @('init', '-b', 'main', $vcpkgPath)
New-Item -ItemType Directory -Path $engineRoot | Out-Null
$revision = '0123456789012345678901234567890123456789'
Set-Content -LiteralPath (Join-Path $engineRoot 'vcpkg.json') -Value ('{"builtin-baseline":"' + $revision + '"}')
Set-Content -LiteralPath (Join-Path $vcpkgPath 'vcpkg.exe') -Value 'fixture'
$calls = [Collections.Generic.List[object]]::new()
function Invoke-SetupCommand($File, $Arguments) { $calls.Add(@($Arguments)) }
$found = Initialize-SetupVcpkg $git $vcpkgPath
Assert ($found -eq $vcpkgPath) 'Reused vcpkg path changed'
Assert ($calls.Count -eq 1 -and ($calls[0] -join '|') -eq "-C|$vcpkgPath|fetch|origin|$revision") 'New baseline was not fetched'
''')

    def test_vcpkg_refreshes_database_for_override_newer_than_baseline(self):
        self.run_ps(r'''
$git = (Get-Command git.exe).Source
$origin = Join-Path $root 'registry origin'
$vcpkgPath = Join-Path $root 'vcpkg'
Invoke-SetupCommand $git @('init', '-b', 'main', $origin)
New-Item -ItemType Directory -Path (Join-Path $origin 'versions/c-') -Force | Out-Null
Set-Content -LiteralPath (Join-Path $origin 'versions/c-/curl.json') -Value '{"versions":[{"version":"8.22.0","port-version":0}]}'
Set-Content -LiteralPath (Join-Path $origin '.gitignore') -Value "vcpkg.exe`nbootstrapped"
Set-Content -LiteralPath (Join-Path $origin 'bootstrap-vcpkg.bat') -Value "@echo off`r`necho refreshed> `"%~dp0bootstrapped`""
Invoke-SetupCommand $git @('-C', $origin, 'add', '.')
Invoke-SetupCommand $git @('-C', $origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'baseline')
$revision = & $git -C $origin rev-parse HEAD
Invoke-SetupCommand $git @('clone', $origin, $vcpkgPath)
Set-Content -LiteralPath (Join-Path $vcpkgPath 'vcpkg.exe') -Value 'fixture'
Set-Content -LiteralPath (Join-Path $origin 'versions/c-/curl.json') -Value '{"versions":[{"version":"8.23.0","port-version":0}]}'
Invoke-SetupCommand $git @('-C', $origin, 'add', '.')
Invoke-SetupCommand $git @('-C', $origin, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'new curl')
$latest = & $git -C $origin rev-parse HEAD
New-Item -ItemType Directory -Path $engineRoot | Out-Null
$manifest = '{"builtin-baseline":"' + $revision + '","overrides":[{"name":"curl","version":"8.23.0"}]}'
Set-Content -LiteralPath (Join-Path $engineRoot 'vcpkg.json') -Value $manifest
# Even fetching the new commit is insufficient: the checked-out database is old.
Invoke-SetupCommand $git @('-C', $vcpkgPath, 'fetch', 'origin')
Set-Content -LiteralPath (Join-Path $vcpkgPath 'local.txt') -Value 'preserve me'
Reject { Initialize-SetupVcpkg $git $vcpkgPath } '*Local changes*'
Assert ((& $git -C $vcpkgPath rev-parse HEAD) -eq $revision) 'Dirty checkout was moved'
Remove-Item -LiteralPath (Join-Path $vcpkgPath 'local.txt')
$found = Initialize-SetupVcpkg $git $vcpkgPath
Assert ($found -eq $vcpkgPath) 'Reused vcpkg path changed'
Assert ((& $git -C $vcpkgPath rev-parse HEAD) -eq $latest) 'Version database was not refreshed'
Assert (Test-Path -LiteralPath (Join-Path $vcpkgPath 'bootstrapped')) 'Updated tool was not bootstrapped'
Assert ((Get-Content -LiteralPath (Join-Path $engineRoot 'vcpkg.json')) -eq $manifest) 'Gufo manifest was changed'
Remove-Item -LiteralPath (Join-Path $vcpkgPath 'bootstrapped')
$null = Initialize-SetupVcpkg $git $vcpkgPath
Assert (-not (Test-Path -LiteralPath (Join-Path $vcpkgPath 'bootstrapped'))) 'Unchanged registry was bootstrapped again'
''')

    def test_build_wrapper_selects_one_cmake_when_multiple_are_on_path(self):
        source = self.root / "upstream & source"
        scripts = source / "tools/windows"
        scripts.mkdir(parents=True)
        (source / "CMakePresets.json").write_text('{}')
        patch_log = source / "patch-path.txt"
        (scripts / "patch_sdk_math.py").write_text(
            "import os, sys\nfrom pathlib import Path\n"
            "assert os.environ['ROCM_PATH'] == sys.argv[1]\n"
            "assert os.environ['HIP_DEVICE_LIB_PATH'] == sys.argv[1] + '/lib/llvm/amdgcn/bitcode'\n"
            f"Path({str(patch_log)!r}).write_text(sys.argv[1])\n", encoding="utf-8")
        recorder = source / "record.py"
        recorder.write_text("import json, sys\nfrom pathlib import Path\n"
                            "with Path('calls.jsonl').open('a') as f: f.write(json.dumps(sys.argv[1:])+'\\n')\n"
                            "Path('build/windows-release').mkdir(parents=True, exist_ok=True)\n"
                            "Path('build/windows-release/gufo.exe').touch()\n", encoding="utf-8")
        dependencies = source / "build/windows-release/vcpkg_installed/x64-windows-release/bin"
        dependencies.mkdir(parents=True)
        (dependencies / "test.dll").write_bytes(b"runtime")
        (source / "build/windows-release/CMakeCache.txt").write_text('')
        vcvars = source / "VC/Auxiliary/Build/vcvars64.bat"
        vcvars.parent.mkdir(parents=True)
        vcvars.write_text('@echo off\nset "VCToolsRedistDir="\nexit /b 0\n')
        cmake = source / "cmake.cmd"
        cmake.write_text(f'@echo off\n"{sys.executable}" "{recorder}" %*\nexit /b %errorlevel%\n')
        self.run_ps(
            "function Get-Command { param($Name, $CommandType, $ErrorAction)\n"
            f"  if ($Name -eq 'cmake.exe') {{ [pscustomobject]@{{Source={quote(cmake)}}}; [pscustomobject]@{{Source='wrong second cmake'}} }}\n"
            "  else { [pscustomobject]@{Source=$Name} }\n}\n"
            f"& {quote(ROOT / 'tools/windows/build.ps1')} -GufoPath {quote(source)} "
            f"-VisualStudio {quote(source)} "
            f"-Rocm {quote(self.root)} -Vcpkg {quote(self.root)} -Ninja {quote(sys.executable)} -Python {quote(sys.executable)}\n"
            "Assert ($LASTEXITCODE -eq 0) 'Build wrapper failed'\n")
        calls = [json.loads(line) for line in (source / "calls.jsonl").read_text().splitlines()]
        self.assertEqual(calls[0][:2], ["--preset", "windows-release"])
        self.assertIn("-DGUFO_EXTENSION_DIRS=", calls[0])
        self.assertEqual(Path(patch_log.read_text()), self.root)
        self.assertNotIn('\\', patch_log.read_text())
        self.assertEqual((source / "build/windows-release/test.dll").read_bytes(), b"runtime")

    def test_build_wrapper_cleans_stale_loom_build_on_hrx_revision_change(self):
        old_rev = "0cd370f2baaa0cfef47cc23007f1a109906f8a52"
        new_rev = "e2c41a720363911c04606ce0f4417e2d55630352"
        recorder = self.root / "record.py"
        recorder.write_text(
            "import json, os, sys\nfrom pathlib import Path\n"
            "if '--build' not in sys.argv:\n"
            "    Path('loom-before-cmake.json').write_text(json.dumps({\n"
            "        'stale_exists': Path('build/windows-release/loom/b/stale.obj').exists(),\n"
            "        'keep_exists': Path('build/windows-release/loom/b/keep.obj').exists(),\n"
            "        'cache_exists': Path('build/windows-release/CMakeCache.txt').exists(),\n"
            "    }))\n"
            "else:\n"
            "    if os.environ.get('TEST_CREATE_LOOM_BUILD', '1') == '1':\n"
            "        Path('build/windows-release/loom/b').mkdir(parents=True, exist_ok=True)\n"
            "    Path('build/windows-release/gufo.exe').touch()\n",
            encoding="utf-8",
        )
        self.run_ps(
            f"$oldRev = {quote(old_rev)}\n"
            f"$newRev = {quote(new_rev)}\n"
            f"$buildScript = {quote(ROOT / 'tools/windows/build.ps1')}\n"
            f"$pythonExe = {quote(sys.executable)}\n"
            f"$recorder = {quote(recorder)}\n" + r'''
$source = Join-Path $root 'upstream & loom'
New-Item -ItemType Directory -Path (Join-Path $source 'tools/windows'), (Join-Path $source 'src/models/loom'), (Join-Path $source 'VC/Auxiliary/Build'), (Join-Path $source 'build/windows-release/vcpkg_installed/x64-windows-release/bin') -Force | Out-Null
Set-Content -LiteralPath (Join-Path $source 'CMakePresets.json') -Value '{}'
Set-Content -LiteralPath (Join-Path $source 'tools/windows/patch_sdk_math.py') -Value 'import sys'
$runtimeCmake = Join-Path $source 'src/models/loom/runtime.cmake'
Set-Content -LiteralPath $runtimeCmake -Value "set(GUFO_LOOM_HRX_REVISION $newRev)"
Set-Content -LiteralPath (Join-Path $source 'VC/Auxiliary/Build/vcvars64.bat') -Value "@echo off`r`nset `"VCToolsRedistDir=`"`r`nexit /b 0"
$cmake = Join-Path $source 'cmake.cmd'
Set-Content -LiteralPath $cmake -Value "@echo off`r`n`"$pythonExe`" `"$recorder`" %*`r`nexit /b %errorlevel%"
$buildDir = Join-Path $source 'build/windows-release'
Set-Content -LiteralPath (Join-Path $buildDir 'CMakeCache.txt') -Value '# outer build cache'
$loom = Join-Path $buildDir 'loom'
$urlInfo = Join-Path $loom 'src/gufo_loom_runtime-stamp/gufo_loom_runtime-urlinfo.txt'
$stamp = Join-Path $loom '.gufo-gui-hrx-revision'
function Get-Command { param($Name, $CommandType, $ErrorAction)
  if ($Name -eq 'cmake.exe') { [pscustomobject]@{Source=$cmake} }
  else { [pscustomobject]@{Source=$Name} }
}
function Invoke-TestBuild {
  & $buildScript -GufoPath $source -VisualStudio $source -Rocm $root -Vcpkg $root -Ninja $pythonExe -Python $pythonExe
  Assert ($LASTEXITCODE -eq 0) 'Build wrapper failed'
  return (Get-Content -LiteralPath (Join-Path $source 'loom-before-cmake.json') -Raw | ConvertFrom-Json)
}

# 1. Pre-existing v0.2.0 build detected via ExternalProject urlinfo.txt -> cleaned.
New-Item -ItemType Directory -Path (Join-Path $loom 'b'), (Split-Path $urlInfo) -Force | Out-Null
Set-Content -LiteralPath (Join-Path $loom 'b/stale.obj') -Value 'old'
Set-Content -LiteralPath $urlInfo -Value "url(s)=https://github.com/ROCm/hrx-system/archive/$oldRev.tar.gz"
$seen = Invoke-TestBuild
Assert (-not $seen.stale_exists) 'Stale Loom build was not cleaned on urlinfo mismatch'
Assert $seen.cache_exists 'Outer build cache was unexpectedly removed'
Assert (((Get-Content -LiteralPath $stamp -Raw).Trim()) -eq $newRev) 'Target HRX revision was not recorded'

# 2. Matching revision -> preserved for incremental rebuild.
Set-Content -LiteralPath (Join-Path $loom 'b/keep.obj') -Value 'keep'
New-Item -ItemType Directory -Path (Split-Path $urlInfo) -Force | Out-Null
Set-Content -LiteralPath $urlInfo -Value "url(s)=https://github.com/ROCm/hrx-system/archive/$newRev.tar.gz"
$seen = Invoke-TestBuild
Assert $seen.keep_exists 'Matching Loom build was unnecessarily cleaned'

# 3. Interrupted build on target revision (no stamp yet, only target archive) -> preserved.
Remove-Item -LiteralPath $stamp
Set-Content -LiteralPath (Join-Path $loom "src/$newRev.tar.gz") -Value 'new'
$seen = Invoke-TestBuild
Assert $seen.keep_exists 'Interrupted build on target revision was unnecessarily cleaned'

# 4. Retry after failed prior upgrade (urlinfo already updated, old archive still in loom/src) -> cleaned.
Remove-Item -LiteralPath $stamp
Set-Content -LiteralPath (Join-Path $loom 'b/stale.obj') -Value 'old'
Set-Content -LiteralPath (Join-Path $loom "src/$oldRev.tar.gz") -Value 'old'
$seen = Invoke-TestBuild
Assert (-not $seen.stale_exists) 'Failed prior upgrade with leftover archive was not cleaned'
Assert (((Get-Content -LiteralPath $stamp -Raw).Trim()) -eq $newRev) 'Target HRX revision was not recorded after archive cleanup'

# 5. Recorded stamp mismatch (even without urlinfo.txt) -> cleaned.
Set-Content -LiteralPath (Join-Path $loom 'b/stale.obj') -Value 'old'
Set-Content -LiteralPath $stamp -Value $oldRev
$seen = Invoke-TestBuild
Assert (-not $seen.stale_exists) 'Stale Loom build was not cleaned on stamp mismatch'

# 6. No-op when loom/b is absent (e.g. pkg-config or excluded extension) or runtime.cmake is absent.
Remove-Item -LiteralPath $loom -Recurse -Force
$env:TEST_CREATE_LOOM_BUILD = '0'
try {
  $null = Invoke-TestBuild
  Assert (-not (Test-Path -LiteralPath $loom)) 'Loom directory was created when loom/b was not built'
  Remove-Item -LiteralPath $runtimeCmake
  $null = Invoke-TestBuild
} finally {
  Remove-Item Env:TEST_CREATE_LOOM_BUILD -ErrorAction SilentlyContinue
}
'''
        )

    def test_runtime_staging_matches_selected_visual_studio_openmp(self):
        self.run_ps(f"$stage = {quote(ROOT / 'tools/windows/stage-runtime.ps1')}\n" + r'''
$build = Join-Path $root 'engine build'
$dependencies = Join-Path $build 'vcpkg_installed/x64-windows-release/bin'
New-Item -ItemType Directory -Path $dependencies -Force | Out-Null
Set-Content -LiteralPath (Join-Path $dependencies 'icu.dll') -Value 'icu runtime'
$vs = Join-Path $root 'VS'
$env:VCToolsRedistDir = Join-Path $vs 'VC/Redist/MSVC/14.51.1'
$crt = Join-Path $env:VCToolsRedistDir 'x64/Microsoft.VC145.CRT'
$omp = Join-Path $env:VCToolsRedistDir 'debug_nonredist/x64/Microsoft.VC145.OpenMP.LLVM'
New-Item -ItemType Directory -Path $crt, $omp -Force | Out-Null
Set-Content -LiteralPath (Join-Path $crt 'msvcp140.dll') -Value 'CRT runtime'
Set-Content -LiteralPath (Join-Path $omp 'libomp140.x86_64.dll') -Value 'matching OpenMP runtime'
$library = (Join-Path $vs 'VC/Tools/MSVC/14.51.2/lib/x64/libomp.lib').Replace('\', '/')
Set-Content -LiteralPath (Join-Path $build 'CMakeCache.txt') -Value "OpenMP_libomp_LIBRARY:FILEPATH=$library"
& $stage -BuildPath $build
Assert ((Get-Content -LiteralPath (Join-Path $build 'icu.dll')) -eq 'icu runtime') 'vcpkg DLL missing'
Assert ((Get-Content -LiteralPath (Join-Path $build 'msvcp140.dll')) -eq 'CRT runtime') 'CRT missing'
Assert ((Get-Content -LiteralPath (Join-Path $build 'libomp140.x86_64.dll')) -eq 'matching OpenMP runtime') 'Wrong OpenMP DLL'
''')

    def test_all_entrypoints_work_from_other_directory_and_forward_quoted_paths(self):
        for batch_name, script_name, option in (("launch-gui.bat", "gui.ps1", "Config"),):
            with self.subTest(batch=batch_name):
                checkout = self.root / batch_name
                script = checkout / "tools/windows" / script_name
                script.parent.mkdir(parents=True)
                script.write_text(f'param([string]${option})\nWrite-Output "VALUE=${option}"\nexit 0\n')
                batch = checkout / batch_name
                shutil.copy2(ROOT / batch_name, batch)
                selected = self.root / "selected & path"
                command = f'"{os.environ["COMSPEC"]}" /d /s /c ""{batch}" -{option} "{selected}""'
                result = subprocess.run(command, cwd=self.root, env=self.environment,
                                        capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertIn(f"VALUE={selected}", result.stdout)

    def test_gui_launcher_update_flag_and_reexec_on_exit_42(self):
        checkout = self.root / "gui launcher"
        (checkout / "tools/windows").mkdir(parents=True)
        (checkout / "tools/installer").mkdir(parents=True)
        (checkout / "tools/gui").mkdir(parents=True)
        for pkg in ("tools", "tools/installer", "tools/gui"):
            (checkout / pkg / "__init__.py").write_text("", encoding="utf-8")
        shutil.copy2(ROOT / "tools/windows/gui.ps1", checkout / "tools/windows/gui.ps1")

        # 1. -UpdateGui invokes stdlib tools/installer/main.py without touching build/gui-env.
        update_log = checkout / "update-args.json"
        (checkout / "tools/installer/main.py").write_text(
            "import json, sys\nfrom pathlib import Path\n"
            f"Path({str(update_log)!r}).write_text(json.dumps(sys.argv[1:]), encoding='utf-8')\n",
            encoding="utf-8",
        )
        shell = shutil.which("powershell.exe") or shutil.which("pwsh.exe")
        result = subprocess.run(
            [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
             str(checkout / "tools/windows/gui.ps1"), "-UpdateGui", "-Yes", "-Python", sys.executable],
            cwd=checkout, env=self.environment, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(json.loads(update_log.read_text(encoding="utf-8")), ["--action", "update-gui", "--yes"])
        self.assertFalse((checkout / "build/gui-env").exists())

        # 2. Exit code 42 re-invokes the updated gui.ps1 from disk with -NoBrowser -SingleRun.
        venv_dir = checkout / "build/gui-env"
        subprocess.run([sys.executable, "-m", "venv", "--without-pip", str(venv_dir)],
                       check=True, capture_output=True, timeout=30)
        site_packages = venv_dir / "Lib/site-packages"
        (site_packages / "flask.py").write_text("", encoding="utf-8")
        (site_packages / "waitress.py").write_text("", encoding="utf-8")
        req = checkout / "tools/gui/requirements.txt"
        req.write_text("# test\n", encoding="utf-8")
        import hashlib
        (venv_dir / "gufo-requirements.sha256").write_text(
            hashlib.sha256(req.read_bytes()).hexdigest().upper(), encoding="utf-8",
        )
        relaunch_log = checkout / "relaunch.txt"
        replacement_gui = (
            "param([int]$Port, [string]$Config, [switch]$NoBrowser, [switch]$SingleRun, [string]$Python)\n"
            f"Set-Content -LiteralPath {quote(relaunch_log)} -Value \"UPDATED|$Port|$Config|$NoBrowser|$SingleRun|$Python\"\n"
            "exit 0\n"
        )
        (checkout / "tools/gui/server.py").write_text(
            "import os, sys\nfrom pathlib import Path\n"
            "assert os.environ.get('GUFO_LAUNCHER_MANAGED') == '1'\n"
            f"Path({str(checkout / 'tools/windows/gui.ps1')!r}).write_text({replacement_gui!r}, encoding='utf-8')\n"
            "sys.exit(42)\n",
            encoding="utf-8",
        )
        result = subprocess.run(
            [shell, "-NoProfile", "-ExecutionPolicy", "Bypass", "-File",
             str(checkout / "tools/windows/gui.ps1"), "-Port", "8095", "-Config", str(checkout / "cfg.json"), "-NoBrowser"],
            cwd=checkout, env=self.environment, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(
            relaunch_log.read_text(encoding="utf-8").strip(),
            f"UPDATED|8095|{checkout / 'cfg.json'}|True|True|",
        )

    def test_repo_and_branch_validators_match_shared_parity_vectors(self):
        vectors_path = ROOT / "tests/tools/installer_vectors.json"
        self.run_ps(
            f"$vectors = Get-Content -LiteralPath {quote(vectors_path)} -Raw | ConvertFrom-Json\n"
            + r'''
foreach ($entry in $vectors.repositories.valid) {
  $slug = Get-GitHubRepoSlug $entry.url
  Assert ($slug -eq $entry.slug) "Repo slug mismatch for $($entry.url): got '$slug', expected '$($entry.slug)'"
  Assert (Test-GufoRepoUrl $entry.url) "Expected valid repo URL: $($entry.url)"
  $official = Test-OfficialGufoRepo $entry.url
  Assert ($official -eq [bool]$entry.official) "Official check mismatch for $($entry.url): got $official"
}
Assert (-not (Test-GufoRepoUrl '')) 'Empty repo URL must be rejected'
foreach ($url in $vectors.repositories.invalid) {
  Assert (-not (Test-GufoRepoUrl $url)) "Expected invalid repo URL: $url"
  Assert (-not (Test-OfficialGufoRepo $url)) "Invalid repo URL must not be official: $url"
}
foreach ($branch in $vectors.branches.valid) {
  Assert (Test-GufoBranchName $branch) "Expected valid branch: $branch"
}
Assert (-not (Test-GufoBranchName '')) 'Empty branch must be rejected'
foreach ($branch in $vectors.branches.invalid) {
  Assert (-not (Test-GufoBranchName $branch)) "Expected invalid branch: $branch"
}
''')
