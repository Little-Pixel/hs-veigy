// Préparation de l'audit H&S : référentiel (importé, il ne vit que sur le serveur), justificatifs classés,
// vérifications ponctuelles, et état calculé à partir des contrôles et du suivi du staff.
import fs from 'node:fs';
import path from 'node:path';
import { db, FILES_DIR } from './db.js';
import { teamsFull } from './staff.js';
import { evalCell } from '../public/js/eval.js';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export const AUDIT_DIR = path.join(FILES_DIR, 'audit');
export const PROOF_DIR = path.join(AUDIT_DIR, 'preuves');
fs.mkdirSync(PROOF_DIR, { recursive: true });
const CATALOG = path.join(AUDIT_DIR, 'referentiel.json');

db.exec(`
CREATE TABLE IF NOT EXISTS audit_evidence (
  id INTEGER PRIMARY KEY, doc_key TEXT NOT NULL, label TEXT, doc_date TEXT, valid_until TEXT,
  file TEXT, file_name TEXT, url TEXT, note TEXT,
  created_by INTEGER, created_at TEXT NOT NULL, deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS audit_evidence_key_i ON audit_evidence(doc_key);
CREATE TABLE IF NOT EXISTS audit_attest (
  point_id TEXT NOT NULL, idx INTEGER NOT NULL, status TEXT NOT NULL, note TEXT, at TEXT NOT NULL, by INTEGER,
  PRIMARY KEY (point_id, idx)
);
CREATE TABLE IF NOT EXISTS audit_point (
  point_id TEXT PRIMARY KEY, na INTEGER NOT NULL DEFAULT 0, note TEXT, at TEXT, by INTEGER
);`);

if (!db.prepare('PRAGMA table_info(audit_evidence)').all().some((c) => c.name === 'kind')) db.exec('ALTER TABLE audit_evidence ADD COLUMN kind TEXT');

// Photos d'affichage : une page PDF par photo, horodatée (date et heure de prise en compte, intitulé, club).
export async function photosToPdf(images, label, club, when = new Date()) {
  const pdf = await PDFDocument.create(), f = await pdf.embedFont(StandardFonts.Helvetica), fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  const clean = (t) => String(t).replace(/[^\x20-\xFF]/g, '');
  const stamp = clean(`Photo du ${when.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short' })}${club ? ` - ${club}` : ''}`);
  for (const [i, im] of images.entries()) {
    const img = im.ext === '.png' ? await pdf.embedPng(im.buf) : await pdf.embedJpg(im.buf);
    const land = img.width > img.height, W = land ? 841.89 : 595.28, H = land ? 595.28 : 841.89;
    const page = pdf.addPage([W, H]), k = Math.min((W - 40) / img.width, (H - 80) / img.height);
    page.drawImage(img, { x: (W - img.width * k) / 2, y: 58 + (H - 78 - img.height * k), width: img.width * k, height: img.height * k });
    page.drawRectangle({ x: 20, y: 14, width: W - 40, height: 36, color: rgb(0.94, 0.97, 0.95), borderColor: rgb(0.18, 0.42, 0.31), borderWidth: 0.8 });
    page.drawText(clean(label).slice(0, 120), { x: 28, y: 35, size: 9, font: fb, color: rgb(0.18, 0.42, 0.31) });
    page.drawText(`${stamp}${images.length > 1 ? ` - ${i + 1}/${images.length}` : ''} - Registre H&S`, { x: 28, y: 21, size: 8, font: f, color: rgb(0.25, 0.25, 0.25) });
  }
  return Buffer.from(await pdf.save());
}

export const WINDOW_DAYS = 92; // un trimestre : fenêtre des contrôles et validité d'une vérification
export const SOON_DAYS = 30;

let cache = null;
export function catalog() {
  if (cache) return cache;
  if (!fs.existsSync(CATALOG)) return null;
  try { cache = JSON.parse(fs.readFileSync(CATALOG, 'utf8')); } catch { cache = null; }
  return cache;
}
export function saveCatalog(obj) {
  if (obj?.format !== 'hs-audit-1' || !Array.isArray(obj.points) || !obj.documents) throw new Error('Fichier de référentiel non reconnu.');
  const ids = new Set();
  for (const p of obj.points) {
    if (!p.id || ids.has(p.id)) throw new Error(`Point en double ou sans identifiant : ${p.id}`);
    ids.add(p.id);
    for (const k of p.docs || []) if (!obj.documents[k]) throw new Error(`Document inconnu « ${k} » (point ${p.id})`);
  }
  fs.writeFileSync(CATALOG, JSON.stringify(obj)); cache = null;
  return catalog();
}

const DAY = 86400000;
const dayStart = (d = new Date()) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parseDay = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(s || '') ? new Date(`${s}T12:00:00`) : null);
const addMonths = (d, m) => { const x = new Date(d); x.setMonth(x.getMonth() + m); return x; };
const RANK = { green: 1, gray: 0, amber: 2, red: 3 };
const worst = (list) => list.filter((c) => c !== 'gray').reduce((a, c) => (RANK[c] > RANK[a] ? c : a), 'green');
export const fr = (s) => { const d = typeof s === 'string' ? parseDay(s.slice(0, 10)) : s; return d ? d.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }) : ''; };

// ---------------------------------------------------------------- justificatifs
export function expiryOf(ev, doc) {
  if (ev.valid_until) return parseDay(ev.valid_until);
  const d = parseDay(ev.doc_date);
  return d && doc.freq_months ? addMonths(d, doc.freq_months) : null;
}
export function evidenceList(key) {
  return db.prepare(`SELECT e.*, u.name by_name FROM audit_evidence e LEFT JOIN users u ON u.id = e.created_by
    WHERE e.doc_key = ? AND e.deleted_at IS NULL ORDER BY COALESCE(e.doc_date, substr(e.created_at, 1, 10)) DESC, e.id DESC`).all(key);
}
export function docState(key, doc, now = new Date()) {
  const list = evidenceList(key).map((e) => ({ ...e, expires: expiryOf(e, doc) ? iso(expiryOf(e, doc)) : null }));
  const latest = list[0];
  if (!latest) return { key, status: 'red', text: 'Aucun justificatif classé', list };
  const exp = expiryOf(latest, doc);
  if (!exp) return { key, status: 'green', text: `Classé le ${fr(latest.doc_date || latest.created_at)}`, latest, list };
  const days = Math.round((dayStart(exp) - dayStart(now)) / DAY);
  if (days < 0) return { key, status: 'red', text: `Expiré depuis le ${fr(exp)}`, latest, list, days };
  if (days <= SOON_DAYS) return { key, status: 'amber', text: `Expire le ${fr(exp)} (dans ${days} j)`, latest, list, days };
  return { key, status: 'green', text: `Valable jusqu'au ${fr(exp)}`, latest, list, days };
}

// ---------------------------------------------------------------- contrôles (registres de l'app)
function matchControls(spec, controls) {
  const names = [].concat(spec.match || []);
  return controls.filter((c) => (spec.category && c.category === spec.category) || names.some((m) => c.name.startsWith(m)));
}
export function controlState(spec, controls, now = new Date()) {
  const label = spec.label || [].concat(spec.match || spec.category || []).map((x) => x.replace(/\s*—\s*$/, '')).join(' / ');
  const list = matchControls(spec, controls);
  if (!list.length) return { label, status: 'gray', text: 'Pas encore suivi dans l\'app (contrôle à créer)', controls: [] };
  const ids = list.map((c) => c.id), ph = ids.map(() => '?').join(',');
  const runs = db.prepare(`SELECT r.*, c.form_fields FROM control_runs r JOIN controls c ON c.id = r.control_id WHERE r.control_id IN (${ph})`).all(...ids);
  const done = (r) => !!(r.completed_at || (r.signed_at && r.form_fields));
  const doneDay = (r) => (r.done_on || r.completed_at || r.signed_at || '').slice(0, 10);
  const today = iso(now), ctl = list.map((c) => ({ id: c.id, name: c.name }));
  if (spec.mode === 'recent') {
    const last = runs.filter(done).map(doneDay).sort().pop();
    if (!last) return { label, status: 'red', text: 'Aucun réalisé', controls: ctl };
    const days = Math.round((dayStart(now) - dayStart(parseDay(last))) / DAY), lim = (spec.months || 12) * 30.5;
    return { label, status: days <= lim ? (days > lim - SOON_DAYS ? 'amber' : 'green') : 'red', text: `Dernier le ${fr(last)}${days > lim - SOON_DAYS && days <= lim ? ' — à reprogrammer' : ''}`, controls: ctl };
  }
  const from = iso(new Date(now.getTime() - WINDOW_DAYS * DAY));
  const ended = runs.filter((r) => r.end_day < today && r.end_day >= from);
  if (!ended.length) return { label, status: 'gray', text: 'Aucune période terminée sur les 3 derniers mois', controls: ctl };
  const ok = ended.filter(done).length, rate = Math.round((ok / ended.length) * 100);
  const missing = ended.filter((r) => !done(r)).map((r) => r.period);
  return { label, status: rate === 100 ? 'green' : rate >= 75 ? 'amber' : 'red', text: `${ok}/${ended.length} feuilles complétées sur 3 mois (${rate} %)`, missing, controls: ctl };
}

// ---------------------------------------------------------------- suivi du staff
export function staffState(spec, teams, now = new Date()) {
  const keys = spec.fields, scope = teams.filter((t) => !spec.teams || spec.teams.includes(t.code));
  let green = 0, amber = 0, red = 0; const issues = [], fieldLabels = new Set(), teamIds = new Set();
  for (const t of scope) {
    const fs_ = t.fields.filter((f) => keys.includes(f.key)); if (!fs_.length) continue;
    fs_.forEach((f) => fieldLabels.add(f.label)); teamIds.add(t.id);
    for (const e of t.employees) for (const f of fs_) {
      const r = evalCell(f.type, e.cells[f.id]?.value, now);
      if (r.color === 'gray') continue;
      if (r.color === 'green') green++; else { if (r.color === 'red') red++; else amber++; issues.push({ employee: e.name, team: t.label, team_id: t.id, field: f.label, text: r.text, color: r.color }); }
    }
  }
  const label = spec.label || [...fieldLabels].join(' + ') || keys.join(' + ');
  const total = green + amber + red;
  if (!total) return { label, status: 'gray', text: 'Aucune personne concernée dans le suivi du staff', issues, teams: [...teamIds] };
  return { label, status: red ? 'red' : amber ? 'amber' : 'green', text: `${green}/${total} conformes${red ? ` · ${red} non conforme(s)` : ''}${amber ? ` · ${amber} à surveiller` : ''}`, issues, teams: [...teamIds] };
}

// ---------------------------------------------------------------- vérifications ponctuelles (Prime Safety, iAuditor, registres papier)
function attestState(pid, idx, label, rows, now = new Date()) {
  const a = rows.get(`${pid}:${idx}`);
  if (!a) return { idx, label, status: 'amber', text: 'À vérifier ce trimestre' };
  const days = Math.round((dayStart(now) - dayStart(new Date(a.at))) / DAY);
  const base = { idx, label, note: a.note, at: a.at, by_name: a.by_name, value: a.status };
  if (a.status === 'na') return { ...base, status: 'gray', text: `N/A (${fr(a.at.slice(0, 10))})` };
  if (a.status === 'nok') return { ...base, status: 'red', text: `Non conforme le ${fr(a.at.slice(0, 10))}` };
  if (days > WINDOW_DAYS) return { ...base, status: 'amber', text: `Vérifié le ${fr(a.at.slice(0, 10))} — à refaire` };
  return { ...base, status: 'green', text: `Vérifié le ${fr(a.at.slice(0, 10))}${a.by_name ? ` par ${a.by_name}` : ''}` };
}

// ---------------------------------------------------------------- état complet
export function state(now = new Date()) {
  const cat = catalog(); if (!cat) return null;
  const controls = db.prepare('SELECT * FROM controls WHERE active = 1').all();
  const teams = teamsFull();
  const attests = new Map(db.prepare('SELECT a.*, u.name by_name FROM audit_attest a LEFT JOIN users u ON u.id = a.by').all().map((a) => [`${a.point_id}:${a.idx}`, a]));
  const pstate = new Map(db.prepare('SELECT * FROM audit_point').all().map((p) => [p.point_id, p]));
  const docs = {}; for (const [k, d] of Object.entries(cat.documents)) docs[k] = { ...d, ...docState(k, d, now) };
  const points = cat.points.map((p) => {
    const ps = pstate.get(p.id) || {};
    const out = { ...p, na: !!ps.na, note: ps.note || '' };
    if (p.kind !== 'doc') return { ...out, status: ps.na ? 'na' : 'visite' };
    const comp = {
      docs: (p.docs || []).map((k) => ({ key: k, label: docs[k].label, status: docs[k].status, text: docs[k].text })),
      controls: (p.controls || []).map((s) => controlState(s, controls, now)),
      staff: (p.staff || []).map((s) => staffState(s, teams, now)),
      attest: (p.attest || []).map((l, i) => attestState(p.id, i, l, attests, now)),
    };
    const all = [...comp.docs, ...comp.controls, ...comp.staff, ...comp.attest].map((c) => c.status);
    const st = ps.na ? 'na' : all.every((c) => c === 'gray') ? 'gray' : worst(all);
    return { ...out, comp, status: st };
  });
  const dp = points.filter((p) => p.kind === 'doc' && p.status !== 'na');
  const count = (s) => dp.filter((p) => p.status === s).length;
  return {
    title: cat.title, version: cat.version, docs, points,
    summary: { total: dp.length, green: count('green'), amber: count('amber'), red: count('red'), gray: count('gray'), visite: points.filter((p) => p.kind !== 'doc').length,
      rate: dp.length ? Math.round((count('green') / dp.length) * 100) : 0, bc_red: dp.filter((p) => p.bc && p.status === 'red').length },
  };
}

export function setAttest(pid, idx, status, note, userId) {
  if (!['ok', 'nok', 'na', 'clear'].includes(status)) throw new Error('Statut invalide');
  if (status === 'clear') { db.prepare('DELETE FROM audit_attest WHERE point_id = ? AND idx = ?').run(pid, idx); return; }
  db.prepare('INSERT OR REPLACE INTO audit_attest (point_id, idx, status, note, at, by) VALUES (?,?,?,?,?,?)').run(pid, idx, status, note || null, new Date().toISOString(), userId);
}
export function setPoint(pid, na, note, userId) {
  db.prepare('INSERT OR REPLACE INTO audit_point (point_id, na, note, at, by) VALUES (?,?,?,?,?)').run(pid, na ? 1 : 0, note || null, new Date().toISOString(), userId);
}
