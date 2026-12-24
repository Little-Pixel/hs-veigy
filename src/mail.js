// Envoi d'e-mails (SMTP, ex. Brevo). Le mot de passe SMTP n'est jamais renvoyé au navigateur.
import nodemailer from 'nodemailer';
import fs from 'node:fs';
import path from 'node:path';
import { db, meta, setMeta } from './db.js';

export const MAIL_KEYS = ['smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'mail_from', 'mail_to', 'club_name', 'reply_to'];
export function mailSettings({ withSecret = false } = {}) {
  const s = Object.fromEntries(MAIL_KEYS.map((k) => [k, meta(k)]));
  s.club_name ||= 'David Lloyd Veigy';
  if (!withSecret) { s.has_pass = !!s.smtp_pass; delete s.smtp_pass; }
  return s;
}
export function saveMailSettings(b) {
  for (const k of MAIL_KEYS) {
    if (!(k in b)) continue;
    if (k === 'smtp_pass' && !b[k]) continue; // vide = inchangé
    setMeta(k, String(b[k] ?? '').trim().slice(0, 500));
  }
}
export const emailOk = (x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x);
export const splitEmails = (s) => String(s || '').split(/[,;\s]+/).map((x) => x.trim()).filter(emailOk);
export const adminRecipients = () => splitEmails(meta('mail_to'));
// Adresse où arrivent les réponses (l'expéditeur Brevo ne reçoit rien) : réglage dédié, sinon 1re adresse admin
export const replyAddress = () => splitEmails(meta('reply_to'))[0] || adminRecipients()[0] || '';
export const mailReady = () => !!meta('smtp_host') || !!process.env.SMTP_DEBUG_DIR;

export async function sendMail({ subject, html, attachments = [], kind = 'manuel', ref = '', to, cc = [], replyTo }) {
  const s = mailSettings({ withSecret: true });
  replyTo = replyTo || replyAddress() || undefined;
  const dest = (to && to.length ? to : adminRecipients());
  const ccs = cc.filter((x) => !dest.includes(x));
  if (!dest.length) throw new Error('Aucun destinataire (Réglages › E-mail).');
  const log = (ok, detail) => db.prepare('INSERT INTO mail_log (at, kind, ref, recipients, ok, detail) VALUES (?,?,?,?,?,?)')
    .run(new Date().toISOString(), kind, ref, [...dest, ...ccs.map((c) => `cc:${c}`)].join(', '), ok ? 1 : 0, String(detail).slice(0, 300));
  // Mode test : les e-mails sont écrits dans un dossier au lieu d'être envoyés.
  if (process.env.SMTP_DEBUG_DIR) {
    const tr = nodemailer.createTransport({ streamTransport: true, buffer: true });
    const info = await tr.sendMail({ from: s.mail_from || 'test@local', to: dest.join(', '), cc: ccs.join(', ') || undefined, replyTo, subject, html, attachments });
    fs.mkdirSync(process.env.SMTP_DEBUG_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.SMTP_DEBUG_DIR, `${Date.now()}-${kind}.eml`), info.message);
    log(true, subject); return;
  }
  if (!s.smtp_host) throw new Error('E-mail non configuré (Réglages › E-mail).');
  const port = Number(s.smtp_port || 587);
  const tr = nodemailer.createTransport({ host: s.smtp_host, port, secure: port === 465, auth: s.smtp_user ? { user: s.smtp_user, pass: s.smtp_pass } : undefined, connectionTimeout: 20000 });
  try {
    await tr.sendMail({ from: s.mail_from || s.smtp_user, to: dest.join(', '), cc: ccs.join(', ') || undefined, replyTo, subject, html, attachments });
    log(true, subject);
  } catch (e) {
    log(false, e.message);
    throw new Error(`Envoi impossible : ${e.message}`);
  }
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function wrapHtml(title, body) {
  const club = esc(mailSettings().club_name);
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1b2420;max-width:720px">
<div style="background:#2f6b4f;color:#fff;padding:12px 16px;border-radius:8px 8px 0 0"><b>Registre H&amp;S</b> · ${club}</div>
<div style="border:1px solid #dde1d8;border-top:0;padding:16px;border-radius:0 0 8px 8px"><h2 style="margin:0 0 12px;font-size:18px">${esc(title)}</h2>${body}
<p style="color:#8a948d;font-size:12px;margin-top:20px">Envoi automatique — Registre H&amp;S ${club}.</p></div></div>`;
}
