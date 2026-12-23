@echo off
:loop
echo Starting Universal AI Chrome Bridge on http://127.0.0.1:4142 ...
node "%~dp0chrome-bridge\server.js"
echo Bridge exited. Restarting in 2 seconds...
timeout /t 2 /nobreak >nul
goto loop
