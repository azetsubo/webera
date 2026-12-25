@echo off
rem webera starter (local only: http://localhost:8270/)
cd /d "%~dp0"
set "NODE=%~dp0.tools\node\node.exe"
if not exist "%NODE%" set "NODE=node"
if not exist "dist\web\index.html" "%NODE%" scripts\build.mjs || goto :error
start "" http://localhost:8270/
"%NODE%" scripts\serve.mjs %*
:error
pause
