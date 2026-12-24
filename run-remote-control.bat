@echo off
setlocal

cd /d "%~dp0"

title Naukri Remote Control
echo ==========================================
echo Naukri Remote Control (phone start/stop)
echo ==========================================
echo.
echo Keep this window open. Closing it stops remote control
echo (and any run started from the phone).
echo PIN: config\remote-control.json   Logs: logs\remote\
echo.

node scripts\remote\remote-control-server.js

echo.
echo Remote control server stopped.
pause
