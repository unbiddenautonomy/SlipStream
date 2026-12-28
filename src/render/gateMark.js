// src/render/gateMark.js — where the player's next gate stands on the screen (jet races).
//
//   createGateMark(camera) -> { update(race, track) }
//
// Returns one reused object { d, x, y, off, angle }, or null when there is no gate to point at: d metres ahead, x and y
// as shares of the picture (0..1 from the left and from the top), off true when the gate is out of the picture (x and y
// then lie on a box around the middle toward it, clear of the readouts in the corners, and `angle` is the direction,
// clockwise from up). Far ahead the road bends toward the gate, and an arrow would lead off it: none beyond ARROW metres.
// The HUD draws it (hud.js).
import { Vector3 } from 'three';
import { createTrackFrame } from '../contracts.js';
import { nextGateOf } from '../engine/jetGates.js';

// m: closer than NEAR the gate itself is plain to see; -1..1: the picture, and the box of the arrow
export const GATE_MARK = Object.freeze({ NEAR: 70, ARROW: 250, EDGE: 0.96, BOX_X: 0.5, BOX_Y: 0.5 });

export function createGateMark(camera) {
  const p = new Vector3(), v = new Vector3(), fr = createTrackFrame(), out = { d: 0, x: 0.5, y: 0.5, off: false, angle: 0 };
  return {
    update(race, track) {
      const me = race && race.racers[0];
      if (!race || !race.jetRace || !me || me.finished || me.respawnTimer > 0) return null;
      const next = nextGateOf(race, 0);
      if (!next || next.d < GATE_MARK.NEAR) return null;
      const g = next.gate;
      track.getFrameAt(g.t, fr);
      p.copy(fr.position).addScaledVector(fr.binormal, g.x).addScaledVector(fr.normal, g.y);
      camera.updateMatrixWorld();
      v.copy(p).applyMatrix4(camera.matrixWorldInverse);
      const behind = v.z > -camera.near;
      p.copy(v).applyMatrix4(camera.projectionMatrix);
      let x = p.x, y = p.y;                                   // -1..1, y up
      if (behind) { x = -x; y = -y; }                         // behind the camera the projection is mirrored
      out.off = behind || Math.max(Math.abs(x), Math.abs(y)) > GATE_MARK.EDGE;
      if (out.off) {
        if (next.d > GATE_MARK.ARROW) return null;
        const k = 1 / Math.max(Math.abs(x) / GATE_MARK.BOX_X, Math.abs(y) / GATE_MARK.BOX_Y, 1e-6);
        x *= k; y *= k; out.angle = Math.atan2(x * camera.aspect, y);
      }
      out.d = next.d; out.x = 0.5 + x / 2; out.y = 0.5 - y / 2;
      return out;
    },
  };
}
