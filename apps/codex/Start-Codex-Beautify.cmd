@echo off
setlocal DisableDelayedExpansion
node "%~dp0dist\cli.js" start --target codex
set "result=%errorlevel%"
if not "%result%"=="0" pause
exit /b %result%
