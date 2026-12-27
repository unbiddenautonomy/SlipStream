// src/engine/roadOptions.js — the player's own rules for a race: how wide the road is, how fast the cars are and how many
// obstacles stand on it. Three settings with fixed limits (OPTIONS); at 1 a race is the standard one.
//
//   OPTIONS.roadWidth / topSpeed / obstacles -> { min, max, step }     shares of the standard, the settings of storage.js
//   optionValue(key, value)                  -> value on the slider's grid and inside its limits; 1 for anything else
//   isStandard(options)                      -> are all three at 1?
//   sameRoad(track, options)                 -> does a track already have the width and the obstacles they ask for?
//   roadVariant(track, options)              -> `track` itself when width and obstacles are standard, else a copy with a
//                                               wider or narrower road and more or fewer rows, and the options it was made
//                                               with as `options`. Never changes `track`; a variant is made from its original.
//   optionsLine(options, topSpeed)           -> 'road 110 %, top speed 396 km/h', or '' for the standard
//
// The generator, its hashes and its golden fixtures know nothing of this: a variant is made after a track is built, it has
// the same line, heights, chunks and pads, and the recipe keeps its key. Best laps, ghosts and medals are for the standard
// rules only (main.js, state.standard). The limits come from the limit tests: 0.7 to 1.3 of the speed and 0.8 to 1.2 of the
// width race to the end on every circuit, a loop passes beside itself with room for the widest road, and 1.3 of the
// obstacles leaves 1.04 s between two rows, below which drivers hit them faster than they can read them.
import { attachQueries } from './spline.js';
import { planObstacles } from './obstacles.js';

export const OPTIONS = Object.freeze({
  roadWidth: Object.freeze({ min: 0.8, max: 1.2, step: 0.05 }),
  topSpeed: Object.freeze({ min: 0.7, max: 1.3, step: 0.05 }),
  obstacles: Object.freeze({ min: 0, max: 1.3, step: 0.1 }),
});
export const OPTION_KEYS = Object.freeze(Object.keys(OPTIONS));

export function optionValue(key, value) {
  const { min, max, step } = OPTIONS[key];
  if (!Number.isFinite(value)) return 1;
  return Math.round(Math.max(min, Math.min(max, value)) / step) / Math.round(1 / step);
}
export const isStandard = (options) => OPTION_KEYS.every((k) => optionValue(k, options[k] ?? 1) === 1);

/** Fewer rows, evenly: `share` of them, the same obstacles in the same places. */
function thinned(obstacles, share) {
  const at = [...new Set(obstacles.map((d) => d.t))], n = Math.round(share * at.length), keep = new Set();
  for (let k = 0; k < n; k++) keep.add(at[Math.floor((k + 0.5) * at.length / n)]);
  return obstacles.filter((d) => keep.has(d.t)).map((d, id) => ({ ...d, id }));
}

const roadOf = (options) => [optionValue('roadWidth', options?.roadWidth ?? 1), optionValue('obstacles', options?.obstacles ?? 1)];
export const sameRoad = (track, options) => roadOf(track.options).join() === roadOf(options).join();
export const percent = (v) => `${Math.round(100 * v)} %`;
export function optionsLine(options, topSpeed) {
  const at = (k) => optionValue(k, options[k] ?? 1), out = [];
  if (at('roadWidth') !== 1) out.push(`road ${percent(at('roadWidth'))}`);
  if (at('topSpeed') !== 1) out.push(`top speed ${Math.round(at('topSpeed') * topSpeed * 3.6)} km/h`);
  if (at('obstacles') !== 1) out.push(`obstacles ${percent(at('obstacles'))}`);
  return out.join(', ');
}

export function roadVariant(from, options = {}) {
  const track = from.standardTrack || from, [k, rows] = roadOf(options);
  if (k === 1 && rows === 1) return track;
  const out = { ...track, options: { roadWidth: k, obstacles: rows }, standardTrack: track };
  if (k !== 1) {
    out.baseWidth = track.baseWidth * k;
    out.frames = track.frames.map((f) => ({ ...f, width: f.width * k, padX: f.padX * k, splitOffset: f.profileType === 'split' ? f.splitOffset + f.width * (k - 1) / 4 : f.splitOffset }));
    // a pad keeps its lane; the ones that cover a share of the road keep the share
    out.pads = track.pads.map((p) => ({ ...p, x: p.x * k, halfWidth: p.type === 'boost' ? p.halfWidth : p.halfWidth * k }));
  }
  // a denser plan is made anew (obstacles.js reads options.obstacles); a thinner one is the standard's, without some rows
  if (rows < 1) out.obstacles = thinned(track.obstacles, rows);
  else if (rows > 1) out.obstacles = planObstacles(out);
  return attachQueries(out);
}
