#!/usr/bin/env bash
# Configure Contabo VPS (ramaz.ge) to reach Bokhua 1C OData securely over a localhost SSH reverse tunnel
# instead of relying on fragile public router port-forwarding (81.16.249.115:1789).
#
# Run once on Contabo as root:
#   sudo bash /srv/medf/app/deploy/contabo/configure_1c_tunnel.sh
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo "Run with sudo"; exit 1; }

ENV_FILE=/srv/medf/app/src/MedicalForms/.env
TUNNEL_URL="http://127.0.0.1:11789/md_angio_01/odata/standard.odata"

if [ ! -f "$ENV_FILE" ]; then
    echo "Error: $ENV_FILE not found"
    exit 1
fi

# 1. Create restricted tunnel-only SSH user (cannot execute shell commands)
if ! id c1tunnel >/dev/null 2>&1; then
    useradd --system --create-home --home-dir /home/c1tunnel --shell /usr/sbin/nologin c1tunnel
fi
mkdir -p /home/c1tunnel/.ssh
chmod 700 /home/c1tunnel/.ssh
touch /home/c1tunnel/.ssh/authorized_keys
chmod 600 /home/c1tunnel/.ssh/authorized_keys
chown -R c1tunnel:c1tunnel /home/c1tunnel/.ssh

cat > /etc/ssh/sshd_config.d/90-c1tunnel.conf <<'SSHD'
Match User c1tunnel
    AllowTcpForwarding remote
    GatewayPorts no
    X11Forwarding no
    AllowAgentForwarding no
    PermitTTY no
    ForceCommand /bin/false
SSHD
systemctl reload ssh || systemctl reload sshd

# 2. Point C1_ODATA_URL in .env to localhost:11789 (safe idempotent update)
if grep -q '^C1_ODATA_URL=' "$ENV_FILE"; then
    sed -i "s|^C1_ODATA_URL=.*|C1_ODATA_URL=$TUNNEL_URL|" "$ENV_FILE"
else
    printf '\nC1_ODATA_URL=%s\n' "$TUNNEL_URL" >> "$ENV_FILE"
fi
chown medf:medf "$ENV_FILE"
chmod 600 "$ENV_FILE"

systemctl restart medf
echo "Done! C1_ODATA_URL set to $TUNNEL_URL"
echo "Now run tools/start_contabo_1c_tunnel.bat on one always-on clinic PC (10.10.1.x)."
