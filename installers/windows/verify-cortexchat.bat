@echo off
setlocal enableextensions
title cortexchat real-runtime verification
rem Checks, with real model calls against the Ollama on this computer, the
rem behaviour cortexchat relies on. Writes cortexchat-verify-report.json next
rem to this file. Downloads nothing, runs one model at a time.
rem Start Ollama first; start cortexchat too if you want the app checked.
node "%~dp0..\..\scripts\verify-runtime.mjs" --app http://localhost:3000 --out "%~dp0cortexchat-verify-report.json" %*
echo.
pause
