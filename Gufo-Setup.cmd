@echo off
setlocal
if "%~1"=="" (
  set "GUFO_SETUP_ROOT=%~dp0"
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference = 'Stop'; if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected) { & (Join-Path $env:GUFO_SETUP_ROOT 'tools\installer\bootstrap.ps1') } else { & (Join-Path $env:GUFO_SETUP_ROOT 'tools\windows\gui.ps1') -OpenSetup }; exit $LASTEXITCODE"
) else (
  powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\installer\bootstrap.ps1" %*
)
set "result=%errorlevel%"
if "%result%"=="0" exit /b 0
if "%result%"=="2" exit /b 2
echo.
echo Gufo Setup stopped. Read the message above and run this file again.
if "%~1"=="" pause
exit /b %result%
