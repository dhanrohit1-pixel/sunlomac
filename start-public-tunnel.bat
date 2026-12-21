@echo off
title Master Streamer - Worldwide Public Tunnel
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-public-tunnel.ps1"
if %errorlevel% neq 0 pause
