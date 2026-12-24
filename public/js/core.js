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
export function modal(title, body, actions = [], { wide = false, focus = true } = {}) {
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
    const f = focus && bg.querySelector('input:not([type=checkbox]),textarea,select'); if (f) setTimeout(() => f.focus(), 50);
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
      // en-tête toujours présent : la protection CSRF du serveur refusait les DELETE/POST sans corps (« Requête refusée »)
      headers: { 'x-requested-with': 'hs', ...(!form && body !== undefined ? { 'content-type': 'application/json' } : {}) },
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

// Zone de signature manuscrite (doigt, stylet, souris). Retourne { el, isEmpty, toDataURL, clear }.
export function sigPad() {
  const cv = h('canvas', { class: 'sigpad' }), ctx = cv.getContext('2d');
  let drawing = false, empty = true, last = null;
  const fit = () => { const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1; if (!r.width) return; cv.width = r.width * d; cv.height = r.height * d; ctx.setTransform(d, 0, 0, d, 0, 0); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#13235b'; };
  const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, p: e.pressure || 0.5 }; };
  cv.addEventListener('pointerdown', (e) => { if (cv.width === 0) fit(); drawing = true; last = pos(e); cv.setPointerCapture(e.pointerId); e.preventDefault(); });
  cv.addEventListener('pointermove', (e) => {
    if (!drawing) return; const p = pos(e);
    ctx.lineWidth = 1.4 + (e.pointerType === 'pen' ? p.p * 2.6 : 1.4);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.quadraticCurveTo(last.x, last.y, (last.x + p.x) / 2, (last.y + p.y) / 2); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; empty = false; e.preventDefault();
  });
  const up = () => { drawing = false; };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  setTimeout(fit, 30);
  const clear = () => { ctx.clearRect(0, 0, cv.width, cv.height); empty = true; };
  const el = h('div', { class: 'sigwrap' }, cv, h('div', { class: 'row', style: { marginTop: '4px' } }, h('span', { class: 'muted small' }, 'Signe dans le cadre (doigt, stylet ou souris)'), h('span', { class: 'spacer' }), h('button', { class: 'btn small ghost', onclick: (e) => { e.preventDefault(); clear(); } }, 'Effacer')));
  // Image recadrée sur le tracé (sinon la signature ressort minuscule dans le document)
  const cropped = () => {
    const { width: W, height: H } = cv, d = ctx.getImageData(0, 0, W, H).data;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) return cv.toDataURL('image/png');
    const m = Math.round(4 * (window.devicePixelRatio || 1)); x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(W - 1, x1 + m); y1 = Math.min(H - 1, y1 + m);
    const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(cv, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  };
  return { el, clear, isEmpty: () => empty, toDataURL: cropped };
}
// Fenêtre de signature : retourne l'image PNG (data URL) ou null.
export async function askSignature(title, intro) {
  const pad = sigPad();
  return modal(title, h('div', {}, intro ? h('p', { class: 'muted', style: { marginTop: 0 } }, intro) : null, pad.el, h('p', { class: 'muted small' }, `Signataire : ${state.me.name}`)),
    [{ label: 'Annuler' }, { label: '✍ Signer', class: 'primary', onclick: () => { if (pad.isEmpty()) { toast('Signe dans le cadre', 'bad'); return false; } return pad.toDataURL(); } }]);
}

export const isPhone = () => window.matchMedia('(max-width:760px)').matches;
