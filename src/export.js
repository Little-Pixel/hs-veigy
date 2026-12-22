// Export Excel du suivi staff : une feuille par équipe, couleurs comme dans l'appli.
import ExcelJS from 'exceljs';
import { teamsFull } from './staff.js';
import { evalCell, globalStatus } from '../public/js/eval.js';

const FILL = { green: 'FFE3F3E6', amber: 'FFFDF1DC', red: 'FFFBE7E6', gray: 'FFECEEEA' };
const LABEL = { green: 'Conforme', amber: 'À surveiller', red: 'À corriger' };
export async function exportStaff(now = new Date()) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Registre H&S';
  const sum = wb.addWorksheet('Synthèse');
  sum.columns = [{ header: 'Équipe', width: 34 }, { header: 'Suivis', width: 10 }, { header: 'Conformes', width: 12 }, { header: 'À surveiller', width: 13 }, { header: 'À corriger', width: 12 }, { header: "Chef d'équipe", width: 32 }];
  sum.getRow(1).font = { bold: true };
  for (const t of teamsFull()) {
    const ws = wb.addWorksheet(t.label.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    ws.columns = [{ header: 'Nom', width: 26 }, ...t.fields.map((f) => ({ header: f.label, width: Math.max(12, f.label.length + 2) })), { header: 'Statut global', width: 15 }];
    ws.getRow(1).font = { bold: true }; ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
    const st = { green: 0, amber: 0, red: 0 };
    for (const e of t.employees) {
      const g = globalStatus(t.fields, e.cells, now); st[g === 'gray' ? 'green' : g]++;
      const row = ws.addRow([e.name, ...t.fields.map((f) => { const c = e.cells[f.id]; const r = evalCell(f.type, c?.value, now); return f.type === 'date' && r.date ? r.date : (c?.value || ''); }), LABEL[g] || '']);
      t.fields.forEach((f, i) => {
        const cell = row.getCell(i + 2), c = e.cells[f.id], r = evalCell(f.type, c?.value, now);
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FILL[r.color] } };
        if (r.date) cell.numFmt = 'dd/mm/yyyy';
        if (c?.link) cell.value = { text: r.date ? r.text.slice(0, 10) : (c.value || 'lien'), hyperlink: c.link };
      });
      row.getCell(t.fields.length + 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FILL[g] } };
    }
    sum.addRow([t.label, t.employees.length, st.green, st.amber, st.red, t.lead_email || '—']);
  }
  return wb.xlsx.writeBuffer();
}
