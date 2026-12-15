#!/usr/bin/env python3
"""Safe one-command updater for Contabo `medf-live.service` (or `/srv/medf` `medf.service`).

Usage from local Windows CMD/PowerShell:
    ssh root@109.199.115.88 "git -c safe.directory=/opt/medf-migration/candidate.DYNyf2/repo -C /opt/medf-migration/candidate.DYNyf2/repo pull --ff-only origin claude/dazzling-cerf-tp4313 && python3 /opt/medf-migration/candidate.DYNyf2/repo/deploy/contabo/update_live.py"
"""
from __future__ import annotations

import glob
import os
import pathlib
import pwd
import shlex
import shutil
import socket
import subprocess
import sys


def _ensure_dns() -> None:
    try:
        socket.gethostbyname('github.com')
        return
    except OSError:
        subprocess.run(['systemctl', 'restart', 'systemd-resolved'], check=False)
    try:
        socket.gethostbyname('github.com')
    except OSError:
        resolv = pathlib.Path('/etc/resolv.conf')
        txt = resolv.read_text(encoding='utf-8', errors='ignore') if resolv.exists() else ''
        if '1.1.1.1' not in txt:
            with resolv.open('a', encoding='utf-8') as f:
                f.write('\nnameserver 1.1.1.1\nnameserver 8.8.8.8\n')


def _load_service_env(unit_name: str, unit_file: str) -> dict[str, str]:
    env = os.environ.copy()
    # 1. Read exact environment of currently running process if active
    try:
        pid = subprocess.check_output(
            ['systemctl', 'show', '-p', 'MainPID', '--value', unit_name], text=True,
        ).strip()
        env_path = f'/proc/{pid}/environ'
        if pid and pid != '0' and os.path.isfile(env_path):
            for chunk in pathlib.Path(env_path).read_bytes().split(b'\0'):
                if b'=' in chunk:
                    k, v = chunk.decode('utf-8', 'surrogateescape').split('=', 1)
                    env[k] = v
    except Exception:
        pass

    # 2. Parse unit file + drop-ins
    for path in [unit_file] + sorted(glob.glob(unit_file + '.d/*.conf')):
        if not os.path.isfile(path):
            continue
        for raw in pathlib.Path(path).read_text(encoding='utf-8', errors='ignore').splitlines():
            line = raw.strip()
            if line.startswith('EnvironmentFile='):
                ef = line.split('=', 1)[1].strip().lstrip('-')
                if os.path.isfile(ef):
                    for el in pathlib.Path(ef).read_text(encoding='utf-8', errors='ignore').splitlines():
                        el = el.strip()
                        if el and not el.startswith('#') and '=' in el:
                            k, v = el.split('=', 1)
                            env[k.strip()] = v.strip().strip('"').strip("'")
            elif line.startswith('Environment='):
                for tok in shlex.split(line.split('=', 1)[1]):
                    if '=' in tok:
                        k, v = tok.split('=', 1)
                        env[k] = v
            elif line.startswith('ExecStart='):
                parts = shlex.split(line.split('=', 1)[1])
                for i, p in enumerate(parts):
                    if p == '--pythonpath' and i + 1 < len(parts):
                        cur = env.get('PYTHONPATH', '')
                        env['PYTHONPATH'] = f'{parts[i + 1]}:{cur}' if cur else parts[i + 1]
                    elif p.startswith('--pythonpath='):
                        pp = p.split('=', 1)[1]
                        cur = env.get('PYTHONPATH', '')
                        env['PYTHONPATH'] = f'{pp}:{cur}' if cur else pp

    # 3. Guarantee custom settings module (e.g. medf_live_settings.py or package) is importable
    smod = env.get('DJANGO_SETTINGS_MODULE', '').split('.')[0]
    if smod and smod != 'MedicalForms':
        target_py = f'{smod}.py'
        for root_dir in ('/opt/medf-migration', '/etc', '/srv', '/var', '/root'):
            if not os.path.isdir(root_dir):
                continue
            found = False
            for dirpath, dirnames, filenames in os.walk(root_dir):
                if target_py in filenames or smod in dirnames:
                    cur = env.get('PYTHONPATH', '')
                    if dirpath not in cur.split(':'):
                        env['PYTHONPATH'] = f'{dirpath}:{cur}' if cur else dirpath
                    found = True
                    break
            if found:
                break

    env['C1_PORTAL_ENABLED'] = '1'
    return env


def main() -> int:
    _ensure_dns()
    unit_file = '/etc/systemd/system/medf-live.service'
    unit_name = 'medf-live.service'
    repo = '/opt/medf-migration/candidate.DYNyf2/repo'
    app_user = 'medf-run'
    py_bin = '/opt/medf-migration/candidate.DYNyf2/venv/bin/python'

    if not os.path.isfile(unit_file):
        unit_file = '/etc/systemd/system/medf.service'
        unit_name = 'medf.service'
        repo = '/srv/medf/app'
        app_user = 'medf'
        py_bin = '/srv/medf/venv/bin/python'

    site = f'{repo}/src/MedicalForms'
    subprocess.check_call(['git', '-c', f'safe.directory={repo}', '-C', repo, 'fetch', 'origin', 'claude/dazzling-cerf-tp4313'])
    subprocess.check_call(['git', '-c', f'safe.directory={repo}', '-C', repo, 'checkout', 'claude/dazzling-cerf-tp4313'])
    subprocess.check_call(['git', '-c', f'safe.directory={repo}', '-C', repo, 'merge', '--ff-only', 'origin/claude/dazzling-cerf-tp4313'])
    subprocess.check_call(['chown', '-R', app_user, repo])

    dropin_dir = f'{unit_file}.d'
    os.makedirs(dropin_dir, exist_ok=True)
    pathlib.Path(f'{dropin_dir}/c1-portal.conf').write_text(
        '[Service]\n'
        'Environment=C1_PORTAL_ENABLED=1\n'
        'Environment=C1_ODATA_URL=http://127.0.0.1:11789/md_angio_01/odata/standard.odata\n',
        encoding='utf-8',
    )

    env = _load_service_env(unit_name, unit_file)
    pw = pwd.getpwnam(app_user)

    def _demote() -> None:
        os.setgid(pw.pw_gid)
        os.setuid(pw.pw_uid)

    try:
        sroot = subprocess.check_output(
            [py_bin, '-c', 'import django; django.setup(); from django.conf import settings; print(settings.STATIC_ROOT or "")'],
            cwd=site, env=env, text=True,
        ).strip()
        if sroot and os.path.isdir(sroot):
            subprocess.run(['chown', '-R', app_user, sroot], check=False)
    except Exception:
        pass

    subprocess.check_call([py_bin, 'manage.py', 'migrate', '--noinput'], cwd=site, env=env, preexec_fn=_demote)
    subprocess.check_call([py_bin, 'manage.py', 'collectstatic', '--noinput', '-v0'], cwd=site, env=env, preexec_fn=_demote)
    subprocess.check_call(['systemctl', 'daemon-reload'])
    subprocess.check_call(['systemctl', 'restart', unit_name])

    # ramaz.ge/1c/ patient screen: rebuild only once it was installed (deploy/contabo/c1viewer.sh).
    # A failure here never blocks the site update itself.
    if os.path.isfile('/etc/systemd/system/medf-c1viewer.service'):
        rc = subprocess.run(['bash', f'{repo}/deploy/contabo/c1viewer.sh'], check=False).returncode
        if rc:
            print('!! 1C screen (medf-c1viewer) rebuild failed; the site itself is updated')

    # Install /usr/local/sbin/medf-update symlink/copy for future 1-word updates
    shutil.copyfile(__file__, '/usr/local/sbin/medf-update')
    os.chmod('/usr/local/sbin/medf-update', 0o755)

    st = subprocess.check_output(['systemctl', 'is-active', unit_name], text=True).strip()
    rev = subprocess.check_output(['git', '-c', f'safe.directory={repo}', '-C', repo, 'log', '-1', '--oneline'], text=True).strip()
    print(f'=== SERVICE {unit_name}: {st} | COMMIT: {rev} ===')
    return 0


if __name__ == '__main__':
    sys.exit(main())
