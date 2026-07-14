@echo off
setlocal EnableExtensions
chcp 65001 >nul

title Import Gmail OAuth Credentials

echo ==========================================
echo   Gmail OAuth 정보 자동 입력
echo ==========================================
echo.
echo Google Cloud에서 다운로드한 OAuth JSON 파일을 찾습니다.
echo.
echo 사용 방법:
echo   1. credentials.json 또는 client_secret_*.json 파일을
echo      이 폴더 또는 다운로드 폴더에 둔 뒤 이 bat 실행
echo   2. 또는 JSON 파일을 이 bat 파일 위로 드래그
echo.

if not exist "%~dp0config.json" (
  if exist "%~dp0config.example.json" (
    echo config.json이 없어 config.example.json에서 생성합니다.
    copy "%~dp0config.example.json" "%~dp0config.json" >nul
    echo.
  )
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js를 찾지 못했습니다. 먼저 setup.bat을 실행해 주세요.
  echo.
  pause
  exit /b 1
)

pushd "%~dp0"
if exist "%ProgramFiles%\nodejs\npm.cmd" (
  call "%ProgramFiles%\nodejs\npm.cmd" run import:gmail -- %*
) else (
  call npm.cmd run import:gmail -- %*
)
set "RESULT=%ERRORLEVEL%"
popd

echo.
if not "%RESULT%"=="0" (
  echo Gmail OAuth 정보 입력에 실패했습니다.
  echo Google Cloud에서 받은 OAuth Client type이 Desktop app인지 확인해 주세요.
  echo.
  pause
  exit /b %RESULT%
)

echo 완료되었습니다.
echo 다음 순서:
echo   1. config.json에서 account.google_email / account.google_password 확인
echo   2. npm.cmd run auth:gmail
echo   3. profile-login-test.bat
echo   4. npm.cmd run setup:check
echo.
pause
endlocal
