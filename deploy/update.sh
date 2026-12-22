#!/usr/bin/env bash
# Appelé toutes les 5 minutes : récupère la dernière version publiée et redémarre si besoin.
set -uo pipefail
APP=/opt/hs; DATA=/var/lib/hs; ST="$DATA/update.json"
status() { printf '{"state":"%s","detail":"%s","commit":"%s","at":"%s"}\n' "$1" "$2" "$(git -C "$APP" rev-parse --short HEAD 2>/dev/null)" "$(date -Is)" > "$ST"; chown hsapp:hsapp "$ST" 2>/dev/null; }
cd "$APP" || exit 1
# Outils de lecture des documents (fiches de vérification) : installés une fois si absents.
if ! command -v tesseract >/dev/null || ! command -v pdftotext >/dev/null; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q poppler-utils tesseract-ocr tesseract-ocr-fra tesseract-ocr-eng >/dev/null 2>&1 || true
fi
git fetch -q origin main || { status erreur "git fetch"; exit 1; }
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && { [ -f "$ST" ] || status ok "à jour"; exit 0; }
OLD_LOCK="$(sha1sum package-lock.json | cut -c1-40)"
git reset -q --hard origin/main
if [ "$OLD_LOCK" != "$(sha1sum package-lock.json | cut -c1-40)" ]; then
  npm ci --omit=dev --no-audit --no-fund --loglevel=error || { status erreur "npm ci"; exit 1; }
fi
systemctl restart hs
sleep 3
if curl -fsS http://127.0.0.1:8091/api/health >/dev/null; then status ok "mis à jour"; else status erreur "le service ne redémarre pas"; fi
