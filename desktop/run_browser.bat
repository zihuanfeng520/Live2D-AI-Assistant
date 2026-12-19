@echo off
chcp 65001 >nul
cd /d "%~dp0"
if exist "dist\HanserAssistant\HanserAssistant.exe" (
    "dist\HanserAssistant\HanserAssistant.exe" --browser
) else (
    python -m app.main --browser
)
pause
