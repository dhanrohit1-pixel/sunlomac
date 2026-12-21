@echo off
echo ====================================================================
echo  Installing Visual Studio 2022 C++ Build Tools (MSVC + Windows SDK)
echo ====================================================================
echo.
echo This will request Administrator privileges to install the Microsoft
echo C++ compiler (MSVC) required by JUCE 8 for VST3 compilation.
echo.
echo Please click "Yes" when the Windows UAC elevation prompt appears.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~dp0..\vs_BuildTools.exe' -ArgumentList '--add Microsoft.VisualStudio.Workload.VCTools --includeRecommended --passive --norestart' -Verb RunAs -Wait"
echo.
echo ====================================================================
echo Installation process finished! You can now run build-vst3.bat
echo ====================================================================
pause
