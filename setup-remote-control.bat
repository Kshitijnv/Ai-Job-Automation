@echo off
setlocal

rem One-time setup for Naukri Remote Control. Run as Administrator.
rem  1. Firewall: allow port 4100 only from Tailscale addresses.
rem  2. Task Scheduler: start run-remote-control.bat when you log on.

net session >nul 2>&1
if errorlevel 1 (
    echo Please right-click this file and choose "Run as administrator".
    pause
    exit /b 1
)

set "TASK_NAME=Naukri Remote Control"
set "LAUNCHER=%~dp0run-remote-control.bat"

echo [1/2] Firewall rule for port 4100 (Tailscale only)...
netsh advfirewall firewall delete rule name="Naukri Remote Control" >nul 2>&1
netsh advfirewall firewall add rule name="Naukri Remote Control" dir=in action=allow protocol=TCP localport=4100 remoteip=100.64.0.0/10 profile=any
if errorlevel 1 goto :fail

echo.
echo [2/2] Auto-start at logon for %USERNAME%...
schtasks /Create /F /TN "%TASK_NAME%" /SC ONLOGON /RU "%USERDOMAIN%\%USERNAME%" /IT /RL LIMITED /TR "\"%LAUNCHER%\""
if errorlevel 1 goto :fail

echo.
echo Done. The server will start each time you log on.
echo To start it right now, run run-remote-control.bat
pause
exit /b 0

:fail
echo.
echo Setup failed - see the message above.
pause
exit /b 1
