// src/render/cameraRig.js — cameras (plan 06 section 6.3; Studio preview orbit, plan 04 section 4.4; 01 items F1 to F3).
//
// createCameraRig(camera) -> { setMode(mode), mode, setOrbitTrack(track), snap(view), update(view, dt), onEvent(e),
//                              setReducedMotion(b) }
// Modes: 'CHASE' and 'FIRST_PERSON' (the race; `C` toggles them) and 'ORBIT' (internal, the Studio preview).
//
// A race view is { track, time, player } where player carries the interpolated pose { t, x, y, pitch, suspension }
// and the public state the camera reads { speed, vx, yawSlip, boostTimer }. Presentation only: nothing here feeds
// back into the simulation, so the shake may use ordinary trigonometry and the render clock.
import { Box3, Vector3 } from 'three';
import { createTrackFrame } from '../contracts.js';
import { TUNING } from '../engine/tuning.js';
import { surfaceBasis } from '../engine/trackProfile.js';
import { clamp, lerp, smoothstep } from '../engine/prng.js';

const CAM = TUNING.camera;
/** Studio preview orbit (plan 04 section 4.4). */
const ORBIT = CAM.ORBIT;
const CH = CAM.CHASE, FP = CAM.FP, TR = CAM.TRAUMA;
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
  let needSnap = true;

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
    const h = q.psiVel + share * p.yawSlip;
    return out.copy(fr.tangent).multiplyScalar(Math.cos(h)).addScaledVector(eX, Math.sin(h)).normalize();
  }

  function stepThump(dt) {
    let left = dt;
    while (left > 1e-9) {
      const h = Math.min(SPRING_DT, left); left -= h;
      thumpVel += (-CAM.THUMP_OMEGA * CAM.THUMP_OMEGA * thump - 2 * CAM.THUMP_ZETA * CAM.THUMP_OMEGA * thumpVel) * h;
      thump = clamp(thump + thumpVel * h, -CAM.THUMP_MAX, CAM.THUMP_MAX);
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
    view.track.getFrameAt(p.t, fr);
    surfaceBasis(fr, p.x, eX, nL);
    nLprev.copy(nL); up.copy(nL); rollRate = 0; thump = 0; thumpVel = 0;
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
    if (amount > 0) {
      camera.rotateX(amount * CAM.SHAKE_MAX_ANGLE * n0);
      camera.rotateY(amount * CAM.SHAKE_MAX_ANGLE * n1);
      camera.rotateZ(amount * CAM.SHAKE_MAX_ANGLE * n2);
    }
  }

  function update(view, dt) {
    if (mode === 'ORBIT') updateOrbit(dt);
    else if (view && view.track) updateRace(view, dt);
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
      case 'wreck': trauma += TR.WRECK; break;
      case 'respawn': needSnap = true; break;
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
    setReducedMotion(b) { reducedMotion = !!b; },
    get reducedMotion() { return reducedMotion; },
    /** For the debug overlay and the dev checks. */
    get debug() { return { fov, trauma, thump, rollRate, up: up.clone() }; },
  };
}
