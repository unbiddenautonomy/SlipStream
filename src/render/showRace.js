// src/render/showRace.js — the race behind the landing menu: a real one, on the track that RACE starts, with the player's car
// driven by the game and seven quick rivals round it. Nothing of it counts: no sound, no toast, no lap is kept.
//
// createShowRace({ scene, camera, track, hooks, config, start, length, still }) -> { race, view, fade, over, update(dt), setFrame(rect, w, h), favour(tile), lean(x, y), shot, cut, focus }
//   scene: the world scene, holding `track`   hooks: the stage hooks it was loaded with (the theme's sky and lights)
//   start, length: the seconds of the race that are shown. It is stepped up to `start` at once (0.02 ms a step).
//   still: one picture that does not move (reduced motion)
//   fade: 0 = in the picture, 1 = dark; it comes up from dark at the start and goes down at the end. `over`: all was shown,
//   the caller makes the next one.
import { FIXED_DT, createInputState } from '../contracts.js';
import { createRace } from '../engine/race.js';
import { newPose, poseOf, lerpPose } from './raceView.js';
import { createShowCamera } from './showCamera.js';

export const SHOW = Object.freeze({ skill: 0.9, starts: Object.freeze([5, 34, 19]), length: 31, fadeIn: 1.1, fadeOut: 0.7 });
const PLAYER_KEYS = Object.freeze(['speed', 'vx', 'vy', 'yawSlip', 'boostTimer', 'steer', 'barrelTimer', 'boundary', 'spinTimer']);
const MAX_STEPS = 12;

/** The track without its curtains of light: a camera that passes one, or looks through one, sees nothing but red. */
export function calmTrack(track) {
  const calm = track.obstacles.filter((d) => d.kind !== 'laser_sweep' && d.kind !== 'pulse_ring');
  return { ...track, obstacles: calm.map((d, id) => ({ ...d, id })) };              // a race counts its obstacles by id
}

export function createShowRace({ scene, camera, track, hooks, config, start = SHOW.starts[0], length = SHOW.length, still = false }) {
  const race = createRace(calmTrack(track), config, { playerAutopilot: true }), idle = createInputState(), rig = createShowCamera(camera);
  for (let guard = 0; race.time < start && guard < 120 * 120; guard++) { race.step(idle); race.events.length = 0; }
  scene.setObstacles(race.obstacles);
  scene.setJetRace?.(race.jetRace ? { elements: race.jetElements, corridor: race.tk.jet } : null);
  scene.setFogScale?.(1);
  const view = {
    track, time: race.time, cameraMode: 'CHASE', hidePlayer: false, trails: false, alpha: 1, ghost: null, storedBestLap: null,
    prev: race.racers.map((r) => poseOf(r, newPose())), racers: race.racers.map((r) => poseOf(r, newPose())),
    player: { ...newPose(), jet: race.jetRace }, corridor: race.jetRace ? race.tk : null, speedScale: config.speedScale,
  };
  const shot = { track, car: view.racers[0], rivals: view.racers.slice(1), obstacles: race.obstacles, jet: race.jetRace };
  let acc = 0, age = 0;
  // the one picture of a menu that stands still is a near one: the race goes on until a camera beside the car has a clear view
  if (still) for (let n = 0; n < 40; n++) {
    rig.restart(); rig.update(shot, 0);
    if (['lead', 'flank', 'chase'].includes(rig.shot)) break;
    for (let k = 0; k < 60; k++) race.step(idle);
    race.events.length = 0; for (let i = 0; i < race.racers.length; i++) { poseOf(race.racers[i], view.prev[i]); poseOf(race.racers[i], view.racers[i]); view.racers[i].speed = race.racers[i].speed; }
  }

  function update(dt) {
    const go = still ? 0 : dt;
    age += dt; acc = Math.min(acc + go, MAX_STEPS * FIXED_DT);
    while (acc >= FIXED_DT) {
      for (let i = 0; i < race.racers.length; i++) poseOf(race.racers[i], view.prev[i]);
      race.step(idle); acc -= FIXED_DT;
    }
    race.drainEvents((e) => scene.onEvent?.(e));
    const alpha = view.alpha = acc / FIXED_DT, me = race.racers[0];
    for (let i = 0; i < race.racers.length; i++) lerpPose(view.prev[i], race.racers[i], alpha, view.racers[i]).speed = race.racers[i].speed;      // the cameras look ahead
    Object.assign(view.player, view.racers[0]);
    for (const k of PLAYER_KEYS) view.player[k] = me[k];
    view.time = race.time;
    rig.update(shot, still && age > dt ? 0 : go);
    scene.update(race, view, go);
    hooks.theme.update(go, { time: race.time, player: me });
  }
  return {
    race, view, update,
    setFrame: rig.setFrame, favour: rig.favour, lean: rig.lean,
    get shot() { return rig.shot; }, get cut() { return rig.cut; }, get focus() { return rig.focus; },
    get fade() { return still ? 0 : Math.max(0, 1 - age / SHOW.fadeIn, Math.min(1, (age - length) / SHOW.fadeOut)); },
    get over() { return !still && age >= length + SHOW.fadeOut; },
  };
}
