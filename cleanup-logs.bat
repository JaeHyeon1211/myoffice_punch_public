@echo off
setlocal
if "%~1"=="" (
  node scripts\cleanup-logs.js --days=30 --dry-run
) else (
  node scripts\cleanup-logs.js %*
)
endlocal
