@echo off
setlocal enableextensions
title cortexchat diagnostics
rem Detects hardware, Ollama and installed models, runs one short benchmark and
rem writes cortexchat-diagnostics.txt / .json next to this file.
rem Needs no administrator rights, downloads nothing, changes no setting.
rem "-ExecutionPolicy Bypass" applies to this one run only.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0cortexchat-diagnostics.ps1" -OutDir "%~dp0." %*
echo.
pause
