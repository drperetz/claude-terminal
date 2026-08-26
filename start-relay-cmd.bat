@echo off
title Claude Terminal Relay (CMD Shell)
cd /d "%~dp0relay"
set RELAY_SHELL=cmd
node dist/server.js
pause
