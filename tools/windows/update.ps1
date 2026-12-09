# Fast-forward the configured Gufo engine branch and rebuild; the standalone GUI stays separate.
[CmdletBinding()]
param(
  [string]$GufoPath = "",
  [string]$Rocm = "",
  [string]$Vcpkg = "",
  [string]$Ninja = "",
  [string]$ExtensionDirs = "",
  [switch]$CheckOnly,
  [string]$PlanJson = "",
  [ValidateRange(1, 64)][int]$Jobs = 4,
  [string]$GufoRepo = "",
  [string]$GufoBranch = ""
)
$ErrorActionPreference = "Stop"
. "$PSScriptRoot\setup.ps1" -GufoPath $GufoPath -GufoRepo $GufoRepo -GufoBranch $GufoBranch -Rocm $Rocm -Vcpkg $Vcpkg -ExtensionDirs $ExtensionDirs -Jobs $Jobs -CheckOnly:$CheckOnly -PlanJson $PlanJson

function Invoke-WindowsUpdate {
  Write-InstallerPhase "inspect"
  Resolve-GufoSource
  $tools = Get-SetupTools
  if ($Ninja) { $tools.Ninja = (Get-Command $Ninja -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
  $missing = @(@("Git", "VS", "CMake", "Ninja", "Python", "Rust", "Xrt", "Rocm", "Vcpkg") | Where-Object { -not $tools.$_ })
  if ($missing.Count -or -not (Test-Path -LiteralPath "$($tools.Vcpkg)\vcpkg.exe")) {
    throw "Build prerequisites are missing ($($missing -join ', ')). Run Install Gufo in launch-gui.bat (Setup tab) or tools\windows\setup.ps1 first."
  }
  Assert-EngineStopped
  Assert-GufoSource $tools.Git
  if ($CheckOnly) {
    if ($PlanJson) { Write-SetupPlan $tools @() $PlanJson }
    Write-Host "Preview only; update will fast-forward $repository ($branch), rebuild, and verify GPU startup."
    return
  }
  Write-InstallerPhase "source"
  Write-Host "Updating Gufo ($branch) from $repository at $engineRoot..." -ForegroundColor Cyan
  Invoke-SetupCommand $tools.Git @("-C", $engineRoot, "pull", "--ff-only", "--no-rebase", "--no-autostash", $repository, "refs/heads/$branch")
  Assert-EngineStopped
  Write-InstallerPhase "dependencies"
  $tools.Vcpkg = Initialize-SetupVcpkg $tools.Git $tools.Vcpkg
  Save-SetupTools $tools
  $env:XRT_DIR = $tools.Xrt
  $env:PATH = "$(Split-Path $tools.Rust);$env:PATH"
  $env:PATH = "$(Split-Path $tools.Git);$(Split-Path $tools.CMake);$(Split-Path $tools.Ninja);$(Split-Path $tools.Python);$env:PATH"
  $shell = (Get-Process -Id $PID).Path
  Write-InstallerPhase "build"
  $buildArgs = @("-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "$PSScriptRoot\build.ps1",
    "-GufoPath", $engineRoot, "-VisualStudio", $tools.VS, "-Python", $tools.Python, "-Jobs", "$Jobs", "-Rocm", $tools.Rocm, "-Vcpkg", $tools.Vcpkg, "-Ninja", $tools.Ninja)
  if ($ExtensionDirs) { $buildArgs += @("-ExtensionDirs", $ExtensionDirs) }
  Invoke-SetupCommand $shell $buildArgs
  $engine = Join-Path $engineRoot "build\windows-release\gufo.exe"
  Write-InstallerPhase "verify"
  Invoke-SetupCommand $engine @("--version")
  Invoke-SetupCommand $engine @("diagnose", "--section", "gpu")
  Update-InstalledExtensions $engine $tools
  Write-InstallerPhase "complete"
  Write-Host "`nUpdate complete: $engine" -ForegroundColor Green
  Write-Host "Open launch-gui.bat. Saved presets are preserved."
}

if ($MyInvocation.InvocationName -ne ".") {
  try { Invoke-WindowsUpdate } catch {
    Write-Host "`nUpdate stopped: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
  }
}
