import { h, api, state, fmtDate, fmtDateTime, relDays, isAdmin } from './core.js';

const PER = { weekly: 'hebdo', monthly: 'mensuel', quarterly: 'trimestriel', semester: 'semestriel', yearly: 'annuel' };
const JOURS = ['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
export function ctlStatus(c) {
  if (!c.has_template) return { color: 'gray', text: 'Modèle à déposer' };
  if (c.to_sign?.length) return { color: 'amber', text: `${c.to_sign.length} document(s) à signer` };
  if (c.overdue.length) return { color: 'red', text: `${c.overdue.length} période(s) non complétée(s)` };
  if (c.current?.completed_at) return { color: 'green', text: 'Fait pour la période' };
  if (c.current?.generated_at) return { color: 'amber', text: `À compléter avant le ${fmtDate(c.current_period.end)}` };
  return { color: 'gray', text: `Prochain envoi le ${fmtDateTime(c.next_generation.at)}` };
}

export async function viewHome() {
  const d = await api('/api/home'), s = d.staff;
  const alerts = [];
  if (!d.mail_ready && isAdmin()) alerts.push(h('a', { class: 'li', href: '#/admin/email' }, h('span', { class: 'dot amber' }), h('div', { class: 'grow' }, h('b', {}, "L'envoi d'e-mails n'est pas configuré"), h('small', {}, 'Relances et documents ne partiront pas tant que le SMTP n\'est pas renseigné.'))));
  if (!d.reminders.on && isAdmin()) alerts.push(h('a', { class: 'li', href: '#/admin/relances' }, h('span', { class: 'dot amber' }), h('div', { class: 'grow' }, h('b', {}, 'Relances automatiques désactivées'), h('small', {}, 'À activer dans Réglages › Relances une fois les adresses des chefs d\'équipe renseignées.'))));
  const noLead = s.teams.filter((t) => !t.lead && t.total);
  if (noLead.length && isAdmin()) alerts.push(h('a', { class: 'li', href: '#/admin/equipes' }, h('span', { class: 'dot amber' }), h('div', { class: 'grow' }, h('b', {}, `${noLead.length} équipe(s) sans adresse de chef d'équipe`), h('small', {}, noLead.map((t) => t.label).join(' · ')))));
  const late = d.controls.filter((c) => c.overdue.length);
  for (const c of d.controls.filter((x) => x.to_sign?.length)) alerts.push(h('a', { class: 'li', href: `#/controles/${c.id}` }, h('span', { class: 'dot amber' }), h('div', { class: 'grow' }, h('b', {}, `✍ ${c.name} : à signer`), h('small', {}, c.to_sign.join(' · ')))));
  for (const c of late) alerts.push(h('a', { class: 'li', href: `#/controles/${c.id}` }, h('span', { class: 'dot red' }), h('div', { class: 'grow' }, h('b', {}, `${c.name} : ${c.overdue.length} période(s) non complétée(s)`), h('small', {}, c.overdue.join(' · ')))));

  const bar = (t) => h('div', { class: 'bar' }, ['green', 'amber', 'red'].map((k) => h('i', { style: { width: `${t.total ? (t[k] / t.total) * 100 : 0}%`, background: `var(--${k}-dot)` } })));
  return h('div', {},
    h('div', { class: 'topline' }, h('h1', {}, `Bonjour ${state.me.name.split(' ')[0]}`), h('span', { class: 'spacer' }), h('span', { class: 'muted' }, new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))),
    alerts.length ? h('div', { class: 'list', style: { marginBottom: '16px' } }, alerts) : null,
    h('div', { class: 'kpis' },
      h('a', { class: 'kpi green', href: '#/staff' }, h('b', {}, `${s.rate} %`), h('span', {}, `staff conforme (${s.green}/${s.total})`)),
      d.audit ? h('a', { class: `kpi ${d.audit.red ? 'red' : d.audit.amber ? 'amber' : 'green'}`, href: '#/audit' }, h('b', {}, `${d.audit.rate} %`), h('span', {}, `audit prêt (${d.audit.green}/${d.audit.total})${d.audit.red ? ` · ${d.audit.red} non conforme(s)` : ''}`)) : null,
      h('a', { class: 'kpi amber', href: '#/staff' }, h('b', {}, s.amber), h('span', {}, 'à surveiller')),
      h('a', { class: 'kpi red', href: '#/staff' }, h('b', {}, s.red), h('span', {}, 'à corriger')),
      h('a', { class: `kpi ${late.length ? 'red' : 'green'}`, href: '#/controles' }, h('b', {}, `${d.controls.filter((c) => c.current?.completed_at).length}/${d.controls.length}`), h('span', {}, 'contrôles faits sur la période'))),
    h('div', { class: 'grid g2' },
      h('div', { class: 'card' }, h('h3', {}, 'Échéances des 60 prochains jours'),
        s.deadlines.length ? h('div', { class: 'list' }, s.deadlines.slice(0, 12).map((x) => h('a', { class: 'li', href: `#/staff/${x.team_id}?e=${x.employee_id}` }, h('span', { class: `dot ${x.color}` }),
          h('div', { class: 'grow' }, h('b', {}, x.employee), h('small', {}, `${x.team} · ${x.label}`)), h('span', { class: `chip ${x.color}` }, `${fmtDate(x.day)} · ${relDays(x.days)}`)))) : h('p', { class: 'empty' }, 'Aucune échéance proche.'),
        s.deadlines.length > 12 ? h('p', { class: 'muted small' }, `+ ${s.deadlines.length - 12} autre(s)`) : null),
      h('div', { class: 'card' }, h('h3', {}, 'Contrôles du bâtiment'),
        d.controls.length ? h('div', { class: 'list' }, d.controls.map((c) => { const st = ctlStatus(c); return h('a', { class: 'li', href: `#/controles/${c.id}` }, h('span', { class: `dot ${st.color}` }),
          h('div', { class: 'grow' }, h('b', {}, c.name), h('small', {}, `${PER[c.periodicity]} · ${c.current_period.label}`)), h('span', { class: `chip ${st.color}` }, st.text)); }))
          : h('p', { class: 'empty' }, isAdmin() ? h('a', { href: '#/controles' }, 'Créer le premier contrôle →') : 'Aucun contrôle configuré.'))),
    h('div', { class: 'section' }, 'Équipes'),
    h('div', { class: 'teams' }, s.teams.map((t) => h('a', { class: 'team', href: `#/staff/${t.id}` }, h('b', {}, t.label), bar(t), h('div', { class: 'muted small' }, `${t.total} pers. · ${t.green} ✓ · ${t.amber} ⚠ · ${t.red} ✕`)))),
    h('div', { class: 'grid g2', style: { marginTop: '16px' } },
      h('div', { class: 'card' }, h('h3', {}, 'Relances automatiques'),
        h('dl', { class: 'kv' }, h('dt', {}, 'État'), h('dd', {}, d.reminders.on ? h('span', { class: 'chip green' }, 'Activées') : h('span', { class: 'chip gray' }, 'Désactivées')),
          h('dt', {}, 'Récap hebdo'), h('dd', {}, `chaque ${JOURS[Number(d.reminders.weekly_day)]} à ${d.reminders.weekly_hour} h${d.reminders.last_weekly ? ` · dernier le ${fmtDate(d.reminders.last_weekly)}` : ''}`),
          h('dt', {}, 'Alertes en attente'), h('dd', {}, `${d.reminders.pending_alerts} document(s) au prochain passage`))),
      h('div', { class: 'card' }, h('h3', {}, 'Derniers e-mails'),
        d.mails.length ? h('div', { class: 'list' }, d.mails.map((m) => h('div', { class: 'li' }, h('span', { class: `dot ${m.ok ? 'green' : 'red'}` }), h('div', { class: 'grow' }, h('b', {}, m.detail), h('small', {}, `${fmtDateTime(m.at)} · ${m.recipients}`)))))
          : h('p', { class: 'empty' }, 'Aucun e-mail envoyé pour l\'instant.'))));
}
