@echo off
cd /d "%~dp0"
echo === Publish started %date% %time% === > publish.log
echo. >> publish.log
if "%GH_TOKEN%"=="" (
  set /p GH_TOKEN=Enter GitHub Personal Access Token:
)
echo Token received, building and publishing... >> publish.log
call npm run release >> publish.log 2>&1
set RC=%errorlevel%
echo. >> publish.log
if %RC%==0 (
  echo [OK] Publish finished. >> publish.log
) else (
  echo [FAILED] code %RC% >> publish.log
)
echo. >> publish.log
type publish.log
echo.
echo ===== DONE (exit code %RC%) =====
echo Window kept open on purpose. Read the text above, or send me publish.log.
cmd /k
