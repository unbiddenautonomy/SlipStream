// src/engine/combat.js — weapons and heavy hits (plan 05 sections 5.7, 5.8 and 5.10; 01 items E1 to E5).
//
// Active only in Combat mode: in Speed mode no weapon is ever granted and `fire` and `absorb` do nothing.
// createCombat(race) gives the race its fixed pool of 24 projectile records (race.projectiles, read-only for rendering)
// and its grant stream; race.js calls step() once per step after the obstacle rows (05 section 5.9, step 8) and hands
// grant() to flowEnergy through env.grantWeapon. Module wiring (07 section 7.1, rule 7): applyHeavyHit reaches wreck()
// through its race argument, so the engine has no cycles. Nothing here allocates in the fixed step.

import { RACE_EVENTS, WEAPONS } from '../contracts.js';
import { mulberry32, hash32, weightedIndex, clamp } from './prng.js';
import { frameIdx, sample } from './carPhysics.js';
import { nextRowAfter, rowAfter, blockedIntervals } from './obstacles.js';
import { resetFlow, enterLimp, onRoad } from './flowEnergy.js';
import { TUNING } from './tuning.js';

const H = TUNING.hit, CB = TUNING.combat, E = TUNING.energy, C = TUNING.car, EV = RACE_EVENTS;
const BOLT = CB.BOLT, SEEKER = CB.SEEKER, MINE = CB.MINE;
/** Seed stream of the weapon grants (the plan names `grantRng` but not its seed). */
const GRANT_STREAM = 0x4752414e;

// ------------------------------------------------------------------------------------------------ heavy hits (05 §5.7)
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

// ------------------------------------------------------------------------------------------------ setup
const newProjectile = () => ({
  active: false, kind: '', ownerId: -1, s: 0, x: 0, speed: 0, life: 0, armTimer: 0, targetId: -1, branch: 0, ownerImmune: 0,
  nextRowK: -1, nextRowS: Infinity, born: 0,
});

/** The race's projectile pool and grant stream. Called once by createRace. */
export function createCombat(race) {
  const seed = race.track.recipe ? race.track.recipe.seed : 0;
  race.projectiles = [];
  for (let i = 0; i < CB.POOL; i++) race.projectiles.push(newProjectile());
  race.combat = { grantRng: mulberry32(hash32(seed, race.config.raceSeed, GRANT_STREAM)), born: 0 };
}

/** Grant row for a rank 1..8. */
export const grantWeights = (rank) => CB.GRANT[CB.GRANT_RANK_ROW[clamp(rank, 1, CB.GRANT_RANK_ROW.length - 1)]];

/** A weapon pad in Combat mode (through env.grantWeapon): a rank-weighted draw. */
export function grant(race, state) {
  state.heldWeapon = WEAPONS[weightedIndex(race.combat.grantRng, grantWeights(state.rank))];
  race.env.emit(EV.WEAPON_PICKUP, state.id, 0, state.heldWeapon, -1);
}

// ------------------------------------------------------------------------------------------------ helpers
/** Signed distance along the loop from arc position a to arc position b, in (-L/2, L/2]; positive when b is ahead. */
function along(L, a, b) { let d = (((b - a) % L) + L) % L; if (d > L / 2) d -= L; return d; }

/** A free pool slot, else the oldest active mine (recycled), else null. */
function slot(race) {
  const pool = race.projectiles;
  for (let i = 0; i < pool.length; i++) if (!pool[i].active) return pool[i];
  let oldest = null;
  for (let i = 0; i < pool.length; i++) { const p = pool[i]; if (p.kind === 'SHOCK_MINE' && (!oldest || p.born < oldest.born)) oldest = p; }
  return oldest;
}

function spawn(race, p, kind, ownerId, s, x, speed, life) {
  p.active = true; p.kind = kind; p.ownerId = ownerId; p.s = s; p.x = x; p.speed = speed; p.life = life;
  p.armTimer = 0; p.targetId = -1; p.branch = race.racers[ownerId].branch; p.ownerImmune = 0;
  p.nextRowK = -1; p.nextRowS = Infinity; p.born = ++race.combat.born;
}

/** Nearest in-play, unfinished racer with 0 < ahead <= range, or -1. */
export function seekerTarget(race, id, range = SEEKER.RANGE) {
  const { racers, aux } = race, L = race.tk.L, s = aux[id].s;
  let best = -1, dBest = Infinity;
  for (let j = 0; j < racers.length; j++) {
    const o = racers[j];
    if (j === id || o.respawnTimer > 0 || o.finished || o.isGhost) continue;
    const d = (((aux[j].s - s) % L) + L) % L;
    if (d > 0 && d <= range && d < dBest) { best = j; dBest = d; }
  }
  return best;
}

/** Use the held weapon (05 section 5.8, `fire`). Returns false, and keeps the weapon, when it cannot be used now. */
export function fire(race, racer) {
  const w = racer.heldWeapon, a = race.aux[racer.id];
  if (!w) return false;
  if (w === 'AEGIS_SHIELD') {
    racer.aegisTimer = CB.AEGIS_TIME;
  } else {
    if (w === 'SHOCK_MINE' && !onRoad(racer, a)) return false;        // not in a ramp jump or a fall
    const p = slot(race);
    if (!p) return false;                                              // the pool is full of bolts and seekers
    if (w === 'PLASMA_BOLT') spawn(race, p, w, racer.id, a.s + BOLT.SPAWN, racer.x, racer.speed + BOLT.SPEED, BOLT.LIFE);
    else if (w === 'SEEKER_MISSILE') { spawn(race, p, w, racer.id, a.s + SEEKER.SPAWN, racer.x, racer.speed + SEEKER.SPEED, SEEKER.LIFE); p.targetId = seekerTarget(race, racer.id); }
    else { spawn(race, p, w, racer.id, a.s - MINE.DROP, racer.x, 0, MINE.LIFE); p.armTimer = MINE.ARM; p.ownerImmune = MINE.OWNER_IMMUNE; }
    if (w !== 'SHOCK_MINE') { const r = nextRowAfter(race.tk, p.s); p.nextRowK = r.k; p.nextRowS = r.s; }
  }
  racer.heldWeapon = null;
  race.env.emit(EV.WEAPON_FIRE, racer.id, 0, w, -1);
  return true;
}

/** The lateral limits of a car of half-width 0.3, with branch selection on entering a split (05 section 5.3 step 11). */
function keepOnRoad(tk, p) {
  const q = p.s / tk.ds, f = tk.track.frames[frameIdx(tk, p.s)];
  const W = sample(tk.W, q), extra = sample(tk.extra, q), lift = sample(tk.lift, q), half = CB.PROJECTILE_HALF;
  const splitActive = f.profileType === 'split' && (extra > C.SPLIT_ACTIVE || lift > C.SPLIT_ACTIVE);
  if (splitActive) { if (p.branch === 0) p.branch = p.x >= 0 ? 1 : -1; } else p.branch = 0;
  let lo, hi;
  if (splitActive) {
    const inner = extra + half * Math.min(1, Math.max(extra, lift) / C.SPLIT_EASE), outer = W / 2 + extra - half;
    if (p.branch > 0) { lo = inner; hi = outer; } else { lo = -outer; hi = -inner; }
  } else { hi = W / 2 - half; lo = -hi; }
  if (p.x < lo) p.x = lo; else if (p.x > hi) p.x = hi;
}

const iv = [0, 0, 0, 0];
/** The obstacle of a row that blocks a line of half-width `half` at x and time, or null (the car's row test, 05 §5.6). */
export function rowBlocker(row, x, time, half) {
  for (let d = 0; d < row.byLane.length; d++) {
    const def = row.byLane[d], m = blockedIntervals(def, row.W, time, iv);
    for (let k = 0; k < m; k++) if (x + half > iv[2 * k] && x - half < iv[2 * k + 1]) return def;
  }
  return null;
}

/** Distance behind racer `id` of the nearest seeker targeting it, or Infinity (the HUD warning and the AI's Aegis). */
export function threatDistance(race, id) {
  if (!race.projectiles) return Infinity;
  const L = race.tk.L, s = race.aux[id].s;
  let best = Infinity;
  for (const p of race.projectiles) {
    if (!p.active || p.kind !== 'SEEKER_MISSILE' || p.targetId !== id) continue;
    const d = (((s - p.s) % L) + L) % L;
    if (d < best) best = d;
  }
  return best;
}

// ------------------------------------------------------------------------------------------------ the step (05 §5.8)
export function step(race, inputs, dt) {
  const { racers, aux, env, tk } = race, n = racers.length, L = tk.L, time = env.time;
  // 1. shields run down
  for (let i = 0; i < n; i++) { const r = racers[i]; if (r.respawnTimer === 0 && !r.isGhost) r.aegisTimer = Math.max(0, r.aegisTimer - dt); }
  // 2. fire wins over absorb
  for (let i = 0; i < n; i++) {
    const r = racers[i], inp = inputs[i];
    if (r.respawnTimer > 0 || r.finished || r.isGhost || !r.heldWeapon) continue;
    if (inp.fire) fire(race, r);
    else if (inp.absorb) {
      const w = r.heldWeapon;
      r.capacitor = Math.min(aux[i].spec.capacitorMax, r.capacitor + E.ABSORB_GAIN);
      r.heldWeapon = null;
      env.emit(EV.ABSORB, i, E.ABSORB_GAIN, w, -1);
    }
  }
  // 3. projectiles, in pool order
  const pool = race.projectiles;
  for (let k = 0; k < pool.length; k++) {
    const p = pool[k];
    if (!p.active) continue;
    p.life -= dt;
    if (p.life <= 0) { p.active = false; continue; }
    if (p.kind === 'SHOCK_MINE') {
      p.armTimer = Math.max(0, p.armTimer - dt); p.ownerImmune = Math.max(0, p.ownerImmune - dt);
    } else {
      p.s += p.speed * dt;
      if (p.kind === 'SEEKER_MISSILE' && p.targetId >= 0) {
        const t = racers[p.targetId];
        if (t.respawnTimer === 0) p.x += clamp(t.x - p.x, -SEEKER.HOMING * dt, SEEKER.HOMING * dt);
      }
    }
    keepOnRoad(tk, p);
    // obstacle rows stop bolts and seekers, before any racer is tested
    if (p.kind !== 'SHOCK_MINE' && p.nextRowK >= 0 && p.s >= p.nextRowS) {
      const row = tk.rows[p.nextRowK];
      const nx = rowAfter(tk, p.nextRowK, p.nextRowS); p.nextRowK = nx.k; p.nextRowS = nx.s;
      const block = rowBlocker(row, p.x, time, CB.BLOCK_HALF);
      if (block) { env.emit(EV.PROJECTILE_BLOCK, p.ownerId, block.id, p.kind, -1); p.active = false; continue; }
    }
    // racers
    const reachAlong = p.kind === 'PLASMA_BOLT' ? BOLT.HIT_ALONG + p.speed * dt : p.kind === 'SEEKER_MISSILE' ? SEEKER.HIT_ALONG : MINE.HIT_ALONG;
    const reachAcross = p.kind === 'PLASMA_BOLT' ? BOLT.HIT_ACROSS : p.kind === 'SEEKER_MISSILE' ? SEEKER.HIT_ACROSS : MINE.HIT_ACROSS;
    if (p.kind === 'SHOCK_MINE' && p.armTimer > 0) continue;
    for (let i = 0; i < n; i++) {
      const r = racers[i];
      if (r.respawnTimer > 0 || r.finished || r.isGhost) continue;
      if (i === p.ownerId && (p.kind !== 'SHOCK_MINE' || p.ownerImmune > 0)) continue;
      if (p.branch && r.branch && p.branch !== r.branch) continue;
      if (Math.abs(along(L, p.s, aux[i].s)) < reachAlong && Math.abs(r.x - p.x) < reachAcross) {
        applyHeavyHit(race, r, p.kind, p.ownerId);
        p.active = false;
        break;
      }
    }
  }
}
