@echo off
REM === EDIT THESE ===
set UPSTREAM_URL=http://localhost:3000/v1
set UPSTREAM_KEY=
set PORT=4141
set DEBUG=1
REM ==================
node "%~dp0proxy.js"
pause
