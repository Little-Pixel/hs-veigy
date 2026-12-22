// Tâches planifiées : vérifiées chaque minute (relances staff, génération des contrôles).
import { staffTick } from './staff.js';
import { controlsTick } from './controls.js';
import { audit } from './db.js';

let busy = false;
async function tick() {
  if (busy) return; busy = true;
  try { await controlsTick(); } catch (e) { audit(null, 'erreur tâche contrôles', { error: e.message }); }
  try { await staffTick(); } catch (e) { audit(null, 'erreur tâche relances', { error: e.message }); }
  busy = false;
}
export function startJobs() { setTimeout(tick, 15000); setInterval(tick, 60000); }
