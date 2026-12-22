// Export Excel du dossier d'audit : points documentaires et état, registre des justificatifs, liste de visite.
import ExcelJS from 'exceljs';
import { fr } from './audit.js';

const STATUS = { green: 'Conforme', amber: 'À surveiller', red: 'Non conforme', gray: 'Non suivi', na: 'N/A', visite: 'Visite' };
const FILL = { green: 'FFD9F2DD', amber: 'FFFFF1CC', red: 'FFF8D7DA', gray: 'FFEDEDED', na: 'FFEDEDED' };
const head = (ws) => { const r = ws.getRow(1); r.font = { bold: true, color: { argb: 'FFFFFFFF' } }; r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2F4F3A' } }; r.alignment = { vertical: 'middle', wrapText: true }; ws.views = [{ state: 'frozen', ySplit: 1 }]; };
const wrap = (ws) => ws.eachRow((r, i) => { if (i > 1) r.alignment = { vertical: 'top', wrapText: true }; });

export async function exportAudit(st, base) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Registre H&S';
  const ws = wb.addWorksheet('Points documentaires');
  ws.columns = [
    { header: 'N°', key: 'n', width: 6 }, { header: 'Réf.', key: 'id', width: 9 }, { header: 'Section', key: 'sub', width: 24 }, { header: 'BC', key: 'bc', width: 5 },
    { header: 'Point (résumé)', key: 'fr', width: 52 }, { header: 'État', key: 'st', width: 14 }, { header: 'Justificatifs', key: 'docs', width: 60 },
    { header: 'Registres de l\'app', key: 'ctl', width: 40 }, { header: 'Suivi du staff', key: 'staff', width: 44 }, { header: 'Vérifications', key: 'att', width: 48 },
    { header: 'Remarque', key: 'note', width: 30 }, { header: 'Texte de l\'audit', key: 'text', width: 80 },
  ];
  for (const p of st.points.filter((x) => x.kind === 'doc')) {
    const docs = (p.docs || []).map((k) => { const d = st.docs[k], e = d.latest; return `• ${d.label} — ${d.text}${e ? `\n   ${e.label || ''}${e.file ? ` [fichier : ${e.file_name}]` : ''}${e.url ? ` [${e.url}]` : ''}` : ''}`; }).join('\n');
    const r = ws.addRow({ n: p.n, id: p.id, sub: p.sub, bc: p.bc ? 'BC' : '', fr: p.fr, st: STATUS[p.status], docs,
      ctl: p.comp.controls.map((c) => `• ${c.label} : ${c.text}`).join('\n'),
      staff: p.comp.staff.map((c) => `• ${c.label} : ${c.text}${c.issues.length ? `\n   ${c.issues.slice(0, 8).map((i) => `${i.employee} (${i.field} : ${i.text})`).join(', ')}${c.issues.length > 8 ? '…' : ''}` : ''}`).join('\n'),
      att: p.comp.attest.map((c) => `• ${c.label} : ${c.text}${c.note ? ` — ${c.note}` : ''}`).join('\n'), note: p.note, text: p.text });
    r.getCell('st').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FILL[p.status] || 'FFFFFFFF' } };
  }
  head(ws); wrap(ws); ws.autoFilter = { from: 'A1', to: 'L1' };

  const wd = wb.addWorksheet('Justificatifs');
  wd.columns = [{ header: 'Document', key: 'label', width: 60 }, { header: 'Fréquence', key: 'f', width: 12 }, { header: 'État', key: 'st', width: 14 }, { header: 'Situation', key: 'text', width: 34 },
    { header: 'Dernier justificatif', key: 'last', width: 44 }, { header: 'Date du document', key: 'd', width: 14 }, { header: 'Valable jusqu\'au', key: 'v', width: 14 }, { header: 'Lien / fichier', key: 'link', width: 50 }, { header: 'Points concernés', key: 'pts', width: 22 }];
  const usedBy = {}; for (const p of st.points) for (const k of p.docs || []) (usedBy[k] ||= []).push(p.id);
  for (const [k, d] of Object.entries(st.docs).sort((a, b) => (a[1].days ?? -1e9) - (b[1].days ?? -1e9))) {
    const e = d.latest;
    const r = wd.addRow({ label: d.label, f: d.freq_months ? `${d.freq_months} mois` : '—', st: STATUS[d.status], text: d.text, last: e?.label || '', d: e?.doc_date ? fr(e.doc_date) : '', v: e?.expires ? fr(e.expires) : '',
      link: e?.url || (e?.file ? `${base}/api/audit/evidence/${e.id}/file` : ''), pts: (usedBy[k] || []).join(', ') });
    r.getCell('st').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FILL[d.status] } };
  }
  head(wd); wrap(wd);

  const wv = wb.addWorksheet('Liste de visite');
  wv.columns = [{ header: 'N°', key: 'n', width: 6 }, { header: 'Section', key: 'sub', width: 26 }, { header: 'BC', key: 'bc', width: 5 }, { header: 'Point à constater', key: 'fr', width: 60 },
    { header: 'Réponse', key: 'ans', width: 16 }, { header: 'Action / remarque', key: 'act', width: 40 }, { header: 'Texte de l\'audit', key: 'text', width: 80 }];
  for (const p of st.points.filter((x) => x.kind !== 'doc')) wv.addRow({ n: p.n, sub: p.sub, bc: p.bc ? 'BC' : '', fr: p.fr, ans: p.answer === 'safe' ? 'Safe / At Risk' : p.answer === 'compliant' ? 'Compliant / Non' : 'Yes / No', text: p.text });
  head(wv); wrap(wv); wv.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
  return wb.xlsx.writeBuffer();
}
