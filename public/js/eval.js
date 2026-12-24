// Évaluation des cellules du suivi staff — partagé entre le navigateur et le serveur.
export const STATUS_OPTIONS = ['✅', '❎', '⚠', 'N/A'];
export const QUARTER_OPTIONS = ['Quarter 1', 'Quarter 2', 'Quarter 3', 'Quarter 4', 'HS03', 'Absent (arrêt)'];
export const DATE_OVERRIDES = ['STAGIAIRE', 'APPRENTI', 'N/A', '?', '❎', '⚠'];
export const FIELD_TYPES = { status: 'Statut (✅ ❎ ⚠ N/A)', date: "Date d'expiration", quarter: 'Trimestre (HS02)', text: 'Texte libre' };
export const SOON_DAYS = 90; // orange en dessous

const pad = (n) => String(n).padStart(2, '0');
export function parseDate(v) {
  if (!v) return null;
  v = String(v).trim();
  let m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  m = v.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1]);
  return null;
}
export const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fmtFR = (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
export function today(now = new Date()) { const t = new Date(now); t.setHours(0, 0, 0, 0); return t; }
export const daysBetween = (a, b) => Math.round((b - a) / 86400000);
export const currentQuarter = (now = new Date()) => `Quarter ${Math.ceil((now.getMonth() + 1) / 3)}`;
const lastMonthOfQuarter = (now = new Date()) => (now.getMonth() + 1) % 3 === 0;

// Normalise une saisie de trimestre (« Q3 », « T3 », « 3 » → « Quarter 3 »).
export function normQuarter(v) {
  const s = String(v ?? '').trim();
  const m = s.match(/^(?:quarter|q|t|trimestre)?\s*([1-4])$/i);
  return m ? `Quarter ${m[1]}` : s;
}

// Retourne { color: green|amber|red|gray, text, date?, days? }
export function evalCell(type, value, now = new Date()) {
  const v = String(value ?? '').trim();
  if (type === 'status') {
    if (v === '✅') return { color: 'green', text: 'Conforme' };
    if (v === '❎') return { color: 'red', text: 'Non conforme' };
    if (v === '⚠') return { color: 'amber', text: 'À vérifier' };
    if (v.toUpperCase() === 'N/A') return { color: 'gray', text: 'N/A' };
    if (v === '') return { color: 'amber', text: 'À renseigner', missing: true };
    return { color: 'gray', text: v };
  }
  if (type === 'quarter') {
    const cq = currentQuarter(now), q = normQuarter(v);
    if (q === 'HS03') return { color: 'green', text: 'HS03 (permanent)' };
    // absence (arrêt, congé long…) : formation du trimestre impossible, le statut reste valide — à former au retour
    if (/^(absent|absence|arr[eê]t)/i.test(q)) return { color: 'green', text: 'Absent — formation au retour' };
    if (q.toUpperCase() === 'N/A') return { color: 'gray', text: 'N/A' };
    if (q === '') return { color: 'red', text: 'Non renseigné', missing: true };
    // Formation du trimestre N valable jusqu'au dernier jour du trimestre N+1 ;
    // « à surveiller » le dernier mois de validité (1 mois avant le 1er jour du trimestre où elle expire).
    const n = Math.ceil((now.getMonth() + 1) / 3), m = q.match(/^Quarter ([1-4])$/);
    if (m) {
      const k = Number(m[1]), prev = n === 1 ? 4 : n - 1;
      const endOf = (qq) => { const y = now.getFullYear() + (qq < n ? 1 : 0); return new Date(y, qq * 3, 0); };
      if (k === n) return { color: 'green', text: `${q} — valable jusqu'au ${fmtFR(endOf(n === 4 ? 1 : n + 1))}` };
      if (k === prev) return lastMonthOfQuarter(now)
        ? { color: 'amber', text: `${q} — expire le ${fmtFR(endOf(n))}, formation ${cq} à faire` }
        : { color: 'green', text: `${q} — valable jusqu'au ${fmtFR(endOf(n))}` };
    }
    return { color: 'red', text: `${q} (attendu : ${cq})` };
  }
  if (type === 'date') {
    if (v === '') return { color: 'amber', text: 'À renseigner', missing: true };
    const d = parseDate(v);
    if (!d) return { color: 'gray', text: v };
    const days = daysBetween(today(now), d);
    if (days < 0) return { color: 'red', text: `${fmtFR(d)} (expiré)`, date: d, days };
    if (days <= SOON_DAYS) return { color: 'amber', text: fmtFR(d), date: d, days };
    return { color: 'green', text: fmtFR(d), date: d, days };
  }
  return { color: 'gray', text: v || '—', isText: true };
}

const RANK = { gray: 0, green: 1, amber: 2, red: 3 };
export function globalStatus(fields, cells, now) {
  let worst = 'green';
  for (const f of fields) {
    if (f.type === 'text') continue;
    const c = evalCell(f.type, cells[f.id]?.value, now).color;
    if (RANK[c] > RANK[worst]) worst = c;
  }
  return worst;
}
// Conforme = rien d'expiré ni de non conforme, et rien « à renseigner » (« à surveiller » reste conforme : encore valide)
export function isCompliant(fields, cells, now) {
  for (const f of fields) {
    if (f.type === 'text') continue;
    const r = evalCell(f.type, cells[f.id]?.value, now);
    if (r.color === 'red' || r.missing) return false;
  }
  return true;
}
export function nextDeadline(fields, cells, now) {
  let best = null;
  for (const f of fields) {
    if (f.type !== 'date') continue;
    const r = evalCell('date', cells[f.id]?.value, now);
    if (r.date && (!best || r.date < best.date)) best = { ...r, label: f.label, field: f };
  }
  return best;
}
// Problèmes d'un employé (pour les relances) : liste de { field, r }
export function issues(fields, cells, now, { soon = 30 } = {}) {
  const out = [];
  for (const f of fields) {
    if (f.type === 'text') continue;
    const r = evalCell(f.type, cells[f.id]?.value, now);
    if (r.color === 'red' || r.missing || (r.color === 'amber' && (f.type !== 'date' || (r.days ?? 999) <= soon))) out.push({ field: f, r, link: cells[f.id]?.link || '' });
  }
  return out;
}
