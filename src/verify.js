// Fiches de vérification : on lit le document (texte ou OCR), on propose nom / date de validité,
// puis on génère une fiche PDF sans données personnelles superflues. L'original n'est jamais conservé.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { db, FILES_DIR, audit } from './db.js';
import { mailSettings } from './mail.js';

export const FICHE_DIR = path.join(FILES_DIR, 'fiches');
fs.mkdirSync(FICHE_DIR, { recursive: true });
db.exec(`CREATE TABLE IF NOT EXISTS verifications (
  id INTEGER PRIMARY KEY, employee_id INTEGER NOT NULL, field_id INTEGER NOT NULL, doc_label TEXT NOT NULL, person TEXT NOT NULL,
  valid_until TEXT, issuer TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', sha256 TEXT NOT NULL, orig_name TEXT NOT NULL, orig_size INTEGER NOT NULL,
  method TEXT NOT NULL, verified_by INTEGER NOT NULL, verified_at TEXT NOT NULL, file TEXT NOT NULL)`);

// Documents pour lesquels on ne fait pas de fiche détaillée (statut seul).
export const noFiche = (f) => /dbs|casier|honorabilit/i.test(`${f.key} ${f.label}`);

const run = (cmd, args, opts = {}) => new Promise((resolve) => execFile(cmd, args, { timeout: 60000, maxBuffer: 20 * 1024 * 1024, ...opts }, (err, out) => resolve(err ? null : String(out))));
const MOIS = { janvier: 1, fevrier: 2, février: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, août: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12, décembre: 12 };
const pad = (n) => String(n).padStart(2, '0');
const ISSUERS = ['AXA', 'Allianz', 'MAAF', 'MMA', 'Generali', 'Hiscox', 'MACIF', 'MAIF', 'GMF', 'Groupama', 'Swiss Life', 'April', 'Matmut', 'Pacifica', 'Crédit Agricole', 'AG2R', 'Covéa', 'Thélem', 'Chubb', 'QBE', 'CNA', 'Mutuelle des Sportifs', 'MDS', 'Gan', 'Aviva', 'Abeille', 'Allianz Sport', 'SMACL', 'Euromaf', 'Leocare', 'Luko', 'Stello', 'Assurup', 'Hiscox', 'La Médicale', 'MACSF', 'Groupe Saint-Christophe', 'Banque Populaire', 'BPCE', 'LCL', 'Société Générale', 'Sogessur', 'Ameli', 'FFN', 'Croix-Rouge', 'Protection Civile', 'SDIS', 'FFSS', 'UFOLEP'];

async function extractText(buf, name) {
  const ext = path.extname(name).toLowerCase();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hsv-'));
  const f = path.join(dir, `doc${ext || '.bin'}`);
  try {
    fs.writeFileSync(f, buf);
    if (ext === '.pdf') {
      const txt = await run('pdftotext', ['-layout', f, '-']);
      if (txt && txt.replace(/\s/g, '').length > 40) return { text: txt, method: 'texte du PDF' };
      // PDF scanné : OCR des 3 premières pages
      if (await run('pdftoppm', ['-r', '200', '-l', '3', '-png', f, path.join(dir, 'p')]) === null) return { text: '', method: 'aucune' };
      let all = '';
      for (const p of fs.readdirSync(dir).filter((x) => /^p.*\.png$/.test(x)).sort()) all += `${await run('tesseract', [path.join(dir, p), '-', '-l', 'fra+eng']) || ''}\n`;
      return { text: all, method: all.trim() ? 'reconnaissance de texte (scan)' : 'aucune' };
    }
    if (['.jpg', '.jpeg', '.png', '.webp', '.heic', '.tif', '.tiff'].includes(ext)) {
      const t = await run('tesseract', [f, '-', '-l', 'fra+eng']);
      return { text: t || '', method: t ? 'reconnaissance de texte (photo)' : 'aucune' };
    }
    return { text: '', method: 'aucune' };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export function findDates(text) {
  const t = text.replace(/\u00a0/g, ' ');
  const out = [];
  const push = (d, m, y, idx) => {
    y = Number(y); if (y < 100) y += 2000; d = Number(d); m = Number(m);
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return;
    const before = t.slice(Math.max(0, idx - 40), idx).toLowerCase();
    out.push({ iso: `${y}-${pad(m)}-${pad(d)}`, end: /(\bau\b|jusqu|fin|expir|échéance|echeance|valable|validit|to\b|until)/.test(before.slice(-25)), idx });
  };
  for (const m of t.matchAll(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})\b/g)) push(m[1], m[2], m[3], m.index);
  for (const m of t.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) push(m[3], m[2], m[1], m.index);
  for (const m of t.matchAll(/\b(\d{1,2})(?:er)?\s+(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[uû]t|septembre|octobre|novembre|d[ée]cembre)\s+(\d{4})\b/gi)) push(m[1], MOIS[m[2].toLowerCase().replace('û', 'u')] || MOIS[m[2].toLowerCase()], m[3], m.index);
  return out;
}
export function suggest(text, person) {
  const dates = findDates(text), today = new Date().toISOString().slice(0, 10);
  const uniq = [...new Set(dates.map((d) => d.iso))].sort();
  const ends = dates.filter((d) => d.end).map((d) => d.iso).sort();
  const future = uniq.filter((d) => d >= today);
  const valid_until = ends.length ? ends[ends.length - 1] : future.length ? future[future.length - 1] : uniq[uniq.length - 1] || '';
  const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const nt = norm(text);
  const parts = norm(person).split(/[^a-z]+/).filter((p) => p.length > 1);
  const name_found = parts.length ? parts.filter((p) => nt.includes(p)).length / parts.length : 0;
  const issuer = ISSUERS.find((i) => new RegExp(`\\b${norm(i).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(nt)) || '';
  return { valid_until, dates: uniq.slice(-8), name_found: name_found >= 0.99 ? 'oui' : name_found > 0 ? 'partiel' : 'non', issuer };
}

// Analyse : rien n'est écrit sur disque au-delà du dossier temporaire, effacé aussitôt.
const pending = new Map(); // jeton -> { sha256, name, size, method, employee_id, field_id, at }
export async function analyze(buf, name, emp, field) {
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  const { text, method } = await extractText(buf, name);
  const s = text ? suggest(text, emp.name) : { valid_until: '', dates: [], name_found: 'non lu', issuer: '' };
  const token = crypto.randomBytes(16).toString('hex');
  for (const [k, v] of pending) if (Date.now() - v.at > 30 * 60000) pending.delete(k);
  pending.set(token, { sha256, name: path.basename(name).slice(0, 120), size: buf.length, method, employee_id: emp.id, field_id: field.id, at: Date.now() });
  return { token, sha256, method, ...s };
}

const san = (s) => String(s ?? '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '');
const fr = (iso) => (iso ? iso.split('-').reverse().join('/') : '—');
export async function confirm(token, { valid_until, issuer, note }, user) {
  const p = pending.get(token);
  if (!p) throw Object.assign(new Error('Analyse expirée : redépose le document.'), { statusCode: 400 });
  const emp = db.prepare('SELECT e.*, t.label team FROM employees e JOIN teams t ON t.id = e.team_id WHERE e.id = ?').get(p.employee_id);
  const field = db.prepare('SELECT * FROM fields WHERE id = ?').get(p.field_id);
  if (field.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(valid_until || '')) throw Object.assign(new Error('Date de validité obligatoire.'), { statusCode: 400 });
  const now = new Date();
  // Fiche PDF
  const pdf = await PDFDocument.create(), page = pdf.addPage([595.28, 841.89]);
  const reg = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const green = rgb(0.18, 0.42, 0.31), grey = rgb(0.36, 0.4, 0.38);
  page.drawRectangle({ x: 0, y: 781, width: 595.28, height: 61, color: green });
  page.drawText('FICHE DE VÉRIFICATION DE DOCUMENT', { x: 40, y: 812, size: 15, font: bold, color: rgb(1, 1, 1) });
  page.drawText(san(`Registre H&S - ${mailSettings().club_name}`), { x: 40, y: 794, size: 10, font: reg, color: rgb(0.88, 0.94, 0.9) });
  let y = 735;
  const row = (k, v, big = false) => {
    page.drawText(san(k), { x: 40, y, size: 10, font: reg, color: grey });
    const lines = san(v).match(/.{1,70}(\s|$)|.{1,70}/g) || ['—'];
    lines.forEach((l, i) => page.drawText(l.trim(), { x: 200, y: y - i * 14, size: big ? 13 : 11, font: big ? bold : reg }));
    y -= 14 * lines.length + 14;
  };
  row('Salarié', emp.name, true); row('Équipe', emp.team); row('Document', field.label, true);
  row(field.type === 'date' ? 'Valide jusqu\'au' : 'Statut', field.type === 'date' ? fr(valid_until) : 'Conforme (vérifié)', true);
  if (issuer) row('Assureur / organisme', issuer);
  if (note) row('Remarque', note);
  y -= 6; page.drawLine({ start: { x: 40, y }, end: { x: 555, y }, thickness: 0.6, color: rgb(0.8, 0.83, 0.8) }); y -= 24;
  row('Document original', `${p.name} (${Math.round(p.size / 1024)} Ko)`);
  row('Lecture', p.method);
  row('Empreinte SHA-256', `${p.sha256.slice(0, 32)}\n${p.sha256.slice(32)}`.replace('\n', ' '));
  row('Vérifié par', `${user.name} (${user.initials})`);
  row('Le', now.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short' }));
  y -= 10;
  const foot = [
    'L\'original n\'est pas conservé dans le registre H&S : il est archivé dans le registre SharePoint David Lloyd.',
    'Seules les informations ci-dessus sont enregistrées (minimisation des données personnelles).',
    'L\'empreinte SHA-256 permet de vérifier qu\'un fichier original correspond bien à cette fiche.'];
  for (const l of foot) { page.drawText(san(l), { x: 40, y, size: 8.5, font: reg, color: grey }); y -= 13; }
  const bytes = await pdf.save();
  const safe = emp.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_');
  const fname = `${safe}_${field.key}_${now.toISOString().slice(0, 10)}_${crypto.randomBytes(3).toString('hex')}.pdf`;
  fs.writeFileSync(path.join(FICHE_DIR, fname), bytes);
  const id = db.prepare(`INSERT INTO verifications (employee_id, field_id, doc_label, person, valid_until, issuer, note, sha256, orig_name, orig_size, method, verified_by, verified_at, file)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(emp.id, field.id, field.label, emp.name, field.type === 'date' ? valid_until : null, String(issuer || '').slice(0, 80), String(note || '').slice(0, 300), p.sha256, p.name, p.size, p.method, user.id, now.toISOString(), fname).lastInsertRowid;
  const value = field.type === 'date' ? valid_until : field.type === 'status' ? '✅' : null;
  if (value !== null) db.prepare(`INSERT INTO cells (employee_id, field_id, value, link, updated_at, updated_by) VALUES (?,?,?,'',?,?)
    ON CONFLICT(employee_id, field_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`).run(emp.id, field.id, value, now.toISOString(), user.id);
  pending.delete(token);
  audit(user.id, 'fiche de vérification créée', { employee: emp.name, field: field.label, valid_until });
  return { id, value };
}
export const listFor = (empId, fieldId) => db.prepare('SELECT v.id, v.valid_until, v.issuer, v.note, v.sha256, v.orig_name, v.verified_at, u.initials FROM verifications v JOIN users u ON u.id = v.verified_by WHERE employee_id = ? AND field_id = ? ORDER BY v.id DESC').all(empId, fieldId);
export const latestMap = () => db.prepare('SELECT employee_id, field_id, MAX(id) id FROM verifications GROUP BY employee_id, field_id').all();
