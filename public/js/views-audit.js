import { h, api, toast, modal, emit, field, chip, download, isAdmin, fmtDate } from './core.js';

const ST = { green: 'Conforme', amber: 'À surveiller', red: 'Non conforme', gray: 'Non suivi', na: 'N/A', visite: 'Visite' };
const dot = (s) => h('span', { class: `dot ${s === 'na' || s === 'visite' ? 'gray' : s}` });
const short = (l) => l.split(/ \(| — | \+ |, /)[0].replace(/^(Rapport|Attestation|Résultats|Dossiers?) (de |d'|du |des )?/i, '').replace(/^./, (c) => c.toUpperCase());
const freqTxt = (m) => (!m ? 'sans échéance' : m === 1 ? 'mensuel' : m === 3 ? 'trimestriel' : m === 6 ? 'semestriel' : m === 12 ? 'annuel' : `tous les ${m} mois`);
let filter = 'todo', search = '';
// Langue d'affichage des points : anglais (texte officiel) + français, ou l'un des deux
let lang = (() => { try { return localStorage.getItem('hs_audit_lang') || 'both'; } catch { return 'both'; } })();
const setLang = (l) => { lang = l; try { localStorage.setItem('hs_audit_lang', l); } catch { /* navigation privée */ } emit('refresh'); };
const en = (p) => p.text.replace(/^((BC|IF)\b\s*)+(-\s*)?/, '');
const isIF = (p) => /^(BC\s+)?IF\b/.test(p.text);
const titleOf = (p) => (lang === 'fr' ? [h('b', {}, p.fr)] : lang === 'en' ? [h('b', {}, en(p))] : [h('b', {}, en(p)), h('div', { class: 'frtr' }, `🇫🇷 ${p.fr}`)]);
const langBar = () => h('div', { class: 'seg' }, [['both', 'EN + FR'], ['en', 'EN'], ['fr', 'FR']].map(([k, l]) => h('button', { class: `btn small ${lang === k ? 'primary' : ''}`, onclick: () => setLang(k) }, l)));

async function importCatalog() {
  const inp = h('input', { type: 'file', accept: '.json,application/json' });
  return modal('Référentiel d\'audit', h('div', {},
    h('p', { class: 'muted', style: { marginTop: 0 } }, 'Fichier .json du référentiel (liste des points et des justificatifs attendus). Il reste sur le serveur, il n\'est jamais publié. Réimporter une nouvelle version garde tous les justificatifs déjà classés.'),
    field('Fichier', inp)), [{ label: 'Annuler' }, { label: 'Importer', class: 'primary', onclick: async () => {
    if (!inp.files[0]) { toast('Choisis le fichier', 'bad'); return false; }
    const fd = new FormData(); fd.append('file', inp.files[0]);
    const r = await api('/api/audit/catalog', { method: 'POST', form: fd }); toast(`${r.points} points importés`, 'good'); emit('refresh'); return true;
  } }]);
}

// Photo réduite à 2000 px en JPEG (les photos d'iPhone, HEIC compris, sont converties par le navigateur)
async function compress(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    return await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.85));
  } finally { URL.revokeObjectURL(url); }
}
function addEvidence(key, doc, after) {
  const today = new Date().toISOString().slice(0, 10);
  const label = h('input', { value: doc.label }), d = h('input', { type: 'date', value: today }), v = h('input', { type: 'date' });
  const file = h('input', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.docx,.xlsx,.doc,.xls,.msg,.eml' }), url = h('input', { type: 'url', placeholder: 'https://davidlloyd.sharepoint.com/…' }), note = h('input', { placeholder: 'ex. 2 réserves, OT Expansive 4521 en cours' });
  // Photos : appareil photo (capture) ou galerie, plusieurs possibles
  const photos = [], thumbs = h('div', { class: 'thumbs' });
  const addPhotos = async (inp) => {
    for (const f of inp.files) { try { const b = await compress(f); photos.push(b); const u = URL.createObjectURL(b);
      const t = h('div', { class: 'thumb' }, h('img', { src: u, alt: '' }), h('button', { type: 'button', title: 'Retirer', onclick: () => { photos.splice(photos.indexOf(b), 1); t.remove(); } }, '✕')); thumbs.append(t); } catch { toast('Photo illisible', 'bad'); } }
    inp.value = '';
  };
  const cam = h('input', { type: 'file', accept: 'image/*', capture: 'environment', style: { display: 'none' }, onchange: () => addPhotos(cam) });
  const gal = h('input', { type: 'file', accept: 'image/*', multiple: true, style: { display: 'none' }, onchange: () => addPhotos(gal) });
  const photoBox = h('div', { class: 'photobox' },
    h('div', { class: 'row' }, h('button', { type: 'button', class: `btn ${doc.photo ? 'primary' : ''}`, onclick: () => cam.click() }, '📷 Prendre une photo'), h('button', { type: 'button', class: 'btn ghost', onclick: () => gal.click() }, '🖼 Depuis la galerie'), cam, gal),
    thumbs, h('small', { class: 'muted' }, 'Les photos sont regroupées dans un PDF horodaté (date, heure, intitulé).'));
  const other = h('div', {}, field('Fichier (rapport, attestation, scan)', file), field('…ou lien SharePoint', url, 'Pour les documents nominatifs du personnel, mets uniquement le lien SharePoint.'));
  return modal('Classer un justificatif', h('div', {},
    h('p', { class: 'muted', style: { marginTop: 0 } }, doc.label, doc.hint ? h('br') : null, doc.hint ? h('small', {}, doc.hint) : null),
    doc.photo ? h('p', { class: 'note' }, '📷 Ce point prouve un affichage : prends une photo sur place (un scan du document ne suffit pas).') : null,
    photoBox,
    doc.photo ? h('details', {}, h('summary', { class: 'muted small' }, 'Autre justificatif (fichier ou lien)'), other) : other,
    field('Intitulé', label),
    h('div', { class: 'grid g2' }, field('Date du document / de la photo', d), field('Valable jusqu\'au', v, doc.freq_months ? `Laisser vide : ${freqTxt(doc.freq_months)}, calculé à partir de la date` : 'Laisser vide si pas d\'échéance')),
    field('Remarque', note)), [{ label: 'Annuler' }, { label: 'Classer', class: 'primary', onclick: async () => {
    if (!photos.length && !file.files[0] && !url.value.trim()) { toast('Prends une photo, joins un fichier ou colle un lien', 'bad'); return false; }
    if (photos.length && file.files[0]) { toast('Photos ou fichier, pas les deux à la fois', 'bad'); return false; }
    const fd = new FormData();
    fd.append('doc_key', key); fd.append('label', label.value); fd.append('doc_date', d.value); fd.append('valid_until', v.value); fd.append('url', url.value.trim()); fd.append('note', note.value);
    photos.forEach((b, i) => fd.append('photo', b, `photo_${i + 1}.jpg`));
    if (file.files[0]) fd.append('file', file.files[0]);
    await api('/api/audit/evidence', { method: 'POST', form: fd }); toast(photos.length ? `Photo${photos.length > 1 ? 's' : ''} classée${photos.length > 1 ? 's' : ''}` : 'Justificatif classé', 'good'); after?.(); return true;
  } }], { wide: true, focus: false });
}
async function docModal(key, after) {
  const st = await api('/api/audit'), d = st.docs[key], usedBy = st.points.filter((p) => (p.docs || []).includes(key));
  const reopen = () => { emit('refresh'); docModal(key, after); };
  const rows = d.list.map((e) => h('div', { class: 'li' }, h('span', { class: `dot ${e.id === d.latest?.id ? d.status : 'gray'}` }),
    h('div', { class: 'grow' }, h('b', {}, e.kind === 'photo' ? '📷 ' : '', e.label || d.label), h('small', {}, `${e.kind === 'photo' ? 'Photo' : 'Document'} du ${fmtDate(e.doc_date)}${e.expires ? ` · valable jusqu'au ${fmtDate(e.expires)}` : ''}${e.by_name ? ` · classé par ${e.by_name}` : ''}${e.note ? ` · ${e.note}` : ''}`)),
    e.file ? h('button', { class: 'btn small', onclick: () => download(`/api/audit/evidence/${e.id}/file`) }, '⬇ Fichier') : null,
    e.url ? h('a', { class: 'btn small', href: e.url, target: '_blank', rel: 'noopener' }, '↗ Lien') : null,
    isAdmin() ? h('button', { class: 'btn small ghost', title: 'Retirer', onclick: async () => { await api(`/api/audit/evidence/${e.id}`, { method: 'DELETE' }); toast('Retiré'); document.querySelector('.modal-bg')?.remove(); reopen(); } }, '✕') : null));
  return modal(d.label, h('div', {},
    h('p', { class: 'muted', style: { marginTop: 0 } }, `${freqTxt(d.freq_months)}${d.hint ? ` · ${d.hint}` : ''}`),
    h('div', { class: 'li' }, dot(d.status), h('div', { class: 'grow' }, h('b', {}, ST[d.status]), h('small', {}, d.text))),
    h('div', { class: 'section' }, `Justificatifs classés (${d.list.length})`),
    rows.length ? h('div', { class: 'list' }, rows) : h('p', { class: 'empty' }, 'Rien de classé pour l\'instant.'),
    h('div', { class: 'section' }, 'Points de l\'audit concernés'),
    h('p', { class: 'small muted' }, usedBy.map((p) => `${p.n}. ${p.fr}`).join(' · '))),
  [{ label: 'Fermer' }, ...(isAdmin() ? [{ label: '+ Classer un justificatif', class: 'primary', onclick: () => { setTimeout(() => addEvidence(key, d, reopen), 0); return true; } }] : [])], { wide: true });
}

async function pointModal(id) {
  const st = await api('/api/audit'), p = st.points.find((x) => x.id === id);
  const reopen = () => { emit('refresh'); pointModal(id); };
  const close = () => document.querySelector('.modal-bg')?.remove();
  const sec = (title, items) => (items.length ? [h('div', { class: 'section' }, title), h('div', { class: 'list' }, items)] : []);
  const body = h('div', {},
    h('p', { style: { marginTop: 0 } }, p.bc ? chip('red', 'BC — point critique') : null, ' ', chip(p.status === 'na' ? 'gray' : p.status === 'visite' ? 'gray' : p.status, ST[p.status]), ' ', h('span', { class: 'muted small' }, `${p.section} › ${p.sub} · n° ${p.n}`)),
    h('div', { class: 'bil' }, h('div', {}, h('small', { class: 'muted' }, '🇬🇧 Texte de l\'audit'), h('p', {}, en(p))), h('div', {}, h('small', { class: 'muted' }, '🇫🇷 En français (résumé)'), h('p', {}, p.fr))),
    p.kind !== 'doc' ? h('p', { class: 'muted' }, 'Constat fait le jour de la visite du club : rien à classer dans l\'app pour ce point.') : null,
    ...(p.kind === 'doc' ? [
      ...sec('Justificatifs', p.comp.docs.map((c) => h('div', { class: 'li click', onclick: () => { close(); docModal(c.key, reopen); } }, dot(c.status), h('div', { class: 'grow' }, h('b', {}, c.label), h('small', {}, c.text)), h('span', { class: 'muted' }, '›')))),
      ...sec('Registres de l\'app', p.comp.controls.map((c) => h('div', { class: 'li' }, dot(c.status), h('div', { class: 'grow' }, h('b', {}, c.label), h('small', {}, c.text, c.missing?.length ? ` — non complétées : ${c.missing.join(', ')}` : '')),
        c.controls.map((x) => h('a', { class: 'btn small', href: `#/controles/${x.id}`, onclick: close }, x.name.split(' — ')[0]))))),
      ...sec('Suivi du staff', p.comp.staff.map((c) => h('div', { class: 'li' }, dot(c.status), h('div', { class: 'grow' }, h('b', {}, c.label), h('small', {}, c.text),
        c.issues.length ? h('div', { class: 'small', style: { marginTop: '4px' } }, c.issues.slice(0, 20).map((i) => h('div', {}, h('span', { class: `dot ${i.color}` }), ` ${i.employee} — ${i.field} : ${i.text}`)), c.issues.length > 20 ? h('div', { class: 'muted' }, `… et ${c.issues.length - 20} autre(s)`) : null) : null),
        c.teams.length === 1 ? h('a', { class: 'btn small', href: `#/staff/${c.teams[0]}`, onclick: close }, 'Équipe') : h('a', { class: 'btn small', href: '#/staff', onclick: close }, 'Staff')))),
      ...sec('Vérifications (Prime Safety, iAuditor, registres papier)', p.comp.attest.map((c) => {
        const note = h('input', { value: c.note || '', placeholder: 'Remarque (facultatif)' });
        const set = async (status) => { await api('/api/audit/attest', { method: 'POST', body: { point_id: p.id, idx: c.idx, status, note: note.value } }); close(); reopen(); };
        return h('div', { class: 'li wrap' }, dot(c.status), h('div', { class: 'grow' }, h('b', {}, c.label), h('small', {}, c.text, c.note ? ` — ${c.note}` : '')),
          isAdmin() ? h('div', { class: 'attest' }, note, h('button', { class: 'btn small primary', onclick: () => set('ok') }, '✓ Vérifié'), h('button', { class: 'btn small', onclick: () => set('nok') }, '✗ Non conforme'), h('button', { class: 'btn small ghost', onclick: () => set('na') }, 'N/A')) : null);
      })),
    ] : []),
    isAdmin() ? (() => {
      const na = h('input', { type: 'checkbox', checked: p.na }), note = h('textarea', { rows: 2, placeholder: 'Remarque pour l\'audit (ex. pas de piscine extérieure)' }, p.note || '');
      return h('div', {}, h('div', { class: 'section' }, 'Pour ce point'), h('label', { class: 'check' }, na, ' Non applicable au club'), note,
        h('div', { style: { marginTop: '6px' } }, h('button', { class: 'btn small', onclick: async () => { await api('/api/audit/point', { method: 'POST', body: { point_id: p.id, na: na.checked, note: note.value } }); toast('Enregistré', 'good'); close(); reopen(); } }, 'Enregistrer')));
    })() : (p.note ? h('p', { class: 'muted' }, p.note) : null));
  return modal(`Point ${p.n}${p.bc ? ' · BC' : ''}${isIF(p) ? ' · IF' : ''}`, body, [{ label: 'Fermer' }], { wide: true, focus: false });
}

export async function viewAudit(tab = 'points') {
  const st = await api('/api/audit');
  if (st.empty) return h('div', {}, h('div', { class: 'topline' }, h('h1', {}, 'Audit H&S')),
    h('div', { class: 'card' }, h('p', {}, 'Aucun référentiel d\'audit importé.'), h('p', { class: 'muted' }, 'Importe le fichier « Referentiel_Audit_HS_2027.json » : l\'app listera chaque point de l\'audit, les justificatifs à classer et l\'état calculé à partir des contrôles et du suivi du staff.'),
      isAdmin() ? h('button', { class: 'btn primary', onclick: importCatalog }, '⇪ Importer le référentiel') : null));
  const s = st.summary;
  const tabs = h('div', { class: 'tabs' }, [['points', 'Points documentaires', `#/audit`], ['documents', 'Justificatifs', '#/audit/documents'], ['visite', 'Liste de visite', '#/audit/visite']]
    .map(([k, l, href]) => h('a', { class: `tab ${tab === k ? 'on' : ''}`, href }, l)));
  const head = h('div', {},
    h('div', { class: 'topline' }, h('h1', {}, 'Audit H&S'), h('span', { class: 'muted' }, `${st.title} · ${st.version}`), h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: () => download('/api/audit/export.xlsx') }, '⬇ Excel'),
      h('button', { class: 'btn', title: 'Excel + toutes les pièces justificatives + feuilles des registres (12 mois)', onclick: () => { toast('Préparation du dossier…'); download('/api/audit/export.zip'); } }, '⬇ Dossier complet (.zip)'),
      isAdmin() ? h('button', { class: 'btn ghost', onclick: importCatalog }, '⇪ Référentiel') : null),
    h('div', { class: 'kpis' },
      h('div', { class: 'kpi green' }, h('b', {}, `${s.rate} %`), h('span', {}, `points prêts (${s.green}/${s.total})`)),
      h('div', { class: 'kpi amber' }, h('b', {}, s.amber), h('span', {}, 'à surveiller')),
      h('div', { class: 'kpi red' }, h('b', {}, s.red), h('span', {}, `non conformes${s.bc_red ? ` · dont ${s.bc_red} BC` : ''}`)),
      h('div', { class: 'kpi' }, h('b', {}, s.visite), h('span', {}, 'points de visite (hors app)'))),
    tabs);

  if (tab === 'documents') {
    const docs = Object.entries(st.docs).sort((a, b) => ({ red: 0, amber: 1, green: 2 }[a[1].status] - { red: 0, amber: 1, green: 2 }[b[1].status]) || (a[1].days ?? 1e9) - (b[1].days ?? 1e9));
    return h('div', {}, head, h('p', { class: 'muted' }, 'Rapports d\'intervention, attestations et registres attendus par l\'audit, avec leur échéance. Clique pour classer un nouveau justificatif.'),
      h('div', { class: 'list' }, docs.map(([k, d]) => h('div', { class: 'li click', onclick: () => docModal(k) }, dot(d.status), h('div', { class: 'grow' }, h('b', {}, d.label), h('small', {}, `${d.text} · ${freqTxt(d.freq_months)}`)), chip(d.status, ST[d.status])))));
  }
  if (tab === 'visite') {
    const groups = {}; for (const p of st.points.filter((x) => x.kind !== 'doc')) (groups[p.sub] ||= []).push(p);
    return h('div', {}, head, h('div', { class: 'filters' }, langBar()), h('p', { class: 'muted' }, 'Points constatés le jour de la visite : ils ne dépendent pas de documents. La liste est aussi dans le dossier Excel (onglet « Liste de visite ») pour faire le tour du club.'),
      Object.entries(groups).map(([g, list]) => h('div', { class: 'card' }, h('h3', {}, g), h('div', { class: 'list' }, list.map((p) => h('div', { class: 'li click apt', onclick: () => pointModal(p.id) }, h('span', { class: 'muted small num' }, p.n), h('div', { class: 'grow' }, ...titleOf(p)), p.bc ? chip('red', 'BC') : null, p.na ? chip('gray', 'N/A') : null))))));
  }
  const q = h('input', { type: 'search', placeholder: 'Rechercher un point…', value: search, oninput: () => { search = q.value; draw(); } });
  const fbtn = (k, l) => h('button', { class: `btn small ${filter === k ? 'primary' : ''}`, onclick: () => { filter = k; emit('refresh'); } }, l);
  const listBox = h('div');
  const compChips = (p) => [
    ...p.comp.docs.map((c) => chip(c.status, `${st.docs?.[c.key]?.photo ? '📷' : '📄'} ${short(c.label)}`, { title: `${c.label} — ${c.text}` })),
    ...p.comp.controls.map((c) => chip(c.status, `📋 ${c.label.replace(/\s*—\s*$/, '')}`, { title: c.text })),
    ...p.comp.staff.map((c) => chip(c.status, `👥 ${c.label}`, { title: c.text })),
    ...(p.comp.attest.length ? [chip(p.comp.attest.reduce((a, c) => ({ red: 3, amber: 2, green: 1, gray: 0 }[c.status] > { red: 3, amber: 2, green: 1, gray: 0 }[a] ? c.status : a), 'green'), `✔ ${p.comp.attest.filter((c) => c.status === 'green').length}/${p.comp.attest.length} vérif.`)] : []),
  ];
  function draw() {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean);
    const pts = st.points.filter((p) => p.kind === 'doc')
      .filter((p) => filter === 'all' || (filter === 'bc' ? p.bc : ['red', 'amber', 'gray'].includes(p.status)))
      .filter((p) => words.every((w) => `${p.n} ${p.fr} ${p.text} ${p.sub}`.toLowerCase().includes(w)));
    const groups = {}; for (const p of pts) (groups[p.sub] ||= []).push(p);
    listBox.replaceChildren(...(pts.length ? Object.entries(groups).map(([g, list]) => h('div', { class: 'card' }, h('h3', {}, g),
      h('div', { class: 'list' }, list.map((p) => h('div', { class: 'li click apt', onclick: () => pointModal(p.id) }, dot(p.status),
        h('div', { class: 'grow' }, h('div', { class: 'ptitle' }, h('span', { class: 'muted num' }, `${p.n}.`), h('div', {}, ...titleOf(p)), p.bc ? h('span', { class: 'chip red' }, 'BC') : null, isIF(p) ? h('span', { class: 'chip red' }, 'IF') : null),
          h('div', { class: 'chips' }, p.status === 'na' ? chip('gray', 'N/A') : compChips(p)))))))) : [h('p', { class: 'empty' }, filter === 'todo' ? 'Rien à traiter : tous les points documentaires sont prêts.' : 'Aucun point.')]));
  }
  draw();
  return h('div', {}, head, h('div', { class: 'filters' }, fbtn('todo', `À traiter (${s.red + s.amber + s.gray})`), fbtn('bc', 'Points BC'), fbtn('all', `Tous (${s.total + st.points.filter((p) => p.kind === 'doc' && p.status === 'na').length})`), q, langBar()), listBox);
}
