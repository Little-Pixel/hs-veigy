# Registre H&S — David Lloyd Veigy

Application web (Node.js + SQLite) pour piloter le H&S du club :

- **Suivi staff** : documents et habilitations par équipe (statuts, dates d'expiration, trimestre HS02), code couleur, lien vers le scan stocké sur le SharePoint DL, export Excel.
- **Relances automatiques** : récap hebdomadaire par chef d'équipe (+ récap global) et alertes par échéance (J-30, J-7, J0 par défaut), par e-mail (SMTP, ex. Brevo).
- **Contrôles du bâtiment** : modèles Word / Excel / PDF datés automatiquement à chaque période (balises `{{PERIODE}}`, `{{LUNDI}}`, `{{JOUR1}}`…), envoyés prêts à imprimer, archivés avec la version complétée.
- **Fiches de vérification** : on dépose une attestation (PDF ou photo), l'appli lit le nom et la date de validité (texte du PDF ou OCR), génère une fiche PDF (salarié, document, validité, assureur, vérifié par, empreinte SHA-256) et efface l'original. Pas de fiche pour le DBS.
- Comptes : administrateur (modification) et lecture seule (GM, direction).

> Ce dépôt ne contient que le code. Les données (base, modèles, archives) restent sur le serveur, dans `/var/lib/hs`. Les scans des documents des salariés restent sur le SharePoint DL : l'appli ne stocke que les dates, statuts et liens.

## Installation sur le VPS

```bash
curl -fsSL https://raw.githubusercontent.com/Little-Pixel/hs-veigy/main/deploy/install.sh -o /tmp/hs.sh && sudo bash /tmp/hs.sh
```

Le script installe le service `hs` (port interne 8091), ajoute l'adresse `hs.pxl-ndx.com` à Caddy (sans toucher aux autres sites), programme la mise à jour automatique (toutes les 5 min) et la sauvegarde quotidienne (`/var/backups/hs`, 30 jours), puis crée le compte administrateur (mot de passe saisi au clavier).

Option : `sudo INSTALL_PDF=1 bash /tmp/hs.sh` installe LibreOffice pour joindre aussi une version PDF des documents Word/Excel envoyés.

## Commandes utiles

```bash
sudo systemctl status hs                 # état du service
sudo journalctl -u hs -n 50              # journaux
sudo bash /opt/hs/deploy/backup.sh --lien  # sauvegarde + lien de téléchargement 30 min
sudo -u hsapp env DATA_DIR=/var/lib/hs node /opt/hs/src/cli.js list-users
```

## Développement local

```bash
npm install
COOKIE_SECURE=0 DATA_DIR=./data SMTP_DEBUG_DIR=./data/mails node src/server.js   # http://127.0.0.1:8091
```
`SMTP_DEBUG_DIR` écrit les e-mails dans un dossier au lieu de les envoyer.
