@echo off
setlocal
title Building SUN BHAI VST3 Plugin
echo ====================================================================
echo                 Building SUN BHAI VST3 Plugin
echo      Vintage Studio Broadcaster - Ultra-Low Latency Edition
echo ====================================================================
echo.

cd /d "%~dp0"

echo [1/3] Configuring project with CMake (Visual Studio 2022 x64)...
cmake -B build-vs -G "Visual Studio 17 2022" -A x64 -DFETCHCONTENT_SOURCE_DIR_JUCE="%~dp0build\_deps\juce-src" .
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] CMake configuration failed.
    pause
    exit /b %errorlevel%
)

echo.
echo [2/3] Compiling SUN BHAI VST3 in Release configuration...
cmake --build build-vs --config Release --parallel
if %errorlevel% neq 0 (
    echo.
    echo [ERROR] Compilation failed.
    pause
    exit /b %errorlevel%
)

echo.
echo [3/3] Installing plugin to C:\Program Files\Common Files\VST3\...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "if (!(Test-Path 'C:\Program Files\Common Files\VST3')) { New-Item -ItemType Directory -Force -Path 'C:\Program Files\Common Files\VST3' | Out-Null }; Copy-Item -Recurse -Force 'build-vs\plugin\MasterStreamer_artefacts\Release\VST3\SUN BHAI.vst3' 'C:\Program Files\Common Files\VST3\'; if (Test-Path 'public_tunnel_url.txt') { Copy-Item -Force 'public_tunnel_url.txt' 'C:\Program Files\Common Files\VST3\SUN BHAI.vst3\Contents\x86_64-win\' }"

echo.
echo ====================================================================
echo  SUCCESS! SUN BHAI VST3 installed to:
echo  C:\Program Files\Common Files\VST3\SUN BHAI.vst3
echo.
echo  Rescan plugins in your DAW (FL Studio, Ableton, Reaper) to load it.
echo ====================================================================
pause
