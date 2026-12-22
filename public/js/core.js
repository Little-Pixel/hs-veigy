// Outils communs du navigateur.
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'value') el.value = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
export function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3600);
}
export function modal(title, body, actions = [], { wide = false } = {}) {
  return new Promise((resolve) => {
    const close = (v) => { bg.remove(); resolve(v); };
    const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(null); } },
      h('div', { class: `modal ${wide ? 'wide' : ''}`, role: 'dialog' },
        h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', 'aria-label': 'Fermer', onclick: () => close(null) }, '✕')),
        h('div', { class: 'modal-body' }, body),
        actions.length ? h('div', { class: 'modal-foot' }, actions.map((a) => h('button', { class: `btn ${a.class || ''}`, onclick: async (ev) => {
          if (a.onclick) {
            ev.currentTarget.disabled = true;
            try { const r = await a.onclick(); if (r === false) return; close(r ?? a.value); } catch (e) { toast(e.message, 'bad'); } finally { ev.currentTarget && (ev.currentTarget.disabled = false); }
          } else close(a.value);
        } }, a.label))) : null));
    document.body.append(bg);
    const f = bg.querySelector('input:not([type=checkbox]),textarea,select'); if (f) setTimeout(() => f.focus(), 50);
  });
}
export const toDate = (s) => (typeof s === 'string' && /^\d{4}-\d\d-\d\d \d/.test(s) ? new Date(s.replace(' ', 'T') + 'Z') : typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) ? new Date(`${s}T12:00:00`) : new Date(s));
export const fmtDate = (s) => toDate(s).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const fmtDateTime = (s) => `${fmtDate(s)} ${toDate(s).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
export const relDays = (n) => (n < 0 ? `expiré depuis ${-n} j` : n === 0 ? "aujourd'hui" : `dans ${n} j`);

export class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const listeners = {};
export const on = (ev, fn) => { (listeners[ev] ||= []).push(fn); };
export const emit = (ev, d) => (listeners[ev] || []).forEach((f) => f(d));
export const state = { me: null, info: null };
export async function api(path, { method = 'GET', body, form } = {}) {
  let res;
  try {
    res = await fetch(path, { method, credentials: 'same-origin',
      headers: form ? { 'x-requested-with': 'hs' } : body !== undefined ? { 'content-type': 'application/json' } : {},
      body: form || (body !== undefined ? JSON.stringify(body) : undefined) });
  } catch { throw new ApiError(0, 'Pas de connexion au serveur.'); }
  if (res.status === 401 && path !== '/api/login') { state.me = null; emit('auth'); }
  const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : res;
  if (!res.ok) throw new ApiError(res.status, data.error || `Erreur ${res.status}`);
  return data;
}
export const isAdmin = () => state.me?.role === 'admin';
// Téléchargement d'un fichier servi par l'API (garde la session).
export function download(url) { const a = h('a', { href: url, download: '' }); document.body.append(a); a.click(); a.remove(); }
export function field(label, input, hint) { return h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', { class: 'muted' }, hint) : null); }
export const chip = (color, text, attrs = {}) => h('span', { class: `chip ${color}`, ...attrs }, text);
