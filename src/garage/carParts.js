// src/garage/carParts.js — the part catalog and the spec resolver (Stage 3 prompt section 6.1).
//
// Pure data and pure functions: no three.js, no DOM. A part changes the base spec through `mul` (a factor on a field)
// and `set` (the value of a field). The factors of all four slots are multiplied in SLOTS order, then the `set` values
// are applied, then every field is clamped to its contract range. The numbers were balanced by measurement: change one
// only together with `npm run validate -- --balance` (section 8.3).
//
// The catalog is the modelled cars and their own parts (carFiles.js): the white hypercar, which is the default build,
// the green prototype, the silver streamliner, the blue roadster and the graphite coupe. The white car's four keep the ids and the numbers
// they had as code-drawn parts. The green car's four carry the numbers of the retired Dart Mk1, Mag Claws, Overdrive
// Turbine and Tri-Wing Downforce, which were balanced against them on the first tracks. The other twelve were set by
// measurement on the winding circuits of grammar version 2 (`--balance`), each inside the range the white and green
// parts span there: the silver car's chassis, reactor and tail started from Titan Rig, Slipstream Siphon and Low-Drag
// Fin (as one car that takes nothing else those were slow, so the chassis launches harder, the reactor adds top speed
// and the tail makes downforce instead of shedding it), the blue car's wheels from Drift Slicks (less grip: on slow
// corners their tyre-led grip and quick drift boost were worth 1.5% of a lap).
// The silver reactor and tail keep the top speed of the fastest build (x 1.01 x 1.025) under DESIGN_SPEED_FLOOR.
// A stored build that names a retired id loads with the default part of the slot.
import { VEHICLE_SPEC_RANGES, VEHICLE_SPEC_OPTIONAL_RANGES, CAR_PART_SLOTS, CAR_KIT_SLOTS, CAR_KIT_REMOVABLE, KIT_STOCK, KIT_NONE } from '../contracts.js';

/** The four slots whose parts change the spec. Body kit and look slots (contract set 8) never reach resolveSpec. */
export const SLOTS = CAR_PART_SLOTS;

export const PARTS = Object.freeze({
  // ---- chassis
  interceptor_v8: { slot: 'chassis', name: 'Vesper GT', mul: {} },
  basilisk_xp: { slot: 'chassis', name: 'Basilisk XP', mul: { mass: 0.82, lateralGrip: 1.03, capacitorMax: 0.80, limpDuration: 1.10 } },
  argent_lt: { slot: 'chassis', name: 'Argent LT', ownOnly: ['reactor', 'wing'], mul: { mass: 1.25, capacitorMax: 1.35, wallScrapeDrain: 0.60, accel: 0.97 } },
  riptide_rs: { slot: 'chassis', name: 'Riptide RS', mul: { mass: 0.90, accel: 1.03, airBrakeTurnRate: 1.10, capacitorMax: 0.90 } },
  obsidian_r: { slot: 'chassis', name: 'Obsidian R', mul: { mass: 1.08, lateralGrip: 1.02, capacitorMax: 1.10, accel: 0.98 } },
  // ---- mag-wheels
  hybrid_tread: { slot: 'wheels', of: 'interceptor_v8', name: 'Halo Spokes', set: { surfaceGripFactor: 0.50 }, mul: { lateralGrip: 1.01, driftChargeRate: 1.10, landingStability: 1.15 } },
  vortex_blades: { slot: 'wheels', of: 'basilisk_xp', name: 'Vortex Blades', set: { surfaceGripFactor: 0.30 }, mul: { lateralGrip: 1.16, bankedGrip: 1.28, driftChargeRate: 0.85 } },
  aero_discs: { slot: 'wheels', of: 'argent_lt', name: 'Aero Discs', set: { surfaceGripFactor: 0.50 }, mul: { highSpeedGrip: 1.08, aerodynamicDrag: 0.90, driftChargeRate: 0.95 } },
  drift_forged: { slot: 'wheels', of: 'riptide_rs', name: 'Drift Forged', set: { surfaceGripFactor: 0.70 }, mul: { lateralGrip: 0.895, driftChargeRate: 1.35, maxSlipAngle: 1.20, highSpeedGrip: 0.90 } },
  diamond_cuts: { slot: 'wheels', of: 'obsidian_r', name: 'Diamond Cuts', set: { surfaceGripFactor: 0.60 }, mul: { lateralGrip: 0.94, driftScrub: 0.85, landingStability: 1.10 } },
  // ---- reactor core
  capacitor_bank: { slot: 'reactor', of: 'interceptor_v8', name: 'Gemini Core', mul: { passiveRecharge: 1.35, limpDuration: 0.65, topSpeed: 1.005 } },
  hex_drive: { slot: 'reactor', of: 'basilisk_xp', name: 'Hex Drive', mul: { topSpeed: 1.015, overdriveSpeedBonus: 1.18, overdriveDrain: 1.15 } },
  triport_siphon: { slot: 'reactor', of: 'argent_lt', ownOnly: true, name: 'Tri-Port Siphon', mul: { siphonGain: 2.2, padRecharge: 1.20, driftScrub: 0.80, topSpeed: 1.01 } },
  quad_pulse: { slot: 'reactor', of: 'riptide_rs', name: 'Quad Pulse', mul: { overdriveDrain: 0.85, overdriveSpeedBonus: 0.97, padRecharge: 1.10, topSpeed: 1.005 } },
  delta_burners: { slot: 'reactor', of: 'obsidian_r', name: 'Delta Burners', mul: { accel: 1.04, topSpeed: 0.99, limpDuration: 0.85 } },
  // ---- aero wings
  active_canards: { slot: 'wing', of: 'interceptor_v8', name: 'Active Wing', mul: { airBrakeTurnRate: 1.35, airPitchAuthority: 1.40, flowComboGain: 1.15 } },
  swan_neck_wing: { slot: 'wing', of: 'basilisk_xp', name: 'Swan-Neck Wing', mul: { magDownforce: 1.14, landingBoost: 1.40, topSpeed: 0.97 } },
  longtail_fin: { slot: 'wing', of: 'argent_lt', ownOnly: true, name: 'Longtail Fin', mul: { topSpeed: 1.025, aerodynamicDrag: 0.85, airPitchAuthority: 0.85, magDownforce: 1.05, highSpeedGrip: 1.05 } },
  clubsport_wing: { slot: 'wing', of: 'riptide_rs', name: 'Clubsport Wing', mul: { magDownforce: 1.06, highSpeedGrip: 1.03, topSpeed: 0.98 } },
  gilt_blade: { slot: 'wing', of: 'obsidian_r', name: 'Gilt Blade', mul: { magDownforce: 1.03, aerodynamicDrag: 0.92, flowComboGain: 1.10, landingStability: 1.10, topSpeed: 0.995 } },
});
export const PART_IDS = Object.freeze(Object.keys(PARTS));
/** The code-drawn parts of the first catalog that are no longer offered. Stage 5 pays back what a save spent on one (progression.js). */
export const RETIRED_PART_IDS = Object.freeze(['dart_mk1', 'titan_rig', 'drift_slicks', 'mag_claws', 'overdrive_turbine', 'slipstream_siphon', 'low_drag_fin', 'tri_wing_downforce']);
/** Display-only: the share of the downforce the aero lab draws on the front axle, per aero kit. No effect on physics. */
export const AERO_BALANCE = Object.freeze({ active_canards: 0.51, swan_neck_wing: 0.40, longtail_fin: 0.47, clubsport_wing: 0.44, gilt_blade: 0.46 });
/**
 * Body kit pieces (contract set 8) follow one body's skin, so they are listed per chassis: KITS[chassisId][slot] is the
 * list of piece ids that chassis offers for the slot, its own piece ('stock') first. A slot a chassis does not list
 * cannot be changed on that car. A generated chassis is one sculpted body with a separate diffuser; a chassis saved
 * as a model file lists one entry per `kit_<slot>` node it has, with 'none' where CAR_KIT_REMOVABLE allows it (a test
 * checks the list against the file).
 */
const BOTH = Object.freeze([KIT_STOCK, KIT_NONE]), FIXED = Object.freeze([KIT_STOCK]), MODELLED_KIT = Object.freeze({ splitter: BOTH, skirts: BOTH, diffuser: BOTH, scoop: BOTH, vents: FIXED, cover: FIXED });
/** The kit of a generated body KITS does not list (a retired code-drawn chassis, built by a test or a check). */
export const GENERATED_KIT = Object.freeze({ diffuser: BOTH });
export const KITS = Object.freeze({
  // the modelled cars (carFiles.js). A generated stand-in has the diffuser alone and ignores the other slots.
  interceptor_v8: MODELLED_KIT,
  basilisk_xp: MODELLED_KIT,
  argent_lt: MODELLED_KIT,
  obsidian_r: MODELLED_KIT,
  riptide_rs: Object.freeze({ splitter: BOTH, skirts: BOTH, diffuser: BOTH, vents: FIXED, cover: FIXED }),      // an open car: no roof, so no roof scoop
});
/** The kit list of a chassis read from a file that KITS does not know (tests, a car being tried out): what CAR_KIT_REMOVABLE allows. */
export const kitOfPieces = (names) => Object.fromEntries(CAR_KIT_SLOTS.filter((s) => names.includes(s)).map((s) => [s, CAR_KIT_REMOVABLE.includes(s) ? BOTH : FIXED]));
/** Names of kit pieces, for the garage. */
export const KIT_LABEL = Object.freeze({ splitter: 'Front splitter', skirts: 'Side skirts', diffuser: 'Rear diffuser', scoop: 'Roof scoop', vents: 'Fender vents', cover: 'Engine cover' });
export const KIT_PIECES = Object.freeze({ [KIT_STOCK]: 'Stock', [KIT_NONE]: 'None' });
/** The piece ids `chassisId` offers for a kit slot; [] when the car has no such piece. */
export const kitOptions = (chassisId, slot, table = KITS) => (table[chassisId] && table[chassisId][slot]) || [];
/** A valid kit map for a chassis from anything: every slot the chassis has, an unknown id replaced by 'stock'. */
export function sanitizeKit(raw, chassisId, table = KITS) {
  const src = raw && typeof raw === 'object' ? raw : {}, out = {};
  for (const slot of CAR_KIT_SLOTS) { const ids = kitOptions(chassisId, slot, table); if (ids.length) out[slot] = ids.includes(src[slot]) ? src[slot] : ids[0]; }
  return out;
}
export const partsOf = (slot) => PART_IDS.filter((id) => PARTS[id].slot === slot);
export const DEFAULT_PARTS = Object.freeze({ chassis: 'interceptor_v8', wheels: 'hybrid_tread', reactor: 'capacitor_bank', wing: 'active_canards' });

/**
 * What fits what (contracts CAR_OWN_ONLY). A wheel set, a reactor or a wing names the chassis it was made for (`of`).
 * It goes on every chassis, unless
 *   the chassis lists its slot in `ownOnly: [slot, ...]` (the car takes only its own part there), or
 *   the part has `ownOnly: true` (the part goes only on its own car);
 * on its own chassis a part always fits. The two flags repeat the `own_only` properties of the model files; a test
 * compares them. A part without `of` belongs to no car and fits wherever a slot is open. Every chassis must have a part
 * that fits in every slot (a test checks the table).
 */
export function fits(chassisId, partId, table = PARTS) {
  const c = table[chassisId], p = table[partId];
  if (!c || c.slot !== 'chassis' || !p) return false;
  if (p.slot === 'chassis') return partId === chassisId;
  return p.of === chassisId || (!(c.ownOnly || []).includes(p.slot) && p.ownOnly !== true);
}
/** The parts of a slot that go on a chassis, in table order: what the garage offers. For 'chassis': every chassis. */
export const partsFor = (chassisId, slot, table = PARTS) => Object.keys(table).filter((id) => table[id].slot === slot && (slot === 'chassis' || fits(chassisId, id, table)));
/** The part of a slot that was made for a chassis, or null. */
export const ownPart = (chassisId, slot, table = PARTS) => Object.keys(table).find((id) => table[id].slot === slot && table[id].of === chassisId) || null;
/**
 * The chassis a part comes with, or null. A part is not sold on its own when it goes only on its own chassis, or when
 * its chassis takes nothing else in the slot: without it that car could not be built, so whoever has the chassis has
 * the part (progression.js prices the chassis for them).
 */
export function comesWith(partId, table = PARTS) {
  const p = table[partId], c = p && p.slot !== 'chassis' && table[p.of];
  return c && c.slot === 'chassis' && (p.ownOnly === true || (c.ownOnly || []).includes(p.slot)) ? p.of : null;
}
/** The parts that come with a chassis, in table order. */
export const partsWith = (chassisId, table = PARTS) => Object.keys(table).filter((id) => comesWith(id, table) === chassisId);
/** The part a chassis falls back to in a slot: the default part where it fits, else the chassis' own, else the first that fits. */
export function fallbackPart(chassisId, slot, table = PARTS) {
  if (slot === 'chassis') return DEFAULT_PARTS.chassis;
  return fits(chassisId, DEFAULT_PARTS[slot], table) ? DEFAULT_PARTS[slot] : ownPart(chassisId, slot, table) || partsFor(chassisId, slot, table)[0] || DEFAULT_PARTS[slot];
}
/** A parts map whose every part fits its chassis: one that does not gives way to fallbackPart. An unknown chassis changes nothing. */
export function fitParts(parts, table = PARTS) {
  const out = { ...parts }, c = table[parts.chassis];
  if (!c || c.slot !== 'chassis') return out;
  for (const slot of SLOTS) if (slot !== 'chassis' && table[out[slot]] && !fits(out.chassis, out[slot], table)) out[slot] = fallbackPart(out.chassis, slot, table);
  return out;
}

const RANGES = Object.freeze({ ...VEHICLE_SPEC_RANGES, ...VEHICLE_SPEC_OPTIONAL_RANGES });

/**
 * Resolve a parts map ({ chassis, wheels, reactor, wing }) on a base spec: a new VehicleSpec of the base's type. A
 * missing or unknown id, or one that belongs to another slot, contributes nothing, so `{}` gives a copy of the base.
 * The base must carry the seven optional fields (createVehicleSpec() does).
 */
export function resolveSpec(parts, base, table = PARTS) {
  const out = { ...base };
  for (const slot of SLOTS) { const p = table[parts[slot]]; if (!p || p.slot !== slot || !p.mul) continue; for (const k of Object.keys(p.mul)) out[k] = out[k] * p.mul[k]; }
  for (const slot of SLOTS) { const p = table[parts[slot]]; if (!p || p.slot !== slot || !p.set) continue; for (const k of Object.keys(p.set)) out[k] = p.set[k]; }
  for (const k of Object.keys(RANGES)) if (typeof out[k] === 'number') out[k] = Math.min(RANGES[k][1], Math.max(RANGES[k][0], out[k]));
  return out;
}
/** Every build whose parts fit its chassis, in a fixed order: one part per slot (4 cars x 5 wheel sets x 4 reactors x 4 wings, and the silver car's 5 wheel sets: 325 today). */
export function allBuilds(table = PARTS) {
  const ids = (slot) => Object.keys(table).filter((id) => table[id].slot === slot); const out = [];
  for (const chassis of ids('chassis')) for (const wheels of ids('wheels')) for (const reactor of ids('reactor')) for (const wing of ids('wing')) if ([wheels, reactor, wing].every((id) => fits(chassis, id, table))) out.push({ chassis, wheels, reactor, wing });
  return out;
}
/**
 * The design speed of the game on `base`: what main.js passes as RaceConfig.designTopSpeed (through
 * PartLoadoutHooks.fastestTopSpeed). It is the top speed of the fastest build, and never under that of the fastest build
 * of the first catalog (its turbine with its low-drag fin, 1.015 x 1.025): a race spaces the rows of a track for this
 * speed, so the floor keeps every track, medal time and ghost as it was laid out. A faster build raises it.
 */
export const DESIGN_SPEED_FLOOR = Object.freeze([1.015, 1.025]);
export function fastestTopSpeed(base, table = PARTS) {
  let top = table === PARTS ? base.topSpeed * DESIGN_SPEED_FLOOR[0] * DESIGN_SPEED_FLOOR[1] : 0;
  for (const parts of allBuilds(table)) top = Math.max(top, resolveSpec(parts, base, table).topSpeed);
  return top;
}
