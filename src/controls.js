// Contrôles périodiques : modèles de documents datés automatiquement, envoyés prêts à imprimer, archivés.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { db, TEMPLATE_DIR, ARCHIVE_DIR, audit } from './db.js';
import { sendMail, wrapHtml, esc, splitEmails, adminRecipients, mailReady } from './mail.js';

const pad = (n) => String(n).padStart(2, '0');
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const JOURS = ['LUNDI', 'MARDI', 'MERCREDI', 'JEUDI', 'VENDREDI', 'SAMEDI', 'DIMANCHE'];
export const PERIODICITIES = { weekly: 'Hebdomadaire', monthly: 'Mensuel', quarterly: 'Trimestriel', semester: 'Semestriel', yearly: 'Annuel' };
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fr = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
function isoWeek(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear(), w = Math.ceil(((t - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return { y, w };
}

// Période contenant le jour d : { key, start, end, label }
export function periodOf(periodicity, d) {
  d = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (periodicity === 'weekly') {
    const start = addDays(d, -((d.getDay() + 6) % 7)), end = addDays(start, 6), { y, w } = isoWeek(d);
    return { key: `${y}-S${pad(w)}`, start, end, label: `semaine ${w} (du ${fr(start)} au ${fr(end)})`, week: w };
  }
  if (periodicity === 'monthly') {
    const start = new Date(d.getFullYear(), d.getMonth(), 1), end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return { key: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`, start, end, label: `${MOIS[d.getMonth()]} ${d.getFullYear()}` };
  }
  if (periodicity === 'quarterly') {
    const q = Math.floor(d.getMonth() / 3), start = new Date(d.getFullYear(), q * 3, 1), end = new Date(d.getFullYear(), q * 3 + 3, 0);
    return { key: `${d.getFullYear()}-T${q + 1}`, start, end, label: `${q === 0 ? '1er' : `${q + 1}e`} trimestre ${d.getFullYear()}` };
  }
  if (periodicity === 'semester') {
    const s = d.getMonth() < 6 ? 0 : 1, start = new Date(d.getFullYear(), s * 6, 1), end = new Date(d.getFullYear(), s * 6 + 6, 0);
    return { key: `${d.getFullYear()}-S${s + 1}`, start, end, label: `${s ? '2e' : '1er'} semestre ${d.getFullYear()}` };
  }
  const start = new Date(d.getFullYear(), 0, 1), end = new Date(d.getFullYear(), 11, 31);
  return { key: `${d.getFullYear()}`, start, end, label: `année ${d.getFullYear()}` };
}
export const nextPeriod = (p, per) => periodOf(per, addDays(p.end, 1));

// Valeurs des balises {{…}} pour une période.
export function placeholders(p, now = new Date()) {
  const v = { DATE: fr(now), DEBUT: fr(p.start), FIN: fr(p.end), PERIODE: p.label, ANNEE: String(p.start.getFullYear()),
    MOIS: MOIS[p.start.getMonth()], MOIS_NUM: pad(p.start.getMonth() + 1), SEMAINE: String(isoWeek(p.start).w),
    TRIMESTRE: `T${Math.floor(p.start.getMonth() / 3) + 1}` };
  const monday = addDays(p.start, -((p.start.getDay() + 6) % 7));
  JOURS.forEach((j, i) => { v[j] = fr(addDays(monday, i)); });
  const len = new Date(p.start.getFullYear(), p.start.getMonth() + 1, 0).getDate();
  for (let i = 1; i <= 31; i++) v[`JOUR${i}`] = i <= len ? fr(new Date(p.start.getFullYear(), p.start.getMonth(), i)) : '';
  return v;
}
export const PLACEHOLDER_HELP = [
  ['{{PERIODE}}', 'libellé de la période (ex. « janvier 2027 », « semaine 2 (du 11/01/2027 au 17/01/2027) »)'],
  ['{{DEBUT}} / {{FIN}}', 'premier et dernier jour de la période'],
  ['{{DATE}}', 'date de génération du document'],
  ['{{LUNDI}} … {{DIMANCHE}}', 'dates de la semaine (documents hebdomadaires)'],
  ['{{JOUR1}} … {{JOUR31}}', 'dates des jours du mois (vide au-delà de la fin du mois)'],
  ['{{MOIS}} {{MOIS_NUM}} {{ANNEE}} {{SEMAINE}} {{TRIMESTRE}}', 'éléments séparés'],
];
const DATE_KEYS = new Set(['DATE', 'DEBUT', 'FIN', ...JOURS, ...Array.from({ length: 31 }, (_, i) => `JOUR${i + 1}`)]);

// ------------------------------------------------------------------ remplissage des modèles
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnesc = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (m, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const PH = /\{\{\s*([A-Z_0-9]+)\s*\}\}/g;
const subst = (text, vals) => text.replace(PH, (m, k) => (k in vals ? vals[k] : m));

// Remplace les balises dans un bloc XML dont le texte est réparti dans plusieurs nœuds (Word découpe souvent « {{DATE}} »).
function replaceInBlock(block, tRe, vals) {
  const nodes = []; let m; tRe.lastIndex = 0;
  while ((m = tRe.exec(block))) nodes.push({ idx: m.index, full: m[0], open: m[1], text: xmlUnesc(m[2]), close: m[3] });
  if (!nodes.length) return block;
  const joined = nodes.map((n) => n.text).join('');
  if (!/\{\{/.test(joined)) return block;
  const offs = []; let o = 0; for (const n of nodes) { offs.push(o); o += n.text.length; }
  const at = (pos) => { let i = nodes.length - 1; while (i > 0 && offs[i] > pos) i--; return i; };
  const matches = [...joined.matchAll(PH)].filter((x) => x[1] in vals).reverse();
  if (!matches.length) return block;
  for (const mm of matches) {
    const s = mm.index, e = s + mm[0].length, i = at(s), j = at(e - 1);
    const si = s - offs[i], ej = e - offs[j];
    if (i === j) nodes[i].text = nodes[i].text.slice(0, si) + vals[mm[1]] + nodes[i].text.slice(ej);
    else {
      nodes[i].text = nodes[i].text.slice(0, si) + vals[mm[1]];
      for (let k = i + 1; k < j; k++) nodes[k].text = '';
      nodes[j].text = nodes[j].text.slice(ej);
    }
  }
  let out = '', last = 0;
  for (const n of nodes) {
    let open = n.open;
    if (!/xml:space=/.test(open)) open = open.replace(/>$/, ' xml:space="preserve">');
    out += block.slice(last, n.idx) + open + xmlEsc(n.text) + n.close; last = n.idx + n.full.length;
  }
  return out + block.slice(last);
}
export async function fillDocx(buf, vals) {
  const zip = await JSZip.loadAsync(buf);
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n))) {
    const xml = await zip.file(name).async('string');
    const out = xml.replace(/<w:p[ >][\s\S]*?<\/w:p>/g, (p) => replaceInBlock(p, /(<w:t(?: [^>]*)?>)([^<]*)(<\/w:t>)/g, vals));
    zip.file(name, out);
  }
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
const serial = (frDate) => { const [d, m, y] = frDate.split('/').map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000); };
export async function fillXlsx(buf, vals) {
  const zip = await JSZip.loadAsync(buf);
  const ssName = 'xl/sharedStrings.xml';
  let strings = [];
  if (zip.file(ssName)) {
    const ss = await zip.file(ssName).async('string');
    strings = [...ss.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((x) => xmlUnesc(x[1])).join(''));
  }
  // Cellules contenant exactement une balise de date → vraie date Excel (le format de la cellule est conservé, les formules suivent).
  for (const name of Object.keys(zip.files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))) {
    let xml = await zip.file(name).async('string');
    xml = xml.replace(/<c ([^>]*?)t="s"([^>]*)>\s*<v>(\d+)<\/v>\s*<\/c>/g, (all, a, b, i) => {
      const m = (strings[+i] || '').trim().match(/^\{\{\s*([A-Z_0-9]+)\s*\}\}$/);
      if (!m || !DATE_KEYS.has(m[1])) return all;
      const val = vals[m[1]], attrs = `${a} ${b}`.replace(/\s+/g, ' ').trim();
      return val ? `<c ${attrs}><v>${serial(val)}</v></c>` : `<c ${attrs}/>`;
    });
    xml = xml.replace(/<c ([^>]*?)t="inlineStr"([^>]*)>\s*<is>([\s\S]*?)<\/is>\s*<\/c>/g, (all, a, b, inner) => {
      const txt = [...inner.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((x) => xmlUnesc(x[1])).join('').trim();
      const m = txt.match(/^\{\{\s*([A-Z_0-9]+)\s*\}\}$/);
      if (!m || !DATE_KEYS.has(m[1])) return all;
      const val = vals[m[1]], attrs = `${a} ${b}`.replace(/\s+/g, ' ').trim();
      return val ? `<c ${attrs}><v>${serial(val)}</v></c>` : `<c ${attrs}/>`;
    });
    xml = xml.replace(/<is>[\s\S]*?<\/is>/g, (blk) => replaceInBlock(blk, /(<t(?: [^>]*)?>)([^<]*)(<\/t>)/g, vals));
    zip.file(name, xml);
  }
  if (zip.file(ssName)) {
    const ss = await zip.file(ssName).async('string');
    zip.file(ssName, ss.replace(/<si>[\s\S]*?<\/si>/g, (blk) => replaceInBlock(blk, /(<t(?: [^>]*)?>)([^<]*)(<\/t>)/g, vals)));
  }
  // Recalcul des formules à l'ouverture
  const wb = await zip.file('xl/workbook.xml').async('string');
  zip.file('xl/workbook.xml', /<calcPr[^>]*\/>/.test(wb) ? wb.replace(/<calcPr([^>]*?)\s*\/>/, (m, a) => `<calcPr${a.replace(/\s*fullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"/>`) : wb.replace('</workbook>', '<calcPr fullCalcOnLoad="1"/></workbook>'));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
export async function fillPdf(buf, vals, stamp, pos = 'haut-droite') {
  const pdf = await PDFDocument.load(buf, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const text = subst(stamp || 'Période : {{PERIODE}}', vals).replace(/[^\x20-\xFF]/g, '');
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize(), size = 10, w = font.widthOfTextAtSize(text, size);
    const x = pos.endsWith('gauche') ? 28 : width - w - 28, y = pos.startsWith('haut') ? height - 24 : 16;
    page.drawRectangle({ x: x - 4, y: y - 3, width: w + 8, height: size + 6, color: rgb(1, 1, 1), opacity: 0.85 });
    page.drawText(text, { x, y, size, font, color: rgb(0.1, 0.1, 0.1) });
  }
  return Buffer.from(await pdf.save());
}
// Conversion en PDF si LibreOffice est installé sur le serveur (facultatif).
function toPdf(file) {
  return new Promise((resolve) => {
    execFile('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', path.dirname(file), file], { timeout: 90000 }, (err) => {
      const out = file.replace(/\.(docx|xlsx)$/i, '.pdf'); resolve(!err && fs.existsSync(out) ? out : null);
    });
  });
}

// ------------------------------------------------------------------ génération
const safe = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'document';
export const templatePath = (c) => path.join(TEMPLATE_DIR, `${c.id}.${c.file_type}`);
export function runFor(c, p) {
  let r = db.prepare('SELECT * FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
  if (!r) {
    db.prepare('INSERT INTO control_runs (control_id, period, start_day, end_day) VALUES (?,?,?,?)').run(c.id, p.key, iso(p.start), iso(p.end));
    r = db.prepare('SELECT * FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
  }
  return r;
}
export async function generate(c, p, { mail = true, now = new Date(), userId = null } = {}) {
  const run = runFor(c, p);
  if (!c.file_type || !fs.existsSync(templatePath(c))) throw new Error('Aucun modèle déposé pour ce contrôle.');
  const vals = placeholders(p, now), buf = fs.readFileSync(templatePath(c));
  const out = c.file_type === 'docx' ? await fillDocx(buf, vals) : c.file_type === 'xlsx' ? await fillXlsx(buf, vals) : await fillPdf(buf, vals, c.pdf_stamp, c.pdf_pos);
  const dir = path.join(ARCHIVE_DIR, String(c.id)); fs.mkdirSync(dir, { recursive: true });
  const fname = `${safe(c.name)}_${p.key}.${c.file_type}`, file = path.join(dir, fname);
  fs.writeFileSync(file, out);
  db.prepare('UPDATE control_runs SET generated_at = ?, file = ? WHERE id = ?').run(now.toISOString(), path.relative(ARCHIVE_DIR, file), run.id);
  audit(userId, 'document généré', { control: c.name, period: p.key });
  if (mail) await mailRun(c, p, file);
  return db.prepare('SELECT * FROM control_runs WHERE id = ?').get(run.id);
}
export async function mailRun(c, p, file) {
  const run = runFor(c, p);
  const to = splitEmails(c.recipients).length ? splitEmails(c.recipients) : adminRecipients();
  const attachments = [{ filename: path.basename(file), content: fs.readFileSync(file) }];
  if (c.file_type !== 'pdf') { const pdf = await toPdf(file); if (pdf) attachments.unshift({ filename: path.basename(pdf), content: fs.readFileSync(pdf) }); }
  try {
    await sendMail({ to, kind: 'controle', ref: `${c.id}:${p.key}`, attachments,
      subject: `${c.name} — ${p.label} — prêt à imprimer`,
      html: wrapHtml(`${c.name} — ${p.label}`, `<p>Bonjour,</p><p>Le document <b>${esc(c.name)}</b> de la période <b>${esc(p.label)}</b> est prêt à imprimer (pièce jointe).</p>
${c.instructions ? `<p style="background:#eef0ec;padding:8px 10px;border-radius:6px">${esc(c.instructions).replace(/\n/g, '<br>')}</p>` : ''}
<p>À compléter avant le <b>${fr(p.end)}</b>. Une fois rempli, scanne-le et dépose-le dans le registre H&amp;S (Contrôles › ${esc(c.name)}) pour l'archive.</p>`) });
    db.prepare('UPDATE control_runs SET mailed_at = ?, mail_error = NULL WHERE id = ?').run(new Date().toISOString(), run.id);
  } catch (e) {
    db.prepare('UPDATE control_runs SET mail_error = ? WHERE id = ?').run(e.message.slice(0, 300), run.id);
    throw e;
  }
}

// Période à préparer maintenant : celle qui contient (aujourd'hui + délai d'avance)
const createdAt = (c) => new Date(`${c.created_at.replace(' ', 'T')}Z`);
export const targetPeriod = (c, now = new Date()) => periodOf(c.periodicity, addDays(now, c.offset_days || 0));
export async function controlsTick(now = new Date()) {
  for (const c of db.prepare('SELECT * FROM controls WHERE active = 1 AND file_type IS NOT NULL').all()) {
    const p = targetPeriod(c, now);
    const genAt = addDays(p.start, -(c.offset_days || 0)); genAt.setHours(c.gen_hour ?? 6, 0, 0, 0);
    if (now < genAt) continue;
    const r = db.prepare('SELECT generated_at FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
    if (r?.generated_at) continue;
    // pas de rattrapage : seules les périodes dont l'heure d'envoi suit la création du contrôle partent automatiquement
    if (genAt < createdAt(c)) continue;
    try { await generate(c, p, { mail: mailReady(), now }); }
    catch (e) { audit(null, 'génération automatique en échec', { control: c.name, period: p.key, error: e.message }); }
  }
}

// État des contrôles pour l'accueil et la liste
export function controlsState(now = new Date()) {
  const today = iso(now);
  return db.prepare('SELECT * FROM controls ORDER BY active DESC, sort, category, name').all().map((c) => {
    const cur = periodOf(c.periodicity, now), tgt = targetPeriod(c, now);
    const runs = db.prepare('SELECT r.*, u.initials completed_initials FROM control_runs r LEFT JOIN users u ON u.id = r.completed_by WHERE control_id = ? ORDER BY start_day DESC LIMIT 24').all(c.id);
    const current = runs.find((r) => r.period === cur.key) || null;
    const overdue = runs.filter((r) => r.end_day < today && !r.completed_at && r.generated_at).map((r) => r.period);
    const prepAt = (p) => { const a = addDays(p.start, -(c.offset_days || 0)); a.setHours(c.gen_hour ?? 6, 0, 0, 0); return a; };
    const tgtDone = runs.find((r) => r.period === tgt.key)?.generated_at;
    const np = tgtDone || prepAt(tgt) < createdAt(c) ? nextPeriod(tgt, c.periodicity) : tgt;
    return { ...c, has_template: !!c.file_type && fs.existsSync(templatePath(c)), current_period: { key: cur.key, label: cur.label, end: iso(cur.end) },
      current, overdue, next_generation: { key: np.key, label: np.label, at: prepAt(np).toISOString() }, runs };
  });
}
