@echo off
rem Double-click to start OpsPilot in the Windows tray. "OpsPilot.cmd demo" starts the sample workspace.
title OpsPilot
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 goto nonode
echo Getting OpsPilot ready. The first time takes a minute or two.
call npm install --no-audit --no-fund --loglevel=error
if errorlevel 1 goto failed
call npm run build --silent
if errorlevel 1 goto failed
set "SAMPLE="
if /i "%~1"=="demo" set "SAMPLE=-Demo"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0windows\tray.ps1" -Launch %SAMPLE%
if errorlevel 1 goto failed
exit /b 0

:nonode
echo OpsPilot needs Node.js 22.18 or newer. Install it from https://nodejs.org, then open OpsPilot again.
pause
exit /b 1

:failed
echo.
echo OpsPilot could not start. The lines above say why.
pause
exit /b 1
