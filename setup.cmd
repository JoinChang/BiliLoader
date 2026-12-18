@echo off
setlocal
chcp 65001 >nul
echo BiliLoader
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1" "%~1"
set "result=%errorlevel%"
pause
exit /b %result%
