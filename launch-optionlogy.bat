@echo off
title AlphaHedge Launcher

:: Change to the script directory
cd /d "%~dp0"

:: Start the configuration server
echo.
echo ╔════════════════════════════════════════════════╗
echo ║          AlphaHedge - Starting...             ║
echo ╚════════════════════════════════════════════════╝
echo.

node config-server.js

pause
