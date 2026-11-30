@echo off
chcp 65001 >nul
title ramaz.ge — დაშიფრული 1C გვირაბი კლინიკიდან Contabo-მდე
set CONTABO_HOST=ramaz.ge
set CONTABO_USER=root
if not "%~1"=="" set CONTABO_USER=%~1
echo ====================================================================
echo   1C დაშიფრული SSH გვირაბი: 10.10.1.180:80 ^<--^> %CONTABO_HOST% (127.0.0.1:11789)
echo   როცა ეს გვირაბი ჩართულია ერთ კლინიკის კომპიუტერზე, 1C მუშაობს
echo   ყველა ექიმისა და ექთნის კომპიუტერსა და ტელეფონზე https://ramaz.ge-ზე!
echo ====================================================================
:loop
ssh -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -N -R 127.0.0.1:11789:10.10.1.180:80 %CONTABO_USER%@%CONTABO_HOST%
echo კავშირი გაწყდა — ხელახლა დაკავშირება 5 წამში...
timeout /t 5 /nobreak >nul
goto loop
