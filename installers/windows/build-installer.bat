@echo off
setlocal enableextensions
title CortexChat - build the Windows installer
rem Builds CortexChat-Setup-<version>.exe from this folder (a copy of the
rem CortexChat repository). Needs Node.js 22 LTS or newer (x64) and an
rem internet connection for the first build. No administrator rights and no
rem C++ compiler: the native modules come prebuilt.
rem It does NOT install, uninstall or change CortexChat or its data; run the
rem installer yourself afterwards. Takes 10-30 minutes the first time.
cd /d "%~dp0..\.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found.
  echo Install Node.js 22 LTS from https://nodejs.org/ ^(the default options are fine^),
  echo then open a NEW window and run this file again.
  echo.
  pause
  exit /b 1
)
node scripts\build-desktop.mjs %*
set RESULT=%ERRORLEVEL%
echo.
if "%RESULT%"=="0" (
  echo Done. The installer and SHA256SUMS.txt are in apps\desktop\dist
  explorer "apps\desktop\dist"
) else (
  echo The build stopped. The message above says which step failed.
  echo Common causes: Node.js older than 22, no internet connection, or not enough
  echo free disk space. Fix what the message says and run this file again.
)
echo.
pause
exit /b %RESULT%
