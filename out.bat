@echo off
setlocal
if not defined PW_CHANNEL set PW_CHANNEL=chrome
if not defined HEADLESS set HEADLESS=0
if not defined NAV_TIMEOUT set NAV_TIMEOUT=3000
if not defined OTP_WAIT set OTP_WAIT=120000
if not defined OTP_SOURCE set OTP_SOURCE=api
if not defined PERSISTENT_PROFILE set PERSISTENT_PROFILE=1
set PUNCH_MODE=out
node src\punch.js
endlocal
