import { h, api, state, toast, modal, field, isAdmin, download, fmtDate, fmtDateTime, emit, sigPad, askSignature, isPhone } from './core.js';
import { ctlStatus } from './views-home.js';

const PER = () => state.info.periodicities;
const placeholdersHelp = () => h('div', { class: 'help' }, h('b', {}, 'Balises à placer dans tes modèles Word ou Excel'),
  h('ul', { style: { margin: '6px 0 4px', paddingLeft: '18px' } }, state.info.placeholders.map(([k, d]) => h('li', {}, h('code', {}, k), ` : ${d}`))),
  h('div', { class: 'muted' }, 'Dans Excel, une cellule qui contient uniquement une balise de date ({{LUNDI}}, {{JOUR1}}…) devient une vraie date : son format et les formules qui en dépendent sont conservés. Pour un PDF, la période est ajoutée en tampon sur chaque page.'));

async function editControl(c) {
  const name = h('input', { value: c?.name || '', placeholder: 'ex. Test alarme incendie' });
  const cat = h('input', { value: c?.category || '', placeholder: 'ex. Sécurité incendie', list: 'cats' });
  const per = h('select', {}, Object.entries(PER()).map(([k, v]) => h('option', { value: k, selected: (c?.periodicity || 'monthly') === k }, v)));
  const off = h('input', { type: 'number', min: 0, max: 31, value: c?.offset_days ?? 0 });
  const hour = h('input', { type: 'number', min: 0, max: 23, value: c?.gen_hour ?? 6 });
  const rec = h('input', { value: c?.recipients || '', placeholder: 'vide = adresses de Réglages › E-mail' });
  const ins = h('textarea', { value: c?.instructions || '', placeholder: 'Rappel inclus dans l\'e-mail (ex. « Tester le déclencheur n°… et noter le résultat »)' });
  const stamp = h('input', { value: c?.pdf_stamp || 'Période : {{PERIODE}}' });
  const pos = h('select', {}, ['haut-droite', 'haut-gauche', 'bas-droite', 'bas-gauche'].map((p) => h('option', { value: p, selected: (c?.pdf_pos || 'haut-droite') === p }, p)));
  const active = h('input', { type: 'checkbox', checked: c ? !!c.active : true });
  const signReq = h('input', { type: 'checkbox', checked: !!c?.sign_required });
  const body = h('div', {}, field('Nom du contrôle', name), field('Catégorie', cat),
    h('div', { class: 'row' }, h('div', { style: { flex: 1 } }, field('Périodicité', per)), h('div', { style: { width: '120px' } }, field('Heure d\'envoi', hour))),
    field("Jours d'avance", off, '0 = le document part le premier jour de la période. 3 = trois jours avant, pour l\'imprimer à l\'avance.'),
    field('Destinataires', rec, 'Plusieurs adresses séparées par des virgules.'), field('Consigne', ins),
    h('details', {}, h('summary', { class: 'muted small' }, 'Options pour un modèle PDF'), field('Texte du tampon', stamp), field('Position', pos)),
    h('label', { class: 'check' }, signReq, 'Signature électronique avant envoi (le document attend ta signature, que tu peux donner à l\'avance)'),
    c ? h('label', { class: 'check' }, active, 'Contrôle actif (envois automatiques)') : null);
  const acts = [{ label: 'Annuler' }];
  if (c) acts.unshift({ label: 'Supprimer', class: 'danger', onclick: async () => {
    if (!confirm('Supprimer ce contrôle ? (impossible s\'il a déjà des documents archivés : il sera alors seulement désactivé)')) return false;
    try { await api(`/api/controls/${c.id}?definitif=1`, { method: 'DELETE' }); toast('Contrôle supprimé'); location.hash = '#/controles'; }
    catch { await api(`/api/controls/${c.id}`, { method: 'DELETE' }); toast('Contrôle désactivé (archives conservées)'); emit('refresh'); }
  } });
  acts.push({ label: 'Enregistrer', class: 'primary', onclick: async () => {
    const b = { name: name.value, category: cat.value, periodicity: per.value, offset_days: off.value, gen_hour: hour.value, recipients: rec.value, instructions: ins.value, pdf_stamp: stamp.value, pdf_pos: pos.value, active: active.checked, sign_required: signReq.checked };
    if (c) { await api(`/api/controls/${c.id}`, { method: 'PUT', body: b }); toast('Enregistré', 'good'); emit('refresh'); }
    else { const r = await api('/api/controls', { method: 'POST', body: b }); toast('Contrôle créé : dépose maintenant le modèle', 'good'); location.hash = `#/controles/${r.id}`; }
  } });
  await modal(c ? 'Modifier le contrôle' : 'Nouveau contrôle', body, acts);
}

async function importPack() {
  const file = h('input', { type: 'file', accept: '.zip' });
  await modal('Importer un pack de contrôles', h('div', {}, h('p', { class: 'muted', style: { marginTop: 0 } }, 'Archive .zip préparée par Claude : elle crée (ou met à jour) les contrôles avec leurs modèles, périodicités et options.'), field('Fichier .zip', file)),
    [{ label: 'Annuler' }, { label: 'Importer', class: 'primary', onclick: async () => {
      if (!file.files[0]) { toast('Choisis le fichier', 'bad'); return false; }
      const fd = new FormData(); fd.append('file', file.files[0]);
      const r = await api('/api/controls/import-pack', { method: 'POST', form: fd });
      toast(`${r.controls.length} contrôle(s) importé(s)`, 'good'); emit('refresh');
    } }]);
}
export async function viewControls() {
  const list = await api('/api/controls');
  const cats = [...new Set(list.map((c) => c.category || 'Autres'))];
  return h('div', {},
    h('datalist', { id: 'cats' }, cats.map((c) => h('option', { value: c }))),
    h('div', { class: 'topline' }, h('h1', {}, 'Contrôles du bâtiment'), h('span', { class: 'spacer' }),
      isAdmin() ? h('button', { class: 'btn', onclick: importPack }, '⇪ Importer un pack') : null,
      isAdmin() ? h('button', { class: 'btn primary', onclick: () => editControl(null) }, '+ Nouveau contrôle') : null),
    list.length ? cats.map((cat) => [h('div', { class: 'section' }, cat), h('div', { class: 'list' }, list.filter((c) => (c.category || 'Autres') === cat).map((c) => {
      const st = ctlStatus(c);
      return h('a', { class: 'li', href: `#/controles/${c.id}`, style: c.active ? {} : { opacity: 0.55 } }, h('span', { class: `dot ${st.color}` }),
        h('div', { class: 'grow' }, h('b', {}, c.name, c.active ? '' : ' (désactivé)'), h('small', {}, `${PER()[c.periodicity]} · ${c.file_name || 'pas de modèle'} · période en cours : ${c.current_period.label}`)),
        h('span', { class: `chip ${st.color}` }, st.text));
    }))]) : h('div', { class: 'card' }, h('p', {}, 'Aucun contrôle pour l\'instant.'), h('p', { class: 'muted' }, 'Un contrôle = un document type (Word, Excel ou PDF) que l\'appli date automatiquement à chaque période, t\'envoie par e-mail prêt à imprimer, puis archive avec la version complétée.')),
    h('div', { style: { marginTop: '18px' } }, placeholdersHelp()));
}

async function completeRun(r) {
  const file = h('input', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.docx,.xlsx' });
  const comment = h('textarea', { value: r.comment || '', placeholder: 'Remarque (ex. « déclencheur 4 HS, OT créé »)' });
  const wantVisa = h('input', { type: 'checkbox', checked: true }), pad = sigPad(), padBox = h('div', {}, pad.el);
  wantVisa.addEventListener('change', () => { padBox.style.display = wantVisa.checked ? '' : 'none'; });
  await modal(`Période ${r.period} — contrôle effectué`, h('div', {}, field('Document complété (scan ou photo)', file, 'Facultatif, mais recommandé pour l\'archive et les audits.'), field('Commentaire', comment),
    h('label', { class: 'check' }, wantVisa, h('b', {}, 'Apposer mon visa'), h('span', { class: 'muted small' }, ' (signature + « Vérifié par … le … » sur le scan, converti en PDF)')), padBox),
    [{ label: 'Annuler' }, { label: 'Marquer comme fait', class: 'primary', onclick: async () => {
      const fd = new FormData(); fd.append('comment', comment.value);
      if (wantVisa.checked) { if (pad.isEmpty()) { toast('Signe dans le cadre, ou décoche le visa', 'bad'); return false; } fd.append('visa', pad.toDataURL()); }
      if (file.files[0]) fd.append('file', file.files[0]);
      await api(`/api/runs/${r.id}/complete`, { method: 'POST', form: fd }); toast('Contrôle archivé', 'good'); emit('refresh');
    } }]);
}

function upcomingCard(c) {
  const boxes = [];
  const rows = c.upcoming.map((u) => {
    const done = u.run?.signed_at, cb = h('input', { type: 'checkbox', checked: !done && c.sign_required });
    boxes.push([cb, u]);
    return h('div', { class: 'up' }, cb, h('div', {}, h('b', {}, u.label), h('div', { class: 'muted small' }, `envoi prévu le ${fmtDateTime(u.send_at)}`)),
      done ? h('span', { class: 'chip green' }, `✍ signé${u.run.mailed_at ? ' · envoyé' : ''}`) : u.run?.generated_at ? h('span', { class: `chip ${c.sign_required ? 'amber' : 'green'}` }, c.sign_required ? 'à signer' : 'généré') : h('span', { class: 'chip gray' }, 'à venir'));
  });
  return h('div', { class: 'card', style: { marginTop: '14px' } }, h('div', { class: 'row' }, h('h3', { style: { margin: 0 } }, 'Prochaines périodes'), h('span', { class: 'spacer' }),
    h('button', { class: 'btn primary', onclick: async () => {
      const sel = boxes.filter(([b]) => b.checked).map(([, u]) => u);
      if (!sel.length) { toast('Coche au moins une période', 'bad'); return; }
      const png = await askSignature(`Signer ${sel.length} document(s)`, `${c.name} : ${sel.map((u) => u.key).join(', ')}. Les documents signés partiront automatiquement à l'heure prévue (tout de suite si elle est passée).`);
      if (!png) return;
      const r = await api(`/api/controls/${c.id}/sign`, { method: 'POST', body: { dates: sel.map((u) => u.start), signature: png } }).catch((e) => toast(e.message, 'bad'));
      if (r) { const err = r.res.filter((x) => x.error); toast(err.length ? err[0].error : `${r.res.length} document(s) signé(s)${r.res.some((x) => x.sent) ? ', envoi en cours' : ''}`, err.length ? 'bad' : 'good'); emit('refresh'); }
    } }, '✍ Signer la sélection')),
    h('p', { class: 'muted small' }, c.sign_required ? 'Signe à l\'avance : chaque document signé est daté, archivé et envoyé pour impression à son heure.' : 'Tu peux aussi signer un document à l\'avance (les balises {{SIGNATURE}} du modèle reçoivent ta signature).'),
    h('div', { class: 'list' }, rows));
}
export async function viewControl(id) {
  const list = await api('/api/controls'), c = list.find((x) => x.id === id);
  if (!c) return h('p', { class: 'empty' }, 'Contrôle introuvable.');
  const st = ctlStatus(c), today = new Date().toISOString().slice(0, 10);
  const upload = h('input', { type: 'file', accept: '.docx,.xlsx,.pdf', style: { display: 'none' }, onchange: async () => {
    const f = upload.files[0]; if (!f) return;
    const fd = new FormData(); fd.append('file', f);
    try {
      const r = await api(`/api/controls/${c.id}/template`, { method: 'POST', form: fd });
      toast(r.file_type === 'pdf' ? 'Modèle PDF enregistré (la période sera ajoutée en tampon)' : r.placeholders.length ? `Modèle enregistré — balises trouvées : ${r.placeholders.join(', ')}` : 'Modèle enregistré, mais aucune balise {{…}} trouvée : le document sera envoyé sans changement de date.', r.placeholders.length || r.file_type === 'pdf' ? 'good' : 'bad');
      emit('refresh');
    } catch (e) { toast(e.message, 'bad'); }
  } });
  const pdate = h('input', { type: 'date', value: today, style: { width: '170px' } });
  const runRow = (r) => {
    const late = !r.completed_at && r.generated_at && r.end_day < today;
    return h('tr', {},
      h('td', {}, h('b', {}, r.period), h('div', { class: 'muted small' }, `${fmtDate(r.start_day)} → ${fmtDate(r.end_day)}`)),
      h('td', {}, r.generated_at ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); download(`/api/runs/${r.id}/file`); } }, `⬇ ${fmtDateTime(r.generated_at)}`) : '—'),
      h('td', {}, r.signed_at ? h('span', { class: 'chip green', title: `Signé le ${fmtDateTime(r.signed_at)}` }, `✍ ${r.signed_initials || ''}`) : c.sign_required && r.generated_at ? h('span', { class: 'chip amber' }, 'à signer') : '—'),
      h('td', {}, r.mailed_at ? h('span', { class: 'chip green' }, `envoyé ${fmtDateTime(r.mailed_at)}`) : r.mail_error ? h('span', { class: 'chip red', title: r.mail_error }, 'échec envoi') : h('span', { class: 'chip gray' }, 'non envoyé')),
      h('td', {}, r.completed_at ? [h('span', { class: 'chip green' }, `fait ${fmtDate(r.completed_at)}${r.completed_initials ? ` · ${r.completed_initials}` : ''}${r.visa_at ? ' · visa ✍' : ''}`),
        r.completed_file ? h('a', { class: 'lnk', href: '#', title: 'Document complété', onclick: (e) => { e.preventDefault(); download(`/api/runs/${r.id}/completed`); } }, ' 📎') : null]
        : h('span', { class: `chip ${late ? 'red' : 'amber'}` }, late ? 'non complété' : 'à compléter')),
      h('td', { style: { whiteSpace: 'normal', maxWidth: '260px' }, class: 'small' }, r.comment || ''),
      h('td', {}, isAdmin() ? h('div', { class: 'row' },
        !r.completed_at && r.generated_at ? h('button', { class: 'btn small primary', onclick: () => completeRun(r) }, '✓ Fait') : null,
        r.completed_at ? h('button', { class: 'btn small', onclick: () => completeRun(r) }, 'Modifier') : null,
        r.completed_at ? h('button', { class: 'btn small ghost', onclick: async () => { await api(`/api/runs/${r.id}/uncomplete`, { method: 'POST', body: {} }); emit('refresh'); } }, 'Rouvrir') : null,
        r.generated_at ? h('button', { class: 'btn small ghost', title: 'Renvoyer par e-mail', onclick: async () => { try { await api(`/api/runs/${r.id}/mail`, { method: 'POST', body: {} }); toast('E-mail envoyé', 'good'); emit('refresh'); } catch (e) { toast(e.message, 'bad'); } } }, '✉') : null) : null));
  };
  return h('div', {},
    h('div', { class: 'topline' }, h('a', { class: 'btn ghost', href: '#/controles' }, '←'), h('h1', {}, c.name), h('span', { class: `chip ${st.color}` }, st.text), h('span', { class: 'spacer' }),
      isAdmin() ? h('button', { class: 'btn', onclick: () => editControl(c) }, '✎ Modifier') : null),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h3', {}, 'Programmation'),
        h('dl', { class: 'kv' }, h('dt', {}, 'Catégorie'), h('dd', {}, c.category || '—'), h('dt', {}, 'Périodicité'), h('dd', {}, PER()[c.periodicity]),
          h('dt', {}, 'Période en cours'), h('dd', {}, c.current_period.label),
          h('dt', {}, 'Prochain envoi'), h('dd', {}, c.active && c.has_template ? `${fmtDateTime(c.next_generation.at)} (${c.next_generation.label})` : c.active ? 'en attente du modèle' : 'contrôle désactivé'),
          h('dt', {}, 'Destinataires'), h('dd', {}, c.recipients || 'adresses de Réglages › E-mail'),
          c.instructions ? [h('dt', {}, 'Consigne'), h('dd', {}, c.instructions)] : null)),
      h('div', { class: 'card' }, h('h3', {}, 'Modèle'),
        c.has_template ? h('div', { class: 'li' }, h('span', {}, { docx: '📝', xlsx: '📊', pdf: '📄' }[c.file_type]), h('div', { class: 'grow' }, h('b', {}, c.file_name), h('small', {}, c.file_type === 'pdf' ? `Tampon : ${c.pdf_stamp} (${c.pdf_pos})` : 'Les balises {{…}} sont remplacées à chaque période')),
          h('button', { class: 'btn small', onclick: () => download(`/api/controls/${c.id}/template`) }, '⬇')) : h('p', { class: 'muted' }, 'Aucun modèle déposé.'),
        isAdmin() ? h('div', { class: 'row', style: { marginTop: '10px' } }, upload, h('button', { class: 'btn', onclick: () => upload.click() }, c.has_template ? '⇪ Remplacer le modèle' : '⇪ Déposer le modèle')) : null,
        isAdmin() && c.has_template ? h('div', { style: { marginTop: '12px', borderTop: '1px solid var(--border)', paddingTop: '12px' } },
          h('div', { class: 'muted small', style: { marginBottom: '6px' } }, 'Période contenant le :'),
          h('div', { class: 'row' }, pdate,
            h('button', { class: 'btn', onclick: () => download(`/api/controls/${c.id}/preview?date=${pdate.value}`) }, '👁 Aperçu'),
            h('button', { class: 'btn primary', onclick: async () => {
              if (!confirm('Générer le document de cette période, l\'archiver et l\'envoyer par e-mail ?')) return;
              const r = await api(`/api/controls/${c.id}/generate`, { method: 'POST', body: { date: pdate.value, mail: true } }).catch((e) => { toast(e.message, 'bad'); });
              if (r) { toast(r.mail_error ? `Document archivé, mais e-mail non envoyé : ${r.mail_error}` : 'Document généré et envoyé', r.mail_error ? 'bad' : 'good'); emit('refresh'); }
            } }, 'Générer et envoyer'))) : null)),
    isAdmin() && c.has_template ? upcomingCard(c) : null,
    h('div', { class: 'section' }, 'Archive'),
    c.runs.length && isPhone() ? h('div', { class: 'rcards' }, c.runs.map((r) => { const tr = runRow(r), td = [...tr.children];
      return h('div', { class: 'rcard' }, h('div', { class: 'row' }, td[0].firstChild, h('span', { class: 'spacer' }), ...td[4].childNodes), h('div', { class: 'muted small' }, td[0].lastChild.textContent),
        h('div', { class: 'row' }, ...td[2].childNodes, ...td[3].childNodes, ...td[1].childNodes), td[5].textContent ? h('div', { class: 'small' }, td[5].textContent) : null, h('div', { class: 'row' }, ...td[6].childNodes)); }))
    : c.runs.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['Période', 'Document généré', 'Signature', 'E-mail', 'Réalisation', 'Commentaire', ''].map((x) => h('th', {}, x)))), h('tbody', {}, c.runs.map(runRow))))
      : h('p', { class: 'empty' }, 'Aucun document généré pour l\'instant.'),
    h('div', { style: { marginTop: '18px' } }, placeholdersHelp()));
}
