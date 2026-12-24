// src/engine/solids.js — cars against the obstacle rows (contact pass; before it race.js tested the car's centre on the row
// line, once, and let it drive on). Car races only: jets keep jetElements.js.
//
// createSolids(race, { wreck }) -> { step(dt), place(id), holds(id, dt), clearOf(s), against(id), overlap(id) }
//   step      after the solver and the car contacts: every car against the rows near it, near misses, barricades that rise
//   place     a car was put somewhere (grid, reset): forget what it touched, find its next row
//   holds     true while the car is a wreck in front of an obstacle: the race takes its controls and, at the end, resets it
//   clearOf   the arc position of a reset, moved past a row it would stand in or in front of
//   against   true while a car stands against a solid: it gives no way to another car
//   overlap   metres a car is inside a solid (0: outside), for the checks
//
// A solid's footprint is the model's. The touch is swept (contact.js), so it is the car's nose that stops at the face and
// its side that slides along the flank. What follows:
//   turret, crusher   square and fast: a crash (CRASH_V), the drone sets the car down past it. Square and slower: it bounces
//                     off and moves to the open side. With less than GLANCE of its front: it slides off the corner.
//   barricades        those the car touches go down and it drives on, slower.
//   laser, ring       energy: the nose in the beam costs speed and charge; nothing pushes.
import { RACE_EVENTS } from '../contracts.js';
import { sample } from './carPhysics.js';
import { clamp, lerp } from './prng.js';
import { nextRowAfter, rowAfter, blockedIntervals, standingIntervals, panelCount } from './obstacles.js';
import { addFlow } from './flowEnergy.js';
import { HEAVY, applyHeavyHit } from './combat.js';
import { impactGeometry, impactKeep, applyCarImpact, turnPath, turnBody, markContact } from './impact.js';
import { createBody, createTouch, touch, poseBody } from './contact.js';
import { TUNING } from './tuning.js';

const S = TUNING.solid, I = TUNING.impact, HT = TUNING.hit, C = TUNING.car, FL = TUNING.flow, B = TUNING.bump;
const EV = RACE_EVENTS;
const HALF_L = B.LEN / 2, HALF_W = B.WID / 2;
const HOLD_TURNS = 4;                            // a car held between two solids is turned straight in this many tries

/** Writes the footprint of `kind` over the blocked interval [lo, hi] of the row at `rowS` into a body of contact.js. */
export function footprint(kind, rowS, lo, hi, out) {
  const f = S.FOOT[kind], w = hi - lo;
  out.x = out.x0 = (lo + hi) / 2; out.hw = w / 2;
  if (f.len) { out.s = rowS; out.hl = f.len * w; out.cutL = f.cutL * w; out.cutW = f.cutW * w; }
  else { out.s = rowS + (f.back - f.front) / 2; out.hl = (f.front + f.back) / 2; out.cutL = out.cutW = 0; }
  out.s0 = out.s;
  return out;
}

/** How high a kind stands: a turret grows with its width. */
const heightOf = (def, W) => { const f = S.FOOT[def.kind]; return f.len ? f.height * def.widthRatio * W : f.height; };

export function createSolids(race, { wreck }) {
  const { racers, aux, tk, env, brokenUntil, panelsDown, track } = race, n = racers.length, L = tk.L;
  const emit = env.emit;
  const down = [], rowSOf = new Float64Array(track.obstacles.length);      // obstacles down and not yet cleared to come back; the arc position of each
  const crushers = [];                             // { def, W }: every crusher of this race, and by id whether it was down a step ago
  for (const r of tk.rows) for (const d of r.defs) { rowSOf[d.id] = r.s; if (d.kind === 'crusher') crushers.push({ def: d, W: r.W }); }
  const wasDown = new Uint8Array(track.obstacles.length);
  // per car: its body, the row it last passed, and what it is doing against an obstacle
  const cars = racers.map((_, id) => ({
    body: race.bodies[id], lastK: -1, lastS: -Infinity,
    metS: NaN, metT: -Infinity,                    // the row it last touched, and when
    slide: 0, slideV: 0, slideGoal: 0, slideLambda: 0, slideX: 0, slideEnd: 0,     // moving to the open side: sign, m/s, until x is past slideX or s past slideEnd
    stuck: 0, pinned: false,
  }));
  const box = createBody(), hit = createTouch(), rest = createTouch(), iv = [0, 0, 0, 0], iw = [0, 0, 0, 0], geo = { square: 0, side: 1 };

  const pose = (id) => poseBody(cars[id].body, racers[id], aux[id]);
  function place(id) {
    const m = cars[id], r = nextRowAfter(tk, aux[id].s);
    aux[id].nextRowK = r.k; aux[id].nextRowS = r.s;
    m.lastK = -1; m.lastS = -Infinity; m.metS = NaN; m.metT = -Infinity; m.slide = 0; m.slideV = 0; m.stuck = 0; m.pinned = false;
  }
  for (let id = 0; id < n; id++) place(id);

  /** Half-extents of a car along the road and across it. */
  const squareOn = (x, b, lo, hi) => clamp((Math.min(x + reachX(b), hi) - Math.max(x - reachX(b), lo)) / (2 * HALF_W), 0, 1);   // the share of its front in [lo, hi]
  const reachS = (b) => b.hl * Math.abs(b.cos) + b.hw * Math.abs(b.sin), reachX = (b) => b.hl * Math.abs(b.sin) + b.hw * Math.abs(b.cos);

  const report = (id, kind, T, strength) => markContact(race.contact[id], env.time, kind, T.s, T.x, T.ns, T.nx, strength);

  // ---------------------------------------------------------------------------------------------- solids
  /** The side on which the car gets past the solids of this row, the nearer one first (`corner` when both are as near); wayX is where. */
  function wayOut(id, row, corner) {
    const x = racers[id].x, half = HALF_W + S.CLEAR, lim = row.W / 2 - HALF_W;
    let best = 0, dBest = Infinity;
    for (let side = -1; side <= 1; side += 2) {
      // walk to the free place on this side, past every interval in the way
      let at = x, moved = true;
      while (moved) {
        moved = false;
        for (let d = 0; d < row.byLane.length; d++) {
          const def = row.byLane[d];
          if (!I.BY_KIND[def.kind].solid) continue;
          const m = standingIntervals(def, row.W, env.time, brokenUntil, panelsDown, iw);
          for (let k = 0; k < m; k++) if (at + half > iw[2 * k] + 1e-9 && at - half < iw[2 * k + 1] - 1e-9) { at = side > 0 ? iw[2 * k + 1] + half : iw[2 * k] - half; moved = true; }
        }
      }
      const dist = Math.abs(at - x);
      if (Math.abs(at) <= lim + 1e-6 && (dist < dBest - 1e-9 || (dist < dBest + 1e-9 && side === corner))) { dBest = dist; best = side; wayX = at; }
    }
    return best;
  }
  let wayX = 0;
  function startSlide(id, side, x, end, v0, goal, lambda) {
    const m = cars[id]; m.slide = side; m.slideX = x; m.slideEnd = end; m.slideV = v0; m.slideGoal = goal; m.slideLambda = lambda;
  }
  function stepSlide(id, dt) {
    const m = cars[id], c = racers[id];
    if (!m.slide) return;
    if ((m.slideX - c.x) * m.slide <= 0 || aux[id].s - HALF_L > m.slideEnd) { m.slide = 0; m.slideV = 0; return; }
    m.slideV += (m.slideGoal - m.slideV) * (1 - Math.exp(-m.slideLambda * dt));
    const lim = sample(tk.W, aux[id].s / tk.ds) / 2 - HALF_W;
    c.x = clamp(c.x + m.slide * Math.min(m.slideV * dt, Math.abs(m.slideX - c.x)), -lim, lim);
  }

  /** The car stands still in front of (or under) an obstacle until the race hands it to the drone (holds). */
  function crash(id, hold, back, turn) {
    const c = racers[id], a = aux[id];
    c.speed = 0; turnPath(c, a, 0); a.kickS = -back; a.kickX = 0; a.spinVel += turn; a.crashT = hold;
    a.suspVel -= I.SUSP_KICK; cars[id].slide = 0;
  }

  function front(id, row, rowS, def, lo, hi, square) {
    const c = racers[id], a = aux[id], m = cars[id], T = hit;
    const v = c.speed * Math.cos(a.psiV) + a.kickS, fresh = m.metS !== rowS || env.time - m.metT > S.FRESH;
    const corner = c.x >= (lo + hi) / 2 ? 1 : -1, side = wayOut(id, row, corner), glance = square < S.GLANCE && side === corner;
    if (!fresh) {                                  // leaning on it: no drive left, whatever the throttle says
      if (!m.slide || !glance) c.speed = Math.min(c.speed, S.PRESS_V);
      a.kickS = Math.min(a.kickS, 0);
      return;
    }
    if (glance) {
      const share = square / S.GLANCE, keep = lerp(I.KEEP_CLIP, I.BY_KIND[def.kind].keep, share);
      const res = applyHeavyHit(race, c, def.kind, -1, keep, square);
      if (res === HEAVY.WRECKED) return;
      report(id, def.kind, T, v * (1 - keep));
      if (res === HEAVY.LANDED) { applyCarImpact(c, a, def.kind, square, side); emit(EV.IMPACT, id, side * Math.max(square, 0.01), def.kind, -1); }
      startSlide(id, side, wayX, box.s + box.hl, S.SLIDE_V, S.SLIDE_V, 0);
      return;
    }
    const res = applyHeavyHit(race, c, def.kind, -1, 1, square);
    if (res === HEAVY.WRECKED) return;
    report(id, def.kind, T, v);
    if (res === HEAVY.LANDED) emit(EV.IMPACT, id, side * Math.max(square, 0.01), def.kind, -1);
    const arm = clamp((T.x - c.x) / HALF_W, -1, 1);                          // which end of the front bore the hit
    if (res === HEAVY.LANDED && v >= S.CRASH_V) { crash(id, S.CRASH_HOLD, S.CRASH_KICK * v, S.CRASH_YAW * arm); return; }
    a.kickS = -Math.min(S.BOUNCE_MAX, S.BOUNCE * Math.max(v, 0)); a.spinVel += I.YAW_KICK * arm * Math.min(1, v / S.CRASH_V);
    a.suspVel -= I.SUSP_KICK * Math.min(1, v / S.CRASH_V);
    c.speed = Math.min(c.speed, S.PRESS_V); turnPath(c, a, 0);
    if (side) startSlide(id, side, wayX, box.s + box.hl, 0, S.DODGE_V, S.DODGE_LAMBDA);
  }

  /** The side of the car against the side of the obstacle: a rail that ends. */
  function flank(id) {
    const c = racers[id], a = aux[id], T = hit, into = T.nx > 0 ? -1 : 1;
    const closing = Math.max(0, (c.speed * Math.sin(a.psiV) + a.kickX) * into);
    if (closing <= 0) return;
    c.isScraping = closing > C.WALL_TOUCH;
    c.speed = Math.max(0, c.speed - C.WALL_IMPACT_LOSS * closing);
    if (closing > C.WALL_GRAZE) {
      report(id, 'rail', T, closing);
      emit(EV.WALL_SCRAPE, id, closing, '', -1);
      if (closing > I.DAMAGE_WALL_MIN) { c.damage = Math.min(1, c.damage + I.DAMAGE_WALL_K * (closing - I.DAMAGE_WALL_MIN)); a.sinceHit = 0; }
      turnPath(c, a, -into * Math.asin(Math.min(C.WALL_REBOUND * closing, C.WALL_REBOUND_MAX) / Math.max(c.speed, C.V_MIN_DYN)));
    } else turnPath(c, a, 0);
    if (a.kickX * into > 0) a.kickX = 0;
    if (a.beta * into > 0) { a.spinVis += a.beta; a.beta = 0; }
  }

  /** A crusher that came down on the car: a car almost clear slips out, any other is held under it until the drone comes. */
  function shut(id, row, rowS, def, lo, hi) {
    const c = racers[id], a = aux[id], b = cars[id].body, ds = b.s - box.s, dx = b.x - box.x;
    const outS = box.hl + reachS(b) - Math.abs(ds), outX = box.hw + reachX(b) - Math.abs(dx), T = hit;
    const ends = outS <= S.NIP, sides = outX <= S.NIP_SIDE;
    T.s = b.s; T.x = b.x; T.ns = 0; T.nx = 0;
    if (!ends && !sides) {
      const res = applyHeavyHit(race, c, def.kind, -1, 1, 1);
      if (res === HEAVY.WRECKED) return;
      report(id, def.kind, T, S.CRASH_V);
      if (res === HEAVY.LANDED) emit(EV.IMPACT, id, 1, def.kind, -1);
      crash(id, S.PIN_HOLD, 0, 0); cars[id].pinned = true;
      return;
    }
    if (sides && !(ends && outS < outX)) { const side = dx < 0 ? -1 : 1; c.x += side * outX; a.kickX = side * S.NIP_KICK; T.nx = side; }
    else if (ds >= 0) { a.s += outS; a.kickS = S.NIP_KICK; T.ns = 1; }
    else { a.s -= outS; T.ns = -1; pose(id); front(id, row, rowS, def, lo, hi, squareOn(c.x, b, lo, hi)); return; }
    if (applyHeavyHit(race, c, def.kind, -1, I.KEEP_CLIP, 0) === HEAVY.LANDED) { report(id, def.kind, T, S.NIP_KICK); emit(EV.IMPACT, id, (T.nx || 1) * 0.01, def.kind, -1); }
  }

  /** The barricades the car touches go down; the first ones of a pass cost it speed. */
  function smash(id, row, rowS, def) {
    const c = racers[id], a = aux[id], m = cars[id], half = reachX(m.body), T = hit;
    blockedIntervals(def, row.W, env.time, iw);
    const lo = iw[0], count = panelCount(iw[1] - iw[0]), w = (iw[1] - iw[0]) / count;
    if (!(brokenUntil[def.id] > env.time)) panelsDown[def.id] = 0;
    let mask = 0, front = 0;
    for (let k = 0; k < count; k++) {
      const over = Math.min(c.x + half, lo + (k + 1) * w) - Math.max(c.x - half, lo + k * w);
      if (over > 0 && !(panelsDown[def.id] & (1 << k))) { mask |= 1 << k; front += over; }
    }
    if (!mask) return;
    const fresh = m.metS !== rowS, v = c.speed;
    let res = HEAVY.IGNORED;
    if (fresh) {
      impactGeometry(c.x, half, lo, iw[1], row.W, geo);
      const square = Math.min(1, front / (2 * HALF_W));
      res = applyHeavyHit(race, c, def.kind, -1, impactKeep(def.kind, square), square);
      report(id, 'smash', T, v * (1 - impactKeep(def.kind, square)));
      if (res === HEAVY.LANDED) { applyCarImpact(c, a, def.kind, square, geo.side); emit(EV.IMPACT, id, geo.side * Math.max(square, 0.01), def.kind, -1); }
    }
    panelsDown[def.id] |= mask;
    brokenUntil[def.id] = env.time + I.BREAK_TIME;
    if (!down.includes(def.id)) down.push(def.id);
    emit(EV.OBSTACLE_BREAK, id, def.id, def.kind, -1);
  }

  /** Moves the car out of the box it touches: along the face they met at, then along whatever still overlaps (a turned car, a cut corner). */
  function putOut(id) {
    const c = racers[id], a = aux[id], b = cars[id].body;
    a.s += hit.ns * hit.depth; c.x += hit.nx * hit.depth; pose(id);
    for (let k = 0; k < 2 && touch(b, box, rest); k++) { a.s += rest.ns * rest.depth; c.x += rest.nx * rest.depth; pose(id); }
  }

  const passes = (c, def, W) => c.isAirborne && c.y > heightOf(def, W);                 // it flies over it
  const breaksUp = (def) => race.config.breakables && I.BY_KIND[def.kind].breaks;
  /** Backs the car out of every solid of the row; false when out of one is into the other. */
  function apart(id, row, rowS) {
    const b = cars[id].body;
    for (let round = 0; round < 6; round++) {
      let moved = false;
      for (let d = 0; d < row.byLane.length; d++) {
        const def = row.byLane[d];
        if (!I.BY_KIND[def.kind].solid || breaksUp(def) || passes(racers[id], def, row.W)) continue;
        const m = standingIntervals(def, row.W, env.time, brokenUntil, panelsDown, iw);
        for (let k = 0; k < m; k++) if (touch(b, footprint(def.kind, rowS, iw[2 * k], iw[2 * k + 1], box), rest)) { aux[id].s += rest.ns * rest.depth; racers[id].x += rest.nx * rest.depth; pose(id); moved = true; }
      }
      if (!moved) return true;
    }
    return false;
  }
  /** Solids close together: a car that swings between them has no room to. They hold it, turned no further than fits. */
  function settle(id, row, rowS) {
    const c = racers[id], a = aux[id];
    if (apart(id, row, rowS)) return;
    const h = a.psiV + c.yawSlip, d = (Math.round(h / Math.PI) * Math.PI - h) / HOLD_TURNS;      // toward lying along the road
    for (let k = 0; k < HOLD_TURNS; k++) { turnBody(c, a, d); pose(id); if (apart(id, row, rowS)) return; }
  }

  /** One car against one solid: true when it was put back in front of or beside it. */
  function meet(id, row, rowS, def) {
    const c = racers[id], a = aux[id], m = cars[id];
    if (passes(c, def, row.W)) return false;
    const count = standingIntervals(def, row.W, env.time, brokenUntil, panelsDown, iv);
    const closing = def.kind === 'crusher' && !wasDown[def.id];
    let met = false;
    for (let k = 0; k < count; k++) {
      const lo = iv[2 * k], hi = iv[2 * k + 1];
      if (c.x + 3 < lo || c.x - 3 > hi) continue;
      pose(id); footprint(def.kind, rowS, lo, hi, box);
      if (!touch(m.body, box, hit)) continue;
      if (breaksUp(def)) { smash(id, row, rowS, def); m.metS = rowS; m.metT = env.time; return false; }
      if (closing) { shut(id, row, rowS, def, lo, hi); m.metS = rowS; m.metT = env.time; return false; }
      const square = squareOn(c.x, m.body, lo, hi), cornerOn = Math.abs(hit.nx) > 0.25 && hit.ns < -0.25;
      putOut(id);
      if (hit.ns < -0.75 || cornerOn) front(id, row, rowS, def, lo, hi, square);
      else if (hit.ns > 0.75) a.kickS = Math.max(a.kickS, 0);
      else flank(id);
      m.metS = rowS; m.metT = env.time; met = true;
      if (c.respawnTimer > 0) return false;
    }
    return met;
  }

  // ---------------------------------------------------------------------------------------------- energy, near misses
  /** The nose in a laser or in the curtain of a ring: one hit a pass, from the moment the nose reaches the line until the middle has crossed it. */
  function burn(id, row, rowS, def) {
    const c = racers[id], a = aux[id], m = cars[id];
    if (c.finished || m.metS === rowS || a.s + HALF_L < rowS) return;
    const count = blockedIntervals(def, row.W, env.time, iv);
    for (let k = 0; k < count; k++) {
      if (!(c.x + HT.HIT_HALF > iv[2 * k] && c.x - HT.HIT_HALF < iv[2 * k + 1])) continue;
      impactGeometry(c.x, HT.HIT_HALF, iv[2 * k], iv[2 * k + 1], row.W, geo);
      const v = c.speed, res = applyHeavyHit(race, c, def.kind, -1, impactKeep(def.kind, geo.square), geo.square);
      m.metS = rowS; m.metT = env.time;
      if (res !== HEAVY.LANDED) return;
      hit.s = rowS; hit.x = c.x; hit.ns = -1; hit.nx = 0; report(id, def.kind, hit, v - c.speed);
      applyCarImpact(c, a, def.kind, geo.square, geo.side); emit(EV.IMPACT, id, geo.side * Math.max(geo.square, 0.01), def.kind, -1);
      return;
    }
  }
  /** The middle of the car crosses the row line without having touched anything of it. */
  function nearMiss(id, row) {
    const c = racers[id];
    if (c.speed < FL.NEAR_MISS_V_MIN) return;
    let clearance = Infinity, kind = '';
    for (let d = 0; d < row.byLane.length; d++) {
      const def = row.byLane[d], m = standingIntervals(def, row.W, env.time, brokenUntil, panelsDown, iv);
      for (let k = 0; k < m; k++) {
        const cl = Math.max(0, iv[2 * k] - (c.x + C.CAR_HALF), c.x - C.CAR_HALF - iv[2 * k + 1]);
        if (cl < clearance) { clearance = cl; kind = def.kind; }
      }
    }
    if (clearance >= FL.NEAR_MISS_DIST) return;
    emit(EV.NEAR_MISS, id, clearance, kind, -1);
    addFlow(c, aux[id], env, FL.W_NEAR_MISS);
  }

  // ---------------------------------------------------------------------------------------------- barricades that rise again
  /** A broken obstacle is cleared to come back once, REARM_LEAD before its time, and only with no car close behind it or in its place. */
  function rearm() {
    for (let q = down.length - 1; q >= 0; q--) {
      const oid = down[q];
      if (env.time < brokenUntil[oid] - I.REARM_LEAD) continue;
      let near = false;
      for (let id = 0; id < n && !near; id++) {
        if (racers[id].respawnTimer > 0 || racers[id].isGhost) continue;
        const d = (((rowSOf[oid] - aux[id].s) % L) + L) % L;
        near = d < I.REARM_CLEAR || d > L - I.REARM_ON;
      }
      if (near) brokenUntil[oid] += I.REARM_RETRY; else { down[q] = down[down.length - 1]; down.pop(); }
    }
  }

  function rowsNear(id, row, rowS) {
    let met = false;
    for (let d = 0; d < row.byLane.length; d++) {
      const def = row.byLane[d];
      if (I.BY_KIND[def.kind].solid) met = meet(id, row, rowS, def) || met; else if (rowS === aux[id].nextRowS) burn(id, row, rowS, def);
      if (racers[id].respawnTimer > 0) return;
    }
    if (met && row.byLane.length > 1) settle(id, row, rowS);
  }
  function step(dt) {
    if (!tk.rows.length) return;
    rearm();
    for (let id = 0; id < n; id++) {
      const c = racers[id], a = aux[id], m = cars[id];
      if (c.respawnTimer > 0 || c.isGhost) continue;
      if (!a.falling && !m.pinned) {
        stepSlide(id, dt);
        if (a.nextRowS - a.s < S.REACH) rowsNear(id, tk.rows[a.nextRowK], a.nextRowS);
        if (c.respawnTimer === 0 && a.s - m.lastS < S.REACH) rowsNear(id, tk.rows[m.lastK], m.lastS);
      }
      if (c.respawnTimer > 0) continue;
      while (a.s >= a.nextRowS) {
        const row = tk.rows[a.nextRowK], missed = m.metS !== a.nextRowS;
        m.lastK = a.nextRowK; m.lastS = a.nextRowS;
        const nx = rowAfter(tk, a.nextRowK, a.nextRowS); a.nextRowK = nx.k; a.nextRowS = nx.s;
        if (missed && !a.falling && !c.finished) nearMiss(id, row);
      }
      // a car that cannot get off a solid is handed to the drone
      if (env.time - m.metT < S.FRESH && c.speed <= S.PRESS_V && a.crashT === 0) { m.stuck += dt; if (m.stuck > S.STUCK && !c.finished) { m.stuck = 0; wreck(c, 'crash'); continue; } }
      else if (env.time - m.metT > 1) m.stuck = 0;
    }
    for (let k = 0; k < crushers.length; k++) { const q = crushers[k]; wasDown[q.def.id] = blockedIntervals(q.def, q.W, env.time, iv); }
  }
  function holds(id, dt) {
    const a = aux[id];
    if (a.crashT <= 0) return false;
    a.crashT -= dt;
    if (a.crashT <= 0) { a.crashT = 0; wreck(racers[id], 'crash'); }
    return true;
  }
  function clearOf(s) {
    for (let k = 0; k < tk.rows.length; k++) {
      let d = (((tk.rows[k].s - s) % L) + L) % L; if (d > L / 2) d -= L;
      if (d < S.RESPAWN_BEFORE && d > -S.RESPAWN_AFTER) return s + d + S.RESPAWN_AFTER;
    }
    return s;
  }
  function overlap(id) {
    const a = aux[id], m = cars[id];
    if (racers[id].respawnTimer > 0 || m.pinned || a.falling || !tk.rows.length) return 0;
    let deep = 0;
    pose(id);
    for (let k = 0; k < tk.rows.length; k++) {
      let d = (((tk.rows[k].s - a.s) % L) + L) % L; if (d > L / 2) d -= L;
      if (Math.abs(d) > S.REACH) continue;
      for (const def of tk.rows[k].defs) {
        if (!I.BY_KIND[def.kind].solid || (racers[id].isAirborne && racers[id].y > heightOf(def, tk.rows[k].W))) continue;
        const count = standingIntervals(def, tk.rows[k].W, env.time, brokenUntil, panelsDown, iv);
        for (let q = 0; q < count; q++) if (touch(m.body, footprint(def.kind, a.s + d, iv[2 * q], iv[2 * q + 1], box), hit)) deep = Math.max(deep, hit.depth);
      }
    }
    return deep;
  }
  const against = (id) => cars[id].metT === env.time;
  return { step, place, holds, clearOf, against, overlap };
}
