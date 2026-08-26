@echo off
title Claude Terminal Relay
cd /d "%~dp0relay"
set RELAY_SHELL=claude
node dist/server.js
pause
