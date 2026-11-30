@echo off
chcp 65001 >nul
echo მიმდინარეობს ramaz.ge (109.199.115.88) სერვერის განახლება...
ssh root@109.199.115.88 "git -c safe.directory=/opt/medf-migration/candidate.DYNyf2/repo -C /opt/medf-migration/candidate.DYNyf2/repo pull --ff-only origin claude/dazzling-cerf-tp4313 && python3 /opt/medf-migration/candidate.DYNyf2/repo/deploy/contabo/update_live.py"
pause
