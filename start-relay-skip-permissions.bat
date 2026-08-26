@echo off
title Claude Terminal Relay (SKIP PERMISSIONS)
cd /d "%~dp0relay"
echo.
echo   Skip-permissions mode.
echo.
echo   Claude Code will run with --dangerously-skip-permissions, so whoever
echo   holds the pairing token can run commands on this machine with no
echo   approval prompt. Only use this on a network you trust, and only while
echo   you are watching the session.
echo.
echo   The relay refuses to start this mode without TLS.
echo.
set /p CONFIRM="  Type yes to continue: "
if /i not "%CONFIRM%"=="yes" (
  echo   Cancelled.
  pause
  exit /b 1
)
set RELAY_SHELL=claude
set RELAY_SKIP_PERMISSIONS=true
node dist/server.js
pause
