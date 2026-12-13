// src/engine/combat.js — weapons and heavy hits (plan 05 sections 5.7 and 5.8).
//
// Slice 7 holds applyHeavyHit only (obstacle hits); weapons, projectiles and grants arrive with slice 9.
// Module wiring (05 section 5.9): applyHeavyHit reaches wreck() through its race argument, so the engine has no cycles.

import { RACE_EVENTS } from '../contracts.js';
import { resetFlow, enterLimp } from './flowEnergy.js';
import { TUNING } from './tuning.js';

const H = TUNING.hit, EV = RACE_EVENTS;

/**
 * A heavy hit from an obstacle kind or a weapon id. Invulnerability, the Aegis shield and Limp Mode decide what it does
 * (01 item E1): the hit that empties the Capacitor cannot also wreck, a second hit within 0.9 s is ignored, a shield
 * blocks either, and a hit in Limp Mode wrecks.
 */
export function applyHeavyHit(race, racer, kind, attackerId = -1) {
  const env = race.env, aux = race.aux[racer.id];
  if (racer.respawnTimer > 0 || racer.finished || racer.invulnTimer > 0) return;
  if (racer.aegisTimer > 0) {
    racer.aegisTimer = Math.max(0, racer.aegisTimer - H.SHIELD_BLOCK_COST); racer.invulnTimer = H.SHIELD_BLOCK_IFRAMES;
    env.emit(EV.SHIELD_BLOCK, racer.id, 0, kind, attackerId);
    return;
  }
  if (racer.isLimpMode) { race.wreck(racer, 'limp_hit', attackerId); return; }
  const k = H.BY_KIND[kind];
  racer.capacitor = Math.max(0, racer.capacitor - k.drain);
  racer.speed *= k.speed;
  racer.stunTimer = Math.max(racer.stunTimer, k.stun);
  if (kind === 'SHOCK_MINE') {
    racer.empTimer = H.MINE_EMP;
    if (racer.isOverdrive) { racer.isOverdrive = false; env.emit(EV.OVERDRIVE_OFF, racer.id, 0, '', -1); }
    aux.overdriveLatch = true;
  }
  racer.invulnTimer = H.IFRAMES;
  resetFlow(racer, env);
  if (racer.driftDir !== 0) { racer.driftDir = 0; racer.driftCharge = 0; racer.driftTier = 0; env.emit(EV.DRIFT_CANCEL, racer.id, 0, '', -1); }
  env.emit(EV.HIT, racer.id, k.drain, kind, attackerId);
  if (racer.capacitor <= 0) enterLimp(racer, aux, env);
}
