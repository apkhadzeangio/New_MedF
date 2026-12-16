#!/usr/bin/env bash
# ramaz.ge/1c/ — install or rebuild the 1C patient screen (c1viewer/). Safe to run again.
#
#   sudo bash /srv/medf/app/deploy/contabo/c1viewer.sh
#   (or the same path inside /opt/medf-migration/... on the medf-live layout)
#
# The site updaters (update.sh, update_live.py / medf-update) call it with --auto: it then does
# the work only when c1viewer/ changed since the last attempt, so frequent automatic updates
# cost nothing and a failure is not retried until the next change. Without --auto it always runs.
#
# What it does:
#   1. installs Node.js 24 if the server has no recent Node;
#   2. creates /etc/medf/c1viewer.env once (1C external address 81.16.249.115:1789; the 1C
#      user/password are copied from the site's .env when present, otherwise fill them in);
#   3. builds c1viewer (npm ci + npm run build);
#   4. runs it as the systemd service medf-c1viewer on 127.0.0.1:3001 only.
# The site (Django) shows it at https://ramaz.ge/1c/ to signed-in users; nothing else is exposed.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$REPO/c1viewer"
APP_USER="$(stat -c %U "$REPO")"
ENV_FILE=/etc/medf/c1viewer.env
UNIT=/etc/systemd/system/medf-c1viewer.service
# 1C OData through the clinic router's external address (port-forward 1789).
ODATA_EXTERNAL="http://81.16.249.115:1789/md_angio_01/odata/standard.odata/"

[ -d "$APP" ] || { echo "!! $APP not found — update the code first (git pull)"; exit 1; }

# A settings file made earlier for the SSH tunnel is moved to the external address (cheap, every run).
if [ -f "$ENV_FILE" ] && grep -q '^ODATA_URL=http://127.0.0.1:11789' "$ENV_FILE"; then
    sed -i "s|^ODATA_URL=.*|ODATA_URL=$ODATA_EXTERNAL|" "$ENV_FILE"
    echo "ODATA_URL -> $ODATA_EXTERNAL"
    if [ -f "$UNIT" ]; then systemctl restart medf-c1viewer || true; fi
fi

# The first full 1C download (whole patient list) over the external line needs more than 20 s.
if [ -f "$ENV_FILE" ] && grep -q '^ODATA_TIMEOUT_MS=20000$' "$ENV_FILE"; then
    sed -i 's|^ODATA_TIMEOUT_MS=20000$|ODATA_TIMEOUT_MS=120000|' "$ENV_FILE"
    echo "ODATA_TIMEOUT_MS -> 120000"
    if [ -f "$UNIT" ]; then systemctl restart medf-c1viewer || true; fi
fi

# Lab stamp + staff facsimiles printed on 1C lab sheets (kept here, never in the public repo).
# Usually uploaded from the print window (the service writes them here, hence the group write);
# or drop lab results saved from 1C (.mxl) into $ASSETS/import and run this script (or the site
# update): the images are taken out of them and the .mxl files are deleted.
ASSETS=/etc/medf/print-assets
mkdir -p "$ASSETS/facsimile" "$ASSETS/import"
chown -R root:"$APP_USER" "$ASSETS"
chmod 2770 "$ASSETS" "$ASSETS/facsimile"
chmod 700 "$ASSETS/import"
if compgen -G "$ASSETS/import/*.mxl" >/dev/null && command -v node >/dev/null 2>&1; then
    node --experimental-strip-types "$APP/scripts/extract-print-assets.ts" "$ASSETS" "$ASSETS"/import/*.mxl \
        && rm -f "$ASSETS"/import/*.mxl
    chown -R root:"$APP_USER" "$ASSETS"
    find "$ASSETS" -type f -exec chmod 640 {} +
fi

STAMP=/etc/medf/c1viewer.built
TREE="$(git -c safe.directory="$REPO" -C "$REPO" rev-parse HEAD:c1viewer 2>/dev/null || echo unknown)"
if [ "${1:-}" = "--auto" ]; then
    exec 9>/run/medf-c1viewer.lock
    flock -n 9 || exit 0                      # another run is still building
    if [ -f "$STAMP" ] && [ "$(cat "$STAMP")" = "$TREE" ]; then
        if [ -f "$UNIT" ] && ! systemctl is-active -q medf-c1viewer; then
            systemctl restart medf-c1viewer || true
        fi
        exit 0                                # this version was already built (or tried)
    fi
    mkdir -p /etc/medf
    echo "$TREE" > "$STAMP"                   # tried once per version, even if it fails below
fi

# 1. Node.js >= 22.18 (runs the TypeScript server directly)
node_ok() {
    command -v node >/dev/null 2>&1 && node -e '
        const [a, b] = process.versions.node.split(".").map(Number);
        process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1);'
}
if ! node_ok; then
    echo "[1/4] Installing Node.js 24 ..."
    apt-get update -q
    apt-get install -yq ca-certificates curl gnupg
    curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
    apt-get install -yq nodejs
fi
NODE_BIN="$(command -v node)"
echo "[1/4] Node $("$NODE_BIN" -v)"

# 2. Settings file (created once, never overwritten)
if [ ! -f "$ENV_FILE" ]; then
    mkdir -p /etc/medf
    SITE_ENV="$REPO/src/MedicalForms/.env"
    get() { [ -f "$SITE_ENV" ] && grep -E "^$1=" "$SITE_ENV" | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//' || true; }
    umask 077
    cat > "$ENV_FILE" <<EOF
# 1C OData for c1viewer (read-only), through the clinic router's external address.
ODATA_URL=$ODATA_EXTERNAL
ODATA_USER=$(get C1_ODATA_USER)
ODATA_PASSWORD=$(get C1_ODATA_PASSWORD)
ODATA_TIMEOUT_MS=120000
ODATA_MAX_CONCURRENCY=3
EOF
    chown root:"$APP_USER" "$ENV_FILE"
    chmod 640 "$ENV_FILE"
    echo "[2/4] Created $ENV_FILE"
else
    echo "[2/4] $ENV_FILE already exists (kept)"
fi
if ! grep -qE '^ODATA_USER=.+' "$ENV_FILE"; then
    echo "!! ODATA_USER / ODATA_PASSWORD are empty in $ENV_FILE."
    echo "   Fill them in:  sudo nano $ENV_FILE   then:  sudo systemctl restart medf-c1viewer"
fi

# 3. Build
echo "[3/4] Building c1viewer ..."
cd "$APP"
npm ci --no-audit --no-fund --loglevel=error
npm run build --silent
chown -R "$APP_USER" "$APP"

# 4. Service
cat > "$UNIT" <<EOF
[Unit]
Description=ramaz.ge 1C patient screen (c1viewer, read-only)
After=network.target

[Service]
User=$APP_USER
WorkingDirectory=$APP/apps/bff
EnvironmentFile=$ENV_FILE
Environment=BFF_HOST=127.0.0.1 BFF_PORT=3001 NODE_ENV=production
ExecStart=$NODE_BIN $APP/apps/bff/src/server.ts
Restart=always
RestartSec=5
MemoryMax=600M

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q medf-c1viewer
systemctl restart medf-c1viewer

for _ in 1 2 3 4 5 6 7 8 9 10; do
    if HEALTH="$(curl -fsS http://127.0.0.1:3001/api/health 2>/dev/null)"; then
        echo "[4/4] medf-c1viewer is running: $HEALTH"
        echo "      Open https://ramaz.ge/1c/"
        exit 0
    fi
    sleep 1
done
echo "!! medf-c1viewer did not answer. Last log lines:"
journalctl -u medf-c1viewer -n 30 --no-pager
exit 1
