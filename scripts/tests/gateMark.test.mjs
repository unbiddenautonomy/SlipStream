// The marker on the player's next gate (render/gateMark.js): on the gate while it is in the picture, an arrow toward it when not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PerspectiveCamera, Vector3 } from 'three';
import { createJetSpec, createRaceConfig, createTrackFrame } from '../../src/contracts.js';
import { createRace } from '../../src/engine/race.js';
import { buildJetCatalog, buildJetCourse } from '../../src/tracks/jetCourses.js';
import { GATE_MARK, createGateMark } from '../../src/render/gateMark.js';

const track = buildJetCourse(buildJetCatalog()[0]);
const race = createRace(track, createRaceConfig({ laps: 3, aiCount: 0, raceSeed: 1, ghostEnabled: false, playerSpec: createJetSpec() }), {});
const g = race.jetElements.gates[1], fr = createTrackFrame(), at = new Vector3();
track.getFrameAt(g.t, fr); at.copy(fr.position).addScaledVector(fr.binormal, g.x).addScaledVector(fr.normal, g.y);
/** The marker with the gate `d` metres ahead of the jet and the camera `d` metres before it, turned by `yaw` and `pitch`. */
function mark(d, yaw = 0, pitch = 0) {
  const camera = new PerspectiveCamera(68, 16 / 9, 0.3, 6000), a = race.aux[0];
  a.jet.nextGateK = 1; a.jet.nextGateS = g.s; a.s = g.s - d;
  camera.up.copy(fr.normal); camera.position.copy(at).addScaledVector(fr.tangent, -d); camera.lookAt(at);
  camera.rotateY(yaw); camera.rotateX(pitch);
  const m = createGateMark(camera).update(race, track);
  return m && { ...m };
}

test('gate marker: on the gate in the picture, gone close to it and after the finish', () => {
  const m = mark(300);
  assert.ok(!m.off && Math.abs(m.x - 0.5) < 1e-6 && Math.abs(m.y - 0.5) < 1e-6 && Math.abs(m.d - 300) < 1e-6);
  assert.ok(mark(300, 0.3).x > 0.55, 'the camera turned left: the gate is on the right');
  assert.ok(mark(300, 0, 0.2).y > 0.55, 'the camera turned up: the gate is low');
  assert.equal(mark(GATE_MARK.NEAR - 1), null);
  race.racers[0].finished = true; assert.equal(mark(300), null); race.racers[0].finished = false;
});

test('gate marker: out of the picture an arrow points to the gate, beside and behind, and only when it is near', () => {
  const right = mark(200, 1.2), left = mark(200, -1.2), behindRight = mark(200, 2.6), up = mark(200, 0, -1);
  assert.ok(right.off && Math.abs(right.angle - Math.PI / 2) < 0.05 && Math.abs(right.x - (0.5 + GATE_MARK.BOX_X / 2)) < 1e-6);
  assert.ok(left.off && Math.abs(left.angle + Math.PI / 2) < 0.05 && left.x < 0.5);
  assert.ok(behindRight.off && behindRight.x > 0.5, 'behind the camera the side is not mirrored');
  assert.ok(up.off && Math.abs(up.angle) < 0.05 && up.y < 0.5);
  assert.equal(mark(GATE_MARK.ARROW + 50, 1.2), null);
});
