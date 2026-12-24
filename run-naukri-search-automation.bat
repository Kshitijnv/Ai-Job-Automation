@echo off
setlocal

cd /d "%~dp0"

echo ==========================================
echo Naukri Search ^& Apply Automation
echo ==========================================
echo.
echo Keywords, experience and filters come from:
echo   config\naukri-search.json
echo.
echo Close Edge and do not run apply-naukri-jobs.bat at the same time
echo (both use the same Edge automation profile).
echo.
echo Optional arguments: --dry-run   --limit N   --keyword "Software Engineer"
echo.

node scripts\naukri\naukri-search-agent.js %*

echo.
echo ==========================================
echo Naukri search automation finished.
echo History: output\naukri_search_history.json
echo ==========================================
pause
