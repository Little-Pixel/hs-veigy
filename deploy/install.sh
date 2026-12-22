#!/usr/bin/env bash
# Installation du Registre H&S sur le VPS, à côté de l'appli maintenance (sans y toucher).
# Usage :  curl -fsSL https://raw.githubusercontent.com/Little-Pixel/hs-veigy/main/deploy/install.sh -o /tmp/hs.sh && sudo bash /tmp/hs.sh
# Option : INSTALL_PDF=1 installe LibreOffice pour joindre aussi une version PDF des documents Word/Excel.
set -euo pipefail
REPO="https://github.com/Little-Pixel/hs-veigy.git"
APP=/opt/hs
DATA=/var/lib/hs
PORT=8091
HOST="${HS_HOST:-hs.pxl-ndx.com}"
say() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
[ "$(id -u)" = 0 ] || { echo "Lance ce script avec sudo."; exit 1; }

say "Paquets"
apt-get update -q
apt-get install -y -q git curl ca-certificates build-essential python3 caddy ufw poppler-utils tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng >/dev/null
if [ "${INSTALL_PDF:-0}" = 1 ]; then
  say "LibreOffice (conversion PDF, ~400 Mo)"
  apt-get install -y -q --no-install-recommends libreoffice-writer-nogui libreoffice-calc-nogui >/dev/null || apt-get install -y -q --no-install-recommends libreoffice-writer libreoffice-calc >/dev/null
fi
NODE_MAJOR="$(node -v 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/' || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 18 ]; then
  say "Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
  apt-get install -y -q nodejs >/dev/null
fi
echo "Node $(node -v)"

say "Code de l'application"
id hsapp >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin hsapp
mkdir -p "$DATA" && chown hsapp:hsapp "$DATA" && chmod 750 "$DATA"
if [ -d "$APP/.git" ]; then git -C "$APP" fetch -q origin main && git -C "$APP" reset -q --hard origin/main
else git clone -q "$REPO" "$APP"; fi
cd "$APP" && npm ci --omit=dev --no-audit --no-fund --loglevel=error
chown -R root:root "$APP"

say "Services"
cat > /etc/systemd/system/hs.service <<UNIT
[Unit]
Description=Registre H&S
After=network.target
[Service]
User=hsapp
WorkingDirectory=$APP
Environment=TZ=Europe/Paris NODE_ENV=production DATA_DIR=$DATA PORT=$PORT HOME=$DATA
ExecStart=/usr/bin/node src/server.js
Restart=always
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=$DATA
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/hs-update.service <<UNIT
[Unit]
Description=Mise à jour du Registre H&S
[Service]
Type=oneshot
ExecStart=/bin/bash $APP/deploy/update.sh
UNIT
cat > /etc/systemd/system/hs-update.timer <<UNIT
[Unit]
Description=Mise à jour du Registre H&S (5 min)
[Timer]
OnBootSec=3min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
UNIT
cat > /etc/systemd/system/hs-backup.service <<UNIT
[Unit]
Description=Sauvegarde du Registre H&S
[Service]
Type=oneshot
ExecStart=/bin/bash $APP/deploy/backup.sh
UNIT
cat > /etc/systemd/system/hs-backup.timer <<UNIT
[Unit]
Description=Sauvegarde quotidienne du Registre H&S
[Timer]
OnCalendar=*-*-* 02:57
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable -q --now hs hs-update.timer hs-backup.timer
systemctl restart hs

say "Adresse web : https://$HOST"
CF=/etc/caddy/Caddyfile
touch "$CF"
if ! grep -q "# hs-veigy" "$CF"; then
  cat >> "$CF" <<CADDY

# hs-veigy
$HOST {
  encode gzip
  header {
    Strict-Transport-Security "max-age=31536000"
    X-Content-Type-Options nosniff
    X-Frame-Options DENY
    Referrer-Policy same-origin
    X-Robots-Tag "noindex, nofollow"
  }
  reverse_proxy 127.0.0.1:$PORT
}
# fin hs-veigy
CADDY
fi
caddy validate --config "$CF" --adapter caddyfile >/dev/null
systemctl reload caddy || systemctl restart caddy
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null

for i in $(seq 1 20); do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null || { echo "Le service ne répond pas : journalctl -u hs -n 50"; exit 1; }

if ! sudo -u hsapp env DATA_DIR="$DATA" node "$APP/src/cli.js" has-admin; then
  say "Création de ton compte administrateur"
  echo "Identifiant conseillé : alexis (lettres minuscules, sans espace)."
  read -rp "Identifiant : " L
  read -rp "Nom affiché (ex. Alexis Muffat) : " N
  read -rp "Initiales (ex. AM) : " I
  sudo -u hsapp env DATA_DIR="$DATA" node "$APP/src/cli.js" create-admin "$L" "$N" "$I"
fi
say "Terminé : https://$HOST"
