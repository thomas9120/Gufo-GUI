# Start the local web launcher (and built-in Setup view). The first run creates an isolated venv.
param(
  [int]$Port = 8090,
  [string]$Config = "",
  [switch]$NoBrowser,
  [switch]$OpenSetup,
  [switch]$UpdateGui,
  [switch]$Yes,
  [string]$Python = "python",
  [switch]$PrepareOnly,
  [switch]$SingleRun
)
$ErrorActionPreference = "Stop"
$explicitPython = $PSBoundParameters.ContainsKey("Python")
$root = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$environment = Join-Path $root "build\gui-env"
$venvPython = Join-Path $environment "Scripts\python.exe"
$requirements = Join-Path $root "tools\gui\requirements.txt"
$stamp = Join-Path $environment "gufo-requirements.sha256"

function Test-UsablePython([string]$Candidate) {
  if (-not $Candidate) { return $false }
  $cmd = Get-Command $Candidate -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $cmd -or $cmd.Source -match '\\WindowsApps\\python[0-9.]*\.exe$') { return $false }
  & $cmd.Source -I -c "import struct,sys; assert sys.version_info >= (3,10) and struct.calcsize('P') == 8" 2>$null | Out-Null
  return $LASTEXITCODE -eq 0
}

function Resolve-BootstrapPython {
  param([switch]$AllowInstall)
  $candidate = $Python
  if ($candidate -eq "python") {
    $stateFile = Join-Path $root "build\windows-setup.json"
    if (Test-Path -LiteralPath $stateFile) {
      try {
        $saved = Get-Content -LiteralPath $stateFile -Raw | ConvertFrom-Json
        if ($saved.Python -and (Test-Path -LiteralPath $saved.Python)) { $candidate = $saved.Python }
      } catch { }
    }
    if (-not (Test-UsablePython $candidate) -and $AllowInstall) {
      . "$root\tools\windows\setup.ps1"
      $tools = Get-SetupTools
      if (-not $tools.Python) {
        Write-Host "Gufo needs 64-bit Python 3.10+. Install the pinned Python package with WinGet? [y/N]"
        if ((Read-Host) -notmatch '^(y|yes)$') { exit 2 }
        Install-SetupPackage "Python"
        $tools = Get-SetupTools
        if (-not $tools.Python) { throw "Python is still unavailable. Finish installation/restart, then rerun this launcher." }
      }
      $candidate = $tools.Python
    }
  }
  return $candidate
}

if ($UpdateGui) {
  $Python = Resolve-BootstrapPython -AllowInstall
  $env:PYTHONPATH = if ($env:PYTHONPATH) { "$root;$env:PYTHONPATH" } else { $root }
  $updateArgs = @("-m", "tools.installer.main", "--action", "update-gui")
  if ($Yes) { $updateArgs += "--yes" }
  & $Python @updateArgs
  exit $LASTEXITCODE
}

if (-not (Test-Path -LiteralPath $venvPython)) {
  $Python = Resolve-BootstrapPython -AllowInstall:(-not $PrepareOnly)
  Write-Host "Creating the Gufo launcher environment (Python 3.10+ required)..."
  & $Python -I -c "import struct,sys; assert sys.version_info >= (3,10) and struct.calcsize('P') == 8, '64-bit Python 3.10+ is required'"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  & $Python -m venv $environment
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

function Ensure-GuiDependencies {
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $requirements).Hash
  $installedHash = if (Test-Path -LiteralPath $stamp) { [string](Get-Content -LiteralPath $stamp -Raw) } else { "" }
  $dependenciesReady = $false
  if ($installedHash.Trim() -eq $hash) {
    & $venvPython -c "import flask, waitress"
    $dependenciesReady = $LASTEXITCODE -eq 0
  }
  if (-not $dependenciesReady) {
    # A matching stamp does not guarantee that the installed packages are intact.
    if (Test-Path -LiteralPath $stamp) { Remove-Item -LiteralPath $stamp }
    # A cancelled first-time venv creation may leave Python present without pip.
    & $venvPython -m ensurepip --upgrade
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $venvPython -m pip install --force-reinstall -r $requirements
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & $venvPython -c "import flask, waitress"
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    Set-Content -LiteralPath $stamp -Value $hash
  }
}

Ensure-GuiDependencies
if ($PrepareOnly) { exit 0 }

$env:GUFO_LAUNCHER_MANAGED = "1"
$env:PYTHONPATH = if ($env:PYTHONPATH) { "$root;$env:PYTHONPATH" } else { $root }
$arguments = @("-m", "tools.gui.server", "--port", "$Port")
if ($Config) { $arguments += @("--config", $Config) }
if ($NoBrowser) { $arguments += "--no-browser" }
if ($OpenSetup -and -not $NoBrowser) { $arguments += "--open-setup" }
& $venvPython @arguments
$code = $LASTEXITCODE
if ($SingleRun -or $code -ne 42) { exit $code }

$shell = (Get-Process -Id $PID).Path
while ($code -eq 42) {
  Write-Host "Gufo-GUI updated. Refreshing dependencies and restarting launcher..."
  $relaunchArgs = @("-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $root "tools\windows\gui.ps1"),
    "-Port", "$Port", "-NoBrowser", "-SingleRun")
  if ($Config) { $relaunchArgs += @("-Config", $Config) }
  if ($explicitPython) { $relaunchArgs += @("-Python", $Python) }
  & $shell @relaunchArgs
  $code = $LASTEXITCODE
}
exit $code
