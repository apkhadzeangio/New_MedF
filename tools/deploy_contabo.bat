@echo off
chcp 65001 >nul
echo მიმდინარეობს ramaz.ge (109.199.115.88) სერვერის განახლება და მიგრაციების გაშვება...
ssh root@109.199.115.88 "git -c safe.directory=/opt/medf-migration/candidate.DYNyf2/repo -C /opt/medf-migration/candidate.DYNyf2/repo fetch origin claude/dazzling-cerf-tp4313 && git -c safe.directory=/opt/medf-migration/candidate.DYNyf2/repo -C /opt/medf-migration/candidate.DYNyf2/repo merge --ff-only origin/claude/dazzling-cerf-tp4313 && python3 /opt/medf-migration/candidate.DYNyf2/repo/deploy/contabo/update_live.py || (echo === ERROR LOG === && journalctl -u medf-live.service -n 40 --no-pager)"
echo.
echo მოწმდება https://ramaz.ge ...
powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'https://ramaz.ge/' -UseBasicParsing -TimeoutSec 10; Write-Host ('https://ramaz.ge/ -> HTTP ' + $r.StatusCode + ' OK!') -ForegroundColor Green } catch { Write-Host ('https://ramaz.ge/ -> ' + $_.Exception.Message) -ForegroundColor Red }"
pause
