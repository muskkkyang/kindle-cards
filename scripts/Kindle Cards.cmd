@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0install-desktop.ps1" %*
if errorlevel 1 pause
