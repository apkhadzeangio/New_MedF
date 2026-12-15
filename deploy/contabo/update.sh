#!/usr/bin/env bash
# Update the site to the newest code:   sudo bash /srv/medf/app/deploy/contabo/update.sh
set -euo pipefail
SITE=/srv/medf/app/src/MedicalForms
VENV=/srv/medf/venv
if [ -n "$(sudo -u medf git -C /srv/medf/app status --porcelain)" ]; then
    echo "!! The code on this server was changed by hand:"
    sudo -u medf git -C /srv/medf/app status --short
    echo "   Upload those changes to GitHub first (git add / commit / push), or discard them:"
    echo "   sudo -u medf git -C /srv/medf/app stash"
    exit 1
fi
sudo -u medf git -C /srv/medf/app pull --ff-only
sudo -u medf "$VENV/bin/pip" install -q -r /srv/medf/app/requirements/prod.txt gunicorn
cd "$SITE"
# 1C through the clinic router's external address (an older .env may still point at the SSH tunnel)
sed -i 's|^C1_ODATA_URL=http://127.0.0.1:11789/|C1_ODATA_URL=http://81.16.249.115:1789/|' "$SITE/.env" 2>/dev/null || true
sudo -u medf "$VENV/bin/python" manage.py migrate --noinput
sudo -u medf "$VENV/bin/python" manage.py collectstatic --noinput -v0
systemctl restart medf
# ramaz.ge/1c/ patient screen: installs itself the first time, then rebuilds only when c1viewer/ changed
bash /srv/medf/app/deploy/contabo/c1viewer.sh --auto || echo "!! 1C screen build failed (the site itself is updated)"
echo "Updated."
