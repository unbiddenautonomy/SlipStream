// scripts/lib/impactChecks.mjs — the impact pass's measurements: one car against one obstacle on a flat straight
// (the rig), a crusher that closes on a car, two cars that meet, a driver who aims at every obstacle of a circuit (the rammer), and the
// `impact` validation check.
// Used by scripts/tests/impact.test.mjs and scripts/validate.mjs.
import { createRaceConfig, createInputState, FIXED_DT } from '../../src/contracts.js';
import { createRace } from '../../src/engine/race.js';
import { buildTrack } from '../../src/engine/trackGrammar.js';
import { blockedIntervals } from '../../src/engine/obstacles.js';
import { mulberry32 } from '../../src/engine/prng.js';
import { TUNING } from '../../src/engine/tuning.js';
import { recipeV1 } from './synthTracks.mjs';
import { drive } from './hardeningChecks.mjs';

const DT = FIXED_DT, clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const OBSTACLE_KINDS = Object.freeze(['pylon', 'barrier_low', 'crusher', 'laser_sweep', 'pulse_ring']);

// ------------------------------------------------------------------------------------------------ the rig
/** The rig's site: 515 m of flat, straight, railed road, 30 m wide, in the middle of a straight_sprint. */
export const RIG_SITE = Object.freeze({ id: 'cyber_grid-novice-03', frame: 378 });
let rigTrack = null;
export function rigBase() { if (!rigTrack) rigTrack = buildTrack(recipeV1(RIG_SITE.id)); return rigTrack; }

/**
 * A race of one car on the rig's track, without its pads, with one obstacle (or the list `defs`) at the site, the car placed `lead`
 * metres before it. Returns { race, car, aux, row, lo, hi } with [lo, hi] the first blocked interval at time 0.
 */
export function rigRace({ kind = 'pylon', lane = 0, widthRatio = 0.14, lead = 12, speed = 90, x = 0, autopilot = false, aiCount = 0, defs = null, breakables = true } = {}) {
  const base = rigBase(), N = base.frames.length, t = RIG_SITE.frame / N;
  const list = defs || [{ id: 0, t, lane, kind, phaseOffset: 0, frequency: 0, widthRatio }];
  const track = { ...base, pads: [], obstacles: list.map((d, id) => ({ phaseOffset: 0, frequency: 0, widthRatio: 0.14, lane: 0, ...d, id, t })) };
  const race = createRace(track, createRaceConfig({ laps: 3, aiCount, raceSeed: 1, breakables }), { playerAutopilot: autopilot });
  while (race.time < -1.5 * DT) race.step(null);
  const row = race.tk.rows[0], iv = [0, 0, 0, 0];
  blockedIntervals(track.obstacles[0], row.W, 0, iv);
  const car = race.racers[0], aux = race.aux[0];
  aux.s = row.s - lead; aux.lastGroundS = aux.s; car.t = (aux.s / track.length) % 1; car.speed = speed; car.x = x;
  race.place(0);
  return { race, car, aux, row, lo: iv[0], hi: iv[1], track };
}

/** Half the width a kind meets a car with: a solid the whole car, an energy gate a little less. */
export const meetHalf = (kind) => (TUNING.impact.BY_KIND[kind].solid ? TUNING.car.CAR_HALF : TUNING.hit.HIT_HALF);
/** The lateral position that meets [lo, hi] with squareness `square` from the left (-x) or the right side. */
export const xForSquare = (lo, hi, square, fromLeft = true, half = TUNING.car.CAR_HALF) => { const ov = square * 2 * half; return fromLeft ? lo - half + ov : hi + half - ov; };

/**
 * One crash on the rig: full throttle, stick centred, `secs` seconds. `square` null drives past, 3 m clear.
 * Returns what happened: speeds, how far the car was thrown, the fishtail, the airtime, the events, `deep` (metres the car
 * was inside a solid after a step, at worst), `reach` (how far its nose came: metres from the row line, below 0 before it).
 */
export function crash({ kind = 'pylon', square = 1, fromLeft = true, speed = 90, secs = 3, widthRatio = 0.14, setup = null, breakables = true, lead = 12 } = {}) {
  const probe = rigRace({ kind, widthRatio }), H = meetHalf(kind);
  const x = square === null ? (fromLeft ? probe.lo - H - 3 : probe.hi + H + 3) : xForSquare(probe.lo, probe.hi, square, fromLeft, H);
  const { race, car, aux, row } = rigRace({ kind, widthRatio, speed, x, breakables, lead });
  if (setup) setup(car, aux, race);
  const input = createInputState(); input.throttle = 1;
  const out = { x0: x, vBefore: 0, vAfter: 0, vMin: Infinity, thrown: 0, yaw: 0, air: 0, yMax: 0, scrape: 0, events: [], dist: 0, vEnd: 0, damage: 0, psi: 0, finite: true, deep: 0, reach: -Infinity, race, car, aux };
  const s0 = aux.s; let hit = false, reset = false;
  for (let k = 0; k < Math.round(secs / DT); k++) {
    const vPrev = car.speed;
    race.step(input);
    race.drainEvents((e) => { out.events.push(e); if (e.type === 'wreck') reset = true; if (e.type === 'hit' && !hit) { hit = true; out.vBefore = vPrev; out.vAfter = car.speed; out.psi = aux.psiV; out.damage = car.damage; } });
    if (!Number.isFinite(car.x + car.speed + aux.psiV + car.yawSlip + car.y + car.damage)) out.finite = false;
    out.vMin = Math.min(out.vMin, car.speed); if (!reset) { out.thrown = Math.max(out.thrown, Math.abs(car.x - x)); if (out.vBefore) out.reach = Math.max(out.reach, aux.s + TUNING.bump.LEN / 2 - row.s); }
    out.deep = Math.max(out.deep, race.solids.overlap(0)); out.yaw = Math.max(out.yaw, Math.abs(car.yawSlip));
    if (car.isAirborne) out.air += DT; if (car.isScraping) out.scrape += DT; out.yMax = Math.max(out.yMax, car.y);
  }
  out.dist = aux.s - s0; out.vEnd = car.speed; out.xEnd = car.x;
  return out;
}
/** Seconds a crash costs: the distance a clear run gains in the same time, at the clear run's final speed. */
export const lostSeconds = (run, free) => (free.dist - run.dist) / free.vEnd;

/**
 * A crusher that comes down while a car is near it: `speeds` x 40 moments of its cycle x the car on its middle and on both
 * of its edges. Returns how often the car was held under it (`pinned`), knocked, or untouched, the deepest it was inside
 * after a step, and the cars not back in play at the end.
 */
export function closingRuns({ speeds = [15, 40, 90], secs = 4 } = {}) {
  const out = { runs: 0, pinned: 0, knocked: 0, clear: 0, deep: 0, lost: 0, jump: 0 };
  for (const speed of speeds) for (let p = 0; p < 40; p++) for (const x of [0, 5.2, -5.2]) {
    const { race, car, aux } = rigRace({ lead: 15, speed, x, defs: [{ kind: 'crusher', widthRatio: 0.3, frequency: 0.5, phaseOffset: p / 40 }] });
    const input = createInputState(); input.throttle = 1;
    let hit = false, wreck = false, s = aux.s;
    for (let k = 0; k < Math.round(secs / DT); k++) {
      race.step(input);
      race.drainEvents((e) => { if (e.type === 'impact') hit = true; if (e.type === 'wreck') wreck = true; });
      out.deep = Math.max(out.deep, race.solids.overlap(0));
      if (car.respawnTimer === 0 && !wreck) out.jump = Math.max(out.jump, Math.abs(aux.s - s));
      s = aux.s;
    }
    out.runs++; if (wreck) out.pinned++; else if (hit) out.knocked++; else out.clear++;
    if (car.respawnTimer > 0 || !(car.speed > 10)) out.lost++;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ two cars
/** The arc position of the rig's straight. */
export const SITE_S = (race) => (RIG_SITE.frame / race.track.frames.length) * race.track.length;
/** A race on the rig's circuit with no obstacle in it, just after GO: car 0 is the player, the others are rivals. */
export function pairRig({ aiCount = 1, massB = null } = {}) {
  const base = rigBase(), race = createRace({ ...base, pads: [], obstacles: [] }, createRaceConfig({ laps: 3, aiCount, raceSeed: 1 }), { playerAutopilot: false });
  while (race.time < -1.5 * DT) race.step(null);
  race.drainEvents(() => {});
  if (massB) race.aux[1].spec.mass = massB;
  return race;
}
/**
 * Car A (the player, full throttle) meets car B: B starts `ds` metres ahead and `dx` to the right, speeds vA and vB, paths
 * psiA and psiB. Returns the first contact (`bump`), the events, and for each car its velocity before and after it, how far
 * it was pushed, the most its body turned (`yaw`), the slowest it went, the deepest its nose dipped, the damage.
 */
export function meet({ vA = 80, vB = 80, dx = 0, ds = 0, psiA = 0, psiB = 0, massB = null, secs = 2 } = {}) {
  const race = pairRig({ massB }), site = SITE_S(race) + 10, input = createInputState();      // past the end of the split before the site
  input.throttle = 1;
  const at = (id, s, x, v, psi) => { const c = race.racers[id], a = race.aux[id]; a.s = s; a.lastGroundS = s; c.x = x; c.speed = v; a.psiV = psi; a.beta = 0; c.yawSlip = 0; race.place(id); };
  at(0, site, -dx / 2, vA, psiA); at(1, site + ds, dx / 2, vB, psiB);
  const vel = (id) => { const c = race.racers[id], a = race.aux[id]; return [c.speed * Math.cos(a.psiV) + a.kickS, c.speed * Math.sin(a.psiV) + a.kickX]; };
  const cars = [0, 1].map(() => ({ before: null, after: null, pushed: 0, yaw: 0, vMin: Infinity, dip: 0, damage: 0, lost: 0 })), events = [];
  let bump = null, x0 = null, deep = 0;
  for (let k = 0; k < Math.round(secs / DT); k++) {
    const v = [vel(0), vel(1)], xs = [race.racers[0].x, race.racers[1].x];
    race.step(input);
    race.drainEvents((e) => { events.push(e); if (e.type === 'bump' && !bump) bump = e; });
    deep = Math.max(deep, race.contacts.overlap(0, 1));
    if (!bump) continue;
    if (!x0) { x0 = xs; cars.forEach((c, id) => { c.before = v[id]; c.after = vel(id); c.lost = v[id][0] - c.after[0]; }); }
    cars.forEach((c, id) => {
      const r = race.racers[id];
      c.pushed = Math.max(c.pushed, (r.x - x0[id]) * (id ? 1 : -1) * (Math.sign(dx) || 1)); c.yaw = Math.max(c.yaw, Math.abs(r.yawSlip));
      c.vMin = Math.min(c.vMin, r.speed); c.dip = Math.min(c.dip, r.suspension); c.damage = Math.max(c.damage, r.damage);
    });
  }
  return { race, events, bump, deep, a: cars[0], b: cars[1] };
}

// ------------------------------------------------------------------------------------------------ the rammer
/**
 * Two laps by a driver who steers at an obstacle of every row (a seeded offset varies how squarely), on one circuit.
 * Returns counts and the worst of what followed: wrecks within `watch` seconds of an impact (a crash into a solid and a hit
 * in Limp Mode are the rule and are counted apart), the largest sideways move of one step, the deepest the car was inside a
 * solid after a step, obstacles that came back with a car closer than `nearMetres` behind them.
 */
export function ramRun(track, seed, { watch = 4, nearMetres = 130 } = {}) {
  const rng = mulberry32(seed >>> 0), iv = [0, 0, 0, 0], L = track.length;
  const out = { impacts: 0, breaks: 0, limp: 0, limpWrecks: 0, crashes: 0, wrecksAfter: [], maxStep: 0, deep: 0, nonFinite: 0, finished: false, backNear: 0, byKind: {}, airMax: 0, yawMax: 0 };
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
  }, { laps: 2, onStep: (c, r, events) => {
    if (!Number.isFinite(c.x + c.speed + c.yawSlip + c.y + c.damage)) out.nonFinite++;
    const step = first ? 0 : Math.abs(c.x - prevX); first = c.respawnTimer > 0; prevX = c.x; out.deep = Math.max(out.deep, r.solids.overlap(0));
    if (c.respawnTimer === 0 && step > out.maxStep) out.maxStep = step;
    for (const h of open) { h.t += DT; if (c.isAirborne) h.air += DT; h.yaw = Math.max(h.yaw, Math.abs(c.yawSlip)); }
    for (const e of events) {
      if (e.type === 'impact') { out.impacts++; out.byKind[e.detail] = (out.byKind[e.detail] || 0) + 1; open.push({ kind: e.detail, t: 0, air: 0, yaw: 0 }); }
      else if (e.type === 'obstacle_break') { out.breaks++; downAt.set(e.value, true); }
      else if (e.type === 'limp_enter') out.limp++;
      else if (e.type === 'wreck') { if (e.detail === 'limp_hit') out.limpWrecks++; else if (e.detail === 'crash') out.crashes++; else for (const h of open) out.wrecksAfter.push(`${h.kind} then ${e.detail}`); }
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
/** The `impact` validation check: the rig's table, the closing crusher and the rammer on a sample of the circuits. */
export function impactCheck({ tracks, limits: R, metric }) {
  const metrics = [], lines = [];
  // 1. the rig: every kind, head on and a clipped corner
  const SECS = 6;               // long enough for the car to be back near its speed, short enough to stay on the flat straight
  const free = crash({ kind: 'pylon', square: null, secs: SECS });
  let deep = 0;
  const row = (kind, square, more = {}) => { const r = crash({ kind, square, secs: SECS, ...more }); deep = Math.max(deep, r.deep); return { r, lost: lostSeconds(r, free), wrecks: r.events.filter((e) => e.type === 'wreck').length }; };
  const head = row('pylon', 1), clip = row('pylon', 0.1), slow = row('pylon', 1, { speed: 30 }), wall = row('barrier_low', 1), corner = row('barrier_low', 0.15, { widthRatio: 0.28 }), jaws = row('crusher', 1, { widthRatio: 0.3 }), beam = row('laser_sweep', 1);
  const mirrored = [0.1, 0.35, 0.8].map((square) => { const [a, b] = [true, false].map((fromLeft) => crash({ kind: 'pylon', square, fromLeft, secs: SECS, speed: 44 })); return Math.abs(a.xEnd + b.xEnd) + Math.abs(a.dist - b.dist); });
  const f = (v, d = 2) => v.toFixed(d), within = (v, [lo, hi]) => v >= lo && v <= hi, band = (b) => `${b[0]} to ${b[1]}`;
  const shut = closingRuns();
  metrics.push(
    metric('turret head on at 90 m/s: seconds lost, resets', `${f(head.lost)}, ${head.wrecks}`, within(head.lost, R.headLost) && head.wrecks === 1, `${band(R.headLost)}, 1`, 'hard'),
    metric('  how far its nose got past the island\'s face (m)', f(head.r.reach + TUNING.solid.FOOT.pylon.len * 4.2, 3), Math.abs(head.r.reach + TUNING.solid.FOOT.pylon.len * 4.2) < 0.02, '0', 'hard'),
    metric('turret head on at 30 m/s: resets, seconds until it is past it', `${slow.wrecks}, ${f(slow.lost)}`, slow.wrecks === 0 && within(slow.lost, R.slowLost), `0, ${band(R.slowLost)}`, 'hard'),
    metric('turret, a clipped corner: seconds lost', f(clip.lost), within(clip.lost, R.clipLost), band(R.clipLost), 'hard'),
    metric('  thrown aside (m)', f(clip.r.thrown, 1), within(clip.r.thrown, R.clipThrown), band(R.clipThrown), 'hard'),
    metric('  fishtail (degrees)', f(clip.r.yaw * 180 / Math.PI, 1), within(clip.r.yaw * 180 / Math.PI, R.clipYaw), band(R.clipYaw), 'hard'),
    metric('a clip, a glance and a bounce from the left and the right mirror each other (m)', f(Math.max(...mirrored), 6), Math.max(...mirrored) < R.mirror, `< ${R.mirror}`, 'hard'),
    metric('barricade head on: share of the speed kept, seconds lost, airtime', `${f(wall.r.vAfter / wall.r.vBefore)}, ${f(wall.lost)}, ${f(wall.r.air)}`, within(wall.r.vAfter / wall.r.vBefore, R.wallKeep) && within(wall.lost, R.wallLost) && wall.r.air === 0, `${band(R.wallKeep)}, ${band(R.wallLost)}, 0`, 'hard'),
    metric('  its corner: seconds lost, barricades down of 2', `${f(corner.lost)}, ${corner.r.race.panelsDown[0].toString(2).replace(/0/g, '').length}`, corner.lost <= R.clipLost[1] && corner.r.race.panelsDown[0] === 1, `<= ${R.clipLost[1]}, 1`, 'hard'),
    metric('crusher head on: seconds lost, resets', `${f(jaws.lost)}, ${jaws.wrecks}`, within(jaws.lost, R.headLost) && jaws.wrecks === 1, `${band(R.headLost)}, 1`, 'hard'),
    metric(`a crusher that closes near a car, ${shut.runs} runs: held under it, knocked, not back in play`, `${shut.pinned}, ${shut.knocked}, ${shut.lost}`, shut.pinned > 0 && shut.knocked > 0 && shut.lost === 0, '> 0, > 0, 0', 'hard'),
    metric('  largest move along the road in one step (m)', f(shut.jump), shut.jump <= R.nip, `<= ${R.nip}`, 'hard'),
    metric('deepest a car was inside a solid after a step (m): the rig, the closing crusher', `${f(deep, 3)}, ${f(shut.deep, 3)}`, Math.max(deep, shut.deep) <= R.deep, `<= ${R.deep}`, 'hard'),
    metric('laser: thrown aside (m), seconds lost', `${f(beam.r.thrown, 1)}, ${f(beam.lost)}`, beam.r.thrown < 0.05 && beam.lost <= R.beamLost, `0.0, <= ${R.beamLost}`, 'hard'),
  );
  // 2. two cars
  const rub = meet({ dx: 2.2, psiA: 0.03 }), slam = meet({ dx: 2.4, psiA: 0.15 }), tap = meet({ vA: 84, dx: 2.2, ds: 3.2, psiA: 0.07 }), pit = meet({ vA: 84, dx: 2.4, ds: 3.4, psiA: 0.12 });
  const shunt = meet({ vA: 85, vB: 70, ds: 6 }), wreck = meet({ vA: 90, vB: 5, ds: 12 }), other = meet({ dx: -2.4, psiA: -0.15 });
  const count = (r, type) => r.events.filter((e) => e.type === type).length, deg = (v) => (v * 180) / Math.PI, all = [rub, slam, tap, pit, shunt, wreck];
  metrics.push(
    metric('two cars: a rub pushes (m), costs (m/s)', `${f(rub.b.pushed)}, ${f(Math.max(rub.a.lost, rub.b.lost))}`, rub.b.pushed < R.rub[0] && Math.max(rub.a.lost, rub.b.lost) < R.rub[1], `< ${R.rub[0]}, < ${R.rub[1]}`, 'hard'),
    metric('  a slam at 12 m/s pushes (m); the same from the other side differs by (m)', `${f(slam.b.pushed)}, ${f(Math.abs(slam.b.pushed - other.b.pushed), 2)}`, within(slam.b.pushed, R.slam) && Math.abs(slam.b.pushed - other.b.pushed) < 0.25, `${band(R.slam)}, < 0.25`, 'hard'),
    metric('  a nose on the tail: degrees it swings; harder: spins', `${f(deg(tap.b.yaw), 1)}, ${count(pit, 'spin')}`, within(deg(tap.b.yaw), R.tap) && count(tap, 'spin') === 0 && count(pit, 'spin') === 1, `${band(R.tap)}, 1`, 'hard'),
    metric('  a rear-end at 15 m/s: the front car gains, the rear one loses (m/s)', `${f(-shunt.b.lost, 1)}, ${f(shunt.a.lost, 1)}`, within(-shunt.b.lost, R.shunt) && within(shunt.a.lost, R.shunt) && count(shunt, 'hit') === 0, `${band(R.shunt)} each`, 'hard'),
    metric('  into a car that stands, at 90 m/s: speed after it (m/s), hits', `${f(wreck.a.after[0], 0)}, ${count(wreck, 'hit')}`, within(wreck.a.after[0], R.ram) && count(wreck, 'hit') === 2, `${band(R.ram)}, 2`, 'hard'),
    metric('  deepest two cars were inside each other after a step (m)', f(Math.max(...all.map((r) => r.deep)), 3), Math.max(...all.map((r) => r.deep)) <= R.deep, `<= ${R.deep}`, 'hard'),
  );
  // 3. the rammer
  const sample = tracks.filter((_, k) => k % R.every === 0);
  const sum = { impacts: 0, breaks: 0, limp: 0, limpWrecks: 0, crashes: 0, wrecks: 0, maxStep: 0, deep: 0, nonFinite: 0, unfinished: 0, backNear: 0, airMax: 0 };
  sample.forEach(({ recipe, track }, k) => {
    const r = ramRun(track, 1000 + k * R.every);
    for (const key of ['impacts', 'breaks', 'limp', 'limpWrecks', 'crashes', 'nonFinite', 'backNear']) sum[key] += r[key];
    for (const key of ['maxStep', 'deep', 'airMax']) sum[key] = Math.max(sum[key], r[key]);
    sum.wrecks += r.wrecksAfter.length; sum.unfinished += r.finished ? 0 : 1;
    for (const w of r.wrecksAfter) lines.push(`${recipe.id}: ${w}`);
  });
  metrics.push(
    metric(`a driver aiming at every obstacle, ${sample.length} circuits: impacts, crashes, barricades broken`, `${sum.impacts}, ${sum.crashes}, ${sum.breaks}`, sum.impacts >= R.minImpacts && sum.crashes > 0 && sum.breaks >= R.minBreaks, `>= ${R.minImpacts}, > 0, >= ${R.minBreaks}`, 'hard'),
    metric('  falls or other wrecks within 4 s of an impact (a hit in Limp Mode apart)', sum.wrecks, sum.wrecks === 0, 0, 'hard', '0'),
    metric('  races not finished, steps with a non-finite state', `${sum.unfinished}, ${sum.nonFinite}`, sum.unfinished === 0 && sum.nonFinite === 0, '0, 0', 'hard', '0, 0'),
    metric('  deepest the car was inside a solid after a step (m)', f(sum.deep, 3), sum.deep <= R.deep, `<= ${R.deep}`, 'hard'),
    metric('  largest sideways move of one step (m)', f(sum.maxStep), sum.maxStep <= R.maxStep, R.maxStep, 'hard'),
    metric('  longest airtime after an impact (s)', f(sum.airMax), sum.airMax <= R.airMax, R.airMax, 'hard'),
    metric('  barricades that came back with the car close behind them', sum.backNear, sum.backNear === 0, 0, 'hard', '0'),
    metric('  Limp Mode entered, wrecks by a hit in Limp Mode', `${sum.limp}, ${sum.limpWrecks}`, true, '', 'report'),
  );
  return { metrics, lines, summary: `a head-on turret costs ${f(head.lost)} s, a barricade ${f(wall.lost)} s, a clipped corner ${f(clip.lost)} s; ${sum.impacts} forced impacts on ${sample.length} circuits, no car more than ${f(Math.max(deep, shut.deep, sum.deep), 3)} m inside a solid` };
}
