// src/render/cinema.js — what makes the race behind the landing menu look filmed: the film pass (filmPass.js) and the
// world mirrored in the player's paint (liveReflections.js), and in that of the cars round it. Both cost time, so they go when the picture runs slowly.
//
// createCinema({ pipeline, scene, phone }) -> { frame(show, camera, dt), step(fps, dt), off(), level }
//   frame   once per frame after show.update, before the picture is drawn; turns itself on
//   off     the menu is left: the race's plain pipeline is back and nothing of this keeps memory
//   step    once per frame: the picture's speed decides the level (guardStep)
//   level   2 film and reflections, 1 film, 0 neither
import { Vector3 } from 'three';
import { setLacquer } from '../garage/carMaterial.js';
import { createFilmPass, carBox, FILM } from './filmPass.js';
import { createLiveReflections, LIVE } from './liveReflections.js';

export const CINEMA = Object.freeze({ slow: 45, patience: 2.5, settle: 4, gain: 1.15, near: 70,
  every: 2, phoneEvery: 4, phoneSize: 96 });      // the mirrored world: one side of it every so many frames, and its size on a phone

/** The paint in each world: how bright the lamps over the road show in it (by day not at all), and how light it is under the coat. */
export const PAINT_LIGHT = Object.freeze({
  cyber_grid: Object.freeze({ lamps: 2.8, shade: 0.70 }), astral_vortex: Object.freeze({ lamps: 2.8, shade: 0.74 }),
  arctic_overdrive: Object.freeze({ lamps: 2.4, shade: 0.76 }), solar_ruins: Object.freeze({ lamps: 0, shade: 0.88 }),
});
const ENV = 0.4;                       // the race's own reflection panels under the lacquer

/**
 * How much of it the machine can take (pure). Under `slow` frames a second for `patience` seconds: one step down, `settle`
 * seconds of grace first. When the picture is hardly quicker without any of it, something else sets its speed (a display
 * that a power-saving mode holds at 30 pictures a second): then all of it comes back and stays.
 */
export const newGuard = () => ({ level: 2, grace: CINEMA.settle, low: 0, from: 0, done: false });
export function guardStep(g, fps, dt) {
  if (g.done) return g.level;
  if (g.grace > 0) { g.grace -= dt; return g.level; }
  if (g.level === 0) { g.done = true; if (fps < g.from * CINEMA.gain) g.level = 2; return g.level; }
  g.low = fps < CINEMA.slow ? g.low + dt : 0;
  if (g.low > CINEMA.patience) { if (g.level === 2) g.from = fps; g.level -= 1; g.low = 0; g.grace = CINEMA.settle; }
  return g.level;
}

export function createCinema({ pipeline, scene, phone = false }) {
  const guard = newGuard(), centre = new Vector3(), cars = [], hidden = [], coated = new Map();      // coated: material -> the reflections it had
  let film = null, live = null, taps = 0, boxes = [], boxesOf = null, turn = 0;

  function uncoat(m) { setLacquer(m, null); m.envMapIntensity = coated.get(m); coated.delete(m); }
  function drop() { for (const m of [...coated.keys()]) uncoat(m); if (live) live.dispose(); live = null; }
  function off() {
    drop(); boxes = []; boxesOf = null;
    if (film) { pipeline.setFilm(null); film.dispose(); film = null; }
  }
  function frame(show, camera, dt) {
    const ships = scene.ships, want = FILM.taps[pipeline.quality];
    if (guard.level === 0 || !ships) { off(); return; }
    if (film && taps !== want) off();
    if (!film) { film = createFilmPass(taps = want); pipeline.setFilm(film, { budget: FILM.budget, samples: phone ? 2 : 0 }); }
    if (boxesOf !== show) { boxesOf = show; boxes = []; }
    cars.length = 0;
    const me = ships.getModel(0), jet = !!show.race.jetRace;
    show.view.racers.forEach((r, id) => {
      const matrix = ships.getMatrix(id), model = ships.getModel(id); if (!matrix) return;
      if (id > 0 && centre.setFromMatrixPosition(matrix).distanceTo(camera.position) > CINEMA.near) return;
      const b = boxes[id] || (boxes[id] = { ...carBox(jet, model), id, matrix, spin: 0 });
      b.matrix = matrix;
      if (id === 0 && b.wheels) { b.wheels.forEach((w, k) => { w.x = model.corners[2 * k].y; }); b.spin = r.speed / b.wheels[0].z; }
      cars.push(b);
    });
    film.aim({ camera, dt, cut: show.cut, focus: show.focus, cars });
    // the paint mirrors what the cars drive past
    if (guard.level < 2 || !me || jet) { drop(); return; }
    if (!live) live = createLiveReflections({ renderer: pipeline.renderer, scene: scene.scene, size: phone ? CINEMA.phoneSize : LIVE.size });
    const L = show.view.track.length, light = PAINT_LIGHT[show.view.track.recipe.themeId], seen = new Set();
    hidden.length = 0;                                  // a car that shows the picture cannot be in it
    for (const c of cars) {
      const model = ships.getModel(c.id), m = model.material; if (!m || !m.userData.car) continue;
      if (!m.userData.car.uLacquer.value[0]) { coated.set(m, m.envMapIntensity); m.envMapIntensity *= ENV; }      // a model that was built again comes without its coat
      seen.add(m); hidden.push(model.root); setLacquer(m, live.texture, { matrix: c.matrix, driven: 0.5 * (show.race.racers[c.id].lap + show.view.racers[c.id].t) * L, ...light });
    }
    for (const m of [...coated.keys()]) if (!seen.has(m)) uncoat(m);
    turn = (turn + 1) % (phone ? CINEMA.phoneEvery : CINEMA.every); if (live.whole && turn) return;
    live.update(centre.set(0, 0.6, 0).applyMatrix4(me.root.matrix), hidden);
  }
  return {
    frame, off,
    step(fps, dt) { return guardStep(guard, fps, dt); },
    get level() { return guard.level; },
  };
}
