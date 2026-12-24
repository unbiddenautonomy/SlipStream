// src/engine/hitFeel.js — one scale for how a contact looks, sounds and shakes (contact pass). Pure.
//
// hitFeel(record, id, out) -> out   what race.contact[id] (impact.js, markContact) means for the senses
// felt(e, jetRace) -> boolean       whether an event is a contact that is shown through hitFeel, and must not be shown twice
//
// The camera, the sparks, the sound and the phone's buzz all read `force`, so a contact that sounds twice as hard also
// shakes twice as hard. It is 0 to 1 and grows fast at first: a rub at 1 m/s gives 0.06, a knock at 10 m/s 0.32, a turret
// at 90 m/s 1. `kind` picks the sound and the particles:
//   scrape   a touch along a rail or a car           knock   a push                 crunch   metal gives way
//   smash    a barricade flies apart                 zap     a laser or a pulse ring: no body was touched
import { OBSTACLE_KINDS, RACE_EVENTS as EV } from '../contracts.js';
import { TUNING } from './tuning.js';

const K = TUNING.contact;
export const FEEL = Object.freeze({ FULL_V: 50, POWER: 0.7, SMASH_MIN: 0.3 });      // m/s that count as the hardest hit; the curve; a clipped barricade still crashes down

export const createFeel = () => ({ id: -1, kind: 'scrape', force: 0, s: 0, x: 0, ns: 0, nx: 0 });

/** How hard a contact of `strength` m/s feels, 0 to 1. */
export const forceOf = (strength) => Math.pow(Math.min(1, Math.max(0, strength) / FEEL.FULL_V), FEEL.POWER);

export function hitFeel(record, id, out) {
  const { kind, strength } = record;
  out.id = id; out.s = record.s; out.x = record.x; out.ns = record.ns; out.nx = record.nx; out.force = forceOf(strength);
  if (kind === 'smash') { out.kind = 'smash'; out.force = Math.max(FEEL.SMASH_MIN, out.force); }
  else if (kind === 'laser_sweep' || kind === 'pulse_ring') out.kind = 'zap';
  else out.kind = strength < K.KNOCK_V ? 'scrape' : strength < K.CRASH_V ? 'knock' : 'crunch';
  return out;
}

const SOLID_HITS = new Set([...OBSTACLE_KINDS, 'car']);
export function felt(e, jetRace) {
  if (jetRace) return false;                     // jets keep the events they always had
  return e.type === EV.WALL_SCRAPE || e.type === EV.BUMP || e.type === EV.IMPACT || (e.type === EV.HIT && SOLID_HITS.has(e.detail));
}
