@echo off
setlocal EnableExtensions
chcp 65001 >nul

title MyOffice Punch Public Setup

echo ==========================================
echo   MyOffice Punch Public 초기 설정 시작
echo ==========================================
echo.

set "MSI=%~dp0node-v22.20.0-x64.msi"
set "NODE_DIR=%ProgramFiles%\nodejs"
set "NODE_EXE=%NODE_DIR%\node.exe"
set "NPM_CMD=%NODE_DIR%\npm.cmd"
set "NPX_CMD=%NODE_DIR%\npx.cmd"

where node >nul 2>nul
if errorlevel 1 (
  if not exist "%MSI%" (
    where winget >nul 2>nul
    if errorlevel 1 (
      echo Node.js가 설치되어 있지 않고 winget도 찾지 못했습니다.
      echo https://nodejs.org 에서 Node.js LTS를 설치한 뒤 다시 실행해 주세요.
      echo.
      pause
      exit /b 1
    )

    echo Node.js가 설치되어 있지 않습니다. winget으로 Node.js LTS 설치를 시작합니다.
    winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
    set "PATH=%PATH%;%NODE_DIR%"
  ) else (
    echo Node.js가 설치되어 있지 않습니다. 포함된 설치 파일로 자동 설치를 시작합니다.
    start /wait "" msiexec /i "%MSI%" /passive /norestart
    set "PATH=%PATH%;%NODE_DIR%"
  )
) else (
  echo Node.js가 이미 설치되어 있습니다.
)

if exist "%NODE_DIR%" set "PATH=%PATH%;%NODE_DIR%"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 실행 파일을 찾지 못했습니다.
  echo 새 명령 프롬프트를 열어서 다시 실행하거나 Node.js 설치 상태를 확인해 주세요.
  pause
  exit /b 1
)

echo Node 버전:
node -v
echo.

echo [1/2] npm 패키지를 설치합니다.
if exist "%NPM_CMD%" (
  call "%NPM_CMD%" install --no-fund --no-audit
) else (
  call npm install --no-fund --no-audit
)
if errorlevel 1 (
  echo npm install 실패
  pause
  exit /b 1
)
echo 완료.
echo.

echo [2/2] Playwright 브라우저를 설치합니다.
if exist "%NPX_CMD%" (
  call "%NPX_CMD%" playwright install
) else (
  call npx playwright install
)
if errorlevel 1 (
  echo Playwright 설치 실패
  pause
  exit /b 1
)
echo 완료.
echo.

if not exist "%~dp0config.json" (
  if exist "%~dp0config.example.json" (
    echo config.json 초안 파일을 생성합니다.
    copy "%~dp0config.example.json" "%~dp0config.json" >nul
    echo config.json을 열어서 개인 계정/OAuth 정보를 입력해 주세요.
    echo.
  )
)

echo 바탕화면 바로가기를 생성합니다.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\create-shortcuts.ps1" -ProjectDir "%~dp0"
echo.

echo ==========================================
echo   초기 설정이 완료되었습니다.
echo.
echo   다음 순서로 개인 설정을 완료하세요.
echo.
echo   1. config.json을 열어서 본인 Google 계정/사이트 정보를 입력
echo   2. Gmail OAuth JSON 자동 입력: import-gmail.bat
echo   3. Gmail API 최초 승인: npm.cmd run auth:gmail
echo   4. 로그인 테스트: profile-login-test.bat
echo   5. 설정 점검: npm.cmd run setup:check
echo.
echo   실제 실행:
echo   - 출근: in.bat
echo   - 퇴근: out.bat
echo   - 디버그 출근: debug-in.bat
echo   - 디버그 퇴근: debug-out.bat
echo ==========================================
echo.
pause
endlocal
