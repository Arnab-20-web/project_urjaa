@echo off
title Optionlogy Launcher

:: Change to the script directory
cd /d "%~dp0"

:: Start the configuration server
echo.
echo ╔════════════════════════════════════════════════╗
echo ║         OPTIONLOGY - Starting...              ║
echo ╚════════════════════════════════════════════════╝
echo.

node config-server.js

pause
