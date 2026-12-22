import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
export const FILES_DIR = path.join(DATA_DIR, 'fichiers');
export const TEMPLATE_DIR = path.join(FILES_DIR, 'modeles');
export const ARCHIVE_DIR = path.join(FILES_DIR, 'archives');
for (const d of [DATA_DIR, FILES_DIR, TEMPLATE_DIR, ARCHIVE_DIR]) fs.mkdirSync(d, { recursive: true });

export const db = new Database(path.join(DATA_DIR, 'hs.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL, initials TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer', pass_hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, user_agent TEXT);
CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, action TEXT NOT NULL, detail TEXT);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS mail_log (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT, ref TEXT, recipients TEXT, ok INTEGER, detail TEXT);

-- Suivi staff
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, label TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
  lead_name TEXT NOT NULL DEFAULT '', lead_email TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS fields (
  id INTEGER PRIMARY KEY, team_id INTEGER NOT NULL REFERENCES teams(id), key TEXT NOT NULL, label TEXT NOT NULL,
  type TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, alert INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(team_id, key));
CREATE TABLE IF NOT EXISTS employees (
  id INTEGER PRIMARY KEY, team_id INTEGER NOT NULL REFERENCES teams(id), name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')), left_at TEXT);
CREATE TABLE IF NOT EXISTS cells (
  employee_id INTEGER NOT NULL REFERENCES employees(id) ON DELETE CASCADE, field_id INTEGER NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
  value TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', updated_at TEXT, updated_by INTEGER,
  PRIMARY KEY (employee_id, field_id));
CREATE TABLE IF NOT EXISTS alerts_sent (
  employee_id INTEGER NOT NULL, field_id INTEGER NOT NULL, due TEXT NOT NULL, threshold INTEGER NOT NULL, sent_at TEXT NOT NULL,
  PRIMARY KEY (employee_id, field_id, due, threshold));

-- Contrôles périodiques (modèles de documents)
CREATE TABLE IF NOT EXISTS controls (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT '', periodicity TEXT NOT NULL,
  offset_days INTEGER NOT NULL DEFAULT 0, gen_hour INTEGER NOT NULL DEFAULT 6, recipients TEXT NOT NULL DEFAULT '',
  file_type TEXT, file_name TEXT, pdf_stamp TEXT NOT NULL DEFAULT 'Période : {{PERIODE}}', pdf_pos TEXT NOT NULL DEFAULT 'haut-droite',
  instructions TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS control_runs (
  id INTEGER PRIMARY KEY, control_id INTEGER NOT NULL REFERENCES controls(id) ON DELETE CASCADE, period TEXT NOT NULL,
  start_day TEXT NOT NULL, end_day TEXT NOT NULL, generated_at TEXT, file TEXT, mailed_at TEXT, mail_error TEXT,
  completed_at TEXT, completed_by INTEGER, completed_file TEXT, completed_name TEXT, comment TEXT NOT NULL DEFAULT '',
  UNIQUE(control_id, period));
`);

export function audit(userId, action, detail) {
  db.prepare('INSERT INTO audit (user_id, action, detail) VALUES (?,?,?)').run(userId ?? null, action, detail ? JSON.stringify(detail) : null);
}
export const meta = (k, d = '') => db.prepare('SELECT v FROM meta WHERE k = ?').get(k)?.v ?? d;
export const setMeta = (k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, String(v));

// Équipes et colonnes reprises du tableau « Suivi conformité staff ».
const S = 'status', D = 'date', Q = 'quarter', T = 'text';
export const PRESET_TEAMS = [
  ['duty', 'Duty Managers', [['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['duty_manager_training_record', 'Duty Manager Training Record', S], ['uploaded', 'Uploaded', S], ['ssw', 'SSW', S], ['psc1', 'PSC1', S], ['contractor', 'Contractor', S], ['dbs', 'DBS', S], ['lynxight', 'Lynxight', S], ['nop_eap', 'NOP/EAP', S], ['ppo', 'PPO', S], ['wqt', 'WQT', S]]],
  ['pool_lifeguards', 'Équipe Piscine (Maîtres-nageurs)', [['trimestre_observe', 'Trimestre observé', T], ['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['pse1_ou_plus', 'PSE1 ou plus', D], ['carte_pro', 'Carte Pro', D], ['certificat_classeur', 'Certificat (classeur)', D], ['aed_lg_ops_dm', 'AED / LG-OPS-DM', D], ['nop_eap_tous', 'NOP-EAP (tous)', S], ['assurance', 'Assurance', D], ['std_enseignement_attendu', 'Std enseignement attendu', D], ['dbs', 'DBS', S]]],
  ['pool_independents', 'Indépendants Piscine', [['trimestre_observe', 'Trimestre observé', T], ['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['pse1_ou_plus', 'PSE1 ou plus', D], ['carte_pro', 'Carte Pro', D], ['certificat_classeur', 'Certificat (classeur)', D], ['aed_lg_ops_dm', 'AED / LG-OPS-DM', D], ['nop_eap_tous', 'NOP-EAP (tous)', S], ['assurance', 'Assurance', D], ['std_enseignement_attendu', 'Std enseignement attendu', D], ['dbs', 'DBS', S]]],
  ['fitness_coachs', 'Coachs Fitness', [['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['carte_pro', 'Carte Pro', D], ['assurance', 'Assurance', D], ['dbs', 'DBS', S]]],
  ['fitness_independents', 'Indépendants Fitness', [['carte_pro', 'Carte Pro', D], ['assurance', 'Assurance', D], ['hs03', 'HS03', S], ['cpe', 'CPE', S], ['dbs', 'DBS', S]]],
  ['fitness_yoga', 'Professeurs de Yoga', [['diplome', 'Diplôme', S], ['assurance', 'Assurance', D], ['hs03', 'HS03', S], ['cpe', 'CPE', S], ['dbs', 'DBS', S]]],
  ['dl_kids', 'DL Kids Team', [['hs02', 'HS02', Q], ['kks_induction', 'KKS Induction', S], ['cpe', 'CPE', S], ['dbs', 'DBS', S]]],
  ['racquets', 'Racquets Team', [['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['coach_type', 'Coach Type', D], ['assurance', 'Assurance', D], ['dbs', 'DBS', S]]],
  ['fb', 'Équipe F&B', [['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['foodhandler', 'Food Handler', S], ['dbs', 'DBS', S]]],
  ['sales', 'Équipe Sales', [['hs02', 'HS02', Q], ['cpe', 'CPE', S], ['dbs', 'DBS', S]]],
];
export function seedTeams() {
  if (db.prepare('SELECT COUNT(*) n FROM teams').get().n) return;
  const it = db.prepare('INSERT INTO teams (code, label, sort) VALUES (?,?,?)');
  const fi = db.prepare('INSERT INTO fields (team_id, key, label, type, sort) VALUES (?,?,?,?,?)');
  db.transaction(() => PRESET_TEAMS.forEach(([code, label, fields], i) => {
    const tid = it.run(code, label, i).lastInsertRowid;
    fields.forEach(([k, l, t], j) => fi.run(tid, k, l, t, j));
  }))();
}
