// Copie cohérente de la base (appelée par deploy/backup.sh).
import { db } from './db.js';
await db.backup(process.argv[2]);
