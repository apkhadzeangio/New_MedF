@echo off
chcp 65001 >nul
title ramaz.ge — 1C სრული მიერთება (დაშიფრული გვირაბი 10.10.1.180 -> ramaz.ge)
set KEY_FILE=%USERPROFILE%\.ssh\contabo_1c_tunnel
if not exist "%USERPROFILE%\.ssh" mkdir "%USERPROFILE%\.ssh"
if not exist "%KEY_FILE%" (
    echo იქმნება დაცული SSH გასაღები გვირაბისთვის...
    ssh-keygen -t ed25519 -N "" -f "%KEY_FILE%" >nul
)

set /p PUB_KEY=<"%KEY_FILE%.pub"
echo.
echo ====================================================================
echo   ნაბიჯი 1/2: ramaz.ge სერვერის განახლება და 1C გვირაბის დაყენება
echo   (შეიყვანეთ სერვერის პაროლი მხოლოდ ერთხელ — მეტჯერ აღარ დაგჭირდებათ!)
echo ====================================================================
ssh root@109.199.115.88 "id c1tunnel >/dev/null 2>&1 || useradd --system --create-home --home-dir /home/c1tunnel --shell /usr/sbin/nologin c1tunnel; mkdir -p /home/c1tunnel/.ssh; echo '%PUB_KEY%' > /home/c1tunnel/.ssh/authorized_keys; chmod 700 /home/c1tunnel/.ssh; chmod 600 /home/c1tunnel/.ssh/authorized_keys; chown -R c1tunnel:c1tunnel /home/c1tunnel/.ssh; printf 'Match User c1tunnel\n  AllowTcpForwarding remote\n  GatewayPorts no\n  X11Forwarding no\n  PermitTTY no\n  ForceCommand /bin/false\n' > /etc/ssh/sshd_config.d/90-c1tunnel.conf; systemctl reload ssh || systemctl reload sshd; fuser -k 11789/tcp 2>/dev/null || true; git -c safe.directory=/opt/medf-migration/candidate.DYNyf2/repo -C /opt/medf-migration/candidate.DYNyf2/repo fetch origin claude/dazzling-cerf-tp4313 && git -c safe.directory=/opt/medf-migration/candidate.DYNyf2/repo -C /opt/medf-migration/candidate.DYNyf2/repo merge --ff-only origin/claude/dazzling-cerf-tp4313 && python3 /opt/medf-migration/candidate.DYNyf2/repo/deploy/contabo/update_live.py"

echo.
echo ====================================================================
echo   ნაბიჯი 2/2: ჩაირთო უწყვეტი 1C კავშირი (10.10.1.180 ^<--^> https://ramaz.ge)
echo   ახლა https://ramaz.ge/1c/ უკავშირდება პირდაპირ კლინიკის რეალურ 1C ბაზას
echo   ყველა ექიმის კომპიუტერსა და ტელეფონზე! დატოვეთ ეს ფანჯარა ჩართული.
echo ====================================================================
:tunnel_loop
ssh -i "%KEY_FILE%" -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=25 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -N -R 127.0.0.1:11789:10.10.1.180:80 c1tunnel@109.199.115.88
echo კავშირი დროებით გაწყდა — ავტომატური აღდგენა 5 წამში...
timeout /t 5 /nobreak >nul
goto tunnel_loop
