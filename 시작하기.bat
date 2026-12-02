@echo off
rem 찜콩을 켜는 파일입니다. 이 파일을 더블클릭하세요. (Windows용)
chcp 65001 >nul
cd /d "%~dp0"
title 찜콩

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [찜콩] Node.js가 설치되어 있지 않습니다.
  echo  https://nodejs.org 에서 LTS 버전을 설치한 뒤 이 파일을 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo.
  echo  [찜콩] Node.js가 오래된 버전입니다. 22.13 이상이 필요합니다.
  echo  https://nodejs.org 에서 최신 LTS 버전을 설치한 뒤 다시 실행해 주세요.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\qrcode" (
  echo.
  echo  [찜콩] 처음 실행입니다. 필요한 파일을 받는 중입니다. 인터넷 연결이 필요하며 1~2분 걸립니다.
  echo.
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo  [찜콩] 필요한 파일을 받지 못했습니다. 인터넷 연결을 확인한 뒤 다시 실행해 주세요.
    echo.
    pause
    exit /b 1
  )
)

if "%PORT%"=="" set PORT=3000
echo.
echo  [찜콩] 서버를 켭니다. 이 검은 창을 닫으면 찜콩이 꺼집니다.
echo  교사 화면: http://localhost:%PORT%/teacher
echo.
if "%NO_OPEN%"=="" start "" /b cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:%PORT%/teacher"
node src/start.js

echo.
echo  [찜콩] 서버가 멈췄습니다. 위에 오류가 보이면 그 내용을 함께 알려 주세요.
pause
