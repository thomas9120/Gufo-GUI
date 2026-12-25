# Build the official checkout using its own toolchain, presets and runtime staging.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$GufoPath,
  [Parameter(Mandatory)][string]$VisualStudio,
  [Parameter(Mandatory)][string]$Rocm,
  [Parameter(Mandatory)][string]$Vcpkg,
  [Parameter(Mandatory)][string]$Ninja,
  [string]$Python = "python",
  [string]$ExtensionDirs = "",
  [ValidateRange(1, 64)][int]$Jobs = 4
)
$ErrorActionPreference = "Stop"
$source = (Resolve-Path -LiteralPath $GufoPath).Path
foreach ($file in @("tools\windows\patch_sdk_math.py", "CMakePresets.json")) {
  if (-not (Test-Path -LiteralPath (Join-Path $source $file))) { throw "Missing upstream file $file in $source. Update official Gufo main first." }
}
# CMake serializes HIP_PATH into generated compiler files; use CMake-safe slashes.
$env:HIP_PATH = (Resolve-Path -LiteralPath $Rocm).Path.Replace('\', '/')
$env:VCPKG_ROOT = (Resolve-Path -LiteralPath $Vcpkg).Path.Replace('\', '/')
$env:ROCM_PATH = $env:HIP_PATH
$env:HIP_DEVICE_LIB_PATH = "$env:HIP_PATH/lib/llvm/amdgcn/bitcode"
# Select this SDK's helper tools and let vcvars find vswhere without a global PATH edit.
$vsInstaller = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer"
$env:PATH = "$vsInstaller;$Rocm\bin;$Rocm\lib\llvm\bin;$env:PATH"
$env:GUFO_VCVARS = Join-Path $VisualStudio "VC\Auxiliary\Build\vcvars64.bat"
if (-not (Test-Path -LiteralPath $env:GUFO_VCVARS)) { throw "Visual Studio C++ x64 tools were not found. Run Install Gufo in launch-gui.bat (Setup tab) or tools\windows\setup.ps1 first." }
$env:GUFO_CMAKE = (Get-Command cmake.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$env:GUFO_NINJA = (Get-Command $Ninja -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$env:GUFO_PYTHON = (Get-Command $Python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$env:GUFO_BUILD_JOBS = "$Jobs"
$env:GUFO_BUILD_DIR = Join-Path $source "build\windows-release"
$env:GUFO_POWERSHELL = (Get-Process -Id $PID).Path
if ($ExtensionDirs) {
  $resolvedExts = @($ExtensionDirs -split ';' | ForEach-Object { $_.Trim() } | Where-Object { $_ } | ForEach-Object { (Resolve-Path -LiteralPath $_).Path.Replace('\', '/') })
  if ($resolvedExts.Count) { $env:GUFO_EXTENSION_DIRS = ($resolvedExts -join ';') }
  else { Remove-Item Env:GUFO_EXTENSION_DIRS -ErrorAction SilentlyContinue }
} else {
  Remove-Item Env:GUFO_EXTENSION_DIRS -ErrorAction SilentlyContinue
}
function Get-GufoLoomHrxRevision([string]$SourcePath) {
  $runtime = Join-Path $SourcePath "src\models\loom\runtime.cmake"
  if (-not (Test-Path -LiteralPath $runtime)) { return "" }
  foreach ($line in (Get-Content -LiteralPath $runtime)) {
    if ($line -match '^\s*set\s*\(\s*GUFO_LOOM_HRX_REVISION\s+"?([A-Za-z0-9._-]+)"?\s*\)') {
      return $Matches[1]
    }
  }
  return ""
}

function Clear-StaleLoomBuild([string]$BuildPath, [string]$TargetRevision) {
  $loomDir = Join-Path $BuildPath "loom"
  if (-not $TargetRevision -or -not (Test-Path -LiteralPath (Join-Path $loomDir "b"))) { return }
  $stampFile = Join-Path $loomDir ".gufo-gui-hrx-revision"
  $urlInfoCandidates = @(
    (Join-Path $loomDir "src\gufo_loom_upstream-stamp\gufo_loom_upstream-urlinfo.txt"),
    (Join-Path $loomDir "src\gufo_loom_runtime-stamp\gufo_loom_runtime-urlinfo.txt")
  )
  $urlInfo = $urlInfoCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  $reason = ""
  $recorded = ""
  if (Test-Path -LiteralPath $stampFile) {
    $recorded = ((Get-Content -LiteralPath $stampFile -ErrorAction SilentlyContinue | Select-Object -First 1) -as [string])
    if ($recorded) { $recorded = $recorded.Trim() }
    if ($recorded -and $recorded -ne $TargetRevision) {
      $reason = "previous revision $recorded != $TargetRevision"
    }
  }
  if (-not $reason -and $urlInfo) {
    foreach ($line in (Get-Content -LiteralPath $urlInfo)) {
      if ($line -match '^url\(s\)=.*/([A-Za-z0-9._-]+)\.tar\.gz\s*$') {
        if ($Matches[1] -ne $TargetRevision) {
          $reason = "cached ExternalProject revision $($Matches[1]) != $TargetRevision"
        }
        break
      }
    }
  }
  if (-not $reason -and $recorded -ne $TargetRevision) {
    $loomSrc = Join-Path $loomDir "src"
    if (Test-Path -LiteralPath $loomSrc) {
      foreach ($archive in (Get-ChildItem -LiteralPath $loomSrc -Filter "*.tar.gz" -File -ErrorAction SilentlyContinue)) {
        $archiveRev = $archive.Name.Substring(0, $archive.Name.Length - 7)
        if ($archiveRev -ne $TargetRevision) {
          $reason = "stale archive $($archive.Name) for target revision $TargetRevision"
          break
        }
      }
    }
  }
  if (-not $reason) { return }
  Write-Host "Cleaning stale Loom runtime build at $loomDir ($reason)..." -ForegroundColor Cyan
  Remove-Item -LiteralPath $loomDir -Recurse -Force
}

function Save-GufoLoomHrxRevision([string]$BuildPath, [string]$TargetRevision) {
  $loomDir = Join-Path $BuildPath "loom"
  if (-not $TargetRevision -or -not (Test-Path -LiteralPath (Join-Path $loomDir "b"))) { return }
  Set-Content -LiteralPath (Join-Path $loomDir ".gufo-gui-hrx-revision") -Value $TargetRevision -Encoding Ascii
}

& $Python (Join-Path $source "tools\windows\patch_sdk_math.py") $env:HIP_PATH
if ($LASTEXITCODE -ne 0) { throw "Upstream's SDK header patch failed (exit $LASTEXITCODE)." }
$loomRevision = Get-GufoLoomHrxRevision $source
Clear-StaleLoomBuild $env:GUFO_BUILD_DIR $loomRevision
Push-Location -LiteralPath $source
try {
  & "$PSScriptRoot\build-upstream.cmd"
  if ($LASTEXITCODE -ne 0) { throw "Official Gufo build failed (exit $LASTEXITCODE). See the compiler output above." }
} finally { Pop-Location }
if (-not (Test-Path -LiteralPath (Join-Path $source "build\windows-release\gufo.exe"))) {
  throw "The build completed without producing build\windows-release\gufo.exe."
}
Save-GufoLoomHrxRevision $env:GUFO_BUILD_DIR $loomRevision
