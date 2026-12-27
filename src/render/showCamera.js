// src/render/showCamera.js — the cameras of the race behind the landing menu: a small set of shots, as a broadcast has them,
// cut one after another round the player's car.
//
// createShowCamera(camera) -> { update({ track, car, rivals, obstacles, jet }, dt), setFrame(rect, w, h), favour(tile), lean(x, y), restart(), shot, cut, focus }
//   car, rivals: poses (raceView.js); obstacles: the race's ObstacleDefs
//   rect: the part of a w x h window that the menu leaves free; the car is centred there
//   favour(tile): the menu's chosen tile. The camera moves over to a shot that belongs to it (TILE_SHOTS)
//   lean(x, y): the pointer's place, -1 to 1 each way: the camera gives way to it a little, so the picture has depth
//   cut: this picture has nothing to do with the last one    focus: metres to the car
// pickShot(scene, last, only) is pure: which shot comes next, and from which side.
//
// Every place is given in the road's own terms (metres along it, across it, above it), so a camera follows bends, banks
// and loops and never sinks into the ground. A shot is passed over where it would not work: another car in the line of
// sight, a tunnel's roof, a forked road. The camera leans toward the car when something stands in its own lane ahead.
import { Vector3 } from 'three';
import { deltaT, wrap01, createTrackFrame } from '../contracts.js';
import { jetToWorld } from '../engine/jetPhysics.js';
import { obstacleX } from '../engine/obstacles.js';
import { clamp, lerp, smoothstep } from '../engine/prng.js';

/**
 * cam: where the camera starts and ends, [along, across, above] from the car (metres; ahead and right are positive);
 * look: the point it looks at, the same way. `open` needs a road without a roof; `ahead` is a camera that stands still beside
 * the road, about that far in front of the car, and turns after it; `arc` swings out sideways by that much on its way past the car.
 */
export const SHOTS = Object.freeze([
  Object.freeze({ id: 'lead', time: 7, fov: 33, cam: [[8.6, 3.0, 0.70], [6.9, 1.7, 0.78]], look: [-1.4, 0, 0.50] }),
  Object.freeze({ id: 'crane', time: 6.5, fov: 40, cam: [[21, 6.5, 6.6], [12.5, 3.4, 2.7]], look: [-5.5, 0, 0.2], open: true }),
  Object.freeze({ id: 'flank', time: 6, fov: 38, cam: [[3.6, 6.1, 0.85], [-1.6, 5.7, 1.05]], look: [0.2, 0, 0.48] }),
  Object.freeze({ id: 'roadside', time: 5.5, fov: 30, ahead: 120, above: 2.9, look: [0, 0, 0.5], open: true }),
  Object.freeze({ id: 'chase', time: 6, fov: 48, cam: [[-7.6, 2.4, 1.7], [-6.0, -1.2, 1.25]], look: [9, 0, 0.9] }),
  Object.freeze({ id: 'orbit', time: 9, fov: 36, cam: [[5.4, 2.7, 0.55], [-4.6, 3.3, 0.85]], look: [0.1, 0, 0.45], arc: 1.9 }),
]);
/** The shots that go with a tile of the menu: the land for the tracks, the car itself for the garage, the field for the cups. The others show everything in turn. */
export const TILE_SHOTS = Object.freeze({ tracks: Object.freeze(['crane', 'roadside']), garage: Object.freeze(['orbit']), cups: Object.freeze(['chase', 'lead']) });
const HOLD = 0.28;                     // seconds a tile is chosen before the camera answers, so that running along the row moves nothing
const LEAN = 0.045, LEAN_RATE = 2.6;   // of the distance to the car, at the window's edge; and how soon the camera follows the pointer
const GLIDE = 1.15, SWING = 1.7;       // seconds of the move from one shot to another, and metres it swings out while it passes the car
const SIGHT = 1.7;                     // metres: how close to the line of sight another car may come
const ROOM = 3.4;                      // metres kept between the camera and another car
const TIGHT = 1.2;                     // metres nearer to the car than planned that a shot may come because the road ends there
const EDGE = 1.0;                      // metres kept from the road's edge
const NOSE = 3.8, FLANK = 2.0;           // metres along and across the road: a car this near the camera fills the picture, so it cuts at once
const CLOSE = 3;                       // metres: nearer than this to the player's own car there is nothing but paint to see
const SOON = 2.5;                      // seconds: a shot is not taken when a rival will be in its way that soon
const PATIENCE = 0.35;                 // seconds a car may cross the picture before the shot is given up
const LANE_LOOK = 60;                  // metres: how far ahead the camera sees what stands in its way
const NEAR = 0.2, FAR = 6000;

/** How far the point (s, x) is from the line between the car (0, 0) and the camera (cs, cx), and where along it (0 = car). */
function offLine(s, x, cs, cx) {
  const l2 = cs * cs + cx * cx || 1, u = clamp((s * cs + x * cx) / l2, 0, 1);
  return [Math.hypot(s - u * cs, x - u * cx), u];
}
/** Does another car stand in the picture or in the camera? The car's own length round it does not count. */
export function blocked(cs, cx, others) {
  for (const o of others) {
    if (Math.hypot(o.s - cs, o.x - cx) < ROOM) return true;
    const [d, u] = offLine(o.s, o.x, cs, cx);
    if (d < SIGHT && u * Math.hypot(cs, cx) > 2.6) return true;
  }
  return false;
}
/**
 * The next shot (pure). scene = { others: [{ s, x, v }] from the car (v: metres a second it gains on it), roof, fork, gap, post (false: no place beside the road
 * sees the car come), half (metres to the road's edge), x (the car's) }.
 * Shots come in SHOTS' order; the first one that works is taken, from the side with the most rivals in the picture.
 * only: the shots to choose from (their ids); when none of them works, any other will do.
 */
export function pickShot(scene, last = -1, only = null) {
  const soon = scene.others.map((o) => ({ s: o.s + SOON * (o.v || 0), x: o.x }));
  let spare = null;
  for (let n = 1; n <= SHOTS.length; n++) {
    const index = (last + n) % SHOTS.length, shot = SHOTS[index];
    if (only && !only.includes(shot.id)) continue;
    if (shot.open && scene.roof) continue;
    if (scene.gap && ['lead', 'flank', 'orbit'].includes(shot.id)) continue;      // it would look out of the gap at the road's end
    if (scene.fork && shot.id !== 'chase' && shot.id !== 'lead') continue;
    if (shot.ahead) { if (!scene.fork && scene.post !== false) return { index, side: scene.x >= 0 ? -1 : 1 }; continue; }
    let best = null;
    for (const side of [1, -1]) {
      const at = shot.cam.map(([s, x]) => [s, side * x]); if (shot.arc) at.push([0, side * (shot.cam[0][1] + shot.arc)]);
      if (at.some(([s, x]) => blocked(s, x, scene.others)) || blocked(at[at.length - 1][0], at[at.length - 1][1], soon)) continue;
      const over = Math.max(...at.map(([, x]) => Math.abs(scene.x + x) - (scene.half - EDGE)), 0);       // off the road: it would be held at the edge, closer to the car
      if (over > TIGHT) continue;
      const seen = scene.others.filter((o) => (at[0][0] > 0 ? o.s < -4 && o.s > -60 : o.s > 4 && o.s < 70)).length;
      const score = seen - over + (Math.sign(at[0][1]) === -Math.sign(scene.x) ? 0.5 : 0);
      if (!best || score > best.score) best = { index, side, score };
    }
    if (best) return best;
    if (!spare) spare = { index, side: scene.x >= 0 ? -1 : 1 };
  }
  return only ? pickShot(scene, last) : spare || { index: 0, side: 1 };
}

const V = new Vector3(), W = new Vector3();
/**
 * Does the road itself hide the car? A camera beside a bend, a crest or a loop can have the deck between it and the car.
 * The line from the car to the camera is cut with the road's cross-section every few metres between the two.
 * `verge`: metres beyond the road's edges that the line may lead over; further out stands the scenery.
 */
export function roadHides(track, eye, t, x, y = 0.6, verge = Infinity) {
  const L = track.length, car = track.trackToWorld(t, x, y, V), f = createTrackFrame();
  let ds = 0, near = Infinity;                          // how far along the road the camera stands: the nearest frame within 200 m
  for (let d = -200; d <= 200; d += 5) { const e = track.getFrameAt(wrap01(t + d / L), f).position.distanceTo(eye); if (e < near) { near = e; ds = d; } }
  W.copy(eye).sub(car);
  for (let k = 1, n = Math.floor(Math.abs(ds) / 5); k <= n; k++) {
    track.getFrameAt(wrap01(t + Math.sign(ds) * 5 * k / L), f);
    const along = W.dot(f.tangent), u = (f.position.dot(f.tangent) - car.dot(f.tangent)) / (Math.abs(along) < 1e-6 ? 1e-6 : along);
    if (u <= 0 || u >= 1) continue;
    const h = car.dot(f.normal) + u * W.dot(f.normal) - f.position.dot(f.normal), off = car.dot(f.binormal) + u * W.dot(f.binormal) - f.position.dot(f.binormal);
    if (Math.abs(off) > f.width / 2 + verge || (h < 0.05 && h > -8 && Math.abs(off) < f.width / 2 + 0.5)) return true;
  }
  return false;
}
const POSTS = Object.freeze([1, 0.8, 1.2, 0.6]);        // of `ahead`: where else a camera beside the road may stand
const VERGE = 4;

export function createShowCamera(camera) {
  const P = new Vector3(), look = new Vector3(), up = new Vector3(), fr = createTrackFrame(), car0 = createTrackFrame();
  const state = { index: -1, side: 1, age: 0, hidden: 0, x: 0, lean: 0, clock: 0, cut: true, post: null, only: null, wish: -1, fresh: true, focus: 10 };
  const at = { s: 0, x: 0, h: 0, fov: 40, ls: 0, lh: 0 }, from = { ...at, t: 1 };      // the camera's place from the car, and the one it is gliding from
  const hand = { x: 0, y: 0, toX: 0, toY: 0 }, side = new Vector3();
  const frame = { cx: 0.5, cy: 0.5, share: 1, w: 1280, h: 720 }, goal = { ...frame, set: false };

  const others = [];
  function survey(v) {
    const L = v.track.length, f = v.track.getFrameAt(v.car.t, car0);
    others.length = 0;
    for (const r of v.rivals) { const s = deltaT(v.car.t, r.t) * L; if (Math.abs(s) < 140) others.push({ s, x: r.x - v.car.x, v: r.speed - v.car.speed }); }
    let roof = v.jet || f.profileType === 'tunnel', fork = false, gap = false;
    for (let d = -20; d <= 260; d += 20) {               // what the shot will drive into before it ends
      const g = v.track.getFrameAt(wrap01(v.car.t + d / L), fr);
      if (g.profileType === 'tunnel' || g.normal.y < 0.5) roof = true;
      if (g.profileType === 'split') fork = true;
      if (g.isGap) gap = true;
    }
    const scene = { others, roof, fork, gap, half: f.width / 2, x: v.car.x };
    state.post = roof || fork ? null : findPost(v, SHOTS.find((s) => s.ahead));
    scene.post = !!state.post;
    return scene;
  }
  /** A place over the edge of the road, higher than a car and in the road's own plane (a banked wall has no verge), that sees the car come and go. */
  function findPost(v, shot) {
    const L = v.track.length;
    for (const share of POSTS) for (const side of v.car.x >= 0 ? [-1, 1] : [1, -1]) {
      const ahead = shot.ahead * share, t = wrap01(v.car.t + ahead / L), f = v.track.getFrameAt(t, fr);
      const over = f.normal.clone(), at = v.track.trackToWorld(t, side * (f.width / 2 - EDGE), shot.above, new Vector3());      // over the surface, which a halfpipe bends up at its edges
      let clear = true;
      for (let d = 0; d <= ahead + 50 && clear; d += 12) clear = !roadHides(v.track, at, wrap01(v.car.t + d / L), v.car.x, 0.6, VERGE);
      if (clear) return { t, at, up: over };
    }
    return null;
  }
  /** World place of (t, x, y) on the course; a jet's y counts from the road's middle plane. */
  const place = (v, t, x, y, out) => (v.jet ? jetToWorld(v.track, t, x, y, out, fr) : v.track.trackToWorld(t, x, y, out));

  /** On to the next shot. `glide`: move there, if both places are beside the car and on the same side of it; else a cut. */
  function cut(v, glide = false) {
    const was = state.index >= 0 && !state.post && glide, next = pickShot(survey(v), state.index, state.only), shot = SHOTS[next.index];
    const side = shot.cam ? Math.sign(shot.cam[0][1]) : 0, moves = was && side && Math.abs(at.x) > 1 && at.h < 4 && shot.cam[0][2] < 4;
    if (moves) { next.side = Math.sign(at.x) * side; Object.assign(from, at); from.t = 0; }
    else { from.t = 1; state.x = v.car.x; state.lean = 0; state.fresh = true; }
    state.index = next.index; state.side = next.side; state.age = 0; state.hidden = 0; state.cut = false;
    if (!shot.ahead) state.post = null;                 // survey found the place for the one that needs it
  }
  /** Something stands in the camera's own lane: how much it should lean in, 0 to 1. */
  function inTheWay(v, s, x) {
    const L = v.track.length, t = v.car.t + s / L, half = v.track.getFrameAt(wrap01(t), fr).width / 2;
    for (const d of v.obstacles) {
      const ds = deltaT(wrap01(t), d.t) * L;
      if (ds > -4 && ds < LANE_LOOK && Math.abs(obstacleX(d, 2 * half) - x) < d.widthRatio * half + 1.6) return 1;
    }
    return 0;
  }

  function update(v, dt, retake = false) {
    state.clock += dt; state.age += dt; if (!retake) state.fresh = false;
    const shot = SHOTS[Math.max(0, state.index)];
    if (state.cut || state.age > shot.time) cut(v);
    else if (state.wish >= 0 && state.clock > state.wish) { state.wish = -1; if (state.only && !state.only.includes(shot.id)) cut(v, true); }
    const s = SHOTS[state.index], L = v.track.length, k = v.jet ? 1.5 : 1, a = smoothstep(clamp(state.age / s.time, 0, 1));
    state.x += (v.car.x - state.x) * (1 - Math.exp(-3.2 * dt));
    let fov = s.fov, ls = s.look[0], lh = s.look[2];
    if (state.post) {
      P.copy(state.post.at); up.copy(state.post.up);
      state.hidden = roadHides(v.track, P, v.car.t, v.car.x, v.car.y + 0.6) ? state.hidden + dt : 0;
      if (state.hidden > PATIENCE || deltaT(v.car.t, state.post.t) * L < -70) state.age = s.time;          // out of sight, or gone past: on to the next shot
    } else {
      const [c0, c1] = s.cam; let cs = lerp(c0[0], c1[0], a) * k, cx = state.side * (lerp(c0[1], c1[1], a) + (s.arc || 0) * Math.sin(Math.PI * a)) * k, ch = lerp(c0[2], c1[2], a) * k;
      if (from.t < 1) {
        from.t = Math.min(1, from.t + dt / GLIDE); const b = smoothstep(from.t), out = Math.sin(Math.PI * b);
        if (from.s * cs < 0) cx += state.side * Math.sign(c0[1]) * SWING * out;
        cs = lerp(from.s, cs, b); cx = lerp(from.x, cx, b); ch = lerp(from.h, ch, b); fov = lerp(from.fov, fov, b); ls = lerp(from.ls, ls, b); lh = lerp(from.lh, lh, b);
      }
      Object.assign(at, { s: cs, x: cx, h: ch, fov, ls, lh });
      const half = v.track.getFrameAt(wrap01(v.car.t + cs / L), fr).width / 2;
      state.lean += (inTheWay(v, cs, state.x + cx) - state.lean) * (1 - Math.exp(-5 * dt));
      cx *= 1 - 0.72 * state.lean;
      const x = clamp(state.x + cx, EDGE - half, half - EDGE), h = ch + 0.5 * state.lean + v.car.y * (v.jet ? 1 : 0.6);
      const t = wrap01(v.car.t + cs / L);
      place(v, t, x, h, P);
      up.copy(v.track.getFrameAt(t, fr).normal);
      // a car that stays between the camera and the player's, or drives into the camera: the shot is over
      const back = []; let hit = Math.hypot(cs, x - v.car.x) < CLOSE;             // or the road's edge has pushed it against the car itself
      for (const r of v.rivals) {
        const d = deltaT(v.car.t, r.t) * L; if (Math.abs(d) < 30) back.push({ s: d, x: r.x - v.car.x });
        if (Math.abs(d - cs) < NOSE && Math.abs(r.x - x) < FLANK && h < 2) hit = true;
      }
      if (hit && !retake) { cut(v); update(v, 0, true); return; }
      state.hidden = blocked(cs, x - v.car.x, back) ? state.hidden + dt : 0;
      if (state.hidden > PATIENCE && state.age > 1.2) state.age = s.time;
    }
    place(v, wrap01(v.car.t + ls * k / L), v.car.x + state.side * s.look[1], v.car.y + lh, look);
    if (state.post) fov = clamp(2 * Math.atan(3.6 / Math.max(4, P.distanceTo(look))) * 180 / Math.PI, 11, 52);
    // an operator's hands: slow, small, never the same twice
    const c = state.clock, d = P.distanceTo(look) * 0.004;
    look.x += d * (Math.sin(c * 1.9) + 0.6 * Math.sin(c * 4.7 + 1)); look.y += d * (Math.sin(c * 2.3 + 2) + 0.5 * Math.sin(c * 5.3));
    // the part of the window that is free, and the pointer: the camera eases over to both
    const e = 1 - Math.exp(-LEAN_RATE * dt), reach = LEAN * Math.min(20, P.distanceTo(look));
    hand.x += (hand.toX - hand.x) * e; hand.y += (hand.toY - hand.y) * e;
    side.subVectors(look, P).cross(up).normalize(); P.addScaledVector(side, reach * hand.x).addScaledVector(up, -0.5 * reach * hand.y);
    for (const key of ['cx', 'cy', 'share']) frame[key] += (goal[key] - frame[key]) * e;
    camera.position.copy(P); camera.up.copy(up); camera.lookAt(look);
    state.focus = P.distanceTo(place(v, v.car.t, v.car.x, v.car.y + 0.5, V));
    camera.near = NEAR; camera.far = FAR;
    camera.fov = clamp(2 * Math.atan(Math.tan(fov * Math.PI / 360) / frame.share) * 180 / Math.PI, 8, 80);
    camera.setViewOffset(frame.w, frame.h, frame.w * (0.5 - frame.cx), frame.h * (0.5 - frame.cy), frame.w, frame.h);
  }
  return {
    update,
    /** The part of the window that the menu leaves free. The car keeps its size in it. */
    setFrame(rect, w, h) {
      frame.w = w; frame.h = h; goal.cx = (rect.x + rect.w / 2) / w; goal.cy = (rect.y + rect.h / 2) / h;
      goal.share = clamp(Math.min(rect.h / h / 0.8, rect.w / w / 0.6), 0.45, 1);
      if (!goal.set || state.cut) { goal.set = true; frame.cx = goal.cx; frame.cy = goal.cy; frame.share = goal.share; }
    },
    favour(tile) { const only = TILE_SHOTS[tile] || null; if (only === state.only) return; state.only = only; state.wish = state.clock + HOLD; },
    lean(x, y) { hand.toX = clamp(x, -1, 1); hand.toY = clamp(y, -1, 1); },
    restart() { state.index = -1; state.cut = true; },
    get shot() { return state.index < 0 ? null : SHOTS[state.index].id; },
    get cut() { return state.fresh; },
    get focus() { return state.focus; },
  };
}
