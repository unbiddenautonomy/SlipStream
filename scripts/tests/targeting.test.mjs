// The lock rule of the cockpit visor (Stage 2 prompt 6.12): seeker 320 m ahead with wrap, bolt 140 m within 1.5 m
// across, skipped racers, no weapon, and `out` reused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pickTarget, TARGETING } from '../../src/render/targeting.js';

const L = 1000;
const racer = (id, t, x = 0, extra = {}) => ({ id, isPlayer: id === 0, isGhost: false, finished: false, respawnTimer: 0, t, x, heldWeapon: null, ...extra });

test('targeting: constants match the HUD reticle', () => {
  assert.deepEqual({ ...TARGETING }, { seekerRange: 320, boltRange: 140, boltHalfWidth: 1.5 });
});

test('targeting: seeker locks the nearest racer ahead within 320 m, across the start line', () => {
  const me = racer(0, 0.9, 0, { heldWeapon: 'SEEKER_MISSILE' });
  const racers = [me, racer(1, 0.95, 6), racer(2, 0.05, 0), racer(3, 0.85, 0), racer(4, 0.25, 0)];
  const out = pickTarget(racers, me, L);
  assert.equal(out.id, 1); assert.equal(out.kind, 1); assert.ok(Math.abs(out.distance - 50) < 1e-6);
  racers[1].t = 0.5;                                     // 600 m ahead: out of range; next is racer 2 across the line
  pickTarget(racers, me, L, out);
  assert.equal(out.id, 2); assert.ok(Math.abs(out.distance - 150) < 1e-6);
  racers[2].t = 0.25;                                    // 350 m ahead: nothing left within 320 m (racer 3 is behind)
  pickTarget(racers, me, L, out);
  assert.equal(out.id, -1); assert.equal(out.kind, 0);
});

test('targeting: the seeker edge is 320 m (none at 321 m), and 0.99 -> 0.01 wraps', () => {
  const me = racer(0, 0, 0, { heldWeapon: 'SEEKER_MISSILE' });
  assert.equal(pickTarget([me, racer(1, 0.32)], me, L).id, 1);
  assert.equal(pickTarget([me, racer(1, 0.321)], me, L).id, -1);
  me.t = 0.99;
  const out = pickTarget([me, racer(1, 0.01)], me, L);
  assert.equal(out.id, 1); assert.ok(Math.abs(out.distance - 20) < 1e-6);
});

test('targeting: a bolt needs the racer within 140 m and 1.5 m across', () => {
  const me = racer(0, 0.1, 1, { heldWeapon: 'PLASMA_BOLT' });
  const racers = [me, racer(1, 0.12, 3), racer(2, 0.2, 2.5), racer(3, 0.3, 1)];
  const out = pickTarget(racers, me, L);
  assert.equal(out.id, 2); assert.equal(out.kind, 2);   // racer 1 is 2 m across, racer 3 is 200 m ahead
  racers[2].x = 2.6;
  assert.equal(pickTarget(racers, me, L, out).id, -1);
});

test('targeting: ghosts, finished and respawning racers are skipped; no weapon or a mine gives none', () => {
  const me = racer(0, 0, 0, { heldWeapon: 'SEEKER_MISSILE' });
  const racers = [me, racer(1, 0.01, 0, { isGhost: true }), racer(2, 0.02, 0, { finished: true }), racer(3, 0.03, 0, { respawnTimer: 1 }), racer(4, 0.04, 0)];
  assert.equal(pickTarget(racers, me, L).id, 4);
  for (const w of [null, 'SHOCK_MINE', 'AEGIS_SHIELD']) {
    me.heldWeapon = w;
    const out = pickTarget(racers, me, L);
    assert.equal(out.id, -1); assert.equal(out.kind, 0); assert.equal(out.distance, 0);
  }
});

test('targeting: out is the record passed in', () => {
  const me = racer(0, 0, 0, { heldWeapon: 'SEEKER_MISSILE' });
  const out = { id: 7, distance: 9, kind: 2 };
  assert.equal(pickTarget([me, racer(1, 0.1)], me, L, out), out);
  assert.equal(out.id, 1);
});

// Stage 4: in a jet race the marker is the engine's own aim (jetAim), read from the public state.
test('targeting: in a jet race the seeker and bolt marks agree with jetAim at every step of a race', async () => {
  const { createRaceConfig, createInputState, createJetSpec } = await import('../../src/contracts.js');
  const { buildCourse, getJetRecipe } = await import('../../src/tracks/jetCourses.js');
  const { createRace } = await import('../../src/engine/race.js');
  const { jetAim } = await import('../../src/engine/combat.js');
  const { TUNING } = await import('../../src/engine/tuning.js');
  const J = TUNING.jet;
  const track = buildCourse(getJetRecipe('jet-cyber_grid-pro-01'));
  const race = createRace(track, createRaceConfig({ mode: 'combat', laps: 2, aiCount: 7, aiSkill: 0.7, raceSeed: 5, ghostEnabled: false, playerSpec: createJetSpec() }), { playerAutopilot: true });
  const input = createInputState(), out = { id: -1, distance: 0, kind: 0 };
  let locks = 0, aims = 0, steps = 0;
  for (let k = 0; k < 6000; k++) {
    race.step(input); race.drainEvents(() => {});
    const me = race.racers[0];
    if (me.respawnTimer > 0 || me.speed < 1) continue;
    steps++;
    const held = me.heldWeapon;
    me.heldWeapon = 'SEEKER_MISSILE';
    const s = pickTarget(race.racers, me, track.length, out, true).id, e = jetAim(race, 0, J.SEEKER_RANGE, Math.cos(J.SEEKER_CONE));
    assert.equal(s, e, `seeker at step ${k}`); if (e >= 0) locks++;
    me.heldWeapon = 'PLASMA_BOLT';
    const b = pickTarget(race.racers, me, track.length, out, true).id, eb = jetAim(race, 0, J.AIM_RANGE, Math.cos(J.AIM_CONE));
    assert.equal(b, eb, `bolt at step ${k}`); if (eb >= 0) aims++;
    me.heldWeapon = held;
  }
  assert.ok(steps > 5000 && locks > 50, `${locks} seeker locks and ${aims} bolt aims in ${steps} steps`);
});
