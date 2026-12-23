// src/garage/aeroLabScene.js — the garage's 3D side (Stage 3 prompt section 6.11). The studio, the car on its turntable, the aero lab
// and the camera. It draws nothing itself and knows nothing about the DOM: the caller renders `scene` with `camera`, feeds it
// pointer input and the free rectangle of the screen, and reads the lab's numbers back.
//
//   createAeroLabScene({ pipeline, kit, reflect = true, base }) ->
//     { scene, camera, studio, lab, state,
//       show(loadout), refresh(), setMode(mode), setFrame(rect, width, height), drag(dx, dy), zoom(factor), hold(on),
//       setReducedMotion(on), update(dt, time), readout(), labels(), dispose() }
//
// `pipeline` is src/render/pipeline.js (its makeEnvironment takes the studio's capture), `kit` is the session's high-detail
// car kit (owned by the garage hooks) and `base` the VehicleSpec the parts are fitted to (main.js passes createVehicleSpec()).
import { Scene, PerspectiveCamera } from 'three';
import { createStudio } from './showroom.js';
import { createAeroLab, LAB } from './aeroLab.js';
import { THERMAL } from './aeroFlow.js';
import { buildCarModel } from './carAssembler.js';
import { createVehicleSpec } from '../contracts.js';
import { SLOTS, resolveSpec, sanitizeKit, AERO_BALANCE } from './carParts.js';
import { paintOf, trailOf, glowOf, sanitizeLook, LOOK_SLOTS } from './loadouts.js';

/**
 * The garage camera. It stays on the car's -Z side and looks at a point on the turntable's axis; the TURNTABLE turns the car.
 * turn 0 shows the nose, pi/2 the car's left side, pi the tail. The distance is not a constant: the car is fitted to the free
 * rectangle of the screen (the part the panels leave open), so it is never cut off by a panel at any turntable angle.
 */
export const GARAGE_CAM = Object.freeze({
  fov: 34, near: 0.1, far: 400,
  radius: 2.25,                // metres: the circle the car's corners sweep on the turntable (the widest build reaches 2.24)
  margin: 0.96,                // share of the free rectangle the car may take
  zoomMin: 0.7, zoomMax: 1.4,  // the player's zoom, a factor on the fitted distance
  elevMin: 0.07, elevMax: 0.75,
  dragTurn: 0.008, dragElev: 0.005,    // radians per CSS pixel
  ease: 5,                     // 1/s toward a mode's view
  idle: 4, spin: 0.10,         // in the showroom the turntable turns by itself after `idle` seconds without input (rad/s)
  // per mode: where the camera goes when the mode is chosen. lookY: height of the look point; up: metres above it that must stay in view
  views: Object.freeze({
    off: Object.freeze({ turn: 0.64, elev: 0.20, lookY: 0.42, up: 0.95 }),
    tunnel: Object.freeze({ turn: 2.15, elev: 0.26, lookY: 0.72, up: 1.75 }),
    drift: Object.freeze({ turn: 2.50, elev: 0.46, lookY: 0.30, up: 1.0 }),
  }),
});
/** Ride height of the car's origin above the floor (the physics' hover height). */
export const RIDE = 0.35;
const REST = Object.freeze({ speed: 0, steer: 0, throttle: 0, suspension: 0, isAirborne: false, boost: 0, driftDir: 0, driftTier: 0, isLimpMode: false, bank: 0 });
/** The pose of the drift test: 40 m/s, on the throttle, counter-steering, the tail out to the left. */
const DRIFT = Object.freeze({ ...REST, speed: THERMAL.speed, steer: -0.5, throttle: 0.8, driftDir: 1, driftTier: 2, bank: THERMAL.bank });
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap = (a) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

/**
 * Camera distance that fits the car to a free rectangle of freeW x freeH CSS pixels in a view viewH pixels high.
 * Horizontally the circle of GARAGE_CAM.radius must fit (its tangent from the camera, not its diameter: the near corner of the car
 * is closer to the camera than its centre); vertically `up` metres above the look point must fit in half the rectangle.
 */
export function fitDistance(freeW, freeH, viewH, up, C = GARAGE_CAM) {
  const f = (viewH / 2) / Math.tan(C.fov * Math.PI / 360);
  return Math.max(C.radius / Math.sin(Math.atan(C.margin * freeW / (2 * f))), 2 * f * up / (C.margin * freeH));
}

export function createAeroLabScene({ pipeline, kit, reflect = true, base = createVehicleSpec() }) {
  const scene = new Scene(), camera = new PerspectiveCamera(GARAGE_CAM.fov, 16 / 9, GARAGE_CAM.near, GARAGE_CAM.far);
  camera.layers.enable(LAB.layer);
  const studio = createStudio({ pipeline, scene, reflect }), lab = createAeroLab({ stage: studio.stage });
  // The floor's mirror pass must not show the lab's lines and arrows. three's Reflector renders with a CLONE of the camera it is
  // drawn by (made the first time it sees that camera, layers included): take the lab's layer off that clone.
  studio.floor.getReflectionCamera?.(camera).layers.set(0);
  const V0 = GARAGE_CAM.views.off;
  const state = {
    mode: 'off', shown: null, model: null, spec: null, cue: { ...REST, time: 0 }, yaw: 0, reduced: false,
    turn: V0.turn, elev: V0.elev, lookY: V0.lookY, up: V0.up, zoom: 1, goal: null, idle: 0, held: false,
    frame: { x: 0, y: 0, w: 1280, h: 720, W: 1280, H: 720 }, dist: 10,
  };

  /** Put a build on the turntable. A change of paint or glow recolours the car that is there; a change of parts swaps the model. */
  function show(loadout) {
    const s = state.shown, parts = loadout.parts;
    const look = sanitizeLook(loadout.look);
    const pieces = sanitizeKit(loadout.kit, parts.chassis);
    if (s && SLOTS.every((k) => s.parts[k] === parts[k]) && Object.keys(pieces).every((k) => s.pieces[k] === pieces[k])) {
      if (s.liveryId !== loadout.liveryId || LOOK_SLOTS.some((k) => s.look[k] !== look[k])) state.model.setLivery(paintOf(loadout));
      if (s.glowId !== loadout.glowId) state.model.setGlow(glowOf(loadout.glowId));
      state.model.setTrail(trailOf(loadout));
    } else {
      if (state.model) { state.model.root.removeFromParent(); state.model.dispose(); }
      state.model = buildCarModel(kit, { parts, pieces, livery: paintOf(loadout), glow: glowOf(loadout.glowId), trail: trailOf(loadout), role: 'player' });
      state.model.root.position.y = RIDE; studio.stage.add(state.model.root);
      state.spec = resolveSpec(parts, base);
      state.model.update(state.cue, 5);                                        // the new car appears in the pose the old one had
      lab.setBuild(state.model, state.spec, AERO_BALANCE[parts.wing]);
    }
    state.shown = { parts: { ...parts }, liveryId: loadout.liveryId, glowId: loadout.glowId, look, pieces };
  }
  /** Build the shown car again: a chassis' model file has arrived. */
  function refresh() { const s = state.shown; if (!s) return; state.shown = null; show({ parts: s.parts, liveryId: s.liveryId, glowId: s.glowId, look: s.look, kit: s.pieces }); }
  /** mode: 'off' (showroom) | 'tunnel' | 'drift'. The camera goes to the mode's view; the player can still turn it. */
  function setMode(mode) {
    if (!GARAGE_CAM.views[mode] || mode === state.mode) return;
    state.mode = mode; lab.setMode(mode, 1); state.idle = 0;
    const v = GARAGE_CAM.views[mode]; state.goal = { turn: v.turn, elev: v.elev };
  }
  /** rect: the free rectangle { x, y, w, h } of a width x height canvas, all in CSS pixels. The car is centred in it and fitted to it. */
  function setFrame(rect, width, height) {
    const f = state.frame; f.x = rect.x; f.y = rect.y; f.w = Math.max(80, rect.w); f.h = Math.max(80, rect.h); f.W = width; f.H = height;
    camera.aspect = width / height;
    // move the picture, not the camera: the look point lands on the centre of the free rectangle and the perspective stays symmetric about it
    camera.setViewOffset(width, height, width / 2 - (f.x + f.w / 2), height / 2 - (f.y + f.h / 2), width, height);
  }
  /** Pointer drag in CSS pixels: horizontal turns the turntable, vertical raises or lowers the camera. */
  function drag(dx, dy) { state.turn += dx * GARAGE_CAM.dragTurn; state.elev = clamp(state.elev + dy * GARAGE_CAM.dragElev, GARAGE_CAM.elevMin, GARAGE_CAM.elevMax); state.goal = null; state.idle = 0; }
  /** factor > 1 moves the camera away. */
  function zoom(factor) { state.zoom = clamp(state.zoom * factor, GARAGE_CAM.zoomMin, GARAGE_CAM.zoomMax); state.idle = 0; }
  /** The pointer is down on the stage: the turntable does not start turning by itself under the player's hand. */
  function hold(on) { state.held = on; state.idle = 0; }
  function setReducedMotion(on) { state.reduced = on; }

  function update(dt, time) {
    const C = GARAGE_CAM, v = C.views[state.mode], k = state.reduced ? 1 : 1 - Math.exp(-C.ease * dt);
    if (state.goal) {
      const dT = wrap(state.goal.turn - state.turn), dE = state.goal.elev - state.elev;
      state.turn += dT * k; state.elev += dE * k;
      if (Math.abs(dT) < 0.002 && Math.abs(dE) < 0.002) state.goal = null;
    } else if (state.mode === 'off' && !state.held && !state.reduced) {
      state.idle += dt; if (state.idle > C.idle) state.turn += C.spin * Math.min(1, (state.idle - C.idle) / 2) * dt;
    }
    state.lookY += (v.lookY - state.lookY) * k; state.up += (v.up - state.up) * k;
    // the car: at rest, or held in the drift test's pose and turned out of its path by the test's slip angle
    const drift = state.mode === 'drift', test = lab.state.test;
    state.yaw += ((drift && test ? test.slip : 0) - state.yaw) * k;
    studio.setTurn(state.turn + state.yaw);
    if (state.model) { Object.assign(state.cue, drift ? DRIFT : REST); state.cue.time = time; state.model.update(state.cue, dt); }
    lab.update(dt, time, state.yaw);
    // the camera
    const f = state.frame; state.dist = fitDistance(f.w, f.h, f.H, state.up) * state.zoom;
    camera.position.set(0, state.lookY + Math.sin(state.elev) * state.dist, -Math.cos(state.elev) * state.dist);
    camera.lookAt(0, state.lookY, 0); camera.updateMatrixWorld();
  }
  return {
    scene, camera, studio, lab, state, show, refresh, setMode, setFrame, drag, zoom, hold, setReducedMotion, update,
    /** The lab's numbers for the readout: see aeroLab.js. */
    readout: () => lab.readout(),
    /** Label positions in CSS pixels of the canvas: [{ id, text, x, y, visible }], the same array every call. */
    labels: () => lab.labels(camera, state.frame.W, state.frame.H),
    /** Frees the studio, the lab and the shown car's materials. The kit is the caller's. */
    dispose() { if (state.model) { state.model.root.removeFromParent(); state.model.dispose(); state.model = null; } lab.dispose(); studio.dispose(); },
  };
}
