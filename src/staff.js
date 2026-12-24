// Suivi documentaire du staff : lecture des données, synthèses, relances automatiques.
import { db, meta, setMeta, audit } from './db.js';
import { evalCell, globalStatus, nextDeadline, issues, fmtFR, isoDay, currentQuarter, isCompliant } from '../public/js/eval.js';
import { sendMail, wrapHtml, esc, splitEmails, adminRecipients, mailReady, replyAddress } from './mail.js';

export const REMINDER_KEYS = ['staff_reminders_on', 'staff_weekly_day', 'staff_weekly_hour', 'staff_alert_hour', 'staff_thresholds', 'staff_soon_days', 'staff_cc_admin', 'mail_signature'];
export function reminderSettings() {
  const s = Object.fromEntries(REMINDER_KEYS.map((k) => [k, meta(k)]));
  s.staff_reminders_on ||= '0'; s.staff_weekly_day ||= '1'; s.staff_weekly_hour ||= '7'; s.staff_alert_hour ||= '8';
  s.staff_thresholds ||= '30,7,0'; s.staff_soon_days ||= '30'; s.staff_cc_admin ||= '1';
  s.mail_signature ||= 'Alexis Muffat — H&S / OPS Manager';
  return s;
}
export const thresholds = () => [...new Set(reminderSettings().staff_thresholds.split(/[,;\s]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 365))].sort((a, b) => b - a);

export function teamsFull({ all = false } = {}) {
  const teams = db.prepare(`SELECT * FROM teams ${all ? '' : 'WHERE active = 1'} ORDER BY sort, label`).all();
  const fields = db.prepare(`SELECT * FROM fields ${all ? '' : 'WHERE active = 1'} ORDER BY sort, id`).all();
  const emps = db.prepare('SELECT * FROM employees WHERE active = 1 ORDER BY name COLLATE NOCASE').all();
  const cells = db.prepare('SELECT c.*, u.initials upd_initials FROM cells c LEFT JOIN users u ON u.id = c.updated_by').all();
  const byEmp = new Map();
  for (const c of cells) { if (!byEmp.has(c.employee_id)) byEmp.set(c.employee_id, {}); byEmp.get(c.employee_id)[c.field_id] = c; }
  for (const t of teams) {
    t.fields = fields.filter((f) => f.team_id === t.id);
    t.employees = emps.filter((e) => e.team_id === t.id).map((e) => ({ ...e, cells: byEmp.get(e.id) || {} }));
  }
  return teams;
}

export function overview(now = new Date()) {
  const teams = teamsFull();
  let total = 0, green = 0, amber = 0, red = 0, ok = 0;
  const deadlines = [], perTeam = [];
  for (const t of teams) {
    const s = { id: t.id, label: t.label, total: t.employees.length, green: 0, amber: 0, red: 0, ok: 0, lead: !!t.lead_email };
    for (const e of t.employees) {
      const g = globalStatus(t.fields, e.cells, now); total++;
      if (g === 'red') { red++; s.red++; } else if (g === 'amber') { amber++; s.amber++; } else { green++; s.green++; }
      if (isCompliant(t.fields, e.cells, now)) { ok++; s.ok++; }
      for (const f of t.fields) {
        if (f.type !== 'date') continue;
        const r = evalCell('date', e.cells[f.id]?.value, now);
        if (r.date && r.days <= 60) deadlines.push({ employee: e.name, employee_id: e.id, team: t.label, team_id: t.id, label: f.label, day: isoDay(r.date), days: r.days, color: r.color });
      }
    }
    perTeam.push(s);
  }
  deadlines.sort((a, b) => a.days - b.days);
  return { total, green, amber, red, ok, rate: total ? Math.round((ok / total) * 100) : 0, teams: perTeam, deadlines, quarter: currentQuarter(now) };
}

// ------------------------------------------------------------------ e-mails
function situation(r, f) {
  if (r.missing) return f.type === 'quarter' ? 'HS02 non renseigné' : 'À renseigner';
  if (f.type === 'date' && r.date) return r.days < 0 ? `Expiré depuis le ${fmtFR(r.date)}` : `Expire le ${fmtFR(r.date)} (dans ${r.days} j)`;
  return r.text;
}
const color = { red: '#9c2b22', amber: '#8a5a06', green: '#1d6b3a', gray: '#6b746c' };
function rowsHtml(list) {
  return `<table style="border-collapse:collapse;width:100%;font-size:13px"><tr style="background:#eef0ec;text-align:left">
<th style="padding:6px 8px">Salarié</th><th style="padding:6px 8px">Document</th><th style="padding:6px 8px">Situation</th><th style="padding:6px 8px"></th></tr>
${list.map((x) => `<tr style="border-top:1px solid #dde1d8"><td style="padding:6px 8px"><b>${esc(x.name)}</b>${x.team ? `<br><span style="color:#5b6660;font-size:12px">${esc(x.team)}</span>` : ''}</td>
<td style="padding:6px 8px">${esc(x.field.label)}</td><td style="padding:6px 8px;color:${color[x.r.color]}">${esc(situation(x.r, x.field))}</td>
<td style="padding:6px 8px">${x.link ? `<a href="${esc(x.link)}">document</a>` : ''}</td></tr>`).join('')}</table>`;
}
export function teamIssues(t, now = new Date()) {
  const soon = Number(reminderSettings().staff_soon_days) || 30;
  const list = [];
  for (const e of t.employees) for (const i of issues(t.fields, e.cells, now, { soon })) list.push({ name: e.name, ...i });
  const rank = (x) => (x.r.color === 'red' ? 0 : x.r.missing ? 2 : 1);
  return list.sort((a, b) => rank(a) - rank(b) || (a.r.days ?? 999) - (b.r.days ?? 999) || a.name.localeCompare(b.name));
}
export function recapEmail(t, now = new Date()) {
  const s = reminderSettings(), list = teamIssues(t, now);
  const exp = list.filter((x) => x.r.color === 'red').length;
  const body = list.length
    ? `<p>Bonjour${t.lead_name ? ` ${esc(t.lead_name)}` : ''},</p><p>Voici le point hebdomadaire des documents H&amp;S de l'équipe <b>${esc(t.label)}</b> : ${list.length} point(s) à régulariser${exp ? `, dont <b style="color:#9c2b22">${exp} expiré(s) ou non conforme(s)</b>` : ''}.</p>
${rowsHtml(list)}<p>Merci de récupérer les documents à jour et de les transmettre${replyAddress() ? ` à mon adresse <b>${esc(replyAddress())}</b>` : ''}, pour que je mette le suivi à jour.</p><p>Merci,<br>${esc(s.mail_signature)}</p>`
    : `<p>Bonjour${t.lead_name ? ` ${esc(t.lead_name)}` : ''},</p><p>Tous les documents H&amp;S de l'équipe <b>${esc(t.label)}</b> sont à jour cette semaine. Merci !</p><p>${esc(s.mail_signature)}</p>`;
  return { subject: `Suivi documents H&S — ${t.label} — ${list.length ? `${list.length} point(s) à régulariser` : 'tout est à jour'}`, html: wrapHtml(`Point hebdo — ${t.label}`, body), count: list.length };
}
export function adminRecapEmail(teams, now = new Date()) {
  const all = []; for (const t of teams) for (const x of teamIssues(t, now)) all.push({ ...x, team: t.label });
  const o = overview(now);
  const body = `<p>Conformité globale : <b>${o.rate} %</b> (${o.ok} conformes sur ${o.total}, dont ${o.ok - o.green} à surveiller ; ${o.total - o.ok} à corriger ou à renseigner).</p>
${teams.filter((t) => !t.lead_email).length ? `<p style="color:#8a5a06">Équipes sans adresse de chef d'équipe (aucune relance envoyée) : ${teams.filter((t) => !t.lead_email).map((t) => esc(t.label)).join(', ')}.</p>` : ''}
${all.length ? rowsHtml(all) : '<p>Aucun point à régulariser.</p>'}`;
  return { subject: `Récap H&S staff — ${o.rate} % conformes — ${all.length} point(s)`, html: wrapHtml('Récap hebdomadaire — tout le club', body) };
}

export async function sendWeekly({ now = new Date(), teamIds = null, kind = 'recap-hebdo' } = {}) {
  const s = reminderSettings(), teams = teamsFull().filter((t) => !teamIds || teamIds.includes(t.id));
  const cc = s.staff_cc_admin === '1' ? adminRecipients() : [];
  const res = [];
  for (const t of teams) {
    const to = splitEmails(t.lead_email);
    if (!to.length) { res.push({ team: t.label, skipped: 'pas d\'adresse' }); continue; }
    const m = recapEmail(t, now);
    try { await sendMail({ ...m, to, cc, kind, ref: t.code }); res.push({ team: t.label, sent: m.count }); }
    catch (e) { res.push({ team: t.label, error: e.message }); }
  }
  if (!teamIds && adminRecipients().length) {
    try { await sendMail({ ...adminRecapEmail(teams, now), kind: 'recap-admin' }); } catch (e) { res.push({ team: 'récap admin', error: e.message }); }
  }
  return res;
}

// Alertes par échéance : un e-mail par équipe regroupant les documents qui franchissent un seuil (J-30, J-7, J0…).
export function pendingAlerts(now = new Date()) {
  const ths = thresholds(); if (!ths.length) return [];
  const sent = new Set(db.prepare('SELECT employee_id, field_id, due, threshold FROM alerts_sent').all().map((a) => `${a.employee_id}|${a.field_id}|${a.due}|${a.threshold}`));
  const out = [];
  for (const t of teamsFull()) for (const e of t.employees) for (const f of t.fields) {
    if (f.type !== 'date' || !f.alert) continue;
    const r = evalCell('date', e.cells[f.id]?.value, now);
    if (!r.date) continue;
    const applicable = ths.filter((th) => r.days <= th);
    if (!applicable.length) continue;
    const th = Math.min(...applicable), due = isoDay(r.date);
    // déjà alerté à ce seuil ou à un seuil plus urgent pour cette échéance
    if (ths.filter((x) => x <= th).some((x) => sent.has(`${e.id}|${f.id}|${due}|${x}`))) continue;
    out.push({ team: t, employee: e, field: f, r, th, due, link: e.cells[f.id]?.link || '' });
  }
  return out;
}
export async function sendAlerts({ now = new Date() } = {}) {
  const s = reminderSettings(), list = pendingAlerts(now);
  const cc = s.staff_cc_admin === '1' ? adminRecipients() : [];
  const byTeam = new Map(); for (const a of list) { if (!byTeam.has(a.team.id)) byTeam.set(a.team.id, []); byTeam.get(a.team.id).push(a); }
  const mark = db.prepare('INSERT OR IGNORE INTO alerts_sent (employee_id, field_id, due, threshold, sent_at) VALUES (?,?,?,?,?)');
  const res = [];
  for (const items of byTeam.values()) {
    const t = items[0].team, to = splitEmails(t.lead_email);
    const dest = to.length ? to : adminRecipients();
    if (!dest.length) continue;
    const rows = items.map((a) => ({ name: a.employee.name, field: a.field, r: a.r, link: a.link }));
    const body = `<p>Bonjour${t.lead_name && to.length ? ` ${esc(t.lead_name)}` : ''},</p><p>Les documents suivants de l'équipe <b>${esc(t.label)}</b> arrivent à échéance ou sont expirés :</p>${rowsHtml(rows)}
<p>Merci d'anticiper le renouvellement et de transmettre la nouvelle version${replyAddress() ? ` à mon adresse <b>${esc(replyAddress())}</b>` : ''}.</p><p>Merci,<br>${esc(s.mail_signature)}</p>${to.length ? '' : '<p style="color:#8a5a06">(Pas d\'adresse de chef d\'équipe renseignée : alerte envoyée à l\'administrateur.)</p>'}`;
    try {
      await sendMail({ subject: `Échéance documents H&S — ${t.label} — ${items.length} document(s)`, html: wrapHtml(`Échéances — ${t.label}`, body), to: dest, cc: to.length ? cc : [], kind: 'alerte-echeance', ref: t.code });
      const at = new Date().toISOString();
      db.transaction(() => items.forEach((a) => mark.run(a.employee.id, a.field.id, a.due, a.th, at)))();
      res.push({ team: t.label, sent: items.length });
    } catch (e) { res.push({ team: t.label, error: e.message }); }
  }
  return res;
}

// Planification (appelée chaque minute par jobs.js)
export async function staffTick(now = new Date()) {
  const s = reminderSettings();
  if (s.staff_reminders_on !== '1' || !mailReady()) return;
  const day = isoDay(now), wd = ((now.getDay() + 6) % 7) + 1;
  if (now.getHours() >= Number(s.staff_alert_hour) && meta('staff_alert_last') !== day) {
    setMeta('staff_alert_last', day);
    const r = await sendAlerts({ now }); if (r.length) audit(null, 'alertes échéances envoyées', r);
  }
  if (wd === Number(s.staff_weekly_day) && now.getHours() >= Number(s.staff_weekly_hour) && meta('staff_weekly_last') !== day) {
    setMeta('staff_weekly_last', day);
    audit(null, 'récap hebdo envoyé', await sendWeekly({ now }));
  }
}

// Import depuis l'ancien tableau (artefact) : [{category, name, values: {key: {v, link}}}]
export function importLegacy(rows, userId, { replace = false } = {}) {
  const teams = db.prepare('SELECT * FROM teams').all(), fields = db.prepare('SELECT * FROM fields').all();
  const findField = (tid, key) => fields.find((f) => f.team_id === tid && f.key === key);
  let created = 0, updated = 0, skipped = 0, cellsN = 0;
  const up = db.prepare(`INSERT INTO cells (employee_id, field_id, value, link, updated_at, updated_by) VALUES (?,?,?,?,?,?)
    ON CONFLICT(employee_id, field_id) DO UPDATE SET value = excluded.value, link = excluded.link, updated_at = excluded.updated_at, updated_by = excluded.updated_by`);
  db.transaction(() => {
    if (replace) { db.prepare('DELETE FROM cells').run(); db.prepare('DELETE FROM employees').run(); }
    for (const r of rows) {
      const t = teams.find((x) => x.code === r.category);
      const name = String(r.name || '').trim();
      if (!t || !name) { skipped++; continue; }
      let e = db.prepare('SELECT * FROM employees WHERE team_id = ? AND name = ? AND active = 1').get(t.id, name);
      if (!e) { e = { id: db.prepare('INSERT INTO employees (team_id, name) VALUES (?,?)').run(t.id, name).lastInsertRowid }; created++; } else updated++;
      for (const [key, c] of Object.entries(r.values || {})) {
        const f = findField(t.id, key); if (!f) continue;
        let v = String(c?.v ?? '').trim();
        if (f.type === 'quarter') v = /^q\s*[1-4]$/i.test(v) ? `Quarter ${v.replace(/\D/g, '')}` : v;
        const m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/); if (f.type === 'date' && m) v = `${m[3]}-${m[2]}-${m[1]}`;
        up.run(e.id, f.id, v.slice(0, 200), String(c?.link || '').slice(0, 1000), new Date().toISOString(), userId); cellsN++;
      }
    }
  })();
  audit(userId, 'import suivi staff', { created, updated, skipped, cells: cellsN, replace });
  return { created, updated, skipped, cells: cellsN };
}

// Import direct du classeur Excel « SUIVI_DOCS_STAFF » : une section par équipe (titre, puis ligne « Nom » + colonnes).
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
export async function rowsFromXlsx(buf) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const teams = db.prepare('SELECT * FROM teams').all(), fields = db.prepare('SELECT * FROM fields').all();
  const text = (c) => { const v = c.value; if (v === null || v === undefined) return ''; if (v instanceof Date) return v; if (typeof v === 'object') return v.result ?? v.text ?? (v.richText ? v.richText.map((x) => x.text).join('') : ''); return v; };
  const link = (c) => { const v = c.value; return c.hyperlink || (v && typeof v === 'object' && v.hyperlink) || ''; };
  const rows = [], unknown = new Set();
  wb.eachSheet((ws) => {
    let team = null, cols = null;
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      let first = 0; for (let c = 1; c <= Math.min(ws.columnCount, 4); c++) { if (String(text(row.getCell(c))).trim()) { first = c; break; } }
      if (!first) { cols = null; continue; }
      const a = String(text(row.getCell(first))).trim();
      if (norm(a) === 'nom') {
        const prev = ws.getRow(r - 1), title = String(text(prev.getCell(first))).trim();
        team = teams.find((t) => norm(t.label) === norm(title)) || teams.find((t) => norm(title).includes(norm(t.label)) || norm(t.label).includes(norm(title))) || null;
        if (!team) { unknown.add(title || ws.name); cols = null; continue; }
        cols = [];
        for (let c = first + 1; c <= ws.columnCount; c++) {
          const f = fields.find((x) => x.team_id === team.id && norm(x.label) === norm(text(row.getCell(c))));
          if (f) cols.push([c, f]);
        }
        continue;
      }
      if (!cols || !team) continue;
      const values = {};
      for (const [c, f] of cols) {
        const cell = row.getCell(c); let v = text(cell);
        if (v instanceof Date) v = v.toISOString().slice(0, 10);
        values[f.key] = { v: String(v).trim(), link: link(cell) };
      }
      rows.push({ category: team.code, name: a, values });
    }
  });
  return { rows, unknown: [...unknown] };
}
