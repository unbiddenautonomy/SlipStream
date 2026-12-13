// src/render/cameraRig.js — cameras (plan 06 section 6.3; Studio preview orbit, plan 04 section 4.4).
//
// createCameraRig(camera) -> { setMode(mode), mode, setOrbitTrack(track), snap(view), update(view, dt), onEvent(e),
//                              setReducedMotion(b) }
// Modes: 'ORBIT' (internal, the Studio preview). CHASE and FIRST_PERSON arrive with the drivable game (slice 8).
import { Box3, Vector3 } from 'three';

/** Studio preview orbit (plan 04 section 4.4). */
export const ORBIT = Object.freeze({ RADIUS_K: 0.75, RATE: 0.08, ELEVATION: (35 * Math.PI) / 180, FOV: 50, FAR_K: 4 });

export function createCameraRig(camera) {
  let mode = 'ORBIT';
  let reducedMotion = false;
  const orbit = { centre: new Vector3(), radius: 500, elapsed: 0 };
  const box = new Box3();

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

  function update(view, dt) {
    if (mode === 'ORBIT') updateOrbit(dt);
  }

  return {
    get mode() { return mode; },
    setMode(m) { mode = m; },
    setOrbitTrack,
    snap() {},
    update,
    onEvent() {},
    setReducedMotion(b) { reducedMotion = !!b; void reducedMotion; },
  };
}
