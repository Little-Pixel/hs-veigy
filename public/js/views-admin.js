import { h, api, state, toast, modal, field, fmtDate, fmtDateTime, emit } from './core.js';

const TABS = [['equipes', 'Équipes & colonnes'], ['relances', 'Relances'], ['email', 'E-mail'], ['comptes', 'Comptes'], ['import', 'Import'], ['journal', 'Journal']];
const JOURS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

export async function viewAdmin(tab) {
  const body = tab === 'relances' ? await tabReminders() : tab === 'email' ? await tabMail() : tab === 'comptes' ? await tabUsers() : tab === 'import' ? tabImport() : tab === 'journal' ? await tabJournal() : await tabTeams();
  return h('div', {}, h('div', { class: 'topline' }, h('h1', {}, 'Réglages')),
    h('div', { class: 'tabs' }, TABS.map(([k, l]) => h('a', { class: `tab ${tab === k ? 'on' : ''}`, href: `#/admin/${k}` }, l))), body);
}

// ------------------------------------------------------------------ équipes
async function editTeam(t) {
  const label = h('input', { value: t?.label || '' }), ln = h('input', { value: t?.lead_name || '', placeholder: 'ex. Julie' }), le = h('input', { value: t?.lead_email || '', placeholder: 'prenom.nom@davidlloyd.fr' });
  const active = h('input', { type: 'checkbox', checked: t ? !!t.active : true });
  await modal(t ? 'Équipe' : 'Nouvelle équipe', h('div', {}, field("Nom de l'équipe", label), t ? [field("Prénom du chef d'équipe", ln, 'Utilisé pour « Bonjour … » dans les e-mails.'), field("E-mail du chef d'équipe", le, 'Plusieurs adresses possibles, séparées par des virgules.'), h('label', { class: 'check' }, active, 'Équipe active')] : null),
    [{ label: 'Annuler' }, { label: 'Enregistrer', class: 'primary', onclick: async () => {
      if (t) await api(`/api/admin/teams/${t.id}`, { method: 'PUT', body: { label: label.value, lead_name: ln.value, lead_email: le.value, active: active.checked } });
      else await api('/api/admin/teams', { method: 'POST', body: { label: label.value } });
      toast('Enregistré', 'good'); emit('refresh');
    } }]);
}
async function editField(t, f) {
  const label = h('input', { value: f?.label || '' });
  const type = h('select', {}, Object.entries(state.info.field_types).map(([k, v]) => h('option', { value: k, selected: (f?.type || 'date') === k }, v)));
  const alert = h('input', { type: 'checkbox', checked: f ? !!f.alert : true }), active = h('input', { type: 'checkbox', checked: f ? !!f.active : true });
  const sort = h('input', { type: 'number', value: f?.sort ?? '' });
  await modal(f ? `Colonne — ${t.label}` : `Nouvelle colonne — ${t.label}`, h('div', {}, field('Nom', label), field('Type', type),
    h('label', { class: 'check' }, alert, "Alertes d'échéance (colonnes de type date)"), f ? [field('Ordre', sort), h('label', { class: 'check' }, active, 'Colonne affichée')] : null),
  [{ label: 'Annuler' }, { label: 'Enregistrer', class: 'primary', onclick: async () => {
    if (f) await api(`/api/admin/fields/${f.id}`, { method: 'PUT', body: { label: label.value, type: type.value, alert: alert.checked, active: active.checked, sort: sort.value } });
    else await api('/api/admin/fields', { method: 'POST', body: { team_id: t.id, label: label.value, type: type.value } });
    toast('Enregistré', 'good'); emit('refresh');
  } }]);
}
async function tabTeams() {
  const teams = await api('/api/admin/teams');
  const TYPE = { status: 'statut', date: 'date', quarter: 'trimestre', text: 'texte' };
  return h('div', {},
    h('p', { class: 'muted' }, "Renseigne l'adresse de chaque chef d'équipe : c'est elle qui reçoit le récap hebdo et les alertes d'échéance de son équipe."),
    h('div', { class: 'list' }, teams.map((t) => h('div', { class: 'card', style: t.active ? {} : { opacity: 0.55 } },
      h('div', { class: 'row' }, h('b', { style: { fontSize: '1rem' } }, t.label), h('span', { class: 'muted small' }, `${t.n} salarié(s)`), h('span', { class: 'spacer' }),
        t.lead_email ? h('span', { class: 'chip green' }, `${t.lead_name ? `${t.lead_name} · ` : ''}${t.lead_email}`) : h('span', { class: 'chip amber' }, "pas d'adresse chef d'équipe"),
        h('button', { class: 'btn small', onclick: () => editTeam(t) }, '✎')),
      h('div', { class: 'runs' }, t.fields.map((f) => h('button', { class: `run ${f.active ? '' : 'late'}`, title: f.active ? '' : 'colonne masquée', onclick: () => editField(t, f) }, `${f.label} · ${TYPE[f.type]}${f.type === 'date' && !f.alert ? ' · sans alerte' : ''}`)),
        h('button', { class: 'run', onclick: () => editField(t, null) }, '+ colonne'))))),
    h('button', { class: 'btn', style: { marginTop: '12px' }, onclick: () => editTeam(null) }, '+ Nouvelle équipe'));
}

// ------------------------------------------------------------------ relances
async function tabReminders() {
  const { reminders: r } = await api('/api/admin/settings'), pending = await api('/api/staff/alerts');
  const on = h('input', { type: 'checkbox', checked: r.staff_reminders_on === '1' });
  const wd = h('select', {}, JOURS.map((j, i) => h('option', { value: i + 1, selected: Number(r.staff_weekly_day) === i + 1 }, j)));
  const wh = h('input', { type: 'number', min: 0, max: 23, value: r.staff_weekly_hour }), ah = h('input', { type: 'number', min: 0, max: 23, value: r.staff_alert_hour });
  const th = h('input', { value: r.staff_thresholds }), soon = h('input', { type: 'number', min: 1, max: 120, value: r.staff_soon_days });
  const cc = h('input', { type: 'checkbox', checked: r.staff_cc_admin === '1' }), sig = h('input', { value: r.mail_signature });
  return h('div', { class: 'grid g2' },
    h('div', { class: 'card' }, h('h3', {}, 'Relances automatiques'),
      h('label', { class: 'check' }, on, h('b', {}, 'Activer les envois automatiques')),
      h('div', { class: 'row' }, h('div', { style: { flex: 1 } }, field('Récap hebdo : jour', wd)), h('div', { style: { width: '110px' } }, field('Heure', wh))),
      field("Récap : signaler les dates qui expirent dans moins de (jours)", soon),
      field("Alertes d'échéance : seuils en jours", th, 'Ex. « 30,7,0 » : un e-mail à J-30, J-7 et le jour de l\'expiration (une seule fois par seuil).'),
      field('Heure des alertes (chaque jour)', ah),
      h('label', { class: 'check' }, cc, 'Me mettre en copie (adresses de Réglages › E-mail)'),
      field('Signature des e-mails', sig),
      h('button', { class: 'btn primary', onclick: async () => {
        await api('/api/admin/settings', { method: 'PUT', body: { reminders: { staff_reminders_on: on.checked ? '1' : '0', staff_weekly_day: wd.value, staff_weekly_hour: wh.value, staff_alert_hour: ah.value, staff_thresholds: th.value, staff_soon_days: soon.value, staff_cc_admin: cc.checked ? '1' : '0', mail_signature: sig.value } } });
        toast('Réglages enregistrés', 'good');
      } }, 'Enregistrer')),
    h('div', { class: 'card' }, h('h3', {}, `Alertes au prochain passage (${pending.length})`),
      pending.length ? h('div', { class: 'list' }, pending.slice(0, 40).map((a) => h('div', { class: 'li' }, h('span', { class: `dot ${a.days < 0 ? 'red' : 'amber'}` }),
        h('div', { class: 'grow' }, h('b', {}, `${a.employee} — ${a.field}`), h('small', {}, `${a.team} · ${fmtDate(a.day)} · seuil J-${a.threshold}${a.lead ? '' : " · pas d'adresse chef d'équipe (envoyé à toi)"}`)))))
        : h('p', { class: 'empty' }, 'Aucune alerte en attente.'),
      h('div', { class: 'row', style: { marginTop: '12px' } },
        h('button', { class: 'btn', disabled: !pending.length, onclick: async () => {
          if (!confirm(`Envoyer maintenant ${pending.length} alerte(s) aux chefs d'équipe ?`)) return;
          const x = await api('/api/staff/alerts', { method: 'POST', body: {} }).catch((e) => toast(e.message, 'bad'));
          if (x) { const err = x.res.filter((y) => y.error); toast(err.length ? `Erreur : ${err[0].error}` : 'Alertes envoyées', err.length ? 'bad' : 'good'); emit('refresh'); }
        } }, 'Envoyer les alertes maintenant'),
        h('button', { class: 'btn', onclick: async () => {
          if (!confirm('Envoyer maintenant le récap à tous les chefs d\'équipe (et le récap global aux administrateurs) ?')) return;
          const x = await api('/api/staff/recap', { method: 'POST', body: {} }).catch((e) => toast(e.message, 'bad'));
          if (x) { const err = x.res.filter((y) => y.error); toast(err.length ? `Erreur : ${err[0].error}` : `Récap envoyé (${x.res.filter((y) => 'sent' in y).length} équipe(s))`, err.length ? 'bad' : 'good'); }
        } }, 'Envoyer le récap à tous'))));
}

// ------------------------------------------------------------------ e-mail
async function tabMail() {
  const { mail: m } = await api('/api/admin/settings');
  const i = (k, ph, type = 'text') => h('input', { type, value: m[k] || '', placeholder: ph, autocomplete: 'off' });
  const host = i('smtp_host', 'smtp-relay.brevo.com'), port = i('smtp_port', '587'), user = i('smtp_user', 'identifiant SMTP'), pass = h('input', { type: 'password', placeholder: m.has_pass ? '•••••• (inchangé)' : 'clé SMTP', autocomplete: 'new-password' });
  const from = i('mail_from', 'Registre H&S <adresse@expéditeur>'), to = i('mail_to', 'ton adresse (copies, récap global, documents)'), club = i('club_name', 'David Lloyd Veigy'), reply = i('reply_to', 'ex. hsmanager.veigy@davidlloyd.fr');
  return h('div', { class: 'card', style: { maxWidth: '620px' } }, h('h3', {}, 'Envoi des e-mails (SMTP)'),
    h('p', { class: 'muted small' }, 'Tu peux réutiliser le même compte Brevo que l\'appli maintenance.'),
    field('Serveur', host), field('Port', port), field('Identifiant', user), field('Mot de passe / clé SMTP', pass, 'Tape-le toi-même ; laissé vide, il reste inchangé.'),
    field('Expéditeur', from), field('Mes adresses (administrateur)', to, 'Reçoivent le récap global, les copies et les documents des contrôles sans destinataire.'),
    field('Adresse de réponse', reply, 'Là où arrivent les réponses des collègues (l\'expéditeur Brevo ne reçoit rien). Indiquée aussi dans les relances. Vide : ta 1re adresse administrateur.'), field('Nom du club', club),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async () => {
        await api('/api/admin/settings', { method: 'PUT', body: { mail: { smtp_host: host.value, smtp_port: port.value, smtp_user: user.value, smtp_pass: pass.value, mail_from: from.value, mail_to: to.value, club_name: club.value, reply_to: reply.value } } });
        pass.value = ''; toast('Enregistré', 'good');
      } }, 'Enregistrer'),
      h('button', { class: 'btn', onclick: async () => { try { const r = await api('/api/admin/mail/test', { method: 'POST', body: {} }); toast(`E-mail de test envoyé à ${r.to.join(', ')}`, 'good'); } catch (e) { toast(e.message, 'bad'); } } }, 'Envoyer un test')));
}

// ------------------------------------------------------------------ comptes
async function tabUsers() {
  const users = await api('/api/admin/users');
  const add = async () => {
    const login = h('input', { placeholder: 'ex. alban.arnoux', autocapitalize: 'none' }), name = h('input'), ini = h('input', { maxlength: 4 });
    const role = h('select', {}, h('option', { value: 'viewer' }, 'Lecture seule (GM, direction)'), h('option', { value: 'admin' }, 'Administrateur'));
    await modal('Nouveau compte', h('div', {}, field('Identifiant', login), field('Nom', name), field('Initiales', ini), field('Rôle', role)), [{ label: 'Annuler' }, { label: 'Créer', class: 'primary', onclick: async () => {
      const r = await api('/api/admin/users', { method: 'POST', body: { login: login.value, name: name.value, initials: ini.value, role: role.value } });
      await modal('Compte créé', h('div', {}, h('p', {}, 'Mot de passe provisoire à transmettre (il devra le changer à la première connexion) :'), h('p', { style: { fontSize: '1.3rem', fontFamily: 'monospace' } }, r.temp_password)), [{ label: 'OK', class: 'primary' }]);
      emit('refresh');
    } }]);
  };
  return h('div', {}, h('div', { class: 'row', style: { marginBottom: '10px' } }, h('span', { class: 'spacer' }), h('button', { class: 'btn primary', onclick: add }, '+ Nouveau compte')),
    h('div', { class: 'list' }, users.map((u) => h('div', { class: 'li', style: u.active ? {} : { opacity: 0.5 } }, h('span', { class: `dot ${u.role === 'admin' ? 'green' : 'gray'}` }),
      h('div', { class: 'grow' }, h('b', {}, `${u.name} (${u.initials})`), h('small', {}, `${u.login} · ${u.role === 'admin' ? 'administrateur' : 'lecture seule'}${u.last_login ? ` · dernière connexion ${fmtDateTime(u.last_login)}` : ' · jamais connecté'}${u.active ? '' : ' · désactivé'}`)),
      u.id !== state.me.id ? h('button', { class: 'btn small', onclick: async () => { await api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { active: !u.active } }); emit('refresh'); } }, u.active ? 'Désactiver' : 'Réactiver') : null,
      u.id !== state.me.id ? h('button', { class: 'btn small', onclick: async () => {
        if (!confirm(`Réinitialiser le mot de passe de ${u.name} ?`)) return;
        const r = await api(`/api/admin/users/${u.id}/reset`, { method: 'POST', body: {} });
        await modal('Nouveau mot de passe provisoire', h('p', { style: { fontSize: '1.3rem', fontFamily: 'monospace' } }, r.temp_password), [{ label: 'OK', class: 'primary' }]);
      } }, 'Réinitialiser') : null))));
}

// ------------------------------------------------------------------ import
function tabImport() {
  const file = h('input', { type: 'file', accept: '.xlsx,.json' }), replace = h('input', { type: 'checkbox' });
  return h('div', { class: 'card', style: { maxWidth: '620px' } }, h('h3', {}, 'Importer le suivi existant'),
    h('p', { class: 'muted small' }, 'Classeur Excel « SUIVI_DOCS_STAFF » (une section par équipe : titre, ligne « Nom », colonnes) ou fichier JSON fourni par Claude. Les salariés sont rattachés aux équipes par le titre de section, les colonnes par leur nom ; les liens des cellules sont repris. Les colonnes Email, Prochaine échéance, Statut global… sont ignorées (recalculées par l\'appli).'),
    field('Fichier', file), h('label', { class: 'check' }, replace, 'Remplacer tout le suivi existant (sinon : ajout et mise à jour par nom)'),
    h('button', { class: 'btn primary', onclick: async () => {
      const f = file.files[0]; if (!f) { toast('Choisis le fichier', 'bad'); return; }
      if (replace.checked && !confirm('Tout le suivi actuel sera remplacé. Continuer ?')) return;
      try {
        let r;
        if (/\.xlsx$/i.test(f.name)) { const fd = new FormData(); fd.append('replace', replace.checked ? '1' : '0'); fd.append('file', f); r = await api('/api/staff/import-xlsx', { method: 'POST', form: fd }); }
        else r = await api('/api/staff/import', { method: 'POST', body: { rows: await f.text(), replace: replace.checked } });
        toast(`${r.created} salarié(s) créé(s), ${r.updated} mis à jour, ${r.cells} valeurs${r.unknown?.length ? ` — sections ignorées : ${r.unknown.join(', ')}` : ''}`, 'good'); location.hash = '#/staff';
      } catch (e) { toast(e.message, 'bad'); }
    } }, 'Importer'));
}

// ------------------------------------------------------------------ journal
async function tabJournal() {
  const j = await api('/api/admin/journal');
  return h('div', { class: 'grid g2' },
    h('div', { class: 'card' }, h('h3', {}, 'Actions'), h('div', { class: 'list' }, j.audit.slice(0, 120).map((a) => h('div', { class: 'li' }, h('div', { class: 'grow' }, h('b', {}, a.action), h('small', {}, `${fmtDateTime(a.at)} · ${a.name || 'automatique'}${a.detail ? ` · ${a.detail.slice(0, 140)}` : ''}`)))))),
    h('div', { class: 'card' }, h('h3', {}, 'E-mails'), j.mails.length ? h('div', { class: 'list' }, j.mails.map((m) => h('div', { class: 'li' }, h('span', { class: `dot ${m.ok ? 'green' : 'red'}` }), h('div', { class: 'grow' }, h('b', {}, m.detail), h('small', {}, `${fmtDateTime(m.at)} · ${m.kind} · ${m.recipients}`))))) : h('p', { class: 'empty' }, 'Aucun e-mail.')));
}

// ------------------------------------------------------------------ compte
export async function viewAccount() {
  const a = h('input', { type: 'password', autocomplete: 'current-password' }), b = h('input', { type: 'password', autocomplete: 'new-password' }), c = h('input', { type: 'password', autocomplete: 'new-password' });
  return h('div', { style: { maxWidth: '520px' } }, h('div', { class: 'topline' }, h('h1', {}, 'Mon compte')),
    h('div', { class: 'card' }, h('p', {}, h('b', {}, state.me.name), ` (${state.me.login}) · ${state.me.role === 'admin' ? 'administrateur' : 'lecture seule'}`),
      h('h3', { style: { marginTop: '14px' } }, 'Changer de mot de passe'), field('Mot de passe actuel', a), field('Nouveau (10 caractères min.)', b), field('Confirmation', c),
      h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
        if (b.value !== c.value) { toast('Les deux mots de passe ne correspondent pas', 'bad'); return; }
        try { await api('/api/password', { method: 'POST', body: { current: a.value, next: b.value } }); toast('Mot de passe changé', 'good'); a.value = b.value = c.value = ''; } catch (e) { toast(e.message, 'bad'); }
      } }, 'Enregistrer'), h('span', { class: 'spacer' }),
      h('button', { class: 'btn', onclick: async () => { await api('/api/logout', { method: 'POST', body: {} }); location.hash = '#/'; location.reload(); } }, 'Se déconnecter'))));
}
