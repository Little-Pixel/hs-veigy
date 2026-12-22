import { h, api, state, on, toast, field, isAdmin } from './core.js';
import { viewHome } from './views-home.js';
import { viewStaff, viewTeam } from './views-staff.js';
import { viewControls, viewControl } from './views-controls.js';
import { viewAdmin, viewAccount } from './views-admin.js';
import { viewAudit } from './views-audit.js';

const root = document.getElementById('app');
const NAV = [
  ['#/', '🏠', 'Accueil', () => true],
  ['#/staff', '🛡️', 'Staff', () => true],
  ['#/controles', '📋', 'Contrôles', () => true],
  ['#/audit', '✅', 'Audit', () => true],
  ['#/admin', '⚙️', 'Réglages', isAdmin],
  ['#/compte', '👤', 'Compte', () => true],
];

function loginView(err = '') {
  const l = h('input', { autocomplete: 'username', autocapitalize: 'none', spellcheck: false, required: true });
  const p = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const e = h('div', { class: 'err' }, err);
  return h('div', { class: 'login' }, h('form', { class: 'card', onsubmit: async (ev) => {
    ev.preventDefault(); e.textContent = '';
    try { await api('/api/login', { method: 'POST', body: { login: l.value.trim(), password: p.value } }); await boot(); }
    catch (x) { e.textContent = x.message; }
  } }, h('img', { src: '/icons/icon-192.png', alt: '' }), h('h2', {}, 'Registre H&S'), h('p', { class: 'muted' }, 'Suivi documentaire du staff et contrôles du bâtiment.'),
  field('Identifiant', l), field('Mot de passe', p), e, h('button', { class: 'btn primary', style: { width: '100%', justifyContent: 'center' } }, 'Se connecter')));
}
function mustChangeView() {
  const a = h('input', { type: 'password', autocomplete: 'current-password' }), b = h('input', { type: 'password', autocomplete: 'new-password' }), c = h('input', { type: 'password', autocomplete: 'new-password' });
  const e = h('div', { class: 'err' });
  return h('div', { class: 'login' }, h('form', { class: 'card', onsubmit: async (ev) => {
    ev.preventDefault();
    if (b.value !== c.value) { e.textContent = 'Les deux mots de passe ne correspondent pas.'; return; }
    try { await api('/api/password', { method: 'POST', body: { current: a.value, next: b.value } }); toast('Mot de passe enregistré', 'good'); await boot(); }
    catch (x) { e.textContent = x.message; }
  } }, h('h2', {}, 'Choisis ton mot de passe'), h('p', { class: 'muted' }, 'Le mot de passe provisoire doit être remplacé (10 caractères minimum).'),
  field('Mot de passe provisoire', a), field('Nouveau mot de passe', b), field('Confirmation', c), e, h('button', { class: 'btn primary' }, 'Enregistrer')));
}

let main;
function shell() {
  const nav = h('nav', { class: 'side' },
    h('div', { class: 'brand' }, h('img', { src: '/icons/icon-192.png', alt: '' }), h('div', {}, h('b', {}, 'Registre H&S'), h('small', {}, state.info?.club || ''))),
    NAV.filter((n) => n[3]()).map(([href, ico, label]) => h('a', { href, 'data-href': href }, h('span', { class: 'ico' }, ico), label)),
    h('div', { class: 'sep' }),
    h('div', { class: 'who' }, `${state.me.name} · ${state.me.role === 'admin' ? 'administrateur' : 'lecture seule'}`));
  main = h('main', { class: 'main' });
  root.replaceChildren(h('div', { class: 'shell' }, nav, main));
}
async function route() {
  if (!state.me || !main) return;
  const [path, qs] = location.hash.slice(1).split('?');
  const parts = (path || '/').split('/').filter(Boolean), params = new URLSearchParams(qs || '');
  document.querySelectorAll('.side a').forEach((a) => {
    const href = a.dataset.href.slice(1);
    a.classList.toggle('on', href === '/' ? !parts.length : `/${parts[0]}` === href);
  });
  let view;
  try {
    if (!parts.length) view = await viewHome();
    else if (parts[0] === 'staff') view = parts[1] ? await viewTeam(Number(parts[1]), params) : await viewStaff();
    else if (parts[0] === 'controles') view = parts[1] ? await viewControl(Number(parts[1]), params) : await viewControls();
    else if (parts[0] === 'audit') view = await viewAudit(parts[1] || 'points');
    else if (parts[0] === 'admin' && isAdmin()) view = await viewAdmin(parts[1] || 'equipes', params);
    else if (parts[0] === 'compte') view = await viewAccount();
    else view = h('p', { class: 'empty' }, 'Page introuvable.');
  } catch (e) { view = h('div', { class: 'card' }, h('p', { class: 'err' }, e.message)); }
  main.replaceChildren(view);
  window.scrollTo(0, 0);
}
on('refresh', () => route());
async function boot() {
  try {
    const r = await api('/api/me'); state.me = r.user; state.info = r;
  } catch { state.me = null; }
  if (!state.me) { root.replaceChildren(loginView()); return; }
  if (state.me.must_change) { root.replaceChildren(mustChangeView()); return; }
  shell(); route();
}
on('auth', () => { if (!document.querySelector('.login')) root.replaceChildren(loginView('Session expirée, reconnecte-toi.')); });
window.addEventListener('hashchange', route);
// changement de format (rotation iPad / iPhone) : on redessine si on passe le seuil téléphone
let phone = window.matchMedia('(max-width:760px)').matches;
window.matchMedia('(max-width:760px)').addEventListener('change', (e) => { if (e.matches !== phone) { phone = e.matches; if (!document.querySelector('.modal-bg')) route(); } });
boot();
