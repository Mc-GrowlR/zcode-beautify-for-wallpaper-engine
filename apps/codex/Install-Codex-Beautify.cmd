@echo off
setlocal DisableDelayedExpansion
node "%~dp0register-shortcut.mjs"
set "result=%errorlevel%"
pause
exit /b %result%
