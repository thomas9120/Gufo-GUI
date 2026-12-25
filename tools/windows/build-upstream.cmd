@echo off
rem Environment variables keep tool paths with spaces and ampersands quoted.
setlocal
rem vcvars64 can replace VCPKG_ROOT with Visual Studio's bundled checkout.
set "GUFO_SELECTED_VCPKG=%VCPKG_ROOT%"
set "GUFO_SELECTED_HIP=%HIP_PATH%"
call "%GUFO_VCVARS%" >nul
if errorlevel 1 exit /b %errorlevel%
set "VCPKG_ROOT=%GUFO_SELECTED_VCPKG%"
set "HIP_PATH=%GUFO_SELECTED_HIP%"
rem Cargo repeats this path for each dependency, so keep it short to avoid Windows error 206.
rem Launcher installs do not need the upstream developer warning stream.
rem Re-discover former HTTP dependencies so removed vcpkg paths cannot leak into sdk/profile.cmake.
call "%GUFO_CMAKE%" --preset windows-release -UCURL_DIR -UZLIB_INCLUDE_DIR -UZLIB_LIBRARY_RELEASE -UZLIB_LIBRARY_DEBUG ^
  "-DGUFO_CARGO_TARGET_DIR=%GUFO_BUILD_DIR%\cargo" ^
  "-DCMAKE_MAKE_PROGRAM=%GUFO_NINJA%" "-DXRT_DIR=%XRT_DIR%" -DGUFO_ENABLE_WARNINGS=OFF "-DGUFO_EXTENSION_DIRS=%GUFO_EXTENSION_DIRS%"
if errorlevel 1 exit /b %errorlevel%
call :localize_loom_libdrm
if errorlevel 1 exit /b %errorlevel%
call "%GUFO_CMAKE%" --build --preset windows-release --target gufo --parallel %GUFO_BUILD_JOBS%
if errorlevel 1 exit /b %errorlevel%
"%GUFO_POWERSHELL%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0stage-runtime.ps1" -BuildPath "%GUFO_BUILD_DIR%"
exit /b %errorlevel%

:localize_loom_libdrm
if not exist "tools\ci\loom_libdrm.py" exit /b 0
findstr /C:"gufo_loom_upstream-download" "%GUFO_BUILD_DIR%\build.ninja" >nul 2>&1
if errorlevel 1 exit /b 0
call "%GUFO_CMAKE%" --build --preset windows-release --target loom/src/gufo_loom_upstream-stamp/gufo_loom_upstream-download
if errorlevel 1 exit /b %errorlevel%
if not exist "%GUFO_BUILD_DIR%\loom\s\MODULE.cmake.lock" exit /b 0
findstr /C:"gitlab.freedesktop.org" "%GUFO_BUILD_DIR%\loom\s\MODULE.cmake.lock" >nul 2>&1
if errorlevel 1 exit /b 0
if not defined GUFO_PYTHON set "GUFO_PYTHON=python"
"%GUFO_PYTHON%" "tools\ci\loom_libdrm.py" "%GUFO_BUILD_DIR%\loom\s" "%GUFO_BUILD_DIR%\loom\archives"
exit /b %errorlevel%
