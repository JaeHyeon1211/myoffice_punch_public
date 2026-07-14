@echo off
setlocal
set PROFILE_DIR=%~dp0.user-data\chrome-profile
echo This will delete the automation Chrome profile:
echo %PROFILE_DIR%
echo.
choice /C YN /N /M "Reset profile? [Y/N] "
if errorlevel 2 (
  echo Cancelled.
  exit /b 1
)
if exist "%PROFILE_DIR%" (
  rmdir /s /q "%PROFILE_DIR%"
  echo Profile reset complete.
) else (
  echo Profile directory does not exist.
)
endlocal
