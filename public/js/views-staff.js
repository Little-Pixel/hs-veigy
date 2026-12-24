import { h, api, state, toast, modal, field, isAdmin, download, fmtDate, fmtDateTime, relDays, emit, isPhone } from './core.js';
import { evalCell, globalStatus, nextDeadline, STATUS_OPTIONS, QUARTER_OPTIONS, DATE_OVERRIDES, parseDate, isoDay, normQuarter } from './eval.js';

const GL = { green: '✅ Conforme', amber: '⚠ À surveiller', red: '🚨 À corriger', gray: '—' };
let cache = null;
async function load() { cache = await api('/api/staff'); return cache; }

function teamTabs(teams, cur) {
  return h('div', { class: 'tabs' }, h('a', { class: `tab ${cur ? '' : 'on'}`, href: '#/staff' }, "Vue d'ensemble"),
    teams.map((t) => h('a', { class: `tab ${cur === t.id ? 'on' : ''}`, href: `#/staff/${t.id}` }, t.label, ` (${t.employees.length})`)));
}

export async function viewStaff() {
  const { teams, overview: o } = await load();
  const q = h('input', { type: 'search', placeholder: 'Rechercher un salarié dans toutes les équipes…', style: { maxWidth: '380px' } });
  const results = h('div', { class: 'list' });
  q.addEventListener('input', () => {
    const s = q.value.trim().toLowerCase(); results.replaceChildren();
    if (s.length < 2) return;
    for (const t of teams) for (const e of t.employees) if (e.name.toLowerCase().includes(s)) {
      const g = globalStatus(t.fields, e.cells);
      results.append(h('a', { class: 'li', href: `#/staff/${t.id}?e=${e.id}` }, h('span', { class: `dot ${g}` }), h('div', { class: 'grow' }, h('b', {}, e.name), h('small', {}, t.label)), h('span', { class: `pill ${g}` }, GL[g])));
    }
    if (!results.children.length) results.append(h('p', { class: 'muted' }, 'Aucun résultat.'));
  });
  const bar = (t) => h('div', { class: 'bar' }, ['green', 'amber', 'red'].map((k) => h('i', { style: { width: `${t.total ? (t[k] / t.total) * 100 : 0}%`, background: `var(--${k}-dot)` } })));
  return h('div', {},
    h('div', { class: 'topline' }, h('h1', {}, 'Suivi staff'), h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: () => download('/api/staff/export.xlsx') }, '⬇ Export Excel'),
      isAdmin() ? h('a', { class: 'btn', href: '#/admin/import' }, '⇪ Importer') : null),
    teamTabs(teams, null),
    h('div', { class: 'kpis' },
      h('div', { class: 'kpi' }, h('b', {}, o.total), h('span', {}, 'salariés suivis')),
      h('div', { class: 'kpi green' }, h('b', {}, `${o.rate} %`), h('span', {}, `conformes (${o.ok}/${o.total}, à surveiller compris)`)),
      h('div', { class: 'kpi amber' }, h('b', {}, o.amber), h('span', {}, 'à surveiller')),
      h('div', { class: 'kpi red' }, h('b', {}, o.red), h('span', {}, 'à corriger'))),
    q, results,
    h('div', { class: 'section' }, 'Équipes'),
    h('div', { class: 'teams' }, o.teams.map((t) => h('a', { class: 'team', href: `#/staff/${t.id}` }, h('b', {}, t.label), bar(t), h('div', { class: 'muted small' }, `${t.total} pers. · ${t.green} ✓ · ${t.amber} ⚠ · ${t.red} ✕`), !t.lead ? h('div', { class: 'small', style: { color: 'var(--amber-fg)' } }, "⚠ pas d'adresse chef d'équipe") : null))),
    h('div', { class: 'section' }, 'Prochaines échéances (60 jours)'),
    o.deadlines.length ? h('div', { class: 'list' }, o.deadlines.map((x) => h('a', { class: 'li', href: `#/staff/${x.team_id}?e=${x.employee_id}` }, h('span', { class: `dot ${x.color}` }), h('div', { class: 'grow' }, h('b', {}, x.employee), h('small', {}, `${x.team} · ${x.label}`)), h('span', { class: `chip ${x.color}` }, `${fmtDate(x.day)} · ${relDays(x.days)}`)))) : h('p', { class: 'empty' }, 'Aucune échéance dans les 60 jours.'),
    h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'dot green' }), 'conforme'), h('span', {}, h('i', { class: 'dot amber' }), 'à surveiller : échéance < 90 j ou à renseigner'), h('span', {}, h('i', { class: 'dot red' }), 'expiré ou non conforme'), h('span', {}, h('i', { class: 'dot gray' }), 'N/A ou cas particulier')));
}

// Relance d'un chef d'équipe : aperçu modifiable, envoi par l'app (réponses vers toi) ou ouverture dans ta messagerie.
// (L'ancien lien Outlook Web renvoyait vers la page de connexion et perdait le message.)
async function remind(t, e, label, when) {
  const m = (await api('/api/admin/settings')).mail || {};
  const reply = (m.reply_to || m.mail_to || '').split(/[,;\s]+/).filter((x) => x.includes('@'))[0] || '';
  const to = h('input', { type: 'email', value: t.lead_email || '', placeholder: 'adresse du chef d\'équipe' });
  const cc = h('input', { value: state.remindCc || '', placeholder: 'facultatif' });
  const subject = h('input', { value: `Relance document H&S — ${e.name} (${t.label})` });
  const body = h('textarea', { rows: 10 }, `Bonjour${t.lead_name ? ` ${t.lead_name}` : ''},\n\nMerci de bien vouloir mettre à jour le document suivant pour ${e.name} :\n${label}${when ? ` — ${when}` : ''}\n\n${reply ? `Le document est à transmettre à mon adresse ${reply}` : 'Le document est à me transmettre par e-mail.'}\n\nMerci,\n${state.me.name}`);
  const mailto = () => `mailto:${encodeURIComponent(to.value.trim())}?${[cc.value.trim() ? `cc=${encodeURIComponent(cc.value.trim())}` : '', `subject=${encodeURIComponent(subject.value)}`, `body=${encodeURIComponent(body.value)}`].filter(Boolean).join('&')}`;
  return modal(`Relancer ${t.lead_name || 'le chef d\'équipe'}`, h('div', {},
    !t.lead_email ? h('p', { class: 'note' }, 'Pas d\'adresse pour ce chef d\'équipe : renseigne-la ici, ou durablement dans Réglages › Équipes & colonnes.') : null,
    h('div', { class: 'grid g2' }, field('À', to), field('Cc', cc)), field('Objet', subject), field('Message', body),
    h('p', { class: 'muted small' }, `« Envoyer » part depuis l'app (adresse d'envoi du registre)${reply ? ` ; si le collègue répond quand même, la réponse arrive sur ${reply}` : ''}. « Ma messagerie » ouvre un nouveau mail prêt dans Outlook (ordinateur ou téléphone), envoyé depuis ta propre adresse.`)),
  [{ label: 'Annuler' }, { label: 'Ma messagerie', onclick: () => { if (!to.value.trim()) { toast('Indique le destinataire', 'bad'); return false; } location.href = mailto(); return true; } },
    { label: '✉ Envoyer', class: 'primary', onclick: async () => {
      if (!to.value.trim()) { toast('Indique le destinataire', 'bad'); return false; }
      await api('/api/staff/remind', { method: 'POST', body: { to: to.value, cc: cc.value, subject: subject.value, body: body.value, employee_id: e.id } });
      state.remindCc = cc.value; toast(`Relance envoyée à ${to.value.trim()}`, 'good'); return true;
    } }], { wide: true, focus: false });
}

async function editCell(t, e, f) {
  const c = e.cells[f.id] || {}, cur = c.value || '';
  let input, mode, dateIn, ovIn;
  const link = h('input', { type: 'url', placeholder: 'https://davidlloyd.sharepoint.com/…', value: c.link || '' });
  const body = h('div', {}, h('p', { class: 'muted', style: { marginTop: 0 } }, `${e.name} · ${t.label}`));
  if (f.type === 'status' || f.type === 'quarter') {
    const opts = f.type === 'status' ? STATUS_OPTIONS : QUARTER_OPTIONS;
    const v = f.type === 'quarter' ? normQuarter(cur) : cur;
    input = h('select', {}, h('option', { value: '' }, '— vide —'), [...opts, ...(v && !opts.includes(v) ? [v] : [])].map((o) => h('option', { value: o, selected: o === v }, o)));
    body.append(field(f.type === 'status' ? 'Statut' : 'Trimestre', input));
  } else if (f.type === 'date') {
    const d = parseDate(cur);
    dateIn = h('input', { type: 'date', value: d ? isoDay(d) : '' });
    ovIn = h('select', {}, h('option', { value: '' }, '— vide —'), [...DATE_OVERRIDES, ...(!d && cur && !DATE_OVERRIDES.includes(cur) ? [cur] : [])].map((o) => h('option', { value: o, selected: o === cur }, o)));
    const wD = field("Date d'expiration", dateIn), wO = field('Cas particulier', ovIn);
    mode = h('select', { onchange: () => { wD.style.display = mode.value === 'date' ? '' : 'none'; wO.style.display = mode.value === 'date' ? 'none' : ''; } },
      h('option', { value: 'date', selected: !!d || !cur }, 'Date'), h('option', { value: 'ov', selected: !d && !!cur }, 'Cas particulier (stagiaire, N/A…)'));
    body.append(field('Type de valeur', mode), wD, wO);
    if (mode.value === 'date') wO.style.display = 'none'; else wD.style.display = 'none';
  } else { input = h('input', { value: cur }); body.append(field('Valeur', input)); }
  body.append(field('Lien vers le document (registre SharePoint)', link, 'L\'original reste sur le SharePoint DL : colle ici le lien de partage.'));
  body.append(await ficheSection(t, e, f, () => (f.type === 'date' ? dateIn : input)));
  if (c.updated_at) body.append(h('p', { class: 'muted small' }, `Modifié le ${fmtDateTime(c.updated_at)}${c.upd_initials ? ` par ${c.upd_initials}` : ''}`));
  await modal(f.label, body, [{ label: 'Annuler' }, { label: 'Enregistrer', class: 'primary', onclick: async () => {
    const value = f.type === 'date' ? (mode.value === 'date' ? dateIn.value : ovIn.value) : input.value;
    await api('/api/staff/cell', { method: 'PUT', body: { employee_id: e.id, field_id: f.id, value, link: link.value.trim() } });
    toast('Enregistré', 'good'); emit('refresh');
  } }]);
}

const noFiche = (f) => /dbs|casier|honorabilit/i.test(`${f.key} ${f.label}`);
async function ficheSection(t, e, f) {
  const box = h('div', { class: 'help', style: { margin: '6px 0 12px' } });
  if (noFiche(f)) { box.append(h('b', {}, '🔒 Document sensible'), h('div', { class: 'muted' }, 'Pas de fiche pour ce document : seul le statut est suivi.')); return box; }
  const hist = await api(`/api/staff/verify?employee_id=${e.id}&field_id=${f.id}`);
  const file = h('input', { type: 'file', accept: '.pdf,.jpg,.jpeg,.png,.webp,.heic', style: { display: 'none' } });
  const zone = h('div');
  file.addEventListener('change', async () => {
    const fl = file.files[0]; if (!fl) return;
    zone.replaceChildren(h('p', { class: 'muted' }, 'Lecture du document…'));
    const fd = new FormData(); fd.append('employee_id', e.id); fd.append('field_id', f.id); fd.append('file', fl);
    let r; try { r = await api('/api/staff/verify/analyze', { method: 'POST', form: fd }); } catch (x) { zone.replaceChildren(h('p', { class: 'err' }, x.message)); return; }
    const d = h('input', { type: 'date', value: r.valid_until || '' }), iss = h('input', { value: r.issuer || '', placeholder: 'ex. AXA, Hiscox… (facultatif)' }), note = h('input', { placeholder: 'facultatif' });
    zone.replaceChildren(
      h('p', { class: 'small', style: { margin: '6px 0' } }, `Lecture : ${r.method} · nom du salarié trouvé : ${r.name_found}`),
      r.dates.length ? h('div', { class: 'row small', style: { marginBottom: '8px' } }, 'Dates lues :', r.dates.map((x) => h('button', { class: 'run', onclick: () => { d.value = x; } }, x.split('-').reverse().join('/')))) : h('p', { class: 'small', style: { color: 'var(--amber-fg)' } }, 'Aucune date lue : saisis-la toi-même.'),
      f.type === 'date' ? field("Valide jusqu'au", d) : null, field('Assureur / organisme', iss), field('Remarque', note),
      h('button', { class: 'btn primary', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        try {
          await api('/api/staff/verify/confirm', { method: 'POST', body: { token: r.token, valid_until: d.value, issuer: iss.value, note: note.value } });
          toast('Fiche créée, suivi mis à jour. Range l\'original sur le SharePoint.', 'good'); document.querySelector('.modal-bg')?.remove(); emit('refresh');
        } catch (x) { toast(x.message, 'bad'); ev.currentTarget.disabled = false; }
      } }, '✓ Créer la fiche et mettre à jour'));
  });
  box.append(h('b', {}, '📄 Fiche de vérification'),
    h('div', { class: 'muted', style: { margin: '2px 0 8px' } }, 'Dépose l\'attestation : l\'appli lit le nom et la date, crée une fiche (nom, document, validité, vérifié par) et efface l\'original.'),
    isAdmin() ? h('div', {}, file, h('button', { class: 'btn small', onclick: () => file.click() }, '⇪ Déposer le document')) : '', zone,
    hist.length ? h('div', { style: { marginTop: '8px' } }, hist.map((v) => h('div', { class: 'small' }, h('a', { href: '#', onclick: (ev) => { ev.preventDefault(); download(`/api/verifications/${v.id}/file`); } }, `📄 Fiche du ${fmtDate(v.verified_at)}`),
      ` · ${v.valid_until ? `valide jusqu'au ${fmtDate(v.valid_until)}` : 'statut'}${v.issuer ? ` · ${v.issuer}` : ''} · ${v.initials}`))) : '');
  return box;
}

async function editEmployee(teams, t, e) {
  const name = h('input', { value: e?.name || '' }), team = h('select', {}, teams.map((x) => h('option', { value: x.id, selected: x.id === t.id }, x.label)));
  const note = h('textarea', { value: e?.note || '', placeholder: 'Remarque (facultatif)' });
  const body = h('div', {}, field('Prénom Nom', name), e ? field('Équipe', team, 'En changeant d\'équipe, les colonnes communes (CPE, DBS…) suivent le salarié.') : null, e ? field('Remarque', note) : null);
  const acts = [{ label: 'Annuler' }];
  if (e) acts.unshift({ label: 'Retirer du suivi', class: 'danger', onclick: async () => {
    if (!confirm(`Retirer ${e.name} du suivi (départ du club) ?`)) return false;
    await api(`/api/staff/employees/${e.id}`, { method: 'DELETE' }); toast('Salarié retiré'); emit('refresh');
  } });
  acts.push({ label: e ? 'Enregistrer' : 'Ajouter', class: 'primary', onclick: async () => {
    if (!name.value.trim()) { toast('Nom obligatoire', 'bad'); return false; }
    if (e) await api(`/api/staff/employees/${e.id}`, { method: 'PUT', body: { name: name.value, team_id: Number(team.value), note: note.value } });
    else await api('/api/staff/employees', { method: 'POST', body: { team_id: t.id, name: name.value } });
    toast('Enregistré', 'good'); emit('refresh');
  } });
  await modal(e ? 'Modifier le salarié' : `Ajouter dans ${t.label}`, body, acts);
}

async function recapPreview(t) {
  const r = await api(`/api/staff/recap/${t.id}`);
  const frame = h('div', { class: 'mailprev', html: r.html });
  await modal(`Récap — ${t.label}`, h('div', {}, h('p', { class: 'muted', style: { marginTop: 0 } }, r.to ? `Destinataire : ${r.to}` : "⚠ Aucune adresse de chef d'équipe : renseigne-la dans Réglages › Équipes."), h('p', {}, h('b', {}, r.subject)), frame),
    [{ label: 'Fermer' }, r.to ? { label: 'Envoyer maintenant', class: 'primary', onclick: async () => {
      const x = await api('/api/staff/recap', { method: 'POST', body: { team_id: t.id } });
      const res = x.res.find((y) => y.team === t.label) || {};
      if (res.error) throw new Error(res.error);
      toast('Récap envoyé', 'good');
    } } : null].filter(Boolean), { wide: true });
}

export async function viewTeam(id, params) {
  const { teams, fiches = {} } = await load();
  const t = teams.find((x) => x.id === id);
  if (!t) return h('p', { class: 'empty' }, 'Équipe introuvable.');
  const focus = Number(params.get('e')) || null;
  const q = h('input', { type: 'search', placeholder: 'Rechercher un nom…', style: { maxWidth: '260px' } });
  const tbody = h('tbody');
  const rows = t.employees.map((e) => {
    const g = globalStatus(t.fields, e.cells), nd = nextDeadline(t.fields, e.cells);
    const tr = h('tr', { 'data-n': e.name.toLowerCase(), style: e.id === focus ? { outline: '2px solid var(--accent)' } : {} },
      h('td', { class: 'name' }, isAdmin() ? h('a', { href: '#', style: { color: 'inherit', textDecoration: 'none' }, onclick: (ev) => { ev.preventDefault(); editEmployee(teams, t, e); } }, e.name) : e.name, e.note ? h('span', { class: 'muted', title: e.note }, ' ⓘ') : null),
      t.fields.map((f) => {
        const c = e.cells[f.id], r = evalCell(f.type, c?.value);
        return h('td', {}, h('span', { class: `chip ${r.color} ${isAdmin() ? 'click' : ''}`, title: c?.updated_at ? `Modifié le ${fmtDateTime(c.updated_at)}` : '', onclick: isAdmin() ? () => editCell(t, e, f) : null }, r.text),
          c?.link ? h('a', { class: 'lnk', href: c.link, target: '_blank', rel: 'noopener', title: 'Ouvrir le document (SharePoint)' }, '🔗') : null,
          fiches[`${e.id}|${f.id}`] ? h('a', { class: 'lnk', href: '#', title: 'Fiche de vérification', onclick: (ev) => { ev.preventDefault(); download(`/api/verifications/${fiches[`${e.id}|${f.id}`]}/file`); } }, '📄') : null);
      }),
      h('td', {}, nd ? [h('span', { class: `chip ${nd.color}` }, fmtDate(isoDay(nd.date))), h('span', { class: 'muted small' }, ` ${nd.label}`)] : h('span', { class: 'chip gray' }, '—')),
      h('td', {}, h('span', { class: `pill ${g}` }, GL[g])),
      h('td', {}, nd || g !== 'green' ? h('button', { class: 'btn small', title: "Relancer le chef d'équipe par e-mail",
        onclick: (ev) => { ev.preventDefault(); ev.stopPropagation(); remind(t, e, nd ? nd.label : 'documents H&S', nd ? `échéance ${fmtDate(isoDay(nd.date))}` : ''); } }, '✉ Relancer') : null));
    return tr;
  });
  tbody.append(...rows);
  // vue cartes (téléphone) : nom + statut, on déplie pour voir les documents
  const cards = t.employees.map((e) => {
    const g = globalStatus(t.fields, e.cells), nd = nextDeadline(t.fields, e.cells);
    const bad = t.fields.filter((f) => f.type !== 'text' && ['red', 'amber'].includes(evalCell(f.type, e.cells[f.id]?.value).color)).length;
    const card = h('div', { class: `ecard ${e.id === focus ? 'focus open' : ''}`, 'data-n': e.name.toLowerCase(), 'data-g': g },
      h('div', { class: 'ecard-h', onclick: () => card.classList.toggle('open') }, h('span', { class: `dot ${g}` }),
        h('div', { class: 'grow' }, h('b', {}, e.name), h('small', {}, nd ? `${nd.label} : ${fmtDate(isoDay(nd.date))}${bad ? ` · ${bad} point(s)` : ''}` : bad ? `${bad} point(s) à voir` : 'Tout est à jour')),
        h('span', { class: `pill ${g}` }, { green: '✓', amber: '⚠', red: '✕', gray: '—' }[g])),
      h('div', { class: 'ecard-b' }, t.fields.map((f) => {
        const c = e.cells[f.id], r = evalCell(f.type, c?.value);
        return h('div', { class: 'frow' }, h('span', { class: 'l' }, f.label),
          c?.link ? h('a', { class: 'lnk', href: c.link, target: '_blank', rel: 'noopener' }, '🔗') : null,
          fiches[`${e.id}|${f.id}`] ? h('a', { class: 'lnk', href: '#', onclick: (ev) => { ev.preventDefault(); download(`/api/verifications/${fiches[`${e.id}|${f.id}`]}/file`); } }, '📄') : null,
          h('span', { class: `chip ${r.color} ${isAdmin() ? 'click' : ''}`, onclick: isAdmin() ? () => editCell(t, e, f) : null }, r.text));
      }),
      h('div', { class: 'row', style: { marginTop: '8px' } },
        isAdmin() ? h('button', { class: 'btn small', onclick: () => editEmployee(teams, t, e) }, '✎ Modifier') : null,
        nd || g !== 'green' ? h('button', { class: 'btn small', onclick: (ev) => { ev.stopPropagation(); remind(t, e, nd ? nd.label : 'documents H&S', nd ? `échéance ${fmtDate(isoDay(nd.date))}` : ''); } }, '✉ Relancer') : null)));
    return card;
  });
  let filt = 'all';
  const apply = () => {
    const s = q.value.toLowerCase();
    for (const el of [...rows, ...cards]) {
      const g = el.dataset.g ?? globalStatus(t.fields, t.employees.find((x) => x.name.toLowerCase() === el.dataset.n)?.cells || {});
      el.style.display = el.dataset.n.includes(s) && (filt === 'all' || g === filt) ? '' : 'none';
    }
  };
  rows.forEach((r, i) => { r.dataset.g = globalStatus(t.fields, t.employees[i].cells); });
  const cnt = (k) => t.employees.filter((e) => globalStatus(t.fields, e.cells) === k).length;
  const filters = h('div', { class: 'filters' }, [['all', `Tous (${t.employees.length})`], ['red', `À corriger (${cnt('red')})`], ['amber', `À surveiller (${cnt('amber')})`], ['green', `Conformes (${cnt('green')})`]].map(([k, l]) =>
    h('button', { class: k === 'all' ? 'on' : '', onclick: (ev) => { filt = k; filters.querySelectorAll('button').forEach((b) => b.classList.remove('on')); ev.currentTarget.classList.add('on'); apply(); } }, l)));
  q.addEventListener('input', apply);
  const table = h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, h('th', { class: 'name' }, 'Nom'), t.fields.map((f) => h('th', {}, f.label)), h('th', {}, 'Prochaine échéance'), h('th', {}, 'Statut'), h('th', {}, ''))),
    t.employees.length ? tbody : h('tbody', {}, h('tr', {}, h('td', { colspan: t.fields.length + 4, class: 'empty' }, 'Aucun salarié dans cette équipe.')))));
  setTimeout(() => { if (focus) document.querySelector('tr[style*="outline"], .ecard.focus')?.scrollIntoView({ block: 'center' }); }, 50);
  const phone = isPhone();
  return h('div', {},
    h('div', { class: 'topline' }, h('h1', {}, t.label), h('span', { class: 'spacer' }),
      t.lead_email ? h('span', { class: 'muted small hide-m' }, `Chef d'équipe : ${t.lead_name || ''} ${t.lead_email}`) : h('span', { class: 'chip amber' }, "Pas d'adresse chef d'équipe")),
    teamTabs(teams, t.id),
    h('div', { class: 'row', style: { marginBottom: '8px' } }, q, h('span', { class: 'spacer' }),
      isAdmin() ? h('button', { class: 'btn', onclick: () => recapPreview(t) }, phone ? '📧 Récap' : '📧 Récap de l\'équipe') : null,
      isAdmin() ? h('button', { class: 'btn primary', onclick: () => editEmployee(teams, t, null) }, '+ Ajouter') : null),
    h('div', { style: { marginBottom: '10px' } }, filters),
    phone ? h('div', { class: 'ecards' }, cards.length ? cards : h('p', { class: 'empty' }, 'Aucun salarié dans cette équipe.')) : table,
    isAdmin() ? h('p', { class: 'muted small' }, phone ? 'Touche un salarié pour voir ses documents, puis une case pour la modifier.' : 'Clique sur une case pour la modifier et y coller le lien SharePoint du document. Clique sur un nom pour le modifier ou le retirer du suivi.') : null);
}
