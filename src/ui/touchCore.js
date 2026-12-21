// src/ui/touchCore.js — the touch controls' rules, without a DOM (mobile plan sections 2 and 5.2). Pure: Node tests it all.
//
//   layout(opts)            where everything is: the stick's zone and the buttons as circles, in CSS pixels
//   hitTest(plan, x, y)     what a finger that lands there takes: a button id, 'stick' or null
//   createTouchCore()       the fingers: down, move, up, tick -> held values and one-shot presses
//
// The rules a player feels:
//  - GAS is held, as the throttle key is. The finger that pressed it keeps the gas on until it lifts, wherever it slides:
//    onto DRIFT (held while it is there), over OVERDRIVE, FIRE or ABSORB (one press each time it enters). Only while it
//    is on BRAKE is the gas cut. So one thumb does what W with Shift, E or F does.
//  - Any other button works on its own too, for a second finger.
//  - The stick's centre is where the thumb lands; past its radius the centre trails the thumb, so a turn back is immediate.
//  - OVERDRIVE is a switch: the engine wants the key held, and forces it off at low charge until a fresh press.

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export const TOUCH = Object.freeze({
  BASE_H: 342,                    // px: the screen height the sizes below are drawn for
  K_MIN: 0.85, K_MAX: 1.2,        // the scale's range before the player's own button size
  FIT_MIN: 0.6, FIT_STEP: 0.02,   // a layout that does not fit is shrunk in these steps
  RADIUS: 56,                     // px: stick travel for full steer
  STEER_DEAD: 0.10, STEER_POWER: 1.3,
  PITCH_DEAD: 0.35,               // a thumb never moves exactly sideways: steering must not tilt the car
  ZONE: 0.45,                     // share of the width that steers
  EDGE: 20,                       // px at the screen edge left to the browser's own swipe
  SLOP: 8,                        // px around a button that still count when a finger lands
  TOP: 8, TOP_D: 44, TOP_GAP: 6,  // the small buttons at the top centre
  CENTRE: 82,                     // px each side of the middle kept free for the speed readout
  RIGHT_TOP: 84,                  // px at the top right kept free for the lap times
  RESET_HOLD: 0.4,                // s: a reset costs a respawn, so it is held
  OD_WAIT: 0.25,                  // s the engine has to accept Overdrive before the switch falls back
});

/** The right-hand buttons: centre from the right and bottom edges, diameter (px at scale 1). */
const RIGHT = Object.freeze({
  gas: [64, 62, 92], brake: [153, 47, 66], drift: [130, 134, 72], overdrive: [50, 160, 66],
  fire: [206, 112, 60], absorb: [232, 48, 54],
});
/** With no throttle to hold (a jet, or auto-accelerate) DRIFT takes the big place, and the weapons move one place in. */
const NO_GAS = Object.freeze({ drift: RIGHT.gas, brake: RIGHT.brake, overdrive: RIGHT.overdrive, fire: RIGHT.drift, absorb: RIGHT.fire });
/** Tilt mode (the phone steers): the left thumb has a big BRAKE, or a jet's AIR BRAKE, and LEVEL beside it. */
const LEFT = Object.freeze({ main: [64, 62, 92], level: [153, 47, 52] });
/** The buttons of a race: a jet rolls where a car brakes, and without GAS the big place revs the start until GO. */
function rightSet({ jet = false, auto = false, rev = false, tilt = false, tiltGas = false }) {
  if (tilt) {
    const held = !jet && !tiltGas && !auto;                // a car whose gas is a button to hold: DRIFT sits beside it
    const big = jet ? (rev ? 'gas' : 'roll') : held || (auto && !tiltGas && rev) ? 'gas' : 'drift', arc = { overdrive: RIGHT.overdrive, absorb: RIGHT.brake };
    return held ? { gas: RIGHT.gas, drift: RIGHT.drift, fire: RIGHT.fire, ...arc } : { [big]: RIGHT.gas, fire: RIGHT.drift, ...arc };
  }
  if (!jet && !auto) return RIGHT;
  const { drift, brake, ...rest } = NO_GAS;
  return { [rev ? 'gas' : 'drift']: drift, [jet ? 'roll' : 'brake']: brake, ...rest };
}

/** Buttons that act while a finger is on them; the others act once when a finger lands on or slides onto them. */
const HOLD = new Set(['gas', 'brake', 'drift', 'steerLeft', 'steerRight', 'reset']);
const NO_TILT = Object.freeze({ steer: 0, pitch: 0, throttle: 0, brake: 0 });
const TOP_IDS = ['reset', 'camera', 'pause'];

/**
 * @param {{ w: number, h: number, insets?: {left?: number, right?: number, top?: number, bottom?: number}, scale?: number,
 *   swap?: boolean, combat?: boolean, jet?: boolean, auto?: boolean, rev?: boolean, arrows?: boolean, tilt?: boolean, tiltGas?: boolean }} o
 *   scale: the player's button size; swap: mirrored; auto: the car accelerates by itself; rev: the race has not begun;
 *   arrows: two buttons instead of the stick (cars only: a jet needs the stick's second axis); tilt: the phone steers, no
 *   stick; tiltGas: and leaning it is a car's gas and brake
 * @returns {{ k: number, radius: number, zone: object|null, rest: {x: number, y: number}|null, buttons: {id: string, x: number, y: number, d: number}[] }}
 */
export function layout(o) {
  const base = clamp(o.h / TOUCH.BASE_H, TOUCH.K_MIN, TOUCH.K_MAX) * (o.scale || 1);
  let plan = null;
  for (let k = base; ; k -= TOUCH.FIT_STEP) {
    plan = place(o, k);
    if (fits(plan, o) || k - TOUCH.FIT_STEP < TOUCH.FIT_MIN) return plan;
  }
}

const insetsOf = (o) => ({ left: 0, right: 0, top: 0, bottom: 0, ...(o.insets || {}) });

function place(o, k) {
  const { w, h, swap = false, combat = false, jet = false, arrows = false } = o, i = insetsOf(o), buttons = [];
  const mx = (x) => (swap ? w - x : x);
  // mirrored, the action side is the left one and keeps its own inset
  const actionInset = swap ? i.left : i.right, steerInset = swap ? i.right : i.left;
  const put = (id, [r, b, d]) => buttons.push({ id, x: mx(w - actionInset - r * k), y: h - i.bottom - b * k, d: d * k });
  const set = rightSet(o);
  for (const id of Object.keys(set)) if (combat || (id !== 'fire' && id !== 'absorb')) put(id, set[id]);
  const step = TOUCH.TOP_D + TOUCH.TOP_GAP;
  TOP_IDS.forEach((id, n) => buttons.push({ id, x: w / 2 + (n - 1) * step, y: i.top + TOUCH.TOP + TOUCH.TOP_D / 2, d: TOUCH.TOP_D }));
  const top = i.top + TOUCH.TOP + TOUCH.TOP_D + TOUCH.SLOP, x0 = Math.max(TOUCH.EDGE, steerInset), x1 = w * TOUCH.ZONE;
  if (o.tilt) {
    for (const [id, [l, b, d]] of [[jet ? 'drift' : 'brake', LEFT.main], ['level', LEFT.level]]) buttons.push({ id, x: mx(steerInset + l * k), y: h - i.bottom - b * k, d: d * k });
    return { k, radius: TOUCH.RADIUS * k, zone: null, rest: null, buttons };
  }
  if (arrows && !jet) {
    const d = 84 * k, y = h - i.bottom - 62 * k;
    buttons.push({ id: swap ? 'steerRight' : 'steerLeft', x: mx(steerInset + 64 * k), y, d }, { id: swap ? 'steerLeft' : 'steerRight', x: mx(steerInset + 168 * k), y, d });
    return { k, radius: TOUCH.RADIUS * k, zone: null, rest: null, buttons };
  }
  const zone = swap ? { x0: w - x1, x1: w - x0, y0: top, y1: h - i.bottom } : { x0, x1, y0: top, y1: h - i.bottom };
  return { k, radius: TOUCH.RADIUS * k, zone, rest: { x: mx(steerInset + 108 * k), y: h - i.bottom - 90 * k }, buttons };
}

/** Inside the safe area, clear of each other, of the speed readout and of the lap times. */
export function fits(plan, o) {
  const i = insetsOf(o), B = plan.buttons;
  for (let n = 0; n < B.length; n++) {
    const b = B[n], r = b.d / 2;
    if (b.x - r < i.left - 0.01 || b.x + r > o.w - i.right + 0.01 || b.y - r < i.top - 0.01 || b.y + r > o.h - i.bottom + 0.01) return false;
    if (!TOP_IDS.includes(b.id)) {
      if (Math.abs(b.x - o.w / 2) < TOUCH.CENTRE + r) return false;
      if (b.y - r < i.top + TOUCH.RIGHT_TOP) return false;
    }
    for (let m = n + 1; m < B.length; m++) if (Math.hypot(b.x - B[m].x, b.y - B[m].y) < r + B[m].d / 2) return false;
  }
  return true;
}

/** The button under a finger, the nearest centre where two areas meet; else 'stick' in its zone; else null. */
export function hitTest(plan, x, y, slop = TOUCH.SLOP) {
  let best = null, bd = Infinity;
  for (const b of plan.buttons) {
    const d = Math.hypot(x - b.x, y - b.y) - b.d / 2;
    if (d <= slop && d < bd) { bd = d; best = b.id; }
  }
  if (best) return best;
  const z = plan.zone;
  return z && x >= z.x0 && x <= z.x1 && y >= z.y0 && y <= z.y1 ? 'stick' : null;
}

/** One stick axis: a dead zone, rescaled past it, then a power curve; full at the radius. */
export function axis(v, dead, power = 1) {
  const u = clamp((Math.abs(v) - dead) / (1 - dead), 0, 1);
  return u === 0 ? 0 : Math.sign(v) * u ** power;
}

/** Move the thumb of a stick `{ cx, cy }` to (x, y): the centre trails it past the radius. */
export function stickMove(stick, x, y, radius) {
  const dx = x - stick.cx, dy = y - stick.cy, d = Math.hypot(dx, dy);
  if (d > radius) { const f = (d - radius) / d; stick.cx += dx * f; stick.cy += dy * f; }
  stick.x = x; stick.y = y;
  stick.steer = axis((x - stick.cx) / radius, TOUCH.STEER_DEAD, TOUCH.STEER_POWER);
  stick.pitch = axis((y - stick.cy) / radius, TOUCH.PITCH_DEAD);      // thumb down: nose up, as on a pad
  return stick;
}

/**
 * The throttle: GAS held, in every phase (in the countdown it revs the start, exactly as the key does). With
 * auto-accelerate the car drives by itself, but only from GO on: a throttle held through the countdown always stalls.
 */
export function throttleOf({ gas, brake, auto = false, phase = 'racing' }) {
  if (brake) return 0;
  return gas || (auto && phase === 'racing') ? 1 : 0;
}

export function createTouchCore() {
  const fingers = new Map();             // pointer id -> { on: button id | 'stick' | null, from: where it landed, gas: it has been on GAS }
  let plan = { buttons: [], zone: null, radius: TOUCH.RADIUS }, taps = [];
  const stick = { active: false, cx: 0, cy: 0, x: 0, y: 0, steer: 0, pitch: 0 };
  let od = false, odWas = false, odAge = 0, resetAge = 0, resetDone = false, lastSide = 1;

  const isOn = (id) => { for (const f of fingers.values()) if (f.on === id) return true; return false; };
  const gasOn = () => { for (const f of fingers.values()) if (f.gas && f.on !== 'brake') return true; return false; };

  function tap(id) {
    if (id === 'overdrive') { od = !od; odAge = 0; odWas = false; }
    taps.push(id);
  }
  function enter(f, id) {
    f.on = id;
    if (id === 'gas') f.gas = true;
    if (id && id !== 'stick' && !HOLD.has(id)) tap(id);
  }
  function down(pid, x, y) {
    const id = hitTest(plan, x, y);
    if (!id || (id === 'stick' && stick.active)) return null;
    const f = { on: null, gas: false, from: id };
    fingers.set(pid, f);
    if (id === 'stick') { f.on = 'stick'; stick.active = true; stick.cx = x; stick.cy = y; stickMove(stick, x, y, plan.radius); }
    else enter(f, id);
    return id;
  }
  function move(pid, x, y) {
    const f = fingers.get(pid);
    if (!f) return;
    if (f.on === 'stick') { stickMove(stick, x, y, plan.radius); return; }
    // the small top buttons never take a finger that slides onto them, and never give one away
    if (TOP_IDS.includes(f.from)) { if (hitTest(plan, x, y) !== f.from) f.on = null; return; }
    // a slide enters a button at its rim, not at the wider area a landing finger gets; off every button it keeps the last hold
    const id = hitTest(plan, x, y, 0);
    if (!id || id === 'stick' || id === f.on || TOP_IDS.includes(id)) return;
    enter(f, id);
  }
  function up(pid) {
    const f = fingers.get(pid);
    if (!f) return;
    fingers.delete(pid);
    if (f.on === 'stick') { stick.active = false; stick.steer = 0; stick.pitch = 0; }
  }

  /**
   * Once per drawn frame: writes the held values into `out` and returns the presses since the last call.
   * @param {{ phase: string, isOverdrive: boolean, auto?: boolean, dt: number, tilt?: object|null }} s   tilt: what the
   *   phone's own movement says (tiltCore.read), or null
   */
  function tick(out, s) {
    const lean = s.tilt || NO_TILT;
    out.steer = clamp(lean.steer + stick.steer + (isOn('steerRight') ? 1 : 0) - (isOn('steerLeft') ? 1 : 0), -1, 1);
    out.pitch = clamp(stick.pitch + lean.pitch, -1, 1);
    if (Math.abs(out.steer) > 0.05) lastSide = out.steer > 0 ? 1 : -1;
    out.brake = isOn('brake') ? 1 : 0;
    out.throttle = out.brake ? 0 : Math.max(throttleOf({ gas: gasOn(), brake: false, auto: s.auto, phase: s.phase }), lean.throttle);
    out.brake = Math.max(out.brake, lean.brake);
    out.airBrake = isOn('drift');
    // the Overdrive switch falls back when the engine ended Overdrive, or did not take it in time
    if (od) {
      odAge += s.dt;
      if (s.isOverdrive) odWas = true;
      else if (odWas || odAge > TOUCH.OD_WAIT) od = false;
    }
    out.overdrive = od;
    const presses = taps.map((id) => (id === 'roll' ? (lastSide > 0 ? 'rollRight' : 'rollLeft') : id)).filter((id) => id !== 'overdrive');
    taps = [];
    if (!isOn('reset')) { resetAge = 0; resetDone = false; }
    else if (!resetDone && (resetAge += s.dt) >= TOUCH.RESET_HOLD) { resetDone = true; presses.push('respawn'); }
    return presses;
  }

  /** Let go of everything: a pause, a lost window, the end of a race. */
  function release() {
    fingers.clear(); taps = [];
    stick.active = false; stick.steer = 0; stick.pitch = 0;
    od = false; odWas = false; odAge = 0; resetAge = 0; resetDone = false;
  }

  return {
    down, move, up, tick, release, stick,
    /** A new layout. `keep`: fingers on what both layouts have stay (at GO the steering thumb is not dropped). */
    setPlan(p, keep = false) {
      plan = p;
      if (!keep) { release(); return; }
      for (const [pid, f] of fingers) if (f.on !== 'stick' && !p.buttons.some((b) => b.id === f.on)) fingers.delete(pid);
    },
    /** What to draw as pressed: a GAS finger lights GAS wherever it is. */
    isLit: (id) => (id === 'gas' ? gasOn() : id === 'overdrive' ? od : isOn(id)),
    resetProgress: () => clamp(resetAge / TOUCH.RESET_HOLD, 0, 1),
    get plan() { return plan; },
  };
}
