@echo off
chcp 65001 >nul
title ramaz.ge — 1C კლინიკის LAN ხიდი (127.0.0.1:8787 -> 10.10.1.180)
cd /d "%~dp0.."
echo ====================================================================
echo   ramaz.ge — 1C კლინიკის ლოკალური LAN ხიდი (READ-ONLY)
echo   ლოკალური მისამართი: http://127.0.0.1:8787
echo   1C სერვერი ქსელში:  http://10.10.1.180/md_angio_01/odata/standard.odata
echo   დატოვეთ ეს ფანჯარა ჩართული და განაახლეთ https://ramaz.ge
echo ====================================================================
if exist ".venv\Scripts\python.exe" (
    ".venv\Scripts\python.exe" "tools\c1_lan_bridge.py"
) else (
    python "tools\c1_lan_bridge.py"
)
pause
