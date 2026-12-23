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
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
if (!cols('controls').includes('sign_required')) db.exec('ALTER TABLE controls ADD COLUMN sign_required INTEGER NOT NULL DEFAULT 0');
if (!cols('controls').includes('form_fields')) db.exec('ALTER TABLE controls ADD COLUMN form_fields INTEGER NOT NULL DEFAULT 0');
if (!cols('controls').includes('pdf_form')) db.exec('ALTER TABLE controls ADD COLUMN pdf_form TEXT');
if (!cols('control_runs').includes('done_on')) db.exec('ALTER TABLE control_runs ADD COLUMN done_on TEXT');
if (!cols('control_runs').includes('scan_file')) db.exec('ALTER TABLE control_runs ADD COLUMN scan_file TEXT');
if (!cols('control_runs').includes('row_sigs')) db.exec('ALTER TABLE control_runs ADD COLUMN row_sigs TEXT');
if (!cols('controls').includes('sign_rows')) db.exec('ALTER TABLE controls ADD COLUMN sign_rows INTEGER NOT NULL DEFAULT 0');
for (const [c, d] of [['signed_at', 'TEXT'], ['signed_by', 'INTEGER'], ['signature', 'TEXT'], ['visa_at', 'TEXT'], ['visa_by', 'INTEGER'], ['reminded_at', 'TEXT'], ['form_values', 'TEXT']])
  if (!cols('control_runs').includes(c)) db.exec(`ALTER TABLE control_runs ADD COLUMN ${c} ${d}`);
export const fieldDefaults = (fields, p) => { const v = placeholders(p); return fields.map((f) => { const d = resolveDef(f.def, v); return { ...f, def: d.startsWith('@') ? '' : d, ...(d.startsWith('@') ? { auto: d === '@SIGNE_PAR' ? 'ton nom (signataire)' : 'automatique' } : {}) }; }); };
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
  let fri = new Date(p.start); while (fri.getDay() !== 5) fri = addDays(fri, 1);
  v.PREMIER_VENDREDI = fr(fri);
  v.MOIS_COURT = `${MOIS_ABR[p.start.getMonth()]} ${String(p.start.getFullYear()).slice(2)}`;
  // variantes courtes jj/mm/aa : {{VENDREDI_C}}, {{PREMIER_VENDREDI_C}}…
  for (const k of Object.keys(v)) if (DATE_BASE.has(k) && v[k]) v[`${k}_C`] = v[k].slice(0, 6) + v[k].slice(8);
  v.SIGNE_PAR = ''; v.SIGNE_LE = ''; v.SIGNATURE = '';
  return v;
}
const MOIS_ABR = ['JAN', 'FÉV', 'MARS', 'AVR', 'MAI', 'JUIN', 'JUIL', 'AOÛT', 'SEPT', 'OCT', 'NOV', 'DÉC'];
export const PLACEHOLDER_HELP = [
  ['{{PERIODE}}', 'libellé de la période (ex. « janvier 2027 », « semaine 2 (du 11/01/2027 au 17/01/2027) »)'],
  ['{{DEBUT}} / {{FIN}}', 'premier et dernier jour de la période'],
  ['{{DATE}}', 'date de génération du document'],
  ['{{LUNDI}} … {{DIMANCHE}}', 'dates de la semaine (documents hebdomadaires)'],
  ['{{JOUR1}} … {{JOUR31}}', 'dates des jours du mois (vide au-delà de la fin du mois)'],
  ['{{PREMIER_VENDREDI}}', 'premier vendredi de la période (jour des contrôles)'],
  ['{{…_C}}', 'version courte jj/mm/aa de n\'importe quelle date, ex. {{VENDREDI_C}}'],
  ['{{MOIS}} {{MOIS_COURT}} {{MOIS_NUM}} {{ANNEE}} {{SEMAINE}} {{TRIMESTRE}}', 'éléments séparés (MOIS_COURT = « DÉC 26 »)'],
  ['{{SIGNATURE}} {{SIGNE_PAR}} {{SIGNE_LE}}', 'signature manuscrite électronique, nom et date (Word uniquement). Dans un tableau, la signature est réduite à la hauteur de la ligne'],
  ['{{SIGNATURE_SI}}', 'signature seulement si le champ juste avant est rempli (ex. « {{?~Réparé le=}} {{SIGNATURE_SI}} »)'],
  ['{{?Libellé=défaut}}', 'champ rempli dans l\'app au moment de signer (Word). Choix : {{?État=Oui|Non}} (le 1er est le défaut). Défaut tiré de la période : {{?Date=@VENDREDI_C}}. Une ligne de tableau dont le champ « Date » est vide reste vierge (pas de signature)'],
];
const DATE_BASE = new Set(['DATE', 'DEBUT', 'FIN', 'PREMIER_VENDREDI', ...JOURS, ...Array.from({ length: 31 }, (_, i) => `JOUR${i + 1}`)]);
const DATE_KEYS = new Set([...DATE_BASE, ...[...DATE_BASE].map((k) => `${k}_C`)]);

// ------------------------------------------------------------------ remplissage des modèles
const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const xmlUnesc = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (m, x) => String.fromCodePoint(parseInt(x, 16))).replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const PH = /\{\{\s*([A-Z_0-9]+|\?[^{}]*?)\s*\}\}/g;
// Champ à remplir : {{?Libellé=défaut}} ou {{?Libellé=Oui|Non}} ; défaut « @CLE » = valeur de la balise CLE pour la période
// « ~ » devant le libellé : champ facultatif (pas d'alerte s'il reste vide)
export function parseField(inner) {
  const m = inner.match(/^\?\s*([^=]*?)\s*=\s*([\s\S]*)$/) || ['', inner.replace(/^\?\s*/, ''), ''];
  const rest = m[2].trim(), options = rest.includes('|') ? rest.split('|').map((x) => x.trim()) : [];
  let label = m[1].trim(); const optional = label.startsWith('~'); if (optional) label = label.slice(1).trim();
  return { label: label || 'Champ', options, def: options.length ? options[0] : rest, ...(optional ? { optional: true } : {}) };
}
const resolveDef = (def, vals) => (def.startsWith('@') && vals[def.slice(1)] !== undefined ? vals[def.slice(1)] : def);
const valueOf = (k, vals) => (k.startsWith('?') ? resolveDef(parseField(k).def, vals) : k in vals ? vals[k] : undefined);
const subst = (text, vals) => text.replace(PH, (m, k) => valueOf(k, vals) ?? m);
const joinedText = (blk) => [...blk.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((x) => xmlUnesc(x[1])).join('');
const isDateField = (label) => /^date\b/i.test(label);

// Remplace les balises dans un bloc XML dont le texte est réparti dans plusieurs nœuds (Word découpe souvent « {{DATE}} »).
// resolve(clé) → texte, ou undefined pour laisser la balise telle quelle. Les balises sont résolues dans l'ordre du texte.
function replaceInBlock(block, tRe, vals) {
  const resolve = typeof vals === 'function' ? vals : (k) => valueOf(k, vals);
  const nodes = []; let m; tRe.lastIndex = 0;
  while ((m = tRe.exec(block))) nodes.push({ idx: m.index, full: m[0], open: m[1], text: xmlUnesc(m[2]), close: m[3] });
  if (!nodes.length) return block;
  const joined = nodes.map((n) => n.text).join('');
  if (!/\{\{/.test(joined)) return block;
  const offs = []; let o = 0; for (const n of nodes) { offs.push(o); o += n.text.length; }
  const at = (pos) => { let i = nodes.length - 1; while (i > 0 && offs[i] > pos) i--; return i; };
  const matches = [...joined.matchAll(PH)].map((x) => ({ x, v: resolve(x[1]) })).filter((y) => y.v !== undefined).reverse();
  if (!matches.length) return block;
  for (const { x: mm, v } of matches) {
    const s = mm.index, e = s + mm[0].length, i = at(s), j = at(e - 1);
    const si = s - offs[i], ej = e - offs[j];
    if (i === j) nodes[i].text = nodes[i].text.slice(0, si) + v + nodes[i].text.slice(ej);
    else {
      nodes[i].text = nodes[i].text.slice(0, si) + v;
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
// Parcours du corps Word : lignes de tableau et paragraphes hors tableau, dans l'ordre du document.
const BLOCKS = /<w:tr[ >][\s\S]*?<\/w:tr>|<w:p[ >][\s\S]*?<\/w:p>/g;
const PARAS = /<w:p[ >][\s\S]*?<\/w:p>/g;
// Champs {{?…}} d'un document Word : [{ i, label, options, def, row }]
export function scanFields(xml) {
  const out = [];
  for (const [blk] of xml.matchAll(BLOCKS)) {
    const isRow = blk.startsWith('<w:tr');
    let row = '';
    if (isRow) row = [...blk.matchAll(/<w:tc[ >][\s\S]*?<\/w:tc>/g)].map(([tc]) => joinedText(tc).replace(PH, '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ');
    const rk = out.length; // clé de ligne : index du 1er champ de la ligne
    for (const [p] of isRow ? blk.matchAll(PARAS) : [[blk]])
      for (const mm of joinedText(p).matchAll(PH)) if (mm[1].startsWith('?')) out.push({ i: out.length, ...parseField(mm[1]), row, table: isRow, ...(isRow ? { rk } : {}) });
  }
  return out;
}
const specCache = new Map(), flagCache = new Map();
// Le modèle prévoit-il une 2e signature ({{SIGNATURE_2}}, personne qui a réalisé le contrôle) ?
export async function hasSig2(c) {
  if (c.file_type !== 'docx' || !fs.existsSync(templatePath(c))) return false;
  const f = templatePath(c), k = `${f}:${fs.statSync(f).mtimeMs}`;
  if (!flagCache.has(k)) { const zip = await JSZip.loadAsync(fs.readFileSync(f)); flagCache.set(k, /SIGNATURE_2/.test(joinedText(await zip.file('word/document.xml').async('string')))); }
  return flagCache.get(k);
}
// Nombre de champs à remplir du modèle (mis à jour au dépôt du modèle et au démarrage)
export async function refreshFormCount(c) {
  const n = (await formSpec(c).catch(() => [])).length;
  db.prepare('UPDATE controls SET form_fields = ? WHERE id = ?').run(n, c.id); return n;
}
setTimeout(() => { for (const c of db.prepare('SELECT * FROM controls').all()) refreshFormCount(c); }, 500);
// Formulaire PDF : champs placés par coordonnées (pdf_form = { fields: [{ label, def, x, y, w, lines, size, replace }], signature: { x, y, w, h } })
export const pdfForm = (c) => { try { return c.pdf_form ? JSON.parse(c.pdf_form) : null; } catch { return null; } };
export async function formSpec(c) {
  if (c.file_type === 'pdf') return (pdfForm(c)?.fields || []).map((f, i) => ({ i, ...parseField(`?${f.label}=${f.def ?? ''}`), row: '', table: false, lines: f.lines || 1 }));
  if (c.file_type !== 'docx' || !fs.existsSync(templatePath(c))) return [];
  const f = templatePath(c), st = fs.statSync(f), k = `${f}:${st.mtimeMs}`;
  if (!specCache.has(k)) {
    const zip = await JSZip.loadAsync(fs.readFileSync(f));
    specCache.set(k, scanFields(await zip.file('word/document.xml').async('string')));
  }
  return specCache.get(k);
}
const SIG = '\u00a7SIG\u00a7', SIG2 = '\u00a7SIG2\u00a7';
let sigId = 0;
function sigDrawing(rid, w, hgt) {
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${Math.round(hgt)}"/><wp:docPr id="${9000 + (sigId++ % 900)}" name="Signature"/>`
    + '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="0" name="signature.png"/><pic:cNvPicPr/></pic:nvPicPr>'
    + `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${Math.round(hgt)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>`
    + '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
}
// Taille réelle du PNG (largeur, hauteur) pour garder les proportions du tracé
const sigRatio = 8 / 3;
const pngRatio = (png) => { try { const w = png.readUInt32BE(16), h = png.readUInt32BE(20); return w && h ? w / h : 8 / 3; } catch { return 8 / 3; } };
function sigRuns(xml, rid, W, Hh, mark = SIG, ratio = sigRatio) {
  // ajuste dans le cadre W x Hh sans déformer
  if (W / Hh > ratio) W = Math.round(Hh * ratio); else Hh = W / ratio;
  return xml.replace(/<w:r(?: [^>]*)?>((?:(?!<\/w:r>)[\s\S])*?)<\/w:r>/g, (run) => {
    if (!run.includes(mark)) return run;
    const rPr = (run.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
    const txt = (run.match(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/) || ['', ''])[1];
    const parts = txt.split(mark);
    return parts.map((t, k) => `${t ? `<w:r>${rPr}<w:t xml:space="preserve">${t}</w:t></w:r>` : ''}${k < parts.length - 1 ? sigDrawing(rid, W, Hh) : ''}`).join('');
  });
}
// form = { index: valeur } pour les champs {{?…}} (absents → valeur par défaut)
// sig2 : signature de la personne qui a réalisé le contrôle ({{SIGNATURE_2}}), sinon celle du signataire
// rowSigs : { clé de ligne (index du 1er champ de la ligne) : PNG } → signature propre à chaque ligne (feuilles signées semaine après semaine)
export async function fillDocx(buf, vals, sig = null, form = null, sig2 = null, rowSigs = null) {
  const zip = await JSZip.loadAsync(buf);
  sig2 = sig2 || sig;
  const rowPngs = [], rowMark = new Map();
  if (rowSigs) for (const [k, png] of Object.entries(rowSigs)) {
    let j = rowPngs.findIndex((b) => b.equals(png)); if (j < 0) { rowPngs.push(png); j = rowPngs.length - 1; }
    rowMark.set(Number(k), `\u00a7SIGR${j}\u00a7`);
  }
  vals = { ...vals, SIGNATURE: sig ? SIG : '', SIGNATURE_2: sig2 ? SIG2 : '' };
  for (const name of Object.keys(zip.files).filter((n) => /^word\/(header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n))) {
    const xml = await zip.file(name).async('string');
    // en-têtes / pieds : toute la partie d'un bloc (les zones de texte imbriquent des paragraphes)
    zip.file(name, replaceInBlock(xml, /(<w:t(?: [^>]*)?>)([^<]*)(<\/w:t>)/g, vals));
  }
  // Corps : les champs sont numérotés dans l'ordre ; une ligne dont le champ « Date » est vide reste vierge.
  let n = 0; const tRe = /(<w:t(?: [^>]*)?>)([^<]*)(<\/w:t>)/g;
  const fieldVal = (k, i) => {
    const f = parseField(k); let v = form && form[i] !== undefined && form[i] !== null ? String(form[i]) : resolveDef(f.def, vals);
    if (!v.trim() && f.def.startsWith('@')) v = resolveDef(f.def, vals) === f.def ? '' : resolveDef(f.def, vals); // vide = valeur automatique (ex. @SIGNE_PAR)
    return { f, v };
  };
  // {{SIGNATURE_SI}} : signature seulement si le champ juste avant est rempli (ex. date de réparation) ;
  // {{SIGNATURE_SI_MOI}} : seulement si le champ juste avant est le nom du signataire.
  let lastVal = '';
  const sigIf = (k) => (k === 'SIGNATURE_SI' ? (lastVal.trim() && vals.SIGNATURE ? vals.SIGNATURE : '') : k === 'SIGNATURE_SI_MOI' ? (vals.SIGNATURE && vals.SIGNE_PAR && lastVal.trim().toLowerCase() === String(vals.SIGNE_PAR).toLowerCase() ? vals.SIGNATURE : '') : undefined);
  const track = (o) => { lastVal = o.v; return o.v; };
  let xml = (await zip.file('word/document.xml').async('string')).replace(BLOCKS, (blk) => {
    if (!blk.startsWith('<w:tr')) return replaceInBlock(blk, tRe, (k) => (k.startsWith('?') ? track(fieldVal(k, n++)) : sigIf(k) ?? valueOf(k, vals)));
    const keys = [...blk.matchAll(PARAS)].flatMap(([p]) => [...joinedText(p).matchAll(PH)].map((x) => x[1]).filter((k) => k.startsWith('?')));
    const off = keys.some((k, j) => { const { f, v } = fieldVal(k, n + j); return isDateField(f.label) && !v.trim(); });
    const rowKey = n, rowSig = rowSigs && keys.length ? rowMark.get(rowKey) || '' : null;
    return blk.replace(PARAS, (p) => replaceInBlock(p, tRe, (k) => (k.startsWith('?') ? (off ? (n++, lastVal = '', '') : track(fieldVal(k, n++))) : off && k.startsWith('SIGNATURE') ? '' : k === 'SIGNATURE' && rowSig !== null ? rowSig : sigIf(k) ?? valueOf(k, vals))));
  });
  const sigs = [[sig, SIG, 'rIdHsSig1', 'hs_signature.png'], [sig2, SIG2, 'rIdHsSig2', 'hs_signature2.png'], ...rowPngs.map((png, j) => [png, `\u00a7SIGR${j}\u00a7`, `rIdHsSigR${j}`, `hs_signature_r${j}.png`])].filter(([png, mark]) => png && xml.includes(mark));
  if (sigs.length) {
    const relsName = 'word/_rels/document.xml.rels'; let rels = await zip.file(relsName).async('string');
    for (const [png, , rid, media] of sigs) {
      zip.file(`word/media/${media}`, png);
      if (!rels.includes(`"${rid}"`)) rels = rels.replace('</Relationships>', `<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${media}"/></Relationships>`);
    }
    zip.file(relsName, rels);
    let ct = await zip.file('[Content_Types].xml').async('string');
    if (!/Extension="png"/i.test(ct)) ct = ct.replace('<Default ', '<Default Extension="png" ContentType="image/png"/><Default ');
    zip.file('[Content_Types].xml', ct);
    for (const [pfx, uri] of [['wp', 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'], ['r', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships']])
      if (!new RegExp(`xmlns:${pfx}=`).test(xml.slice(0, 3000))) xml = xml.replace('<w:document ', `<w:document xmlns:${pfx}="${uri}" `);
    for (const [png, mark, rid] of sigs) {
      const ratio = pngRatio(png);
      // Dans un tableau : hauteur de la ligne (sans l'agrandir), largeur limitée à la cellule. Ailleurs : 4 cm x 1,5 cm.
      xml = xml.replace(/<w:tr[ >][\s\S]*?<\/w:tr>/g, (tr) => {
        if (!tr.includes(mark)) return tr;
        const rowH = Number((tr.match(/<w:trHeight [^>]*w:val="(\d+)"/) || [])[1] || 454);
        return tr.replace(/<w:tc[ >][\s\S]*?<\/w:tc>/g, (tc) => {
          if (!tc.includes(mark)) return tc;
          const cellW = Number((tc.match(/<w:tcW [^>]*w:w="(\d+)"[^>]*w:type="dxa"/) || [])[1] || 1700);
          const hh = Math.min(540000, Math.max(200000, rowH * 635 * 0.85)), w = cellW * 635 * 0.85;
          return sigRuns(tc, rid, Math.round(w), hh, mark, ratio);
        });
      });
      xml = sigRuns(xml, rid, 1440000, 540000, mark, ratio);
    }
  }
  zip.file('word/document.xml', xml);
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
export async function fillPdf(buf, vals, stamp, pos = 'haut-droite', sig = null) {
  const pdf = await PDFDocument.load(buf, { ignoreEncryption: true });
  if (sig) {
    const img = await pdf.embedPng(sig), last = pdf.getPages().at(-1), f = await pdf.embedFont(StandardFonts.Helvetica);
    const { width } = last.getSize(), w = 120, hh = (img.height / img.width) * w;
    last.drawText(subst('Signé par {{SIGNE_PAR}} le {{SIGNE_LE}}', vals).replace(/[^\x20-\xFF]/g, ''), { x: width - w - 170, y: 62, size: 8, font: f });
    last.drawImage(img, { x: width - w - 30, y: 52, width: w, height: hh });
  }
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
// Remplit un formulaire PDF « plat » : texte écrit aux coordonnées (origine en haut à gauche, comme pdftotext),
// « replace » masque le texte d'origine (ex. « Yes/No ») avant d'écrire la réponse.
export async function fillPdfForm(buf, spec, vals, form, sig) {
  const pdf = await PDFDocument.load(buf, { ignoreEncryption: true }), pages = pdf.getPages();
  const f = await pdf.embedFont(StandardFonts.Helvetica), fb = await pdf.embedFont(StandardFonts.HelveticaBold);
  const clean = (t) => String(t ?? '').replace(/\u2264/g, '<=').replace(/\u2265/g, '>=').replace(/\u2248/g, '~').replace(/[\u2192\u279c]/g, '->').replace(/\u26a0\ufe0f?/g, '/!\\').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\u2026/g, '...').replace(/[^\x20-\xFF\n]/g, '');
  const wrap = (text, font, size, w) => {
    const out = [];
    for (const para of clean(text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/)) { const t = line ? `${line} ${word}` : word; if (font.widthOfTextAtSize(t, size) > w && line) { out.push(line); line = word; } else line = t; }
      out.push(line);
    }
    return out;
  };
  spec.fields.forEach((fd, i) => {
    const page = pages[fd.page || 0], H = page.getHeight(), size = fd.size || 10;
    const pf = parseField(`?${fd.label}=${fd.def ?? ''}`);
    const v = form && form[i] !== undefined && form[i] !== null ? String(form[i]) : resolveDef(pf.def, vals);
    if (fd.replace) page.drawRectangle({ x: fd.replace.x, y: H - fd.replace.y - fd.replace.h, width: fd.replace.w, height: fd.replace.h, color: rgb(1, 1, 1) });
    if (!v.trim()) return;
    const font = fd.bold || fd.replace ? fb : f, lines = wrap(v, font, size, fd.w || 200).slice(0, fd.lines || 1);
    lines.forEach((ln, k) => page.drawText(ln, { x: fd.x, y: H - fd.y - k * size * 1.25, size, font, color: rgb(0.05, 0.15, 0.45) }));
  });
  for (const t of spec.texts || []) {
    const txt = subst(t.text, vals); if (/\{\{/.test(txt) || !txt.trim()) continue;
    const page = pages[t.page || 0]; page.drawText(clean(txt), { x: t.x, y: page.getHeight() - t.y, size: t.size || 10, font: f, color: rgb(0.05, 0.15, 0.45) });
  }
  if (sig && spec.signature) {
    const s = spec.signature, page = pages[s.page || 0], H = page.getHeight(), img = await pdf.embedPng(sig);
    let w = s.w, hh = (img.height / img.width) * w; if (hh > s.h) { hh = s.h; w = (img.width / img.height) * hh; }
    page.drawImage(img, { x: s.x, y: H - s.y - hh, width: w, height: hh });
  }
  return Buffer.from(await pdf.save());
}
// Fusion : document de l'app (PDF) + scan de la feuille papier au verso (PDF ou photo)
export async function appendScan(mainBuf, scanBuf, ext) {
  const pdf = await PDFDocument.load(mainBuf, { ignoreEncryption: true });
  if (ext === '.pdf') { const src = await PDFDocument.load(scanBuf, { ignoreEncryption: true }); for (const pg of await pdf.copyPages(src, src.getPageIndices())) pdf.addPage(pg); }
  else {
    const img = ext === '.png' ? await pdf.embedPng(scanBuf) : await pdf.embedJpg(scanBuf);
    const land = img.width > img.height, W = land ? 841.89 : 595.28, H = land ? 595.28 : 841.89, page = pdf.addPage([W, H]), k = Math.min((W - 40) / img.width, (H - 40) / img.height);
    page.drawImage(img, { x: (W - img.width * k) / 2, y: (H - img.height * k) / 2, width: img.width * k, height: img.height * k });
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
export async function fillFor(c, p, now = new Date(), signer = null, form = null, rowSigs = null) {
  const vals = placeholders(p, now), buf = fs.readFileSync(templatePath(c));
  if (signer) { vals.SIGNE_PAR = signer.name; vals.SIGNE_LE = fr(now); }
  if (c.file_type === 'pdf' && pdfForm(c)) return fillPdf(await fillPdfForm(buf, pdfForm(c), vals, form, signer?.png), vals, c.pdf_stamp, c.pdf_pos, null);
  return c.file_type === 'docx' ? fillDocx(buf, vals, signer?.png, form, signer?.png2, rowSigs) : c.file_type === 'xlsx' ? fillXlsx(buf, vals) : fillPdf(buf, vals, c.pdf_stamp, c.pdf_pos, signer?.png);
}
// signer = { id, name, png } pour un document signé
// form : valeurs des champs {{?…}} (si absent, celles déjà enregistrées pour la période sont reprises)
export async function generate(c, p, { mail = true, now = new Date(), userId = null, signer = null, form = undefined } = {}) {
  const run = runFor(c, p);
  if (!c.file_type || !fs.existsSync(templatePath(c))) throw new Error('Aucun modèle déposé pour ce contrôle.');
  if (form === undefined) form = run.form_values ? JSON.parse(run.form_values) : null;
  else db.prepare('UPDATE control_runs SET form_values = ? WHERE id = ?').run(form ? JSON.stringify(form) : null, run.id);
  // signature ligne par ligne : chaque ligne garde la signature apposée quand elle a été saisie
  let rowSigs = null;
  if (c.sign_rows) {
    rowSigs = {};
    const rs = db.prepare('SELECT row_sigs FROM control_runs WHERE id = ?').get(run.id).row_sigs;
    for (const [k, v] of Object.entries(rs ? JSON.parse(rs) : {})) { const f = path.join(ARCHIVE_DIR, v.file); if (fs.existsSync(f)) rowSigs[k] = fs.readFileSync(f); }
  }
  const out = await fillFor(c, p, now, c.sign_rows ? (signer ? { ...signer, png: null, png2: null } : null) : signer, form, rowSigs);
  const dir = path.join(ARCHIVE_DIR, String(c.id)); fs.mkdirSync(dir, { recursive: true });
  const fname = `${safe(c.name)}_${p.key}.${c.file_type}`, file = path.join(dir, fname);
  fs.writeFileSync(file, out);
  db.prepare('UPDATE control_runs SET generated_at = ?, file = ? WHERE id = ?').run(now.toISOString(), path.relative(ARCHIVE_DIR, file), run.id);
  if (signer) {
    const sf = path.join(dir, `signature_${p.key}_${Date.now()}.png`); fs.writeFileSync(sf, signer.png);
    db.prepare('UPDATE control_runs SET signed_at = ?, signed_by = ?, signature = ? WHERE id = ?').run(now.toISOString(), signer.id, path.relative(ARCHIVE_DIR, sf), run.id);
  }
  audit(userId ?? signer?.id ?? null, signer ? 'document signé' : 'document généré', { control: c.name, period: p.key });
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
    const r = db.prepare('SELECT * FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, p.key);
    // pas de rattrapage : seules les périodes dont l'heure d'envoi suit la création du contrôle partent automatiquement
    if (genAt < createdAt(c) && !r?.signed_at) continue;
    try {
      if (c.sign_required) {
        if (r?.signed_at) { if (!r.mailed_at && !r.mail_error && mailReady()) await mailRun(c, p, path.join(ARCHIVE_DIR, r.file)); continue; }
        if (r?.reminded_at) continue;
        if (!r?.generated_at) await generate(c, p, { mail: false, now });
        db.prepare('UPDATE control_runs SET reminded_at = ? WHERE control_id = ? AND period = ?').run(now.toISOString(), c.id, p.key);
        if (mailReady() && adminRecipients().length) await sendMail({ kind: 'a-signer', ref: `${c.id}:${p.key}`, subject: `À signer : ${c.name} — ${p.label}`,
          html: wrapHtml('Document à signer', `<p>Le document <b>${esc(c.name)}</b> (${esc(p.label)}) attend ta signature dans le registre H&amp;S avant d'être envoyé pour impression.</p>`) });
        continue;
      }
      if (r?.generated_at) continue;
      await generate(c, p, { mail: mailReady(), now });
    } catch (e) { audit(null, 'génération automatique en échec', { control: c.name, period: p.key, error: e.message }); }
  }
}

// État des contrôles pour l'accueil et la liste
export function controlsState(now = new Date()) {
  const today = iso(now);
  return db.prepare('SELECT * FROM controls ORDER BY active DESC, sort, category, name').all().map((c) => {
    const cur = periodOf(c.periodicity, now), tgt = targetPeriod(c, now);
    // Une feuille remplie et signée dans l'app (champs à remplir) vaut contrôle fait, même sans scan papier
    const runs = db.prepare('SELECT r.*, u.initials completed_initials, s.initials signed_initials, v.initials visa_initials FROM control_runs r LEFT JOIN users u ON u.id = r.completed_by LEFT JOIN users s ON s.id = r.signed_by LEFT JOIN users v ON v.id = r.visa_by WHERE r.control_id = ? ORDER BY start_day DESC LIMIT 24').all(c.id)
      .map((r) => {
        const rows = c.sign_rows && r.row_sigs ? Object.keys(JSON.parse(r.row_sigs)).length : 0;
        const filled = c.form_fields && r.signed_at && (!c.sign_rows || r.end_day < today);
        return { ...r, rows_signed: rows, done_at: r.completed_at || (filled ? r.signed_at : null), done_app: !r.completed_at && !!filled };
      });
    const current = runs.find((r) => r.period === cur.key) || null;
    const overdue = runs.filter((r) => r.end_day < today && !r.done_at && r.generated_at).map((r) => r.period);
    const prepAt = (p) => { const a = addDays(p.start, -(c.offset_days || 0)); a.setHours(c.gen_hour ?? 6, 0, 0, 0); return a; };
    const tgtDone = runs.find((r) => r.period === tgt.key)?.generated_at;
    const np = tgtDone || prepAt(tgt) < createdAt(c) ? nextPeriod(tgt, c.periodicity) : tgt;
    const N = { weekly: 6, monthly: 3, quarterly: 2 }[c.periodicity] || 1;
    const upcoming = []; let q = tgt;
    for (let i = 0; i < N; i++) {
      const r = db.prepare('SELECT id, generated_at, signed_at, mailed_at FROM control_runs WHERE control_id = ? AND period = ?').get(c.id, q.key);
      upcoming.push({ key: q.key, label: q.label, start: iso(q.start), send_at: prepAt(q).toISOString(), run: r || null });
      q = nextPeriod(q, c.periodicity);
    }
    const to_sign = c.sign_required ? runs.filter((r) => r.generated_at && !r.signed_at && r.end_day >= today).map((r) => r.period) : [];
    return { ...c, has_template: !!c.file_type && fs.existsSync(templatePath(c)), current_period: { key: cur.key, label: cur.label, end: iso(cur.end) },
      current, overdue, next_generation: { key: np.key, label: np.label, at: prepAt(np).toISOString() }, runs, upcoming, to_sign };
  });
}

// Visa sur le document complété : signature + « Vérifié par … le … » en bas de la dernière page (PDF ou photo).
export async function stampVisa(buf, ext, png, who, when = new Date()) {
  let pdf;
  if (ext === '.pdf') pdf = await PDFDocument.load(buf, { ignoreEncryption: true });
  else {
    pdf = await PDFDocument.create();
    const img = ext === '.png' ? await pdf.embedPng(buf) : await pdf.embedJpg(buf);
    const land = img.width > img.height, W = land ? 841.89 : 595.28, H = land ? 595.28 : 841.89;
    const page = pdf.addPage([W, H]), k = Math.min((W - 40) / img.width, (H - 90) / img.height);
    page.drawImage(img, { x: (W - img.width * k) / 2, y: H - 20 - img.height * k, width: img.width * k, height: img.height * k });
  }
  const sig = await pdf.embedPng(png), f = await pdf.embedFont(StandardFonts.HelveticaBold), page = pdf.getPages().at(-1);
  const { width } = page.getSize(), w = 110, h = (sig.height / sig.width) * w;
  const label = `Vérifié par ${who} le ${when.toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'short', timeStyle: 'short' })}`.replace(/[^\x20-\xFF]/g, '');
  const tw = f.widthOfTextAtSize(label, 8);
  page.drawRectangle({ x: width - Math.max(tw, w) - 34, y: 8, width: Math.max(tw, w) + 16, height: h + 22, color: rgb(1, 1, 1), opacity: 0.92, borderColor: rgb(0.18, 0.42, 0.31), borderWidth: 0.8 });
  page.drawImage(sig, { x: width - w - 30, y: 22, width: w, height: h });
  page.drawText(label, { x: width - tw - 26, y: 13, size: 8, font: f, color: rgb(0.18, 0.42, 0.31) });
  return Buffer.from(await pdf.save());
}
