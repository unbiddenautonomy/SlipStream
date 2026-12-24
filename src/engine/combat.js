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
import { nextRowAfter, rowAfter, standingIntervals } from './obstacles.js';
import { resetFlow, enterLimp, onRoad } from './flowEnergy.js';
import { jetRowHit, jetHazardHit } from './jetElements.js';
import { deckHeight } from './jetPhysics.js';
import { impactDamage, impactSpeed } from './impact.js';
import { TUNING } from './tuning.js';

const H = TUNING.hit, CB = TUNING.combat, E = TUNING.energy, C = TUNING.car, EV = RACE_EVENTS;
const BOLT = CB.BOLT, SEEKER = CB.SEEKER, MINE = CB.MINE;
const J = TUNING.jet, COS_SEEKER = Math.cos(J.SEEKER_CONE), COS_AIM = Math.cos(J.AIM_CONE);
/** Seed stream of the weapon grants (the plan names `grantRng` but not its seed). */
const GRANT_STREAM = 0x4752414e;

// ------------------------------------------------------------------------------------------------ heavy hits (05 §5.7)
/** What applyHeavyHit did: the racer was out of play, protected by its 0.9 s after a hit, shielded, wrecked or hit. */
export const HEAVY = Object.freeze({ OUT: 0, IGNORED: 1, BLOCKED: 2, WRECKED: 3, LANDED: 4 });
/**
 * A heavy hit from an obstacle kind or a weapon id. Invulnerability, the Aegis shield and Limp Mode decide what it does
 * (01 item E1): the hit that empties the Capacitor cannot also wreck, a second hit within 0.9 s is ignored, a shield
 * blocks either, and a hit in Limp Mode wrecks.
 */
export function applyHeavyHit(race, racer, kind, attackerId = -1, keep = -1, square = 1) {
  const env = race.env, aux = race.aux[racer.id];
  if (racer.respawnTimer > 0 || racer.finished) return HEAVY.OUT;
  if (racer.invulnTimer > 0) return HEAVY.IGNORED;
  if (racer.aegisTimer > 0) {
    racer.aegisTimer = Math.max(0, racer.aegisTimer - H.SHIELD_BLOCK_COST); racer.invulnTimer = H.SHIELD_BLOCK_IFRAMES;
    env.emit(EV.SHIELD_BLOCK, racer.id, 0, kind, attackerId);
    return HEAVY.BLOCKED;
  }
  if (racer.isLimpMode) { race.wreck(racer, 'limp_hit', attackerId); return HEAVY.WRECKED; }
  const k = H.BY_KIND[kind], tough = aux.jet ? 1 : H.DURABILITY, drain = k.drain / tough;
  racer.capacitor = Math.max(0, racer.capacitor - drain);
  // a car on an obstacle row brings the share of its speed it keeps (engine/impact.js); every other hit uses the kind's
  if (keep >= 0) racer.speed = impactSpeed(racer.speed, keep); else racer.speed *= k.speed;
  racer.damage = Math.min(1, racer.damage + impactDamage(kind, square) / tough); aux.sinceHit = 0;
  racer.stunTimer = Math.max(racer.stunTimer, k.stun);
  if (kind === 'SHOCK_MINE') {
    racer.empTimer = H.MINE_EMP;
    if (racer.isOverdrive) { racer.isOverdrive = false; env.emit(EV.OVERDRIVE_OFF, racer.id, 0, '', -1); }
    aux.overdriveLatch = true;
  }
  racer.invulnTimer = H.IFRAMES;
  resetFlow(racer, env);
  if (racer.driftDir !== 0) { racer.driftDir = 0; racer.driftCharge = 0; racer.driftTier = 0; env.emit(EV.DRIFT_CANCEL, racer.id, 0, '', -1); }
  env.emit(EV.HIT, racer.id, drain, kind, attackerId);
  if (racer.capacitor <= 0) enterLimp(racer, aux, env);
  return HEAVY.LANDED;
}

// ------------------------------------------------------------------------------------------------ setup
const newProjectile = () => ({
  active: false, kind: '', ownerId: -1, s: 0, x: 0, speed: 0, life: 0, armTimer: 0, targetId: -1, branch: 0, ownerImmune: 0,
  nextRowK: -1, nextRowS: Infinity, born: 0,
  // contract set 5, jet races only (0 in a car race): height above the centreline, sideways and vertical speed, and the
  // next plane of the air
  y: 0, vx: 0, vy: 0, nextPlaneK: -1, nextPlaneS: Infinity,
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
  p.y = 0; p.vx = 0; p.vy = 0; p.nextPlaneK = -1; p.nextPlaneS = Infinity;
}

/**
 * Jet races: the in-play, unfinished racer nearest ahead of racer `id` within `range` metres and inside the cone
 * around its flight direction whose half-angle has the cosine `cosCone`, or -1. Track space: the vector to a rival is
 * (arc distance ahead, dx, dy), the flight direction is (cos g cos psi, cos g sin psi, sin g).
 */
export function jetAim(race, id, range, cosCone) {
  const { racers, aux } = race, L = race.tk.L, c = racers[id], a = aux[id];
  const cg = Math.cos(a.jet.gamma), ns = cg * Math.cos(a.psiV), nx = cg * Math.sin(a.psiV), ny = Math.sin(a.jet.gamma);
  let best = -1, dBest = Infinity;
  for (let j = 0; j < racers.length; j++) {
    const o = racers[j];
    if (j === id || o.respawnTimer > 0 || o.finished || o.isGhost) continue;
    const d = (((aux[j].s - a.s) % L) + L) % L;
    if (!(d > 0 && d <= range && d < dBest)) continue;
    const dx = o.x - c.x, dy = o.y - c.y;
    if (d * ns + dx * nx + dy * ny >= cosCone * Math.sqrt(d * d + dx * dx + dy * dy)) { best = j; dBest = d; }
  }
  return best;
}

/** Jet races: give a fresh projectile its height and, for a bolt, its direction (along the nose, or at an aimed rival). */
function launchJet(race, p, racer) {
  p.y = racer.y;
  if (p.kind === 'SHOCK_MINE') return;                                 // a mine hangs where it was dropped
  const r = nextRowAfter(race.jetElements.cursor, p.s); p.nextPlaneK = r.k; p.nextPlaneS = r.s;
  if (p.kind !== 'PLASMA_BOLT') return;
  const k = p.speed / Math.max(racer.speed, 1);
  p.vx = racer.vx * k; p.vy = racer.vy * k;
  const t = jetAim(race, racer.id, J.AIM_RANGE, COS_AIM);
  if (t >= 0) {
    const o = race.racers[t], d = along(race.tk.L, p.s, race.aux[t].s);
    if (d > 1) { const tHit = d / Math.max(p.speed - o.speed, 10); p.vx = (o.x + o.vx * tHit - p.x) / tHit; p.vy = (o.y + o.vy * tHit - p.y) / tHit; }
  }
}

/** Nearest in-play, unfinished racer with 0 < ahead <= range, or -1. A jet race: within SEEKER_RANGE and SEEKER_CONE. */
export function seekerTarget(race, id, range = SEEKER.RANGE) {
  if (race.jetRace) return jetAim(race, id, J.SEEKER_RANGE, COS_SEEKER);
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
    if (w === 'SHOCK_MINE' && !a.jet && !onRoad(racer, a)) return false;   // a car: not in a ramp jump or a fall
    const p = slot(race);
    if (!p) return false;                                              // the pool is full of bolts and seekers
    if (w === 'PLASMA_BOLT') spawn(race, p, w, racer.id, a.s + BOLT.SPAWN, racer.x, racer.speed + BOLT.SPEED, BOLT.LIFE);
    else if (w === 'SEEKER_MISSILE') { spawn(race, p, w, racer.id, a.s + SEEKER.SPAWN, racer.x, racer.speed + SEEKER.SPEED, SEEKER.LIFE); p.targetId = seekerTarget(race, racer.id); }
    else { spawn(race, p, w, racer.id, a.s - MINE.DROP, racer.x, 0, MINE.LIFE); p.armTimer = MINE.ARM; p.ownerImmune = MINE.OWNER_IMMUNE; }
    if (w !== 'SHOCK_MINE') { const r = nextRowAfter(race.tk, p.s); p.nextRowK = r.k; p.nextRowS = r.s; }
    if (race.jetRace) launchJet(race, p, racer);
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

/**
 * Jet races: a projectile moves through the corridor. Returns false when it has left it (the deck, the canopy of a
 * tunnel, the side walls, the ceiling) and is spent.
 */
function keepInCorridor(tk, p) {
  const q = p.s / tk.ds, i = frameIdx(tk, p.s), f = tk.track.frames[i], jt = tk.jet;
  if (Math.abs(p.x) > sample(jt.xs, q) + J.SIDE_MARGIN || p.y > sample(jt.yh, q) + (J.HARD_UP - J.Y_MAX)) return false;
  if (f.isGap) return p.y > J.HARD_DOWN;
  return p.y - J.PROJ_HALF > deckHeight(f.profileType, sample(tk.W, q), sample(tk.blend, q), p.x, sample(tk.lift, q));
}
const NEAR = { d: 0, kind: '' };

const iv = [0, 0, 0, 0];
/** The obstacle of a row that blocks a line of half-width `half` at x and time, or null (the car's row test, 05 §5.6). */
export function rowBlocker(row, x, time, half, brokenUntil = null, panelsDown = null) {
  for (let d = 0; d < row.byLane.length; d++) {
    const def = row.byLane[d];
    const m = standingIntervals(def, row.W, time, brokenUntil, panelsDown, iv);      // barricades that are down block nothing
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
  const pool = race.projectiles, jetRace = race.jetRace, el = race.jetElements;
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
        if (t.respawnTimer === 0) {
          p.x += clamp(t.x - p.x, -SEEKER.HOMING * dt, SEEKER.HOMING * dt);
          if (jetRace) p.y += clamp(t.y - p.y, -SEEKER.HOMING * dt, SEEKER.HOMING * dt);
        }
      }
      if (jetRace) { p.x += p.vx * dt; p.y += p.vy * dt; }
    }
    if (!jetRace) keepOnRoad(tk, p);
    else if (p.kind !== 'SHOCK_MINE') {
      if (!keepInCorridor(tk, p)) { p.active = false; continue; }
      // a plane of the air stops a bolt or a seeker that flies into its hazard
      if (p.nextPlaneK >= 0 && p.s >= p.nextPlaneS) {
        const pl = el.planes[p.nextPlaneK];
        const nx = rowAfter(el.cursor, p.nextPlaneK, p.nextPlaneS); p.nextPlaneK = nx.k; p.nextPlaneS = nx.s;
        if (pl.hazard && jetHazardHit(pl.hazard, tk.jet.xs[pl.i], time, p.x, p.y, CB.BLOCK_HALF, J.PROJ_HALF, NEAR)) {
          env.emit(EV.PROJECTILE_BLOCK, p.ownerId, -1 - pl.hazard.id, p.kind, -1); p.active = false; continue;   // value < 0: aerial hazard -1 - value
        }
      }
    }
    // obstacle rows stop bolts and seekers, before any racer is tested
    if (p.kind !== 'SHOCK_MINE' && p.nextRowK >= 0 && p.s >= p.nextRowS) {
      const row = tk.rows[p.nextRowK];
      const nx = rowAfter(tk, p.nextRowK, p.nextRowS); p.nextRowK = nx.k; p.nextRowS = nx.s;
      const block = jetRace ? jetRowHit(row, time, p.x, p.y, CB.BLOCK_HALF, J.PROJ_HALF, NEAR) : rowBlocker(row, p.x, time, CB.BLOCK_HALF, race.brokenUntil, race.panelsDown);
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
      if (Math.abs(along(L, p.s, aux[i].s)) < reachAlong && Math.abs(r.x - p.x) < reachAcross && (!jetRace || Math.abs(r.y - p.y) < J.HIT_UP)) {
        // a jet in a barrel roll deflects bolts and seekers
        if (r.barrelTimer > 0 && p.kind !== 'SHOCK_MINE') env.emit(EV.DEFLECT, i, 0, p.kind, p.ownerId);
        else applyHeavyHit(race, r, p.kind, p.ownerId);
        p.active = false;
        break;
      }
    }
  }
}
