// src/render/contactFx.js — what a contact and its marks look like (contact pass): sparks and dust from the very point
// two bodies met at, sparks between cars that slide along each other, tyre smoke of a spin, the smoke and the sparks a damaged
// car trails. Cars only. Everything is read from the public race state; how strong it looks is hitFeel's `force`.
//
// createContactFx({ track, prep, def, ships, spray, quality })
//   -> { group, setLook(def), setQuality(profile), setReducedMotion(on), onContact(feel), update(race, view, dt), dispose() }
//   spray(p, d, up, v, count, hex, size)   sparks out of the pool of combatVfx.js
import { Group, Vector3 } from 'three';
import { createTrackFrame } from '../contracts.js';
import { mulberry32 } from '../engine/prng.js';
import { contactOffset } from './roadProfile.js';
import { WHEELS } from './shipRig.js';
import { createSmoke } from './smoke.js';

export const CONTACT_FX = Object.freeze({
  range: 400, near: 150,                          // m from the player: sparks, smoke
  height: 0.45, metal: 0xffbf78,                  // m above the road; the colour of hot metal
  // sparks by kind: [with the lightest contact, with the hardest]
  sparks: Object.freeze({ scrape: [3, 10], knock: [6, 22], crunch: [18, 44], smash: [4, 14], zap: [10, 18] }),
  size: [0.45, 1], spread: 1.6,                   // of a spark, by force; metres of the face they come from at full force
  rub: { rate: 26, speed: 2, full: 14 },          // bursts a second while two cars slide along each other at `speed` m/s or more
  crunch: Object.freeze({ puffs: 8, size: [0.7, 3.2], life: 1.4, alpha: 0.7, shade: 0.45 }),
  smash: Object.freeze({ puffs: 9, size: [0.7, 3.4], life: 0.95, alpha: 0.6, shade: 1 }),
  spin: Object.freeze({ rate: 48, size: [0.6, 2.8], life: 0.8, alpha: 0.42, shade: 1, keep: 0.85 }),
  // racer.damage: from `from` on the car trails smoke, `rate` puffs a second (light, worst); from `sparksFrom` it drags sparks
  damage: Object.freeze({ from: 0.3, rate: [14, 32], size: [0.35, 1.5], life: 0.6, alpha: 0.6, shade: 0.5, drag: 0.5, keep: 0.95, sparksFrom: 0.6, sparkRate: 7 }),
});
const RING = 16, FRESH = 0.05;                    // s: a rub this old still goes on
const wrap01 = (v) => v - Math.floor(v), lerp = (a, b, k) => a + (b - a) * k;

export function createContactFx({ track, prep, def, ships, spray, quality }) {
  const F = CONTACT_FX, L = track.length, group = new Group(), rng = mulberry32(0x3c17ac75);
  group.name = 'contactFx';
  const smoke = createSmoke({ parent: group, def });
  let palette = def.palette, share = quality.id === 'LOW' ? 0.6 : 1, reduced = false, race = null;
  const ring = Array.from({ length: RING }, () => ({ id: 0, kind: '', force: 0, s: 0, x: 0, ns: 0, nx: 0 }));
  let head = 0, waiting = 0;
  const rubAcc = new Float32Array(8), spinAcc = new Float32Array(8), hurtAcc = new Float32Array(8), dragAcc = new Float32Array(8);
  const f = createTrackFrame(), P = new Vector3(), Q = new Vector3(), D = new Vector3(), V = new Vector3(), U = new Vector3();
  const mix = (range, k) => Math.round(lerp(range[0], range[1], k));

  /** The point (s, x) just above the road, with the frame there in `f` and the road's up in U. */
  function at(s, x, y = 0) {
    const t = wrap01(s / L);
    track.getFrameAt(t, f); track.trackToWorld(t, x, contactOffset(track, prep, t, x, 0.9) + F.height + y, P); U.copy(f.normal);
  }
  /** Metres along the lap from the player. */
  function away(r, player) { const d = Math.abs(r.t - player.t); return Math.min(d, 1 - d) * L; }
  /** Puffs about P that go along the road at `speed` and away to all sides. */
  function puffs(o, speed, force) {
    const n = Math.max(1, Math.round(o.puffs * share * (0.4 + 0.6 * force) * (reduced ? 0.6 : 1)));
    for (let k = 0; k < n; k++) {
      Q.copy(P).addScaledVector(f.binormal, (rng() - 0.5) * 2.2).addScaledVector(U, rng() * 0.8 - 0.2);
      V.copy(f.binormal).multiplyScalar((rng() - 0.5) * 7).addScaledVector(f.tangent, speed + (rng() - 0.5) * 7).addScaledVector(U, rng() * 2);
      smoke.puff(Q, V, U, o);
    }
  }

  function show(c, r, player) {
    const d = away(r, player);
    if (d > F.range) return;
    at(c.s, c.x, r.y);
    // away from what it hit, and up
    D.copy(U).multiplyScalar(0.6).addScaledVector(f.tangent, 0.8 * c.ns).addScaledVector(f.binormal, 0.8 * c.nx).normalize();
    V.copy(f.tangent).multiplyScalar(r.speed);
    // along the bent metal, not all out of one point
    const n = mix(F.sparks[c.kind], c.force), bursts = Math.min(4, Math.ceil(n / 6));
    for (let k = 0; k < bursts; k++) {
      const off = (rng() - 0.5) * F.spread * c.force;
      Q.copy(P).addScaledVector(f.tangent, -c.nx * off).addScaledVector(f.binormal, c.ns * off).addScaledVector(U, (rng() - 0.5) * 0.4);
      spray(Q, D, U, V, Math.ceil(n / bursts), c.kind === 'zap' ? palette.hazardGlow : F.metal, lerp(F.size[0], F.size[1], c.force));
    }
    if (d > F.near) return;
    if (c.kind === 'crunch') puffs(F.crunch, 0, c.force);
    else if (c.kind === 'smash') puffs(F.smash, 0.45 * r.speed, c.force);
  }

  /** How many times something that happens `rate` times a second happens in this frame. */
  function due(acc, id, rate, dt) { acc[id] += rate * dt; const n = Math.min(4, Math.floor(acc[id])); acc[id] -= Math.floor(acc[id]); return n; }

  function trail(id, r, hidden, dt) {
    const M = ships.getMatrix(id), H = F.damage, S = F.spin;
    if (!M || hidden) return;
    const e = M.elements;
    U.set(e[4], e[5], e[6]);
    if (r.spinTimer > 0 && !r.isAirborne) {
      track.getFrameAt(r.t, f); V.copy(f.tangent).multiplyScalar(S.keep * r.speed);
      for (let k = due(spinAcc, id, S.rate * share, dt); k > 0; k--) { const w = WHEELS[Math.floor(rng() * 4)]; smoke.puff(P.set(w[0], -0.1, w[1]).applyMatrix4(M), V, U, S); }
    }
    if (r.damage > H.from) {
      const k = (r.damage - H.from) / (1 - H.from);
      V.set(-e[8], -e[9], -e[10]).multiplyScalar(H.keep * r.speed);
      for (let n = due(hurtAcc, id, lerp(H.rate[0], H.rate[1], k), dt); n > 0; n--) smoke.puff(P.set((rng() - 0.5) * 0.7, 0.45, 1.9).applyMatrix4(M), V, U, H);
      if (r.damage > H.sparksFrom && !r.isAirborne && r.speed > 20) for (let n = due(dragAcc, id, H.sparkRate, dt); n > 0; n--) {
        P.set(rng() < 0.5 ? -0.7 : 0.7, -0.28, 1.9).applyMatrix4(M); D.set(e[8], e[9], e[10]).addScaledVector(U, 0.4).normalize(); V.set(-e[8], -e[9], -e[10]).multiplyScalar(r.speed);
        spray(P, D, U, V, 3, F.metal, F.size[0]);
      }
    }
  }

  function reset() { waiting = 0; smoke.clear(); rubAcc.fill(0); spinAcc.fill(0); hurtAcc.fill(0); dragAcc.fill(0); }

  return {
    group,
    setLook(next) { palette = next.palette; smoke.setLook(next); },
    setQuality(profile) { share = profile.id === 'LOW' ? 0.6 : 1; },
    setReducedMotion(on) { reduced = !!on; },
    /** Copies the contact; update shows it when the cars stand where the frame draws them. */
    onContact(feel) { Object.assign(ring[head], feel); head = (head + 1) % RING; if (waiting < RING) waiting++; },
    update(r, view, dt) {
      if (r !== race) { race = r; if (!waiting || !r) reset(); }
      if (!race || race.jetRace) { smoke.update(dt); return; }
      const racers = race.racers, player = racers[0];
      for (; waiting > 0; waiting--) { const c = ring[(head - waiting + RING) % RING]; show(c, racers[c.id], player); }
      for (let id = 0; id < racers.length && id < 8; id++) {
        const c = racers[id], rub = race.rub[id];
        if (c.respawnTimer > 0) continue;
        const d = away(c, player);
        // of the two cars that rub, one makes the sparks: the one on the right
        if (rub.nx > 0 && race.time - rub.time < FRESH && rub.speed > F.rub.speed && d < F.range) {
          for (let n = due(rubAcc, id, F.rub.rate, dt); n > 0; n--) {
            at(rub.s, rub.x); D.copy(U).multiplyScalar(0.7).addScaledVector(f.tangent, -0.7).normalize(); V.copy(f.tangent).multiplyScalar(c.speed);
            spray(P, D, U, V, rub.speed > F.rub.full ? 4 : 2, F.metal, F.size[0]);
          }
        }
        if (d < F.near) trail(id, c, id === 0 && view && view.hidePlayer, dt);
      }
      smoke.update(dt);
    },
    get stats() { return { puffs: smoke.active }; },
    dispose() { smoke.dispose(); group.removeFromParent(); },
  };
}
