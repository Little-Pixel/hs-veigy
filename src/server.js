import Fastify from 'fastify';
import JSZip from 'jszip';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, audit, seedTeams, DATA_DIR, TEMPLATE_DIR, ARCHIVE_DIR, meta, setMeta } from './db.js';
import { FIELD_TYPES } from '../public/js/eval.js';
import * as ST from './staff.js';
import * as CT from './controls.js';
import { exportStaff } from './export.js';
import { mailSettings, saveMailSettings, sendMail, wrapHtml, adminRecipients, esc, splitEmails } from './mail.js';
import { startJobs } from './jobs.js';
import * as VF from './verify.js';
import * as AU from './audit.js';
import { exportAudit } from './audit-export.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 8091);
const SECURE = process.env.COOKIE_SECURE !== '0';
const SESSION_DAYS = 30;
const COOKIE = 'hs_session';
seedTeams();

const app = Fastify({ logger: { level: process.env.LOG_LEVEL || 'warn' }, bodyLimit: 4 * 1024 * 1024, trustProxy: true });
await app.register(fastifyCookie);
await app.register(fastifyMultipart, { limits: { fileSize: 25 * 1024 * 1024, files: 1 } });
await app.register(fastifyStatic, { root: path.join(ROOT, 'public'), index: 'index.html', setHeaders(res) { res.setHeader('Cache-Control', 'no-cache'); } });

const ROLE_RANK = { viewer: 1, admin: 2 };
const ROLES = Object.keys(ROLE_RANK);
const str = (v, max = 2000) => String(v ?? '').trim().slice(0, max);
const int = (v, d = 0) => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : d);
class HttpError extends Error { constructor(code, msg) { super(msg); this.statusCode = code; } }
const fail = (code, msg) => { throw new HttpError(code, msg); };
app.setErrorHandler((err, req, reply) => {
  const code = err.statusCode || 500;
  if (code >= 500) req.log.error(err);
  reply.code(code).send({ error: code >= 500 ? `Erreur serveur${err.message ? ` : ${err.message}` : ''}` : err.message });
});

// ------------------------------------------------------------------ sessions
function userFromReq(req) {
  const t = req.cookies[COOKIE]; if (!t) return null;
  const s = db.prepare('SELECT s.*, u.id uid, u.login, u.name, u.initials, u.role, u.must_change, u.active FROM sessions s JOIN users u ON u.id = s.user_id WHERE token = ?').get(t);
  if (!s || s.expires_at < Date.now() || !s.active) return null;
  if (s.expires_at - Date.now() < (SESSION_DAYS - 1) * 86400000) db.prepare('UPDATE sessions SET expires_at = ? WHERE token = ?').run(Date.now() + SESSION_DAYS * 86400000, t);
  return { id: s.uid, login: s.login, name: s.name, initials: s.initials, role: s.role, must_change: !!s.must_change };
}
function guard(minRole = 'viewer', { allowMustChange = false } = {}) {
  return async (req) => {
    if (req.method !== 'GET' && !/json|multipart/.test(req.headers['content-type'] || '') && req.headers['x-requested-with'] !== 'hs') fail(400, 'Requête refusée');
    const u = userFromReq(req);
    if (!u) fail(401, 'Session expirée, reconnecte-toi.');
    if (u.must_change && !allowMustChange) fail(403, 'Mot de passe à changer');
    if (ROLE_RANK[u.role] < ROLE_RANK[minRole]) fail(403, 'Accès réservé à l\'administrateur');
    req.user = u;
  };
}
const viewer = guard('viewer'), admin = guard('admin');
const attempts = new Map();
function throttle(key) {
  const t = Date.now(), a = (attempts.get(key) || []).filter((x) => t - x < 15 * 60000);
  if (a.length >= 8) fail(429, 'Trop de tentatives, réessaie dans 15 minutes.');
  a.push(t); attempts.set(key, a);
}
const tempPassword = () => `${crypto.randomBytes(3).toString('hex')}-${crypto.randomBytes(3).toString('hex')}`;
function sendFile(reply, file, name) {
  const ext = path.extname(name).toLowerCase();
  const types = { '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
  reply.header('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  reply.type(types[ext] || 'application/octet-stream');
  return Buffer.isBuffer(file) ? file : fs.createReadStream(file);
}

app.get('/robots.txt', async (req, reply) => reply.type('text/plain').send('User-agent: *\nDisallow: /\n'));
app.get('/api/health', async () => ({ ok: true }));
app.get('/update.json', async (req, reply) => {
  try { return reply.type('application/json').send(fs.readFileSync(path.join(DATA_DIR, 'update.json'))); } catch { return { state: 'inconnu' }; }
});
app.get('/sauvegarde/:f', async (req, reply) => {
  const f = req.params.f;
  if (!/^dl-[A-Za-z0-9]{16,}\.tar\.gz$/.test(f) || !fs.existsSync(path.join(DATA_DIR, f))) return reply.code(404).send('Introuvable');
  return sendFile(reply, path.join(DATA_DIR, f), 'hs-sauvegarde.tar.gz');
});

app.post('/api/login', async (req, reply) => {
  const login = str(req.body?.login, 64).toLowerCase(), pass = String(req.body?.password ?? '');
  throttle(`${login}|${req.ip}`);
  const u = db.prepare('SELECT * FROM users WHERE login = ? AND active = 1').get(login);
  if (!u || !bcrypt.compareSync(pass, u.pass_hash)) fail(401, 'Identifiant ou mot de passe incorrect.');
  attempts.delete(`${login}|${req.ip}`);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare('INSERT INTO sessions (token, user_id, expires_at, user_agent) VALUES (?,?,?,?)').run(token, u.id, Date.now() + SESSION_DAYS * 86400000, str(req.headers['user-agent'], 200));
  reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: SECURE, maxAge: SESSION_DAYS * 86400 });
  audit(u.id, 'connexion');
  return { ok: true, must_change: !!u.must_change };
});
app.post('/api/logout', async (req, reply) => {
  if (req.cookies[COOKIE]) db.prepare('DELETE FROM sessions WHERE token = ?').run(req.cookies[COOKIE]);
  reply.clearCookie(COOKIE, { path: '/' });
  return { ok: true };
});
app.post('/api/password', { preHandler: guard('viewer', { allowMustChange: true }) }, async (req) => {
  const { current, next } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(current ?? ''), u.pass_hash)) fail(400, 'Mot de passe actuel incorrect.');
  if (typeof next !== 'string' || next.length < 10) fail(400, 'Le nouveau mot de passe doit faire au moins 10 caractères.');
  if (next === current) fail(400, "Choisis un mot de passe différent de l'actuel.");
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?').run(bcrypt.hashSync(next, 10), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(u.id, req.cookies[COOKIE]);
  audit(u.id, 'mot de passe changé');
  return { ok: true };
});
app.get('/api/me', { preHandler: guard('viewer', { allowMustChange: true }) }, async (req) => ({ user: req.user, club: mailSettings().club_name, field_types: FIELD_TYPES, periodicities: CT.PERIODICITIES, placeholders: CT.PLACEHOLDER_HELP }));

// ------------------------------------------------------------------ accueil
app.get('/api/home', { preHandler: viewer }, async () => {
  const o = ST.overview(), controls = CT.controlsState().filter((c) => c.active);
  const s = ST.reminderSettings();
  return { staff: o, controls: controls.map((c) => ({ id: c.id, name: c.name, category: c.category, periodicity: c.periodicity, has_template: c.has_template, current_period: c.current_period, current: c.current && { generated_at: c.current.generated_at, completed_at: c.current.completed_at, done_at: c.current.done_at, id: c.current.id }, overdue: c.overdue, next_generation: c.next_generation, to_sign: c.to_sign, sign_required: c.sign_required })),
    reminders: { on: s.staff_reminders_on === '1', weekly_day: s.staff_weekly_day, weekly_hour: s.staff_weekly_hour, last_weekly: meta('staff_weekly_last'), last_alert: meta('staff_alert_last'), pending_alerts: ST.pendingAlerts().length },
    mail_ready: !!meta('smtp_host'),
    audit: (() => { try { const a = AU.state(); return a && { ...a.summary, title: a.title, soon: Object.values(a.docs).filter((d) => d.status !== 'green').length }; } catch { return null; } })(),
    mails: db.prepare('SELECT at, kind, recipients, ok, detail FROM mail_log ORDER BY id DESC LIMIT 8').all() };
});

// ------------------------------------------------------------------ suivi staff
app.get('/api/staff', { preHandler: viewer }, async () => ({ teams: ST.teamsFull(), overview: ST.overview(), fiches: Object.fromEntries(VF.latestMap().map((v) => [`${v.employee_id}|${v.field_id}`, v.id])) }));
// Fiches de vérification (l'original est lu puis effacé, jamais conservé)
app.post('/api/staff/verify/analyze', { preHandler: admin }, async (req) => {
  const b = {}; let file = null;
  for await (const part of req.parts()) {
    if (part.type === 'file') file = { buf: await part.toBuffer(), name: part.filename || 'document' };
    else b[part.fieldname] = part.value;
  }
  const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(b.employee_id), f = db.prepare('SELECT * FROM fields WHERE id = ?').get(b.field_id);
  if (!e || !f || e.team_id !== f.team_id) fail(404, 'Introuvable');
  if (VF.noFiche(f)) fail(400, 'Pas de fiche pour ce document : seul le statut est suivi.');
  if (!file?.buf.length) fail(400, 'Fichier manquant');
  if (!/\.(pdf|jpe?g|png|webp|heic|tiff?)$/i.test(file.name)) fail(400, 'Formats acceptés : PDF, JPG, PNG.');
  return VF.analyze(file.buf, file.name, e, f);
});
app.post('/api/staff/verify/confirm', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  return { ok: true, ...(await VF.confirm(String(b.token || ''), { valid_until: str(b.valid_until, 10), issuer: str(b.issuer, 80), note: str(b.note, 300) }, req.user)) };
});
app.get('/api/staff/verify', { preHandler: viewer }, async (req) => VF.listFor(Number(req.query.employee_id), Number(req.query.field_id)));
app.get('/api/verifications/:id/file', { preHandler: viewer }, async (req, reply) => {
  const v = db.prepare('SELECT * FROM verifications WHERE id = ?').get(req.params.id); if (!v) fail(404, 'Introuvable');
  const p = path.join(VF.FICHE_DIR, path.basename(v.file)); if (!fs.existsSync(p)) fail(404, 'Fichier introuvable');
  return sendFile(reply, p, v.file);
});
app.get('/api/staff/export.xlsx', { preHandler: viewer }, async (req, reply) => sendFile(reply, Buffer.from(await exportStaff()), `suivi-staff-HS_${new Date().toISOString().slice(0, 10)}.xlsx`));
app.put('/api/staff/cell', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(b.employee_id), f = db.prepare('SELECT * FROM fields WHERE id = ?').get(b.field_id);
  if (!e || !f || e.team_id !== f.team_id) fail(404, 'Introuvable');
  let value = str(b.value, 200); const link = str(b.link, 1000);
  if (link && !/^https:\/\//i.test(link)) fail(400, 'Le lien doit commencer par https://');
  if (f.type === 'date' && /^\d{2}\/\d{2}\/\d{4}$/.test(value)) { const [d, m, y] = value.split('/'); value = `${y}-${m}-${d}`; }
  db.prepare(`INSERT INTO cells (employee_id, field_id, value, link, updated_at, updated_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT(employee_id, field_id) DO UPDATE SET value = excluded.value, link = excluded.link, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
    .run(e.id, f.id, value, link, new Date().toISOString(), req.user.id);
  audit(req.user.id, 'document mis à jour', { employee: e.name, field: f.label, value });
  return { ok: true };
});
app.post('/api/staff/employees', { preHandler: admin }, async (req) => {
  const name = str(req.body?.name, 80), t = db.prepare('SELECT * FROM teams WHERE id = ?').get(req.body?.team_id);
  if (!name || !t) fail(400, 'Nom et équipe obligatoires.');
  const id = db.prepare('INSERT INTO employees (team_id, name) VALUES (?,?)').run(t.id, name).lastInsertRowid;
  audit(req.user.id, 'salarié ajouté', { name, team: t.label });
  return { ok: true, id };
});
app.put('/api/staff/employees/:id', { preHandler: admin }, async (req) => {
  const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(req.params.id); if (!e) fail(404, 'Introuvable');
  const name = str(req.body?.name ?? e.name, 80) || e.name, note = str(req.body?.note ?? e.note, 500);
  let team = e.team_id;
  if (req.body?.team_id && Number(req.body.team_id) !== e.team_id) {
    const t = db.prepare('SELECT * FROM teams WHERE id = ?').get(req.body.team_id); if (!t) fail(400, 'Équipe inconnue');
    team = t.id;
    // les colonnes de même clé suivent le salarié
    const map = db.prepare('SELECT o.id old_id, n.id new_id FROM fields o JOIN fields n ON n.key = o.key AND n.team_id = ? WHERE o.team_id = ?').all(team, e.team_id);
    db.transaction(() => {
      for (const m of map) db.prepare('UPDATE OR IGNORE cells SET field_id = ? WHERE employee_id = ? AND field_id = ?').run(m.new_id, e.id, m.old_id);
      db.prepare('DELETE FROM cells WHERE employee_id = ? AND field_id IN (SELECT id FROM fields WHERE team_id = ?)').run(e.id, e.team_id);
    })();
  }
  db.prepare('UPDATE employees SET name = ?, note = ?, team_id = ? WHERE id = ?').run(name, note, team, e.id);
  audit(req.user.id, 'salarié modifié', { name });
  return { ok: true };
});
app.delete('/api/staff/employees/:id', { preHandler: admin }, async (req) => {
  const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(req.params.id); if (!e) fail(404, 'Introuvable');
  db.prepare("UPDATE employees SET active = 0, left_at = datetime('now') WHERE id = ?").run(e.id);
  audit(req.user.id, 'salarié retiré du suivi', { name: e.name });
  return { ok: true };
});
// Relance manuelle d'un chef d'équipe pour un salarié : envoyée par l'app (réponses vers l'admin)
app.post('/api/staff/remind', { preHandler: admin }, async (req) => {
  const b = req.body || {}, to = splitEmails(str(b.to, 500)), cc = splitEmails(str(b.cc, 500));
  if (!to.length) fail(400, 'Indique l\'adresse du destinataire');
  if ([...to, ...cc].some((x) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x))) fail(400, 'Adresse e-mail invalide');
  const subject = str(b.subject, 200) || 'Relance document H&S', body = str(b.body, 5000);
  const html = wrapHtml(subject, body.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join(''));
  await sendMail({ to, cc, subject, html, kind: 'relance manuelle', ref: String(int(b.employee_id, 0) || ''), replyTo: adminRecipients()[0] });
  audit(req.user.id, 'relance envoyée', { to: to.join(', '), employee: int(b.employee_id, 0) });
  return { ok: true };
});
app.get('/api/staff/recap/:teamId', { preHandler: admin }, async (req) => {
  const t = ST.teamsFull().find((x) => x.id === Number(req.params.teamId)); if (!t) fail(404, 'Introuvable');
  return { ...ST.recapEmail(t), to: t.lead_email };
});
app.post('/api/staff/recap', { preHandler: admin }, async (req) => {
  const ids = req.body?.team_id ? [Number(req.body.team_id)] : null;
  const res = await ST.sendWeekly({ teamIds: ids, kind: 'recap-manuel' });
  audit(req.user.id, 'récap envoyé manuellement', res);
  return { ok: true, res };
});
app.get('/api/staff/alerts', { preHandler: admin }, async () => ST.pendingAlerts().map((a) => ({ team: a.team.label, employee: a.employee.name, field: a.field.label, day: a.due, days: a.r.days, threshold: a.th, lead: !!a.team.lead_email })));
app.post('/api/staff/alerts', { preHandler: admin }, async (req) => { const res = await ST.sendAlerts(); audit(req.user.id, 'alertes envoyées manuellement', res); return { ok: true, res }; });
app.post('/api/staff/import', { preHandler: admin }, async (req) => {
  let rows = req.body?.rows;
  if (typeof rows === 'string') { try { rows = JSON.parse(rows); } catch { fail(400, 'Fichier illisible (JSON attendu).'); } }
  if (!Array.isArray(rows)) fail(400, 'Format inattendu.');
  return { ok: true, ...ST.importLegacy(rows.map((r) => r.data || r), req.user.id, { replace: !!req.body?.replace }) };
});

app.post('/api/staff/import-xlsx', { preHandler: admin }, async (req) => {
  let buf = null, replace = false;
  for await (const part of req.parts()) {
    if (part.type === 'file') buf = await part.toBuffer();
    else if (part.fieldname === 'replace') replace = part.value === '1';
  }
  if (!buf || buf.subarray(0, 2).toString('latin1') !== 'PK') fail(400, 'Fichier Excel (.xlsx) attendu.');
  const { rows, unknown } = await ST.rowsFromXlsx(buf);
  if (!rows.length) fail(400, 'Aucun salarié trouvé : le classeur doit avoir une section par équipe (titre, puis une ligne « Nom » avec les colonnes).');
  return { ok: true, ...ST.importLegacy(rows, req.user.id, { replace }), unknown };
});
// équipes et colonnes
app.post('/api/admin/teams', { preHandler: admin }, async (req) => {
  const label = str(req.body?.label, 80); if (!label) fail(400, 'Nom obligatoire');
  const code = `${label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 30)}_${crypto.randomBytes(2).toString('hex')}`;
  const sort = (db.prepare('SELECT MAX(sort) m FROM teams').get().m ?? 0) + 1;
  const id = db.prepare('INSERT INTO teams (code, label, sort) VALUES (?,?,?)').run(code, label, sort).lastInsertRowid;
  audit(req.user.id, 'équipe créée', { label }); return { ok: true, id };
});
app.put('/api/admin/teams/:id', { preHandler: admin }, async (req) => {
  const t = db.prepare('SELECT * FROM teams WHERE id = ?').get(req.params.id); if (!t) fail(404, 'Introuvable');
  const b = req.body || {};
  const lead_email = str(b.lead_email ?? t.lead_email, 300);
  if (lead_email && lead_email.split(/[,;\s]+/).some((x) => x && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) fail(400, 'Adresse e-mail invalide');
  db.prepare('UPDATE teams SET label = ?, lead_name = ?, lead_email = ?, sort = ?, active = ? WHERE id = ?')
    .run(str(b.label ?? t.label, 80) || t.label, str(b.lead_name ?? t.lead_name, 80), lead_email, int(b.sort, t.sort), b.active === undefined ? t.active : (b.active ? 1 : 0), t.id);
  audit(req.user.id, 'équipe modifiée', { label: t.label }); return { ok: true };
});
app.post('/api/admin/fields', { preHandler: admin }, async (req) => {
  const b = req.body || {}, t = db.prepare('SELECT * FROM teams WHERE id = ?').get(b.team_id);
  const label = str(b.label, 60);
  if (!t || !label || !FIELD_TYPES[b.type]) fail(400, 'Équipe, nom et type obligatoires.');
  let key = label.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'col';
  while (db.prepare('SELECT 1 FROM fields WHERE team_id = ? AND key = ?').get(t.id, key)) key += '_2';
  const sort = (db.prepare('SELECT MAX(sort) m FROM fields WHERE team_id = ?').get(t.id).m ?? 0) + 1;
  db.prepare('INSERT INTO fields (team_id, key, label, type, sort) VALUES (?,?,?,?,?)').run(t.id, key, label, b.type, sort);
  audit(req.user.id, 'colonne ajoutée', { team: t.label, label }); return { ok: true };
});
app.put('/api/admin/fields/:id', { preHandler: admin }, async (req) => {
  const f = db.prepare('SELECT * FROM fields WHERE id = ?').get(req.params.id); if (!f) fail(404, 'Introuvable');
  const b = req.body || {};
  if (b.type && !FIELD_TYPES[b.type]) fail(400, 'Type invalide');
  db.prepare('UPDATE fields SET label = ?, type = ?, sort = ?, alert = ?, active = ? WHERE id = ?')
    .run(str(b.label ?? f.label, 60) || f.label, b.type || f.type, int(b.sort, f.sort), b.alert === undefined ? f.alert : (b.alert ? 1 : 0), b.active === undefined ? f.active : (b.active ? 1 : 0), f.id);
  audit(req.user.id, 'colonne modifiée', { label: f.label }); return { ok: true };
});
app.get('/api/admin/teams', { preHandler: admin }, async () => ST.teamsFull({ all: true }).map(({ employees, ...t }) => ({ ...t, n: employees.length })));

// ------------------------------------------------------------------ contrôles
app.get('/api/controls', { preHandler: viewer }, async () => CT.controlsState());
function controlFields(b, c = {}) {
  const per = b.periodicity ?? c.periodicity;
  if (!CT.PERIODICITIES[per]) fail(400, 'Périodicité invalide');
  const recipients = str(b.recipients ?? c.recipients, 500);
  if (recipients && recipients.split(/[,;\s]+/).some((x) => x && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) fail(400, 'Adresse e-mail invalide dans les destinataires');
  return { name: str(b.name ?? c.name, 120), category: str(b.category ?? c.category, 60), periodicity: per,
    offset_days: Math.max(0, Math.min(31, int(b.offset_days ?? c.offset_days, 0))), gen_hour: Math.max(0, Math.min(23, int(b.gen_hour ?? c.gen_hour, 6))),
    recipients, instructions: str(b.instructions ?? c.instructions, 1000), pdf_stamp: str(b.pdf_stamp ?? c.pdf_stamp ?? 'Période : {{PERIODE}}', 120) || 'Période : {{PERIODE}}',
    pdf_pos: ['haut-droite', 'haut-gauche', 'bas-droite', 'bas-gauche'].includes(b.pdf_pos) ? b.pdf_pos : (c.pdf_pos || 'haut-droite'),
    active: b.active === undefined ? (c.active ?? 1) : (b.active ? 1 : 0), sort: int(b.sort ?? c.sort, 0),
    sign_required: b.sign_required === undefined ? (c.sign_required ?? 0) : (b.sign_required ? 1 : 0) };
}
app.post('/api/controls', { preHandler: admin }, async (req) => {
  const v = controlFields(req.body || {}); if (!v.name) fail(400, 'Nom obligatoire');
  const id = db.prepare('INSERT INTO controls (name, category, periodicity, offset_days, gen_hour, recipients, instructions, pdf_stamp, pdf_pos, active, sort, sign_required) VALUES (@name,@category,@periodicity,@offset_days,@gen_hour,@recipients,@instructions,@pdf_stamp,@pdf_pos,@active,@sort,@sign_required)').run(v).lastInsertRowid;
  audit(req.user.id, 'contrôle créé', { name: v.name }); return { ok: true, id };
});
app.put('/api/controls/:id', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  const v = controlFields(req.body || {}, c);
  db.prepare('UPDATE controls SET name=@name, category=@category, periodicity=@periodicity, offset_days=@offset_days, gen_hour=@gen_hour, recipients=@recipients, instructions=@instructions, pdf_stamp=@pdf_stamp, pdf_pos=@pdf_pos, active=@active, sort=@sort, sign_required=@sign_required WHERE id=@id').run({ ...v, id: c.id });
  audit(req.user.id, 'contrôle modifié', { name: v.name }); return { ok: true };
});
app.post('/api/controls/:id/template', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  const f = await req.file(); if (!f) fail(400, 'Fichier manquant');
  const ext = path.extname(f.filename).toLowerCase().replace('.', '');
  if (!['docx', 'xlsx', 'pdf'].includes(ext)) fail(400, 'Formats acceptés : Word (.docx), Excel (.xlsx), PDF. Pour un .doc ou .xls, enregistre-le d\'abord au nouveau format.');
  const buf = await f.toBuffer();
  const sig = buf.subarray(0, 4).toString('latin1');
  if ((ext === 'pdf' && sig !== '%PDF') || (ext !== 'pdf' && sig !== 'PK\u0003\u0004')) fail(400, 'Le fichier ne correspond pas à son extension.');
  for (const e of ['docx', 'xlsx', 'pdf']) { try { fs.unlinkSync(path.join(TEMPLATE_DIR, `${c.id}.${e}`)); } catch { /* absent */ } }
  fs.writeFileSync(path.join(TEMPLATE_DIR, `${c.id}.${ext}`), buf);
  db.prepare('UPDATE controls SET file_type = ?, file_name = ? WHERE id = ?').run(ext, str(f.filename, 200), c.id);
  // balises trouvées (pour vérifier le modèle)
  let found = [];
  if (ext !== 'pdf') {
    const JSZip = (await import('jszip')).default, zip = await JSZip.loadAsync(buf);
    let txt = ''; for (const n of Object.keys(zip.files).filter((x) => /\.xml$/.test(x))) txt += (await zip.file(n).async('string')).replace(/<[^>]+>/g, '');
    found = [...new Set([...txt.matchAll(/\{\{\s*([A-Z_0-9]+)\s*\}\}/g)].map((m) => m[1]))];
  }
  const nf = await CT.refreshFormCount(db.prepare('SELECT * FROM controls WHERE id = ?').get(c.id));
  if (nf) found.push(`${nf} champ(s) à remplir`);
  audit(req.user.id, 'modèle déposé', { control: c.name, file: f.filename });
  return { ok: true, file_type: ext, placeholders: found };
});
// Pack de contrôles : zip avec manifest.json + modèles (créé par Claude à partir des documents du club)
app.post('/api/controls/import-pack', { preHandler: admin }, async (req) => {
  const f = await req.file(); if (!f) fail(400, 'Fichier manquant');
  const JSZip = (await import('jszip')).default; let zip;
  try { zip = await JSZip.loadAsync(await f.toBuffer()); } catch { fail(400, 'Archive .zip illisible'); }
  const man = JSON.parse(await zip.file('manifest.json')?.async('string') || 'null');
  if (!man?.controls?.length && !man?.records?.length) fail(400, 'manifest.json absent ou vide');
  const out = [];
  for (const m of man.controls || []) {
    const v = controlFields(m); if (!v.name) continue;
    const ex = db.prepare('SELECT * FROM controls WHERE name = ?').get(v.name);
    const id = ex ? ex.id : db.prepare('INSERT INTO controls (name, category, periodicity, offset_days, gen_hour, recipients, instructions, pdf_stamp, pdf_pos, active, sort, sign_required) VALUES (@name,@category,@periodicity,@offset_days,@gen_hour,@recipients,@instructions,@pdf_stamp,@pdf_pos,@active,@sort,@sign_required)').run(v).lastInsertRowid;
    if (ex) db.prepare('UPDATE controls SET category=@category, periodicity=@periodicity, offset_days=@offset_days, gen_hour=@gen_hour, instructions=@instructions, sign_required=@sign_required, sort=@sort, pdf_stamp=@pdf_stamp, pdf_pos=@pdf_pos WHERE id=@id').run({ ...v, id });
    db.prepare('UPDATE controls SET pdf_form = ?, sign_rows = ? WHERE id = ?').run(m.pdf_form ? JSON.stringify(m.pdf_form) : null, m.sign_rows ? 1 : 0, id);
    const file = m.file && zip.file(m.file);
    if (file) {
      const ext = path.extname(m.file).toLowerCase().slice(1);
      if (['docx', 'xlsx', 'pdf'].includes(ext)) {
        for (const e of ['docx', 'xlsx', 'pdf']) { try { fs.unlinkSync(path.join(TEMPLATE_DIR, `${id}.${e}`)); } catch { /* absent */ } }
        fs.writeFileSync(path.join(TEMPLATE_DIR, `${id}.${ext}`), await file.async('nodebuffer'));
        db.prepare('UPDATE controls SET file_type = ?, file_name = ? WHERE id = ?').run(ext, path.basename(m.file), id);
        await CT.refreshFormCount(db.prepare('SELECT * FROM controls WHERE id = ?').get(id));
      }
    }
    out.push({ name: v.name, updated: !!ex });
  }
  // Relevés passés (feuilles papier retranscrites) : valeurs + scan au verso, non signés numériquement
  const records = [];
  for (const rec of man.records || []) {
    const c = db.prepare('SELECT * FROM controls WHERE name = ?').get(String(rec.control || ''));
    const doneOn = dayOk(rec.done_on);
    if (!c || !doneOn) { records.push({ control: rec.control, error: !c ? 'contrôle introuvable' : 'date invalide' }); continue; }
    const p = CT.periodOf(c.periodicity, new Date(`${doneOn}T12:00:00`));
    const ex = db.prepare('SELECT * FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
    if (ex?.signed_at || ex?.completed_at) { records.push({ control: c.name, period: p.label, skipped: 'déjà renseigné' }); continue; }
    const values = formValues(rec.values);
    if (values) await CT.generate(c, p, { mail: false, userId: req.user.id, form: values }); else CT.runFor(c, p);
    // brouillon : valeurs préremplies pour la période, à vérifier puis signer dans l'app (rien n'est marqué fait)
    if (rec.draft) { records.push({ control: c.name, period: p.label, draft: true }); continue; }
    const scan = rec.scan && zip.file(rec.scan);
    const ext = scan ? path.extname(rec.scan).toLowerCase().replace('.jpeg', '.jpg') : null;
    const r = runById(db.prepare('SELECT id FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key).id);
    await completeRun(r, { upload: scan ? { ext, buf: await scan.async('nodebuffer') } : null, visa: null, comment: str(rec.comment, 1000), doneOn, merge: true, user: req.user });
    if (!scan && r.file) db.prepare('UPDATE control_runs SET completed_file = file, completed_name = ? WHERE id = ? AND completed_file IS NULL').run(`${c.name}_${p.key}${path.extname(r.file)}`, r.id);
    records.push({ control: c.name, period: p.label });
  }
  // Points d'audit non applicables (sans écraser un choix déjà fait dans l'app)
  let auditSet = 0;
  for (const a of man.audit_points || []) {
    if (!AU.catalog()?.points.some((p) => p.id === a.point_id)) continue;
    if (db.prepare('SELECT 1 FROM audit_point WHERE point_id = ?').get(a.point_id)) continue;
    AU.setPoint(a.point_id, !!a.na, str(a.note, 1000), req.user.id); auditSet++;
  }
  audit(req.user.id, 'pack de contrôles importé', { n: out.length, records: records.length, audit: auditSet }); return { ok: true, controls: out, records, audit_points: auditSet };
});
app.get('/api/controls/:id/template', { preHandler: viewer }, async (req, reply) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id);
  if (!c?.file_type || !fs.existsSync(CT.templatePath(c))) fail(404, 'Aucun modèle');
  return sendFile(reply, CT.templatePath(c), c.file_name || `modele.${c.file_type}`);
});
const dateParam = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? new Date(`${s}T12:00:00`) : null);
app.get('/api/controls/:id/preview', { preHandler: admin }, async (req, reply) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id);
  if (!c?.file_type || !fs.existsSync(CT.templatePath(c))) fail(404, 'Aucun modèle');
  const p = dateParam(req.query.date) ? CT.periodOf(c.periodicity, dateParam(req.query.date)) : CT.targetPeriod(c);
  return sendFile(reply, await CT.fillFor(c, p), `APERCU_${c.name}_${p.key}.${c.file_type}`);
});
app.post('/api/controls/:id/generate', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  const p = dateParam(req.body?.date) ? CT.periodOf(c.periodicity, dateParam(req.body.date)) : CT.targetPeriod(c);
  let mailError = null, run;
  try { run = await CT.generate(c, p, { mail: !!req.body?.mail, userId: req.user.id }); }
  catch (e) { if (!/Envoi|E-mail|destinataire/i.test(e.message)) throw e; mailError = e.message; run = db.prepare('SELECT * FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key); }
  return { ok: true, run, mail_error: mailError };
});
const sigPng = (d) => {
  const m = String(d || '').match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  if (!m) fail(400, 'Signature manquante');
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 200 || buf.length > 600000 || buf.subarray(1, 4).toString() !== 'PNG') fail(400, 'Signature invalide');
  return buf;
};
// Signature (à l'avance possible) d'une ou plusieurs périodes : le document signé part à l'heure prévue, ou tout de suite si l'heure est passée.
app.post('/api/controls/:id/sign', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  const png = sigPng(req.body?.signature), dates = (Array.isArray(req.body?.dates) ? req.body.dates : []).slice(0, 12);
  if (!dates.length) fail(400, 'Aucune période choisie');
  const form = formValues(req.body?.values);
  const png2 = req.body?.signature2 ? sigPng(req.body.signature2) : null;
  if (c.sign_rows) return signRows(c, dates, form, png, req.user);
  const res = [];
  for (const d of dates) {
    const dt = dateParam(d); if (!dt) continue;
    const p = CT.periodOf(c.periodicity, dt), at = new Date(p.start); at.setDate(at.getDate() - (c.offset_days || 0)); at.setHours(c.gen_hour ?? 6, 0, 0, 0);
    const sendNow = new Date() >= at;
    try {
      await CT.generate(c, p, { mail: sendNow, signer: { id: req.user.id, name: req.user.name, png, png2 }, ...(form ? { form } : {}) });
      res.push({ period: p.key, sent: sendNow });
    } catch (e) { res.push({ period: p.key, error: e.message }); }
  }
  return { ok: true, res };
});
// Feuille signée ligne par ligne (ex. HS15 : un test par semaine sur une feuille trimestrielle) :
// seules les lignes nouvelles ou modifiées reçoivent la signature du jour, les autres gardent la leur.
// Une ligne datée dans le futur ne peut pas être signée. Rien n'est envoyé par e-mail (bouton ✉ pour l'envoyer).
const parseFrDate = (t) => { const m = String(t || '').trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/); if (!m) return null; const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]); return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`; };
async function signRows(c, dates, form, png, user) {
  if (dates.length !== 1) fail(400, 'Une seule période à la fois pour une feuille signée ligne par ligne');
  const dt = dateParam(dates[0]); if (!dt) fail(400, 'Période invalide');
  const p = CT.periodOf(c.periodicity, dt), run = CT.runFor(c, p);
  const fields = await CT.formSpec(c), vals = form || {}, old = run.form_values ? JSON.parse(run.form_values) : {};
  const rowSigs = run.row_sigs ? JSON.parse(run.row_sigs) : {};
  const groups = {}; for (const f of fields.filter((x) => x.table)) (groups[f.rk] ||= []).push(f);
  const today = new Date().toISOString().slice(0, 10), changed = [];
  const v = (f, src) => String(src[f.i] ?? f.def ?? '').trim();
  for (const [rk, fs_] of Object.entries(groups)) {
    const df = fs_.find((f) => /^date\b/i.test(f.label)); if (!df) continue;
    const d = v(df, vals);
    if (!d) { delete rowSigs[rk]; continue; }
    const iso = parseFrDate(d); if (!iso) fail(400, `Date illisible « ${d} » (ligne ${fs_[0].row}) : format jj/mm/aa`);
    if (iso > today) fail(400, `Ligne ${fs_[0].row} datée du ${d} : une ligne se signe le jour du test, pas à l'avance.`);
    if (!rowSigs[rk] || fs_.some((f) => v(f, vals) !== v(f, old))) changed.push(rk);
  }
  if (!changed.length && Object.keys(rowSigs).length === Object.keys(run.row_sigs ? JSON.parse(run.row_sigs) : {}).length) fail(400, 'Aucune nouvelle ligne à signer : saisis la date du test sur la ligne concernée.');
  if (changed.length) {
    const dir = path.join(ARCHIVE_DIR, String(c.id)); fs.mkdirSync(dir, { recursive: true });
    const sf = path.join(dir, `signature_${p.key}_lignes_${Date.now()}.png`); fs.writeFileSync(sf, png);
    for (const rk of changed) rowSigs[rk] = { file: path.relative(ARCHIVE_DIR, sf), name: user.name, at: new Date().toISOString() };
  }
  db.prepare('UPDATE control_runs SET row_sigs = ? WHERE id = ?').run(JSON.stringify(rowSigs), run.id);
  await CT.generate(c, p, { mail: false, signer: { id: user.id, name: user.name, png }, form: vals });
  audit(user.id, 'lignes signées', { control: c.name, period: p.key, rows: changed.length });
  return { ok: true, res: [{ period: p.key, sent: false, rows: changed.length }] };
}
// Champs à remplir {{?…}} : valeurs envoyées par l'app → { index: texte }
function formValues(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (/^\d{1,4}$/.test(k) && x !== null && x !== undefined) out[k] = String(x).slice(0, 200);
  return out;
}
app.get('/api/controls/:id/form', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  const p = dateParam(req.query.date) ? CT.periodOf(c.periodicity, dateParam(req.query.date)) : CT.targetPeriod(c);
  const run = db.prepare('SELECT form_values, signed_at, row_sigs FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
  return { period: { key: p.key, label: p.label }, fields: CT.fieldDefaults(await CT.formSpec(c), p), sig2: await CT.hasSig2(c), sign_rows: !!c.sign_rows,
    row_sigs: run?.row_sigs ? Object.fromEntries(Object.entries(JSON.parse(run.row_sigs)).map(([k, x]) => [k, { name: x.name, at: x.at }])) : {}, values: run?.form_values ? JSON.parse(run.form_values) : null, signed_at: run?.signed_at || null };
});
// Enregistrement des champs sans signer (brouillon) : le document non signé est régénéré, rien n'est envoyé.
app.post('/api/controls/:id/draft', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  const dt = dateParam(req.body?.date); if (!dt) fail(400, 'Période manquante');
  const p = CT.periodOf(c.periodicity, dt);
  const run = db.prepare('SELECT signed_at FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
  if (run?.signed_at) fail(400, 'Document déjà signé : pour le corriger, signe-le à nouveau.');
  await CT.generate(c, p, { mail: false, userId: req.user.id, form: formValues(req.body?.values) || {} });
  return { ok: true };
});
app.delete('/api/controls/:id', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  if (req.query.definitif === '1') {
    if (db.prepare('SELECT COUNT(*) n FROM control_runs WHERE control_id = ? AND (generated_at IS NOT NULL OR completed_at IS NOT NULL)').get(c.id).n) fail(400, "Ce contrôle a des documents archivés : désactive-le plutôt que de le supprimer.");
    db.prepare('DELETE FROM controls WHERE id = ?').run(c.id);
    for (const e of ['docx', 'xlsx', 'pdf']) { try { fs.unlinkSync(path.join(TEMPLATE_DIR, `${c.id}.${e}`)); } catch { /* absent */ } }
  } else db.prepare('UPDATE controls SET active = 0 WHERE id = ?').run(c.id);
  audit(req.user.id, req.query.definitif === '1' ? 'contrôle supprimé' : 'contrôle désactivé', { name: c.name }); return { ok: true };
});
const runById = (id) => db.prepare('SELECT r.*, c.name control_name, c.file_type FROM control_runs r JOIN controls c ON c.id = r.control_id WHERE r.id = ?').get(id);
const inArchive = (rel) => { const p = path.resolve(ARCHIVE_DIR, rel || ''); if (!rel || !p.startsWith(ARCHIVE_DIR + path.sep) || !fs.existsSync(p)) fail(404, 'Fichier introuvable'); return p; };
app.get('/api/runs/:id/file', { preHandler: viewer }, async (req, reply) => { const r = runById(req.params.id); if (!r) fail(404, 'Introuvable'); const p = inArchive(r.file); return sendFile(reply, p, path.basename(p)); });
app.get('/api/runs/:id/completed', { preHandler: viewer }, async (req, reply) => { const r = runById(req.params.id); if (!r) fail(404, 'Introuvable'); const p = inArchive(r.completed_file); return sendFile(reply, p, r.completed_name || path.basename(p)); });
// Feuille papier rendue : scan (PDF ou photo), visa éventuel, date de réalisation.
// merge = 1 : le scan est ajouté au verso du document généré par l'app (si c'est un PDF).
async function completeRun(r, { upload, visa, comment, doneOn, merge, user }) {
  let rel = r.completed_file, name = r.completed_name, scanRel = r.scan_file || null;
  const dir = path.join(ARCHIVE_DIR, String(r.control_id)); fs.mkdirSync(dir, { recursive: true });
  // scan d'origine conservé à part : il est réutilisé si le document de l'app est régénéré (signature ajoutée…)
  if (upload && ['.pdf', '.jpg', '.png'].includes(upload.ext)) { const sf = path.join(dir, `SCAN_${r.period}_${Date.now()}${upload.ext}`); fs.writeFileSync(sf, upload.buf); scanRel = path.relative(ARCHIVE_DIR, sf); }
  else if (!upload && merge && scanRel && fs.existsSync(path.join(ARCHIVE_DIR, scanRel))) upload = { ext: path.extname(scanRel).toLowerCase(), buf: fs.readFileSync(path.join(ARCHIVE_DIR, scanRel)) };
  const genPdf = r.file && /\.pdf$/i.test(r.file) && fs.existsSync(path.join(ARCHIVE_DIR, r.file)) ? path.join(ARCHIVE_DIR, r.file) : null;
  if (upload) {
    let { ext, buf } = upload;
    if (visa && ['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) { buf = await CT.stampVisa(buf, ext, visa, `${user.name}`); ext = '.pdf'; }
    if (merge && genPdf && ['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) { buf = await CT.appendScan(fs.readFileSync(genPdf), buf, ext); ext = '.pdf'; }
    const f = path.join(dir, `COMPLETE_${r.period}_${Date.now()}${ext}`); fs.writeFileSync(f, buf);
    rel = path.relative(ARCHIVE_DIR, f); name = `${r.control_name}_${r.period}_complete${ext}`;
  } else if (visa && rel && /\.(pdf|jpe?g|png)$/i.test(rel)) {
    const ext = path.extname(rel).toLowerCase(), buf = await CT.stampVisa(fs.readFileSync(inArchive(rel)), ext, visa, user.name);
    const f = path.join(dir, `COMPLETE_${r.period}_${Date.now()}.pdf`); fs.writeFileSync(f, buf);
    rel = path.relative(ARCHIVE_DIR, f); name = `${r.control_name}_${r.period}_complete.pdf`;
  }
  db.prepare('UPDATE control_runs SET completed_at = ?, completed_by = ?, completed_file = ?, completed_name = ?, comment = ?, done_on = ?, scan_file = ? WHERE id = ?').run(new Date().toISOString(), user.id, rel, name, comment ?? r.comment, doneOn || r.done_on || null, scanRel, r.id);
  if (visa) db.prepare('UPDATE control_runs SET visa_at = ?, visa_by = ? WHERE id = ?').run(new Date().toISOString(), user.id, r.id);
}
async function readCompleteParts(req, extra = {}) {
  const out = { upload: null, visa: null, fields: {} };
  for await (const part of req.parts({ limits: { files: 1, fileSize: 25 * 1024 * 1024 } })) {
    if (part.type === 'file') {
      const ext = path.extname(part.filename).toLowerCase();
      if (!['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.xlsx'].includes(ext)) fail(400, 'Formats acceptés : PDF, JPG, PNG, Word, Excel.');
      const buf = await part.toBuffer(); if (buf.length) out.upload = { ext: ext === '.jpeg' ? '.jpg' : ext, buf };
    } else if (part.fieldname === 'visa' && part.value) out.visa = sigPng(part.value);
    else out.fields[part.fieldname] = part.value;
  }
  return out;
}
const dayOk = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
app.post('/api/runs/:id/complete', { preHandler: admin }, async (req) => {
  const r = runById(req.params.id); if (!r) fail(404, 'Introuvable');
  if (!req.isMultipart()) { db.prepare('UPDATE control_runs SET completed_at = ?, completed_by = ?, comment = ? WHERE id = ?').run(new Date().toISOString(), req.user.id, str(req.body?.comment ?? r.comment, 1000), r.id); return { ok: true }; }
  const { upload, visa, fields } = await readCompleteParts(req);
  await completeRun(r, { upload, visa, comment: str(fields.comment ?? r.comment, 1000), doneOn: dayOk(fields.done_on), merge: fields.merge === '1', user: req.user });
  audit(req.user.id, 'contrôle complété', { control: r.control_name, period: r.period }); return { ok: true };
});
// Relevé passé ou fait sur papier : période choisie par la date de réalisation, retranscription facultative
// (champs + signature → document de l'app), scan de la feuille papier ajouté au verso.
app.post('/api/controls/:id/past', { preHandler: admin }, async (req) => {
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(req.params.id); if (!c) fail(404, 'Introuvable');
  if (!req.isMultipart()) fail(400, 'Envoi invalide');
  const { upload, fields } = await readCompleteParts(req);
  const doneOn = dayOk(fields.done_on); if (!doneOn) fail(400, 'Date de réalisation manquante');
  if (doneOn > new Date().toISOString().slice(0, 10)) fail(400, 'La date de réalisation ne peut pas être dans le futur');
  let values = null; try { values = fields.values ? formValues(JSON.parse(fields.values)) : null; } catch { fail(400, 'Valeurs illisibles'); }
  const png = fields.signature ? sigPng(fields.signature) : null;
  const p = CT.periodOf(c.periodicity, new Date(`${doneOn}T12:00:00`));
  if (values || png) await CT.generate(c, p, { mail: false, userId: req.user.id, form: values || {}, ...(png ? { signer: { id: req.user.id, name: req.user.name, png } } : {}) });
  else CT.runFor(c, p);
  const r = runById(db.prepare('SELECT id FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key).id);
  if (!upload && !values && !png && !r.scan_file) fail(400, 'Joins le scan de la feuille ou retranscris-la');
  await completeRun(r, { upload, visa: null, comment: str(fields.comment, 1000), doneOn, merge: true, user: req.user });
  if (!upload && !r.completed_file && r.file) db.prepare('UPDATE control_runs SET completed_file = file, completed_name = ? WHERE id = ?').run(`${c.name}_${p.key}${path.extname(r.file)}`, r.id);
  audit(req.user.id, 'relevé passé ajouté', { control: c.name, period: p.key, done_on: doneOn }); return { ok: true, period: p.label };
});
app.post('/api/runs/:id/uncomplete', { preHandler: admin }, async (req) => {
  const r = runById(req.params.id); if (!r) fail(404, 'Introuvable');
  db.prepare('UPDATE control_runs SET completed_at = NULL, completed_by = NULL WHERE id = ?').run(r.id);
  audit(req.user.id, 'contrôle rouvert', { control: r.control_name, period: r.period }); return { ok: true };
});
app.post('/api/runs/:id/mail', { preHandler: admin }, async (req) => {
  const r = runById(req.params.id); if (!r) fail(404, 'Introuvable');
  const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(r.control_id), p = CT.periodOf(c.periodicity, new Date(`${r.start_day}T12:00:00`));
  await CT.mailRun(c, p, inArchive(r.file)); return { ok: true };
});

// ------------------------------------------------------------------ audit H&S
app.get('/api/audit', { preHandler: viewer }, async () => AU.state() || { empty: true });
app.post('/api/audit/catalog', { preHandler: admin }, async (req) => {
  let obj = null;
  if (req.isMultipart()) { const f = await req.file(); if (!f) fail(400, 'Aucun fichier'); try { obj = JSON.parse((await f.toBuffer()).toString('utf8')); } catch { fail(400, 'Fichier JSON illisible'); } }
  else obj = req.body;
  try { const c = AU.saveCatalog(obj); audit(req.user.id, 'référentiel d\'audit importé', { title: c.title, points: c.points.length }); return { ok: true, points: c.points.length }; }
  catch (e) { fail(400, e.message); }
});
const PROOF_EXT = ['.pdf', '.jpg', '.jpeg', '.png', '.docx', '.xlsx', '.doc', '.xls', '.msg', '.eml'];
const dayOrNull = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
app.post('/api/audit/evidence', { preHandler: admin }, async (req) => {
  const cat = AU.catalog(); if (!cat) fail(400, 'Importe d\'abord le référentiel');
  const v = {}, uploads = [];
  if (req.isMultipart()) {
    for await (const part of req.parts({ limits: { files: 8, fileSize: 25 * 1024 * 1024 } })) {
      if (part.type === 'file') {
        const ext = path.extname(part.filename).toLowerCase();
        if (!PROOF_EXT.includes(ext)) fail(400, 'Formats acceptés : PDF, images, Word, Excel, e-mail.');
        const buf = await part.toBuffer(); if (buf.length) uploads.push({ ext, buf, name: path.basename(part.filename).slice(0, 150), field: part.fieldname });
      } else v[part.fieldname] = part.value;
    }
  } else Object.assign(v, req.body || {});
  const key = str(v.doc_key, 60); if (!cat.documents[key]) fail(400, 'Document inconnu');
  const url = str(v.url, 1000); if (url && !/^https:\/\//i.test(url)) fail(400, 'Le lien doit commencer par https://');
  if (!uploads.length && !url) fail(400, 'Prends une photo, joins un fichier ou colle un lien (SharePoint…)');
  const docDate = dayOrNull(v.doc_date); if (!docDate) fail(400, 'Date du document manquante');
  const label = str(v.label, 200) || cat.documents[key].label;
  // Photos (prises avec l'appareil ou choisies) : regroupées dans un PDF horodaté. Sinon : un seul fichier.
  const photos = uploads.filter((u) => u.field === 'photo' && ['.jpg', '.jpeg', '.png'].includes(u.ext));
  let file = null, fileName = null, kind = null, buf = null, ext = null;
  if (photos.length) {
    buf = await AU.photosToPdf(photos, label, mailSettings().club_name || 'David Lloyd Veigy'); ext = '.pdf'; kind = 'photo';
    fileName = `Photo_${key}_${docDate}.pdf`;
  } else if (uploads.length) { if (uploads.length > 1) fail(400, 'Un seul fichier à la fois (ou plusieurs photos)'); ({ buf, ext } = uploads[0]); fileName = uploads[0].name; }
  if (buf) { const f = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`; fs.writeFileSync(path.join(AU.PROOF_DIR, f), buf); file = f; }
  const id = db.prepare('INSERT INTO audit_evidence (doc_key, label, doc_date, valid_until, file, file_name, url, note, created_by, created_at, kind) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(key, label, docDate, dayOrNull(v.valid_until), file, fileName, url || null, str(v.note, 1000) || null, req.user.id, new Date().toISOString(), kind).lastInsertRowid;
  audit(req.user.id, 'justificatif d\'audit classé', { doc: key, id }); return { ok: true, id };
});
app.delete('/api/audit/evidence/:id', { preHandler: admin }, async (req) => {
  const e = db.prepare('SELECT * FROM audit_evidence WHERE id = ? AND deleted_at IS NULL').get(req.params.id); if (!e) fail(404, 'Introuvable');
  db.prepare('UPDATE audit_evidence SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), e.id);
  audit(req.user.id, 'justificatif d\'audit retiré', { doc: e.doc_key, id: e.id }); return { ok: true };
});
app.get('/api/audit/evidence/:id/file', { preHandler: viewer }, async (req, reply) => {
  const e = db.prepare('SELECT * FROM audit_evidence WHERE id = ?').get(req.params.id); if (!e?.file) fail(404, 'Introuvable');
  const f = path.join(AU.PROOF_DIR, path.basename(e.file)); if (!fs.existsSync(f)) fail(404, 'Fichier introuvable');
  return sendFile(reply, f, e.file_name || e.file);
});
app.post('/api/audit/attest', { preHandler: admin }, async (req) => {
  const b = req.body || {}, cat = AU.catalog(), p = cat?.points.find((x) => x.id === b.point_id);
  if (!p || !p.attest?.[int(b.idx, -1)]) fail(400, 'Vérification inconnue');
  try { AU.setAttest(p.id, int(b.idx), str(b.status, 10), str(b.note, 500), req.user.id); } catch (e) { fail(400, e.message); }
  return { ok: true };
});
app.post('/api/audit/point', { preHandler: admin }, async (req) => {
  const b = req.body || {}, p = AU.catalog()?.points.find((x) => x.id === b.point_id); if (!p) fail(400, 'Point inconnu');
  AU.setPoint(p.id, !!b.na, str(b.note, 1000), req.user.id); return { ok: true };
});
// Dossier complet : Excel + tous les justificatifs classés + feuilles des registres de l'app sur 12 mois
app.get('/api/audit/export.zip', { preHandler: viewer }, async (req, reply) => {
  const st = AU.state(); if (!st) fail(400, 'Aucun référentiel');
  const day = new Date().toISOString().slice(0, 10), root = `Dossier_audit_HS_${day}`;
  const safe = (t, n = 80) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w .()&+-]+/g, '_').replace(/_+/g, '_').slice(0, n).trim();
  const zip = new JSZip(), base = `${req.protocol}://${req.headers.host}`;
  zip.file(`${root}/Dossier_audit.xlsx`, Buffer.from(await exportAudit(st, base)));
  const links = [];
  Object.entries(st.docs).forEach(([k, d], i) => {
    const dir = `${root}/Justificatifs/${String(i + 1).padStart(2, '0')} - ${safe(d.label, 70)}`;
    for (const e of d.list) {
      if (e.url) links.push(`${d.label}\n  ${e.label || ''} (${e.doc_date}) : ${e.url}\n`);
      if (!e.file) continue;
      const f = path.join(AU.PROOF_DIR, path.basename(e.file)); if (!fs.existsSync(f)) continue;
      const ext = path.extname(e.file_name || e.file) || path.extname(e.file);
      zip.file(`${dir}/${e.doc_date}_${safe(path.basename(e.file_name || e.file, ext), 60)}_${e.id}${ext}`, fs.readFileSync(f));
    }
  });
  if (links.length) zip.file(`${root}/Justificatifs/Liens SharePoint.txt`, `Justificatifs classés sous forme de lien (non inclus dans le zip)\n\n${links.join('\n')}`);
  // Registres de l'app liés à l'audit : feuille complétée (scan) sinon document signé, 12 derniers mois
  const ids = new Set(st.points.flatMap((p) => (p.comp?.controls || []).flatMap((c) => c.controls.map((x) => x.id))));
  const from = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  for (const id of ids) {
    const c = db.prepare('SELECT * FROM controls WHERE id = ?').get(id); if (!c) continue;
    const dir = `${root}/Registres/${safe(c.name, 70)}`;
    for (const r of db.prepare('SELECT * FROM control_runs WHERE control_id = ? AND end_day >= ? ORDER BY start_day').all(id, from)) {
      const rel = r.completed_file || (r.signed_at ? r.file : null); if (!rel) continue;
      let f; try { f = inArchive(rel); } catch { continue; }
      if (!fs.existsSync(f)) continue;
      zip.file(`${dir}/${r.period}_${r.completed_file ? 'complete' : 'signe'}${path.extname(f)}`, fs.readFileSync(f));
    }
  }
  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  audit(req.user.id, 'dossier d\'audit téléchargé', { size: buf.length });
  reply.header('Content-Disposition', `attachment; filename="${root}.zip"`); reply.type('application/zip'); return buf;
});
app.get('/api/audit/export.xlsx', { preHandler: viewer }, async (req, reply) => {
  const st = AU.state(); if (!st) fail(400, 'Aucun référentiel');
  const base = `${req.protocol}://${req.headers.host}`;
  return sendFile(reply, Buffer.from(await exportAudit(st, base)), `Dossier_audit_HS_${new Date().toISOString().slice(0, 10)}.xlsx`);
});

// ------------------------------------------------------------------ administration
app.get('/api/admin/users', { preHandler: admin }, async () => db.prepare(`SELECT u.id, u.login, u.name, u.initials, u.role, u.active, u.must_change,
  (SELECT MAX(at) FROM audit a WHERE a.user_id = u.id AND a.action = 'connexion') last_login FROM users u ORDER BY u.active DESC, u.name`).all());
app.post('/api/admin/users', { preHandler: admin }, async (req) => {
  const b = req.body || {}, login = str(b.login, 40).toLowerCase(), name = str(b.name, 80), initials = str(b.initials, 4).toUpperCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(login)) fail(400, 'Identifiant : lettres minuscules, chiffres, point ou tiret.');
  if (!name || !initials) fail(400, 'Nom et initiales obligatoires.');
  if (!ROLES.includes(b.role)) fail(400, 'Rôle invalide');
  if (db.prepare('SELECT 1 FROM users WHERE login = ?').get(login)) fail(400, 'Cet identifiant existe déjà.');
  const temp = tempPassword();
  db.prepare('INSERT INTO users (login, name, initials, role, pass_hash, must_change) VALUES (?,?,?,?,?,1)').run(login, name, initials, b.role, bcrypt.hashSync(temp, 10));
  audit(req.user.id, 'compte créé', { login, role: b.role });
  return { ok: true, temp_password: temp };
});
app.put('/api/admin/users/:id', { preHandler: admin }, async (req) => {
  const b = req.body || {}, u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id); if (!u) fail(404, 'Introuvable');
  const role = ROLES.includes(b.role) ? b.role : u.role, active = b.active === undefined ? u.active : (b.active ? 1 : 0);
  if (u.id === req.user.id && (role !== 'admin' || !active)) fail(400, 'Tu ne peux pas retirer tes propres droits.');
  db.prepare('UPDATE users SET name = ?, initials = ?, role = ?, active = ? WHERE id = ?').run(str(b.name ?? u.name, 80) || u.name, (str(b.initials ?? u.initials, 4) || u.initials).toUpperCase(), role, active, u.id);
  if (!active) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  audit(req.user.id, 'compte modifié', { login: u.login }); return { ok: true };
});
app.post('/api/admin/users/:id/reset', { preHandler: admin }, async (req) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id); if (!u) fail(404, 'Introuvable');
  const temp = tempPassword();
  db.prepare('UPDATE users SET pass_hash = ?, must_change = 1 WHERE id = ?').run(bcrypt.hashSync(temp, 10), u.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  audit(req.user.id, 'mot de passe réinitialisé', { login: u.login }); return { ok: true, temp_password: temp };
});
app.get('/api/admin/settings', { preHandler: admin }, async () => ({ mail: mailSettings(), reminders: ST.reminderSettings() }));
app.put('/api/admin/settings', { preHandler: admin }, async (req) => {
  const b = req.body || {};
  if (b.mail) saveMailSettings(b.mail);
  if (b.reminders) for (const k of ST.REMINDER_KEYS) if (k in b.reminders) setMeta(k, str(b.reminders[k], 300));
  audit(req.user.id, 'réglages modifiés'); return { ok: true };
});
app.post('/api/admin/mail/test', { preHandler: admin }, async (req) => {
  await sendMail({ kind: 'test', subject: 'Test — Registre H&S', html: wrapHtml('E-mail de test', '<p>La configuration SMTP fonctionne.</p>') });
  return { ok: true, to: adminRecipients() };
});
app.get('/api/admin/journal', { preHandler: admin }, async () => ({
  audit: db.prepare('SELECT a.at, a.action, a.detail, u.name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300').all(),
  mails: db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 200').all() }));

app.listen({ port: PORT, host: process.env.BIND || '127.0.0.1' }).then(() => { startJobs(); console.log(`Registre H&S sur le port ${PORT}`); });
