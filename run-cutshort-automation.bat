@echo off
cd /d "%~dp0"
echo ==================================================
echo Starting Cutshort Job Automation
echo ==================================================
node scripts\cutshort\cutshort-agent.js %*
pause

