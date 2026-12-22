@echo off
setlocal
set "REPO_DIR=%~dp0"
set "REPO_DIR=%REPO_DIR:~0,-1%"
set "MCP_PATH=%REPO_DIR%\chrome-bridge\mcp.js"
set "EXT_DIR=%REPO_DIR%\chrome-extension"

echo === Universal AI Chrome Bridge Setup ===
echo.

node -e "const fs=require('fs'),path=require('path'),os=require('os');const cfgPath=path.join(os.homedir(),'.config','opencode','opencode.json');fs.mkdirSync(path.dirname(cfgPath),{recursive:true});let j={};if(fs.existsSync(cfgPath)){j=JSON.parse(fs.readFileSync(cfgPath,'utf8').replace(/^\uFEFF/,''));}j.mcp=j.mcp||{};j.mcp['chrome-bridge']={type:'local',command:['node',process.argv[1].replace(/\\/g,'/')],enabled:true};fs.writeFileSync(cfgPath,JSON.stringify(j,null,2));console.log('Updated OpenCode config:',cfgPath);" "%MCP_PATH%"

echo.
echo For Claude Code, run:
echo   claude mcp add chrome-bridge -- node "%MCP_PATH%"
echo.
echo Opening Chrome extensions page and extension folder...
echo Turn on Developer mode, click "Load unpacked", and select:
echo   %EXT_DIR%
echo.
start chrome "chrome://extensions"
start explorer "%EXT_DIR%"
pause
