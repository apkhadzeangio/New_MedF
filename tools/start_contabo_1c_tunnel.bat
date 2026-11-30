@echo off
chcp 65001 >nul
title ramaz.ge — 1C დაშიფრული გვირაბი (10.10.1.180 -> ramaz.ge)
set KEY_FILE=%USERPROFILE%\.ssh\contabo_1c_tunnel
if not exist "%KEY_FILE%" (
    call "%~dp0connect_1c_to_site.bat"
    exit /b 0
)
echo ====================================================================
echo   1C დაშიფრული გვირაბი აქტიურია: 10.10.1.180:80 ^<--^> ramaz.ge (127.0.0.1:11789)
echo   პაროლის შეყვანა აღარ სჭირდება. დატოვეთ ეს ფანჯარა ჩართული.
echo ====================================================================
:loop
ssh -i "%KEY_FILE%" -o ServerAliveInterval=25 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -N -R 127.0.0.1:11789:10.10.1.180:80 c1tunnel@109.199.115.88
echo კავშირი დროებით გაწყდა — ავტომატური აღდგენა 5 წამში...
timeout /t 5 /nobreak >nul
goto loop
