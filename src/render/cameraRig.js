// src/render/cameraRig.js — cameras (plan 06 section 6.3; Studio preview orbit, plan 04 section 4.4; 01 items F1 to F3).
//
// createCameraRig(camera) -> { setMode(mode), mode, setOrbitTrack(track), snap(view), update(view, dt), onEvent(e),
//                              onContact(feel), setReducedMotion(b) }
// Modes: 'CHASE' and 'FIRST_PERSON' (the race; `C` toggles them) and 'ORBIT' (internal, the Studio preview).
//
// A race view is { track, time, player } where player carries the interpolated pose { t, x, y, pitch, suspension }
// and the public state the camera reads { speed, vx, yawSlip, boostTimer }. Presentation only: nothing here feeds
// back into the simulation, so the shake may use ordinary trigonometry and the render clock.
// Stage 4: when view.player.jet is set the camera follows a jet (prompt 8.4). It is placed in track coordinates, kept
// inside the deck, the tube and the side walls (view.corridor is the race's per-track data with tk.jet) and converted
// with jetToWorld, so it follows the course through loops, shafts and inverted pieces. Neither view follows a barrel
// roll unless setRollCamera('spin') asks for it and reduced motion is off. setLevelCamera(true) keeps both views nearly
// level: they lean LEVEL_BANK_SHARE of the jet's bank, and a banked road does not tilt them either (levelling, below).
import { Box3, Vector3 } from 'three';
import { createTrackFrame } from '../contracts.js';
import { TUNING } from '../engine/tuning.js';
import { surfaceBasis } from '../engine/trackProfile.js';
import { clamp, lerp, smoothstep } from '../engine/prng.js';
import { jetToWorld, deckHeight, canopy } from '../engine/jetPhysics.js';
import { sample } from '../engine/carPhysics.js';
import { jetBasis } from './jetPose.js';

const CAM = TUNING.camera;
/** Studio preview orbit (plan 04 section 4.4). */
const ORBIT = CAM.ORBIT;
const CH = CAM.CHASE, FP = CAM.FP, TR = CAM.TRAUMA, KI = CAM.KICK, JC = CAM.JET, J = TUNING.jet;
export const JET_EYE = [0, 0.40, -0.95];     // the pilot's eye in the jet's model space (jetRig JET.EYE)
const DEG = Math.PI / 180;
const RACE_NEAR = 0.3, RACE_FAR = 6000;
const SPRING_DT = 1 / 240;            // the thump spring is integrated in substeps of at most this much

const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));

export function createCameraRig(camera) {
  let mode = 'ORBIT';
  let reducedMotion = false;
  const orbit = { centre: new Vector3(), radius: 500, elapsed: 0 };
  const box = new Box3();

  // race camera state
  const fr = createTrackFrame();
  const P = new Vector3(), eX = new Vector3(), nL = new Vector3(), nLprev = new Vector3();
  const up = new Vector3(0, 1, 0), fwdS = new Vector3(0, 0, -1), fwd = new Vector3();
  const eye = new Vector3(), look = new Vector3(), right = new Vector3(), tmp = new Vector3();
  let fov = CH.FOV_MIN, rollRate = 0, trauma = 0, thump = 0, thumpVel = 0, clock = 0;
  let kickS = 0, kickX = 0, kickVS = 0, kickVX = 0;      // the throw of a contact: metres along the road and across it, and their speeds
  let needSnap = true;
  // jet camera state: the smoothed offset from the jet in track coordinates, the camera's bank, the spin of a roll
  const jet = { ds: JC.BACK, dx: 0, dy: JC.RISE, bank: 0, level: false, levelled: 0, roll: 0, spinDir: 0, rollCamera: 'steady', speedScale: 1 };
  const jfr = createTrackFrame(), jP = new Vector3(), jF = new Vector3(), jU = new Vector3(), jUp = new Vector3(), CAN = { rho: 0, cy: 0 };

  function setOrbitTrack(track) {
    box.makeEmpty();
    for (const f of track.frames) box.expandByPoint(f.position);
    box.getCenter(orbit.centre);
    orbit.radius = ORBIT.RADIUS_K * box.min.distanceTo(box.max);
    orbit.elapsed = 0;
  }

  function updateOrbit(dt) {
    orbit.elapsed += dt;
    const a = ORBIT.RATE * orbit.elapsed, r = orbit.radius, ce = Math.cos(ORBIT.ELEVATION), se = Math.sin(ORBIT.ELEVATION);
    camera.position.set(orbit.centre.x + r * ce * Math.sin(a), orbit.centre.y + r * se, orbit.centre.z + r * ce * Math.cos(a));
    camera.up.set(0, 1, 0);
    camera.lookAt(orbit.centre);
    if (camera.fov !== ORBIT.FOV || camera.far !== ORBIT.FAR_K * r) {
      camera.fov = ORBIT.FOV; camera.far = ORBIT.FAR_K * r; camera.near = Math.max(0.3, r / 2000);
      camera.updateProjectionMatrix();
    }
  }

  // ------------------------------------------------------------------------------------------------- race cameras
  /** Up-vector smoothing with the anti-parallel guard (01 item F2): rotate about the tangent when nearly opposite. */
  function smoothUp(target, lambda, dt) {
    const k = 1 - Math.exp(-lambda * dt), d = up.dot(target);
    if (d > 0.9999) { up.copy(target); return; }
    if (d < -0.99) { up.applyAxisAngle(fr.tangent, k * Math.PI).normalize(); return; }
    const a = Math.acos(d), s = Math.sin(a);
    tmp.copy(target).multiplyScalar(Math.sin(k * a) / s);
    up.multiplyScalar(Math.sin((1 - k) * a) / s).add(tmp).normalize();
  }

  /** Frame, surface basis, velocity angle, speed fraction and roll rate of the view (06 section 6.3, "Shared"). */
  function shared(view, dt) {
    const p = view.player;
    view.track.getFrameAt(p.t, fr);
    view.track.trackToWorld(p.t, p.x, p.y, P);
    surfaceBasis(fr, p.x, eX, nL);
    const rate = dt > 0 ? Math.acos(clamp(nLprev.dot(nL), -1, 1)) / dt : 0;
    rollRate = damp(rollRate, rate, CAM.ROLLRATE_LAMBDA, dt);
    nLprev.copy(nL);
    return {
      psiVel: Math.atan2(p.vx, Math.sqrt(Math.max(0, p.speed * p.speed - p.vx * p.vx))),
      speedFrac: smoothstep(clamp((p.speed - CAM.FOV_V0) / (CAM.FOV_V1 - CAM.FOV_V0), 0, 1)),
      rollCut: clamp(rollRate / CAM.ROLLRATE_REF, 0, 1),
    };
  }

  /** Reduced motion halves every FOV range (01 item F1). */
  const fovRange = (lo, hi) => (reducedMotion ? lo + (hi - lo) / 2 : hi);

  function fovTarget(p, q) {
    const boost = p.boostTimer > 0 ? CAM.BOOST_FOV : 0;
    if (mode === 'FIRST_PERSON') return lerp(FP.FOV_MIN, fovRange(FP.FOV_MIN, lerp(FP.FOV_MAX, CAM.FP_FOV_MAX_ROLLING, q.rollCut)), q.speedFrac) + boost;
    return lerp(CH.FOV_MIN, fovRange(CH.FOV_MIN, lerp(CH.FOV_MAX, CAM.FOV_MAX_ROLLING, q.rollCut)), q.speedFrac) + boost;
  }

  /** The direction the camera wants to face: travel direction plus a share of the visual drift angle. */
  function facing(p, q, share, out) {
    const h = q.psiVel + (p.spinTimer > 0 ? 0 : share * p.yawSlip);      // the view does not go round with a car that spins
    return out.copy(fr.tangent).multiplyScalar(Math.cos(h)).addScaledVector(eX, Math.sin(h)).normalize();
  }

  function stepThump(dt) {
    let left = dt;
    while (left > 1e-9) {
      const h = Math.min(SPRING_DT, left); left -= h;
      thumpVel += (-CAM.THUMP_OMEGA * CAM.THUMP_OMEGA * thump - 2 * CAM.THUMP_ZETA * CAM.THUMP_OMEGA * thumpVel) * h;
      thump = clamp(thump + thumpVel * h, -CAM.THUMP_MAX, CAM.THUMP_MAX);
      kickVS += (-KI.OMEGA * KI.OMEGA * kickS - 2 * KI.ZETA * KI.OMEGA * kickVS) * h; kickS = clamp(kickS + kickVS * h, -KI.MAX, KI.MAX);
      kickVX += (-KI.OMEGA * KI.OMEGA * kickX - 2 * KI.ZETA * KI.OMEGA * kickVX) * h; kickX = clamp(kickX + kickVX * h, -KI.MAX, KI.MAX);
    }
  }

  function setProjection(f) {
    if (camera.fov !== f || camera.near !== RACE_NEAR || camera.far !== RACE_FAR) {
      camera.fov = f; camera.near = RACE_NEAR; camera.far = RACE_FAR;
      camera.updateProjectionMatrix();
    }
  }

  /** Set every smoothed quantity to its target (track load, race start, mode change, respawn). */
  function snap(view) {
    if (!view || !view.track || mode === 'ORBIT') { needSnap = true; return; }
    const p = view.player;
    if (p.jet) { snapJet(view); return; }
    view.track.getFrameAt(p.t, fr);
    surfaceBasis(fr, p.x, eX, nL);
    nLprev.copy(nL); up.copy(nL); rollRate = 0; thump = 0; thumpVel = 0; kickS = kickX = kickVS = kickVX = 0;
    const q = shared(view, 0);
    facing(p, q, mode === 'FIRST_PERSON' ? FP.SLIP_SHARE : CH.SLIP_SHARE, fwdS);
    fov = fovTarget(p, q);
    needSnap = false;
  }

  function updateRace(view, dt) {
    if (needSnap) snap(view);
    clock += dt;
    const p = view.player, q = shared(view, dt), fpMode = mode === 'FIRST_PERSON';
    trauma = Math.max(0, trauma - CAM.TRAUMA_DECAY * dt);
    stepThump(dt);
    if (fpMode) {
      facing(p, q, FP.SLIP_SHARE, fwd);
      fwd.multiplyScalar(Math.cos(p.pitch)).addScaledVector(nL, Math.sin(p.pitch)).normalize();   // pitches with the car in the air
      smoothUp(nL, FP.UP_LAMBDA, dt);
      eye.copy(P).addScaledVector(fwd, FP.EYE_FORWARD).addScaledVector(up, FP.EYE_UP + p.suspension);
      look.copy(eye).addScaledVector(fwd, FP.LOOK);
    } else {
      facing(p, q, CH.SLIP_SHARE, fwd);
      fwdS.lerp(fwd, 1 - Math.exp(-CH.DIR_LAMBDA * dt)).normalize();
      smoothUp(nL, CH.UP_LAMBDA, dt);
      const dist = lerp(CH.DIST_MIN, CH.DIST_MAX, q.speedFrac);
      eye.copy(P).addScaledVector(fwdS, -dist).addScaledVector(up, CH.HEIGHT + thump);
      look.copy(P).addScaledVector(fwdS, CH.LOOK_AHEAD).addScaledVector(up, CH.LOOK_UP);
    }
    // the throw of a contact: the eye goes on toward what was hit, the look point less, so the view also turns a little
    const thrown = fpMode ? KI.FP : 1;
    eye.addScaledVector(fr.tangent, thrown * kickS).addScaledVector(eX, thrown * kickX);
    look.addScaledVector(fr.tangent, thrown * KI.LOOK * kickS).addScaledVector(eX, thrown * KI.LOOK * kickX);
    fov = damp(fov, fovTarget(p, q), CAM.FOV_LAMBDA, dt);
    setProjection(fov);

    // shake: trauma squared, cut while the road rolls fast, halved in first person, none with reduced motion
    const amount = reducedMotion ? 0 : trauma * trauma * (1 - CAM.SHAKE_ROLL_CUT * q.rollCut) * (fpMode ? FP.SHAKE_SCALE : 1);
    const n0 = Math.sin(2 * Math.PI * CAM.SHAKE_FREQS[0] * clock);
    const n1 = Math.sin(2 * Math.PI * CAM.SHAKE_FREQS[1] * clock + 1.7);
    const n2 = Math.sin(2 * Math.PI * CAM.SHAKE_FREQS[2] * clock + 3.4);
    right.subVectors(look, eye).cross(up).normalize();
    camera.position.copy(eye).addScaledVector(right, amount * CAM.SHAKE_MAX_OFFSET * n1).addScaledVector(up, amount * CAM.SHAKE_MAX_OFFSET * n2);
    camera.up.copy(up);
    camera.lookAt(look);
    if (kickX !== 0) camera.rotateZ(-KI.TILT * kickX);
    if (amount > 0) {
      camera.rotateX(amount * CAM.SHAKE_MAX_ANGLE * n0);
      camera.rotateY(amount * CAM.SHAKE_MAX_ANGLE * n1);
      camera.rotateZ(amount * CAM.SHAKE_MAX_ANGLE * n2);
    }
  }

  // ------------------------------------------------------------------------------------------------- the jet's cameras
  const speedFracJet = (p) => clamp(p.speed / (jet.speedScale * JC.SPEED_REF), 0, 1);
  function jetFov(p) { const f = smoothstep(speedFracJet(p)), boost = p.boostTimer > 0 ? CAM.BOOST_FOV : 0; return mode === 'FIRST_PERSON' ? lerp(FP.FOV_MIN, fovRange(FP.FOV_MIN, FP.FOV_MAX), f) + boost : lerp(CH.FOV_MIN, fovRange(CH.FOV_MIN, CH.FOV_MAX), f) + boost; }
  /** The chase offset this frame wants: behind along the heading's share, above, lowered as the jet climbs. */
  function chaseTarget(p, out) {
    const a = CH.SLIP_SHARE * p.heading, gamma = Math.asin(clamp(p.vy / Math.max(p.speed, 1), -1, 1));
    out.ds = JC.BACK * Math.cos(a); out.dx = -JC.BACK * Math.sin(a); out.dy = JC.RISE - JC.PITCH_SHARE * JC.BACK * Math.sin(gamma);
    return out;
  }
  const want = { ds: 0, dx: 0, dy: 0 };
  /** Clamp a camera point (s, x, y) inside the corridor's solids: above the deck, inside a tube, inside the side walls. */
  function clampJet(tk, s, x, y, out) {
    const L = tk.L, sw = ((s % L) + L) % L, q = sw / tk.ds, i = Math.min(tk.N - 1, Math.floor(q)), f = tk.track.frames[i], jt = tk.jet;
    const W = sample(tk.W, q), blend = sample(tk.blend, q);
    const xm = sample(jt.xs, q) + J.SIDE_MARGIN - JC.SIDE_IN;
    x = clamp(x, -xm, xm);
    if (!f.isGap) y = Math.max(y, deckHeight(f.profileType, W, blend, x, sample(tk.lift, q)) + JC.DECK_CLEAR);
    if (jt.tube[i]) {
      canopy(W, blend, CAN);
      const r = CAN.rho - JC.TUBE_CLEAR, dy = y - CAN.cy, d = Math.hypot(x, dy);
      if (d > r) { x *= r / d; y = CAN.cy + dy * (r / d); }
    }
    out.s = sw; out.x = x; out.y = y;
    return out;
  }
  const cpt = { s: 0, x: 0, y: 0 };
  function snapJet(view) {
    const p = view.player;
    chaseTarget(p, want); jet.ds = want.ds; jet.dx = want.dx; jet.dy = want.dy;
    jet.bank = 0; jet.levelled = 0; jet.roll = 0; jet.spinDir = 0; jet.speedScale = view.speedScale || 1;
    view.track.getFrameAt(p.t, fr); up.copy(fr.normal); nLprev.copy(fr.normal);
    if (jet.level) jet.levelled = levelling(fr);
    rollRate = 0; thump = 0; thumpVel = 0;
    fov = jetFov(p);
    needSnap = false;
  }
  /**
   * The roll about the road's direction that takes the road's own bank out of the view of a level camera: all of it up to
   * LEVEL_FULL, then less and less, none from LEVEL_NONE on. A loop, a spiral or a road overhead still turns the view, or
   * left and right would swap for the pilot. None either where the road stands on end and "level" has no meaning.
   */
  function levelling(f) {
    const T = f.tangent, N = f.normal, flat = Math.sqrt(Math.max(0, 1 - T.y * T.y));
    // N against the world's up seen along T: the sine is T . (N x up), the cosine is up . N (up's part along T drops out)
    const a = Math.atan2(T.x * -N.z + T.z * N.x, N.y), d = Math.abs(a);
    const share = d <= JC.LEVEL_FULL ? 1 : d >= JC.LEVEL_NONE ? 0 : (JC.LEVEL_FULL / d) * ((JC.LEVEL_NONE - d) / (JC.LEVEL_NONE - JC.LEVEL_FULL));
    return a * share * smoothstep(clamp((flat - JC.LEVEL_STEEP[0]) / (JC.LEVEL_STEEP[1] - JC.LEVEL_STEEP[0]), 0, 1));
  }

  function updateJet(view, dt) {
    if (needSnap) snapJet(view);
    clock += dt;
    const p = view.player, tk = view.corridor, fpMode = mode === 'FIRST_PERSON';
    trauma = Math.max(0, trauma - CAM.TRAUMA_DECAY * dt);
    stepThump(dt);
    const steerBank = p.steer * J.BANK_MAX;
    if (fpMode) {
      jet.bank = damp(jet.bank, (jet.level ? JC.LEVEL_BANK_SHARE : JC.FP_BANK_SHARE) * steerBank, JC.FP_BANK_LAMBDA, dt);
      jetBasis(view.track, p, jP, jF, jU, jfr, false);
      jet.levelled = damp(jet.levelled, jet.level ? levelling(jfr) : 0, JC.LEVEL_LAMBDA, dt);
      right.crossVectors(jF, jU);
      eye.copy(jP).addScaledVector(right, JET_EYE[0]).addScaledVector(jU, JET_EYE[1]).addScaledVector(jF, -JET_EYE[2]);
      look.copy(eye).addScaledVector(jF, FP.LOOK);
      up.copy(jU);
      let roll = jet.bank + jet.levelled;
      if (jet.rollCamera === 'spin' && !reducedMotion && p.barrelTimer > 0 && jet.spinDir) roll += jet.spinDir * 2 * Math.PI * smoothstep(1 - p.barrelTimer / J.ROLL_TIME);
      jUp.copy(up).applyAxisAngle(jF, roll);
      jet.roll = roll;
    } else {
      jet.bank = clamp(damp(jet.bank, (jet.level ? JC.LEVEL_BANK_SHARE : JC.BANK_SHARE) * steerBank, JC.BANK_LAMBDA, dt), -JC.BANK_MAX, JC.BANK_MAX);
      chaseTarget(p, want);
      const k = 1 - Math.exp(-JC.OFFSET_LAMBDA * dt);
      jet.ds += (want.ds - jet.ds) * k; jet.dx += (want.dx - jet.dx) * k; jet.dy += (want.dy - jet.dy) * k;
      const s = p.t * tk.L;
      clampJet(tk, s - jet.ds, p.x + jet.dx, p.y + jet.dy + thump, cpt);
      jetToWorld(view.track, cpt.s / tk.L, cpt.x, cpt.y, eye, jfr);
      smoothUp(jfr.normal, CH.UP_LAMBDA, dt);
      jet.levelled = damp(jet.levelled, jet.level ? levelling(jfr) : 0, JC.LEVEL_LAMBDA, dt);
      jetToWorld(view.track, (((s + JC.LOOK_AHEAD) % tk.L) + tk.L) % tk.L / tk.L, p.x, p.y + JC.LOOK_UP, look, fr);
      tmp.subVectors(look, eye).normalize();
      // turned on a copy: `up` is the smoothed vector the next frame starts from, and a lean left in it would add up
      jet.roll = jet.bank + jet.levelled;
      jUp.copy(up).applyAxisAngle(tmp, jet.roll);
    }
    fov = damp(fov, jetFov(p), CAM.FOV_LAMBDA, dt);
    setProjection(fov);
    const amount = reducedMotion ? 0 : trauma * trauma * (fpMode ? FP.SHAKE_SCALE : 1);
    const n0 = Math.sin(2 * Math.PI * CAM.SHAKE_FREQS[0] * clock), n1 = Math.sin(2 * Math.PI * CAM.SHAKE_FREQS[1] * clock + 1.7), n2 = Math.sin(2 * Math.PI * CAM.SHAKE_FREQS[2] * clock + 3.4);
    right.subVectors(look, eye).cross(jUp).normalize();
    camera.position.copy(eye).addScaledVector(right, amount * CAM.SHAKE_MAX_OFFSET * n1).addScaledVector(jUp, amount * CAM.SHAKE_MAX_OFFSET * n2);
    camera.up.copy(jUp);
    camera.lookAt(look);
    if (amount > 0) { camera.rotateX(amount * CAM.SHAKE_MAX_ANGLE * n0); camera.rotateY(amount * CAM.SHAKE_MAX_ANGLE * n1); camera.rotateZ(amount * CAM.SHAKE_MAX_ANGLE * n2); }
  }

  function update(view, dt) {
    if (mode === 'ORBIT') updateOrbit(dt);
    else if (view && view.track) { if (view.player.jet && view.corridor) updateJet(view, dt); else updateRace(view, dt); }
  }

  /** A contact of the player's car (engine/hitFeel.js): a throw toward what it hit and a shake, both by its force. */
  function onContact(f) {
    if (f.id !== 0) return;
    const v = KI.V * f.force * (reducedMotion ? KI.REDUCED : 1);
    kickVS -= v * f.ns; kickVX -= v * f.nx;
    if (f.ns === 0 && f.nx === 0) thumpVel -= KI.DROP * (reducedMotion ? KI.REDUCED : 1);      // a crusher came down on it
    trauma = Math.min(1, trauma + KI.TRAUMA * f.force);
  }

  /** Player events add trauma or kick the thump spring (06 section 6.3, "Shake and thump"). */
  function onEvent(e) {
    const mine = e.racerId === 0 || (e.type === 'bump' && e.otherId === 0);
    if (!mine) return;
    switch (e.type) {
      case 'wall_scrape': trauma += Math.min(TR.SCRAPE_MAX, TR.SCRAPE_K * e.value); break;
      case 'hit': trauma += TR.HIT; break;
      case 'shield_block': trauma += TR.SHIELD; break;
      case 'bump': trauma += TR.BUMP; break;
      case 'boost': trauma += TR.BOOST; break;
      case 'jump_land':
        if (e.detail !== 'hop') trauma += clamp(e.value / TR.LAND_DIV, TR.LAND_MIN, TR.LAND_MAX);
        thumpVel -= CAM.THUMP_KICK * (reducedMotion ? 0.5 : 1) * e.value;
        break;
      case 'wreck': if (e.detail !== 'crash') trauma += TR.WRECK; break;      // a crash was felt when it happened
      case 'respawn': needSnap = true; break;
      case 'barrel_roll': if (e.value !== 0) jet.spinDir = e.value; break;
      default:
    }
    trauma = Math.min(1, trauma);
  }

  return {
    get mode() { return mode; },
    setMode(m) {
      if (m !== 'ORBIT' && m !== 'CHASE' && m !== 'FIRST_PERSON') throw new Error(`cameraRig: unknown mode ${m}`);
      if (m !== mode) { mode = m; needSnap = true; trauma = 0; }
    },
    setOrbitTrack,
    snap,
    update,
    onEvent,
    onContact,
    setReducedMotion(b) { reducedMotion = !!b; },
    /** 'steady' (default: no view follows a barrel roll) or 'spin' (the first-person view turns with it). */
    setRollCamera(m) { jet.rollCamera = m === 'spin' ? 'spin' : 'steady'; },
    /** true: the jet's views stay nearly level (see levelling); false: they lean with the jet and lie with the road. */
    setLevelCamera(on) { jet.level = !!on; },
    /** The jet camera's bank, in radians (tests and the debug overlay). */
    get jetBank() { return jet.bank; },
    /** The jet camera's whole roll about its view (bank, levelling, and the spin of a barrel roll in 'spin'), in radians: the ladder shows the rest. */
    get jetRoll() { return jet.roll; },
    /** The chase camera's last point in track coordinates { s, x, y } (tests). */
    get jetPoint() { return cpt; },
    get reducedMotion() { return reducedMotion; },
    /** For the debug overlay and the dev checks. */
    get debug() { return { fov, trauma, thump, rollRate, kickS, kickX, up: up.clone() }; },
  };
}
