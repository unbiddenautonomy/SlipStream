// src/render/debris.js — the pieces of a barricade a car drove through (contact pass).
//
// createDebris({ track }) -> { group, active, smash(obstacle, W, panel, car), onEvent(e), update(race, dt), dispose() }
// pieceGeometry(shape, surface, box) -> BufferGeometry | null   the triangles of one surface whose middle lies in a box, centred (pure)
//
// The pieces are the barricade's own: its slats (each snapped in two), its posts and its concrete feet, cut out of the
// modelled piece at load, or plain boxes while the model is not there. They fly in track coordinates (s along the lap, x
// across, y up), so they follow the road round a bend, bounce off its surface and its edges, come to rest lying flat and
// shrink away. What is down is read from the race (panelsDown, brokenUntil); an OBSTACLE_BREAK only says who drove through.
// Presentation only: a fixed pool, a random stream of its own, nothing allocated in update.
import { Box3, BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, InstancedMesh, Matrix4, MeshStandardMaterial, Quaternion, Vector3 } from 'three';
import { RACE_EVENTS as EV, createTrackFrame } from '../contracts.js';
import { mulberry32 } from '../engine/prng.js';
import { obstacleX, panelCount } from '../engine/obstacles.js';
import { MODEL_POSE, PIECE_BOX } from './obstacleModels.js';
import { modelShape, MODEL_SURFACES } from './modelKit.js';
import { surfaceMaterial } from './scenery.js';
import { bloomGuard } from './glow.js';

export const DEBRIS = Object.freeze({
  panels: 6,                                          // barricades in the air at once; a further one takes the oldest pieces
  gravity: 14, drag: 0.5, slide: 3.2, bounce: 0.35,   // m/s2, 1/s in the air, 1/s on the road, share of the falling speed
  life: [2.6, 4.2], shrink: 0.35,                     // s a piece is seen, s it takes to go
  carry: [0.75, 1.7], up: [1, 5.5], side: 6, away: 6, // share of the car's speed, m/s up, m/s sideways, m/s away from the car's middle
  spin: 11,                                           // rad/s
  range: 400,                                         // m from the player: further away nothing flies
});
const SLATS = 9, PANEL = PIECE_BOX.barricade_slats, HEIGHT = MODEL_POSE.barricadeHeight;
/** The kinds of piece: the surface and box they are cut from, the plain box that stands in, where they start (model metres), how many a panel has. */
const KINDS = Object.freeze([
  { name: 'slat', surface: 'paint', box: [-1.81, 1.81, 0.33, 0.5, -0.3, -0.18], plain: [3.6, 0.16, 0.08], color: 0xd8482e, count: SLATS * 2, scale: 0.5 },
  { name: 'post', surface: 'metal', box: [-1.56, -1.45, 0.2, 2.3, -0.3, 1.3], plain: [0.08, 1.99, 0.3], color: 0x7d838b, count: 4, scale: 1 },
  { name: 'foot', surface: 'concrete', box: [-1.76, -1.24, -0.1, 0.32, -0.64, -0.06], plain: [0.48, 0.38, 0.54], color: 0xa9a69e, count: 8, scale: 1 },
]);

export function pieceGeometry(shape, surface, box) {
  const g = shape && shape.body, k = g ? shape.surfaces.indexOf(surface) : -1, group = k >= 0 ? g.groups.find((q) => q.materialIndex === k) || (g.groups.length === 0 ? { start: 0, count: g.index.count } : null) : null;
  if (!group) return null;
  const names = ['position', 'normal', 'uv', 'color'].filter((n) => g.attributes[n]), out = Object.fromEntries(names.map((n) => [n, []]));
  const p = g.attributes.position, ix = g.index;
  for (let t = group.start; t < group.start + group.count; t += 3) {
    const v = [ix.getX(t), ix.getX(t + 1), ix.getX(t + 2)], mid = (axis) => v.reduce((s, i) => s + p[axis](i), 0) / 3;
    const x = mid('getX'), y = mid('getY'), z = mid('getZ');
    if (x < box[0] || x > box[1] || y < box[2] || y > box[3] || z < box[4] || z > box[5]) continue;
    for (const n of names) { const a = g.attributes[n]; for (const i of v) for (let c = 0; c < a.itemSize; c++) out[n].push(a.getComponent(i, c)); }
  }
  if (!out.position.length) return null;
  const geo = new BufferGeometry();
  for (const n of names) geo.setAttribute(n, new Float32BufferAttribute(out[n], g.attributes[n].itemSize));
  const c = new Box3().setFromBufferAttribute(geo.attributes.position).getCenter(new Vector3());
  geo.translate(-c.x, -c.y, -c.z);
  return geo;
}

export function createDebris({ track }) {
  const group = new Group(); group.name = 'debris';
  const L = track.length, D = DEBRIS, rng = mulberry32(0x5b1a7e11), between = (r) => r[0] + (r[1] - r[0]) * rng();
  const shape = modelShape('barricade_slats'), owned = [];
  const pools = track.obstacles.some((o) => o.kind === 'barrier_low') ? KINDS.map((kind) => {
    const cut = pieceGeometry(shape, kind.surface, kind.box), geo = cut || new BoxGeometry(...kind.plain);
    const mat = cut ? surfaceMaterial(MODEL_SURFACES[kind.surface], true) : bloomGuard(new MeshStandardMaterial({ color: kind.color, roughness: 0.7, metalness: 0.1 }));
    const n = kind.count * D.panels, mesh = new InstancedMesh(geo, mat, n);
    mesh.frustumCulled = false; mesh.count = 0; mesh.name = `debris-${kind.name}`;
    group.add(mesh); owned.push(geo, mat);
    // s, x, y | their speeds | life left | scale along its length ; and its turn: now, and while it flies an axis and a rate
    return { kind, mesh, n, next: 0, move: new Float64Array(n * 6), life: new Float32Array(n), turn: Array.from({ length: n }, () => new Quaternion()), axis: Array.from({ length: n }, () => new Vector3(0, 1, 0)), rate: new Float32Array(n) };
  }) : [];
  const seen = new Uint8Array(track.obstacles.length), breaker = new Int8Array(track.obstacles.length).fill(-1);
  const m = new Matrix4(), q = new Quaternion(), flat = new Quaternion(), pos = new Vector3(), size = new Vector3(), basis = new Matrix4(), f = createTrackFrame();
  const UP = new Vector3(0, 1, 0), side = new Vector3();
  let active = 0;

  /** One barricade (`panel`, counted from the left) of obstacle `o` flies apart; `car` = { x, speed, vx } drove through it. */
  function smash(o, W, panel, car) {
    const c = obstacleX(o, W), h = (o.widthRatio * W) / 2, count = panelCount(2 * h), w = (2 * h) / count;
    const middle = c - h + (panel + 0.5) * w, stretch = w / (PANEL[1] - PANEL[0]);
    for (const pool of pools) for (let k = 0; k < pool.kind.count; k++) {
      const i = pool.next, at = i * 6, v = pool.move; pool.next = (i + 1) % pool.n;
      let x = 0, y = 0, z = 0;                        // where the piece was in the standing barricade
      if (pool.kind.name === 'slat') { const row = k >> 1; x = (k & 1 ? 0.9 : -0.9) * stretch; y = 0.42 + row * 0.209; z = -0.24 + row * 0.075; }
      else if (pool.kind.name === 'post') { x = (-1.5 + k) * stretch; y = 1.24; z = 0.45; }
      else { x = (-1.5 + (k & 3)) * stretch; y = 0.1; z = k < 4 ? -0.35 : 1.2; }
      const heavy = pool.kind.name === 'foot', reach = Math.max(0, 1 - Math.abs(middle + x - car.x) / 3.5);      // pieces beside the car go with it less
      v[at] = o.t * L + z; v[at + 1] = middle + x; v[at + 2] = Math.max(0.1, y * HEIGHT);
      v[at + 3] = car.speed * between(D.carry) * (heavy ? 0.45 : 1) * (0.35 + 0.65 * reach);
      v[at + 4] = car.vx * 0.3 + (rng() - 0.5) * 2 * D.side + Math.sign(middle + x - car.x || 1) * D.away * rng();
      v[at + 5] = between(D.up) * (heavy ? 0.35 : 1) * (0.4 + 0.6 * reach);
      pool.life[i] = between(D.life); pool.turn[i].identity();
      pool.axis[i].set(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(); pool.rate[i] = D.spin * (0.3 + rng()) * (heavy ? 0.5 : 1);
    }
  }

  return {
    group,
    get active() { return active; },
    smash,
    onEvent(e) { if (e.type === EV.OBSTACLE_BREAK && e.detail === 'barrier_low') breaker[e.value] = e.racerId; },
    update(race, dt) {
      if (!pools.length) return;
      // the barricades that went down since the last frame
      if (race && race.panelsDown) for (let k = 0; k < race.obstacles.length; k++) {
        const o = race.obstacles[k];
        if (o.kind !== 'barrier_low') continue;
        const mask = race.brokenUntil[o.id] > race.time ? race.panelsDown[o.id] : 0, fresh = mask & ~seen[o.id];
        seen[o.id] = mask;
        if (!fresh) continue;
        const car = race.racers[Math.max(0, breaker[o.id])], gap = Math.abs(o.t - race.racers[0].t);
        if (Math.min(gap, 1 - gap) * L > D.range) continue;
        for (let p = 0; p < 8; p++) if (fresh & (1 << p)) smash(o, track.getFrameAt(o.t, f).width, p, car);
      } else if (!race) seen.fill(0);
      active = 0;
      const air = Math.exp(-D.drag * dt), ground = Math.exp(-D.slide * dt), settle = 1 - Math.exp(-10 * dt);
      for (const pool of pools) {
        let shown = 0;
        const v = pool.move;
        for (let i = 0; i < pool.n; i++) {
          if (!(pool.life[i] > 0)) continue;
          pool.life[i] -= dt;
          if (pool.life[i] <= 0) continue;
          const at = i * 6;
          v[at + 5] -= D.gravity * dt;
          for (let c = 0; c < 3; c++) v[at + c] += v[at + 3 + c] * dt;
          const down = v[at + 2] <= 0.08;
          if (down) {                                 // on the road: it bounces, slides and comes to lie flat
            v[at + 2] = 0.08; v[at + 5] = v[at + 5] < -1.5 ? -v[at + 5] * D.bounce : 0; v[at + 3] *= ground; v[at + 4] *= ground; pool.rate[i] *= ground;
            side.set(0, 0, 1).applyQuaternion(pool.turn[i]); flat.setFromAxisAngle(UP, Math.atan2(side.x, side.z));
            pool.turn[i].slerp(flat, settle);
          } else { v[at + 3] *= air; v[at + 4] *= air; }
          pool.turn[i].premultiply(q.setFromAxisAngle(pool.axis[i], pool.rate[i] * dt));
          track.getFrameAt(v[at] / L - Math.floor(v[at] / L), f);
          const lim = f.width / 2 - 0.3;
          if (f.hasRails && Math.abs(v[at + 1]) > lim) { v[at + 1] = Math.sign(v[at + 1]) * lim; v[at + 4] *= -0.4; }
          // drawn like the barricade: local x along -binormal, z along the tangent
          basis.set(-f.binormal.x, f.normal.x, f.tangent.x, 0, -f.binormal.y, f.normal.y, f.tangent.y, 0, -f.binormal.z, f.normal.z, f.tangent.z, 0, 0, 0, 0, 1);
          pos.set(
            f.position.x + f.binormal.x * v[at + 1] + f.normal.x * v[at + 2],
            f.position.y + f.binormal.y * v[at + 1] + f.normal.y * v[at + 2],
            f.position.z + f.binormal.z * v[at + 1] + f.normal.z * v[at + 2]);
          const k = Math.min(1, pool.life[i] / D.shrink);
          m.makeRotationFromQuaternion(pool.turn[i]).premultiply(basis).scale(size.set(k * pool.kind.scale, k, k)).setPosition(pos);
          pool.mesh.setMatrixAt(shown++, m);
        }
        pool.mesh.count = shown; active += shown;
        if (shown) pool.mesh.instanceMatrix.needsUpdate = true;
      }
    },
    dispose() { group.removeFromParent(); for (const p of pools) p.mesh.dispose(); for (const o of owned) o.dispose(); owned.length = 0; },
  };
}
