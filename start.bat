@echo off
setlocal EnableDelayedExpansion
rem Starts the karaoke server (if not running) and opens the app in a new Floorp window.
cd /d "%~dp0"
set "PORT=8888"
set "URL=http://127.0.0.1:%PORT%"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

curl.exe -fs "%URL%/api/health" >nul 2>nul
if not errorlevel 1 goto open
if not exist data mkdir data
start "Karaoke server" /min cmd /c "node server.mjs > data\server.log 2>&1"
set /a tries=0
:wait
timeout /t 1 /nobreak >nul
curl.exe -fs "%URL%/api/health" >nul 2>nul
if not errorlevel 1 goto open
set /a tries+=1
if !tries! lss 20 goto wait
echo The server did not start. See data\server.log
pause
exit /b 1

:open
set "FLOORP="
for %%P in (
  "%ProgramFiles%\Ablaze Floorp\floorp.exe"
  "%ProgramFiles(x86)%\Ablaze Floorp\floorp.exe"
  "%LocalAppData%\Ablaze Floorp\floorp.exe"
  "%LocalAppData%\Programs\Ablaze Floorp\floorp.exe"
  "%ProgramFiles%\Floorp\floorp.exe"
) do if not defined FLOORP if exist "%%~P" set "FLOORP=%%~P"
if not defined FLOORP for /f "delims=" %%F in ('where floorp 2^>nul') do if not defined FLOORP set "FLOORP=%%F"

if defined FLOORP (
  start "" "%FLOORP%" -new-window "%URL%"
) else (
  echo Floorp not found - opening your default browser instead.
  start "" "%URL%"
)
endlocal
