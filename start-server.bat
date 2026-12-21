@echo off
setlocal
echo ====================================================================
echo        Starting Master Streamer Live Audio Relay Server
echo ====================================================================
echo.

cd /d "%~dp0server"

node server.js
if %errorlevel% neq 0 (
    echo.
    echo Server exited with error code %errorlevel%.
    pause
)
