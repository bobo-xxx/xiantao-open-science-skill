@echo off
setlocal EnableExtensions DisableDelayedExpansion
rem Run from the extracted connector directory, even after a double-click.
set "ENTRY=%~dp0connector\setup.mjs"
if not exist "%ENTRY%" set "ENTRY=%~dp0setup.mjs"
set "NODE_OPTIONS="
set "NODE_PATH="
set "RUNTIME="
if "%~1"=="" set "XT_PAUSE=1"
:scan
if "%~1"=="" goto standard
if /i "%~1"=="--app-dir" goto custom
shift
goto scan

:standard
if defined LOCALAPPDATA set "APPROOT=%LOCALAPPDATA%\Programs\open-science"
if defined LOCALAPPDATA call :probe
if defined RUNTIME goto run
if defined ProgramW6432 set "APPROOT=%ProgramW6432%\Open-Science"
if defined ProgramW6432 call :probe
if defined RUNTIME goto run
if defined ProgramFiles set "APPROOT=%ProgramFiles%\Open-Science"
if defined ProgramFiles call :probe
goto run

:custom
set "APPROOT=%~2"
if defined APPROOT call :probe

:run
if not defined RUNTIME goto missing
"%RUNTIME%" "%ENTRY%" %*
set "RESULT=%ERRORLEVEL%"
goto finish

:missing
echo Could not find an Open-Science installation with bundled Node.js 22.13 or later and its SDK. 1>&2
echo Run setup.cmd --app-dir "D:\Open-Science" with the folder containing resources. 1>&2
set "RESULT=1"

:finish
if defined XT_PAUSE pause
exit /b %RESULT%

:probe
if not exist "%APPROOT%\resources\node-runtime\node.exe" exit /b
if not exist "%APPROOT%\resources\packages\open-science\index.mjs" exit /b
"%APPROOT%\resources\node-runtime\node.exe" -e "const [m,n]=process.versions.node.split('.').map(Number);process.exit(m>22||(m===22&&n>=13)?0:1)" >nul 2>&1
if not errorlevel 1 set "RUNTIME=%APPROOT%\resources\node-runtime\node.exe"
exit /b
