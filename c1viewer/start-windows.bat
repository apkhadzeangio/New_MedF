@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================================
echo   1C-to-1R — კლინიკური ვებ-ეკრანი (READ-ONLY რეჟიმი)
echo ============================================================

where node >nul 2>nul
if %ERRORLEVEL% neq 0 (
  echo [შეცდომა] Node.js ვერ მოიძებნა!
  echo გთხოვთ დააყენოთ Node.js LTS ^(v22.6+ ან v24^) საიტიდან: https://nodejs.org/
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo [1/3] შეიქმნა .env ფაილი. ახლა გაიხსნება Notepad:
  echo       შეავსეთ ODATA_URL, ODATA_USER და ODATA_PASSWORD, შეინახეთ ფაილი და დახურეთ Notepad.
  notepad ".env"
)

if not exist "node_modules" (
  echo.
  echo [2/3] მიმდინარეობს ბიბლიოთეკების დაყენება ^(npm install^)...
  call npm install
  if %ERRORLEVEL% neq 0 (
    echo [შეცდომა] npm install ვერ დასრულდა.
    pause
    exit /b 1
  )
)

echo.
echo [3/3] მიმდინარეობს ვებ-ეკრანის აწყობა და სერვერის ჩართვა...
call npm run build
if %ERRORLEVEL% neq 0 (
  echo [შეცდომა] npm run build ვერ დასრულდა.
  pause
  exit /b 1
)

echo.
echo სერვერი ირთვება მისამართზე: http://127.0.0.1:3001
echo ^(პირველ ჩართვაზე ცნობარების ჩატვირთვას სჭირდება ~15-25 წამი^)
start "" "http://127.0.0.1:3001"
call npm --workspace @1c-to-1r/bff run start
pause
