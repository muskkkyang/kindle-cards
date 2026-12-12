@echo off
setlocal
"%~dp0runtime\node.exe" "%~dp0desktop.mjs" --portable
if errorlevel 1 pause
