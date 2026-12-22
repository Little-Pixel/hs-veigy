#!/usr/bin/env bash
# Sauvegarde quotidienne : base + modèles + archives, 30 jours conservés.
# Option --lien : crée en plus un lien de téléchargement temporaire (30 min).
set -euo pipefail
APP=/opt/hs; DATA=/var/lib/hs; OUT=/var/backups/hs
mkdir -p "$OUT"; chmod 700 "$OUT"
STAMP="$(date +%Y%m%d-%H%M)"; TMP="$(mktemp -d)"
cd "$APP" && sudo -u hsapp env DATA_DIR="$DATA" node src/backup.js "$DATA/.backup.db" >/dev/null
mv "$DATA/.backup.db" "$TMP/hs.db"
cp -r "$DATA/fichiers" "$TMP/fichiers" 2>/dev/null || mkdir -p "$TMP/fichiers"
tar -czf "$OUT/hs-$STAMP.tar.gz" -C "$TMP" .
chmod 600 "$OUT/hs-$STAMP.tar.gz"; rm -rf "$TMP"
find "$OUT" -name 'hs-*.tar.gz' -mtime +30 -delete
echo "$OUT/hs-$STAMP.tar.gz"
if [ "${1:-}" = "--lien" ]; then
  HOST="$(grep -A1 '# hs-veigy' /etc/caddy/Caddyfile | tail -1 | awk '{print $1}' | tr -d ',')"
  TOKEN="dl-$(head -c 18 /dev/urandom | base64 | tr -dc 'a-zA-Z0-9')"
  install -m 644 "$OUT/hs-$STAMP.tar.gz" "$DATA/$TOKEN.tar.gz"; chown hsapp "$DATA/$TOKEN.tar.gz"
  systemd-run --quiet --on-active=30min /bin/rm -f "$DATA/$TOKEN.tar.gz"
  echo "Lien valable 30 min : https://$HOST/sauvegarde/$TOKEN.tar.gz"
fi
