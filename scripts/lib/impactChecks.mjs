// scripts/lib/impactChecks.mjs — the impact pass's measurements: one car against one obstacle on a flat straight
// (the rig), a driver who aims at every obstacle of a circuit (the rammer), and the `impact` validation check.
// Used by scripts/tests/impact.test.mjs and scripts/validate.mjs.
import { createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { createRace } from '../../src/engine/race.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { blockedIntervals } from '../../src/engine/obstacles.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { TUNING } from '../../src/engine/tuning.js';
import { getRecipe } from '../../src/tracks/catalog.js';
import { drive } from './hardeningChecks.mjs';

const DT = FIXED_DT, clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const OBSTACLE_KINDS = Object.freeze(['pylon', 'barrier_low', 'crusher', 'laser_sweep', 'pulse_ring']);

// ------------------------------------------------------------------------------------------------ the rig
/** The rig's site: 515 m of flat, straight, railed road, 30 m wide, in the middle of a straight_sprint. */
export const RIG_SITE = Object.freeze({ id: 'cyber_grid-novice-03', frame: 378 });
let rigTrack = null;
export function rigBase() { if (!rigTrack) rigTrack = buildTrack(getRecipe(RIG_SITE.id)); return rigTrack; }

/**
 * A race of one car on the rig's track, without its pads, with one obstacle (or the list `defs`) at the site, the car placed `lead`
 * metres before it. Returns { race, car, aux, row, lo, hi } with [lo, hi] the first blocked interval at time 0.
 */
export function rigRace({ kind = 'pylon', lane = 0, widthRatio = 0.14, lead = 1.5, speed = 90, x = 0, autopilot = false, aiCount = 0, defs = null, breakables = false } = {}) {
  const base = rigBase(), N = base.frames.length, t = RIG_SITE.frame / N;
  const list = defs || [{ id: 0, t, lane, kind, phaseOffset: 0, frequency: 0, widthRatio }];
  const track = { ...base, pads: [], obstacles: list.map((d, id) => ({ phaseOffset: 0, frequency: 0, widthRatio: 0.14, lane: 0, ...d, id, t })) };
  const race = createRace(track, createRaceConfig({ laps: 3, aiCount, raceSeed: 1, breakables }), { playerAutopilot: autopilot });
  while (race.time < -1.5 * DT) race.step(null);
  const row = race.tk.rows[0], iv = [0, 0, 0, 0];
  blockedIntervals(track.obstacles[0], row.W, 0, iv);
  const car = race.racers[0], aux = race.aux[0];
  aux.s = row.s - lead; aux.lastGroundS = aux.s; car.t = (aux.s / track.length) % 1; car.speed = speed; car.x = x;
  aux.nextRowK = 0; aux.nextRowS = row.s;
  return { race, car, aux, row, lo: iv[0], hi: iv[1], track };
}

/** The lateral position that meets [lo, hi] with squareness `square` from the left (-x) or the right side. */
export const xForSquare = (lo, hi, square, fromLeft = true) => { const H = TUNING.hit.HIT_HALF, ov = square * 2 * H; return fromLeft ? lo - H + ov : hi + H - ov; };

/**
 * One crash on the rig: full throttle, stick centred, `secs` seconds. `square` null drives past, 3 m clear.
 * Returns what happened: speeds, the seconds lost against `free` (a run past the obstacle), how far the car was thrown,
 * the fishtail, the airtime, the events.
 */
export function crash({ kind = 'pylon', square = 1, fromLeft = true, speed = 90, secs = 3, widthRatio = 0.14, setup = null, breakables = false } = {}) {
  const probe = rigRace({ kind, widthRatio }), H = TUNING.hit.HIT_HALF;
  const x = square === null ? (fromLeft ? probe.lo - H - 3 : probe.hi + H + 3) : xForSquare(probe.lo, probe.hi, square, fromLeft);
  const { race, car, aux } = rigRace({ kind, widthRatio, speed, x, breakables });
  if (setup) setup(car, aux, race);
  const input = createInputState(); input.throttle = 1;
  const out = { x0: x, vBefore: 0, vAfter: 0, vMin: Infinity, thrown: 0, yaw: 0, air: 0, yMax: 0, scrape: 0, events: [], dist: 0, vEnd: 0, damage: 0, psi: 0, finite: true, race, car, aux };
  const s0 = aux.s; let hit = false;
  for (let k = 0; k < Math.round(secs / DT); k++) {
    const vPrev = car.speed;
    race.step(input);
    race.drainEvents((e) => { out.events.push(e); if (e.type === 'hit' && !hit) { hit = true; out.vBefore = vPrev; out.vAfter = car.speed; out.psi = aux.psiV; out.damage = car.damage; } });
    if (!Number.isFinite(car.x + car.speed + aux.psiV + car.yawSlip + car.y + car.damage)) out.finite = false;
    out.vMin = Math.min(out.vMin, car.speed); out.thrown = Math.max(out.thrown, Math.abs(car.x - x)); out.yaw = Math.max(out.yaw, Math.abs(car.yawSlip));
    if (car.isAirborne) out.air += DT; if (car.isScraping) out.scrape += DT; out.yMax = Math.max(out.yMax, car.y);
  }
  out.dist = aux.s - s0; out.vEnd = car.speed; out.xEnd = car.x;
  return out;
}
/** Seconds a crash costs: the distance a clear run gains in the same time, at the clear run's final speed. */
export const lostSeconds = (run, free) => (free.dist - run.dist) / free.vEnd;

// ------------------------------------------------------------------------------------------------ the rammer
/**
 * Two laps by a driver who steers at an obstacle of every row (a seeded offset varies how squarely), on one circuit,
 * with every obstacle standing or, with `breakables`, with the breaking switch on.
 * Returns counts and the worst of what followed: wrecks within `watch` seconds of an impact (a wreck by a hit in Limp
 * Mode is the rule and is counted apart), the largest sideways move of one step, obstacles that came back with a car
 * closer than `nearMetres` behind them.
 */
export function ramRun(track, seed, { watch = 4, nearMetres = 130, breakables = false } = {}) {
  const rng = mulberry32(seed >>> 0), iv = [0, 0, 0, 0], L = track.length;
  const out = { impacts: 0, breaks: 0, limp: 0, limpWrecks: 0, wrecksAfter: [], maxStep: 0, nonFinite: 0, finished: false, backNear: 0, byKind: {}, airMax: 0, yawMax: 0 };
  let aim = 0, aimK = -2, prevX = 0, first = true;
  const open = [], downAt = new Map();
  const { race } = drive(track, (input, c, r) => {
    const a = r.aux[0], k = a.nextRowK;
    if (k >= 0 && k !== aimK) {
      aimK = k; const row = r.tk.rows[k], def = row.byLane[Math.floor(rng() * row.byLane.length)];
      const n = blockedIntervals(def, row.W, r.env.time, iv);
      aim = n ? clamp((iv[0] + iv[1]) / 2, -row.W / 2 + 1, row.W / 2 - 1) + (rng() - 0.5) * (iv[1] - iv[0] + 1.6) : 0;
    }
    const target = k >= 0 && a.nextRowS - a.s < 220 ? aim : 0;
    input.steer = clamp(-0.25 * (c.x - target) - 0.08 * c.vx, -1, 1); input.throttle = 1;
  }, { laps: 2, config: { breakables }, onStep: (c, r, events) => {
    if (!Number.isFinite(c.x + c.speed + c.yawSlip + c.y + c.damage)) out.nonFinite++;
    const step = first ? 0 : Math.abs(c.x - prevX); first = false; prevX = c.x;
    if (c.respawnTimer === 0 && step > out.maxStep) out.maxStep = step;
    for (const h of open) { h.t += DT; if (c.isAirborne) h.air += DT; h.yaw = Math.max(h.yaw, Math.abs(c.yawSlip)); }
    for (const e of events) {
      if (e.type === 'impact') { out.impacts++; out.byKind[e.detail] = (out.byKind[e.detail] || 0) + 1; open.push({ kind: e.detail, t: 0, air: 0, yaw: 0 }); }
      else if (e.type === 'obstacle_break') { out.breaks++; downAt.set(e.value, true); }
      else if (e.type === 'limp_enter') out.limp++;
      else if (e.type === 'wreck') { if (e.detail === 'limp_hit') out.limpWrecks++; else for (const h of open) out.wrecksAfter.push(`${h.kind} then ${e.detail}`); }
    }
    while (open.length && open[0].t >= watch) { const h = open.shift(); out.airMax = Math.max(out.airMax, h.air); out.yawMax = Math.max(out.yawMax, h.yaw); }
    // an obstacle that has just come back: how far behind it is the car?
    for (const id of downAt.keys()) {
      if (r.brokenUntil[id] > r.time) continue;
      downAt.delete(id);
      const row = r.tk.rows.find((w) => w.defs.some((d) => d.id === id)), d = (((row.s - r.aux[0].s) % L) + L) % L;
      if (c.respawnTimer === 0 && d < nearMetres) out.backNear++;
    }
  } });
  out.finished = !!race.results;
  return out;
}

// ------------------------------------------------------------------------------------------------ the check
/** The `impact` validation check: the rig's table and the rammer on a sample of the circuits. */
export function impactCheck({ tracks, limits: R, metric }) {
  const metrics = [], lines = [];
  // 1. the rig: every kind, head on and a clipped corner
  const SECS = 5;               // long enough for the car to be back near its speed, short enough to stay on the flat straight
  const free = crash({ kind: 'pylon', square: null, secs: SECS });
  const row = (kind, square) => { const r = crash({ kind, square, secs: SECS }); return { r, lost: lostSeconds(r, free) }; };
  const head = row('pylon', 1), clip = row('pylon', 0.1), wall = row('barrier_low', 1), jaws = row('crusher', 1), beam = row('laser_sweep', 1);
  const mirror = crash({ kind: 'pylon', square: 0.1, fromLeft: false, secs: SECS });
  const f = (v, d = 2) => v.toFixed(d);
  metrics.push(
    metric('pylon head on at 90 m/s: speed after (m/s)', f(head.r.vAfter, 1), Math.abs(head.r.vAfter - R.headSpeed) < 0.05, R.headSpeed, 'hard', '30.6'),
    metric('  seconds lost', f(head.lost), head.lost >= R.headLost[0] && head.lost <= R.headLost[1], `${R.headLost[0]} to ${R.headLost[1]}`, 'hard', '1.32'),
    metric('pylon, a clipped corner: seconds lost', f(clip.lost), clip.lost >= R.clipLost[0] && clip.lost <= R.clipLost[1], `${R.clipLost[0]} to ${R.clipLost[1]}`, 'hard', '0.31'),
    metric('  thrown aside (m)', f(clip.r.thrown, 1), clip.r.thrown >= R.clipThrown[0] && clip.r.thrown <= R.clipThrown[1], `${R.clipThrown[0]} to ${R.clipThrown[1]}`, 'hard', '3.5'),
    metric('  fishtail (degrees)', f(clip.r.yaw * 180 / Math.PI, 1), clip.r.yaw * 180 / Math.PI >= R.clipYaw[0] && clip.r.yaw * 180 / Math.PI <= R.clipYaw[1], `${R.clipYaw[0]} to ${R.clipYaw[1]}`, 'hard', '17.0'),
    metric('  left and right mirror each other (m)', f(Math.abs(clip.r.xEnd - clip.r.x0 + (mirror.xEnd - mirror.x0)), 4), Math.abs(clip.r.xEnd - clip.r.x0 + (mirror.xEnd - mirror.x0)) < R.mirror, `< ${R.mirror}`, 'hard', '0.0000'),
    metric('low barrier head on: airtime of the hop (s)', f(wall.r.air), wall.r.air >= R.hopAir[0] && wall.r.air <= R.hopAir[1], `${R.hopAir[0]} to ${R.hopAir[1]}`, 'hard', '0.38'),
    metric('crusher head on: seconds lost', f(jaws.lost), jaws.lost >= R.jawsLost[0] && jaws.lost <= R.jawsLost[1], `${R.jawsLost[0]} to ${R.jawsLost[1]}`, 'hard', '1.54'),
    metric('laser: thrown aside (m), seconds lost', `${f(beam.r.thrown, 1)}, ${f(beam.lost)}`, beam.r.thrown < 0.05 && beam.lost <= R.beamLost, `0.0, <= ${R.beamLost}`, 'hard', '0.0, 0.35'),
  );
  // 2. the rammer: with every obstacle standing (the game as it ships), then with the breaking switch on
  const sample = tracks.filter((_, k) => k % R.every === 0);
  const ram = (breakables) => {
    const sum = { impacts: 0, breaks: 0, limp: 0, limpWrecks: 0, wrecks: 0, maxStep: 0, nonFinite: 0, unfinished: 0, backNear: 0, airMax: 0, yawMax: 0 };
    sample.forEach(({ recipe, track }, k) => {
      const r = ramRun(track, 1000 + k * R.every, { breakables });
      sum.impacts += r.impacts; sum.breaks += r.breaks; sum.limp += r.limp; sum.limpWrecks += r.limpWrecks; sum.wrecks += r.wrecksAfter.length;
      sum.maxStep = Math.max(sum.maxStep, r.maxStep); sum.nonFinite += r.nonFinite; sum.unfinished += r.finished ? 0 : 1; sum.backNear += r.backNear;
      sum.airMax = Math.max(sum.airMax, r.airMax); sum.yawMax = Math.max(sum.yawMax, r.yawMax);
      for (const w of r.wrecksAfter) lines.push(`${recipe.id}${breakables ? ' (breakables)' : ''}: ${w}`);
    });
    return sum;
  };
  const sum = ram(false), brk = ram(true);
  metrics.push(
    metric(`a driver aiming at every obstacle, ${sample.length} circuits: impacts, obstacles broken`, `${sum.impacts}, ${sum.breaks}`, sum.impacts >= R.minImpacts && sum.breaks === 0, `>= ${R.minImpacts}, 0`, 'hard', '325, 0'),
    metric('  falls or wrecks within 4 s of an impact (a hit in Limp Mode apart)', sum.wrecks, sum.wrecks === 0, 0, 'hard', '0'),
    metric('  races not finished, steps with a non-finite state', `${sum.unfinished}, ${sum.nonFinite}`, sum.unfinished === 0 && sum.nonFinite === 0, '0, 0', 'hard', '0, 0'),
    metric('  largest sideways move of one step (m)', f(sum.maxStep), sum.maxStep <= R.maxStep, R.maxStep, 'hard', '0.46'),
    metric('  longest airtime after an impact (s)', f(sum.airMax), sum.airMax <= R.airMax, R.airMax, 'hard'),
    metric('  Limp Mode entered, wrecks by a hit in Limp Mode', `${sum.limp}, ${sum.limpWrecks}`, true, '', 'report'),
    metric('the same with config.breakables: impacts, obstacles broken', `${brk.impacts}, ${brk.breaks}`, brk.impacts >= R.minImpacts && brk.breaks >= R.minBreaks, `>= ${R.minImpacts}, >= ${R.minBreaks}`, 'hard', '325, 277'),
    metric('  falls or wrecks after an impact, races not finished, non-finite steps', `${brk.wrecks}, ${brk.unfinished}, ${brk.nonFinite}`, brk.wrecks === 0 && brk.unfinished === 0 && brk.nonFinite === 0, '0, 0, 0', 'hard', '0, 0, 0'),
    metric('  obstacles that came back with the car close behind them', brk.backNear, brk.backNear === 0, 0, 'hard', '0'),
  );
  return { metrics, lines, summary: `a head-on pylon costs ${f(head.lost)} s, a clipped corner ${f(clip.lost)} s; ${sum.impacts} forced impacts on ${sample.length} circuits, ${sum.wrecks} wrecks from them; with the breaking switch on, ${brk.breaks} obstacles broken and ${brk.wrecks} wrecks` };
}
