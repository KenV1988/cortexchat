@echo off
setlocal enableextensions
title CortexChat installation check
rem Checks an installed CortexChat WITHOUT touching your own data: everything
rem runs in a temporary profile that is deleted afterwards. Installs,
rem uninstalls and downloads nothing, needs no administrator rights.
rem Reports: Desktop\CortexChat-check\cortexchat-check.txt and .json
rem "-ExecutionPolicy Bypass" applies to this one run only.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-cortexchat.ps1" %*
echo.
pause
