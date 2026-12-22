@echo off
REM === EDIT THESE ===
set UPSTREAM_URL=http://127.0.0.1:31415/v1
set UPSTREAM_KEY=
set PORT=4141
set DEBUG=1
REM ==================
node "%~dp0proxy.js"
pause
