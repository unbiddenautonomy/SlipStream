// src/garage/carParts.js — the part catalog and the spec resolver (Stage 3 prompt section 6.1).
//
// Pure data and pure functions: no three.js, no DOM. A part changes the base spec through `mul` (a factor on a field)
// and `set` (the value of a field). The factors of all four slots are multiplied in SLOTS order, then the `set` values
// are applied, then every field is clamped to its contract range. The numbers were balanced by measurement: change one
// only together with `npm run validate -- --balance` (section 8.3).
import { VEHICLE_SPEC_RANGES, VEHICLE_SPEC_OPTIONAL_RANGES, CAR_PART_SLOTS, CAR_KIT_SLOTS, CAR_KIT_REMOVABLE, KIT_STOCK, KIT_NONE } from '../contracts.js';

/** The four slots whose parts change the spec. Body kit and look slots (contract set 8) never reach resolveSpec. */
export const SLOTS = CAR_PART_SLOTS;

export const PARTS = Object.freeze({
  // ---- chassis
  dart_mk1: { slot: 'chassis', name: 'Dart Mk1', mul: { mass: 0.82, lateralGrip: 1.03, capacitorMax: 0.80, limpDuration: 1.10 } },
  interceptor_v8: { slot: 'chassis', name: 'Interceptor V8', mul: {} },
  titan_rig: { slot: 'chassis', name: 'Titan Rig', mul: { mass: 1.25, capacitorMax: 1.35, wallScrapeDrain: 0.60, accel: 0.95 } },
  // ---- mag-wheels
  drift_slicks: { slot: 'wheels', name: 'Drift Slicks', set: { surfaceGripFactor: 0.70 }, mul: { lateralGrip: 0.94, driftChargeRate: 1.35, maxSlipAngle: 1.20, highSpeedGrip: 0.90 } },
  mag_claws: { slot: 'wheels', name: 'Mag Claws', set: { surfaceGripFactor: 0.30 }, mul: { lateralGrip: 1.16, bankedGrip: 1.28, driftChargeRate: 0.85 } },
  hybrid_tread: { slot: 'wheels', name: 'Hybrid Tread', set: { surfaceGripFactor: 0.50 }, mul: { lateralGrip: 1.01, driftChargeRate: 1.10, landingStability: 1.15 } },
  // ---- reactor core
  overdrive_turbine: { slot: 'reactor', name: 'Overdrive Turbine', mul: { topSpeed: 1.015, overdriveSpeedBonus: 1.18, overdriveDrain: 1.15 } },
  capacitor_bank: { slot: 'reactor', name: 'Capacitor Bank', mul: { passiveRecharge: 1.35, limpDuration: 0.65, topSpeed: 1.005 } },
  slipstream_siphon: { slot: 'reactor', name: 'Slipstream Siphon', mul: { siphonGain: 2.2, padRecharge: 1.20, driftScrub: 0.80 } },
  // ---- aero wings
  low_drag_fin: { slot: 'wing', name: 'Low-Drag Fin', mul: { topSpeed: 1.025, aerodynamicDrag: 0.85, airPitchAuthority: 0.85, magDownforce: 0.94 } },
  tri_wing_downforce: { slot: 'wing', name: 'Tri-Wing Downforce', mul: { magDownforce: 1.14, landingBoost: 1.40, topSpeed: 0.97 } },
  active_canards: { slot: 'wing', name: 'Active Canards', mul: { airBrakeTurnRate: 1.35, airPitchAuthority: 1.40, flowComboGain: 1.15 } },
});
export const PART_IDS = Object.freeze(Object.keys(PARTS));
/** Display-only: the share of the downforce the aero lab draws on the front axle, per aero kit. No effect on physics. */
export const AERO_BALANCE = Object.freeze({ low_drag_fin: 0.47, tri_wing_downforce: 0.40, active_canards: 0.51 });
/**
 * Body kit pieces (contract set 8) follow one body's skin, so they are listed per chassis: KITS[chassisId][slot] is the
 * list of piece ids that chassis offers for the slot, its own piece ('stock') first. A slot a chassis does not list
 * cannot be changed on that car. A generated chassis is one sculpted body with a separate diffuser; a chassis saved
 * as a model file lists one entry per `kit_<slot>` node it has, with 'none' where CAR_KIT_REMOVABLE allows it (a test
 * checks the list against the file).
 */
const BOTH = Object.freeze([KIT_STOCK, KIT_NONE]), FIXED = Object.freeze([KIT_STOCK]), GENERATED_KIT = Object.freeze({ diffuser: BOTH }), MODELLED_KIT = Object.freeze({ splitter: BOTH, skirts: BOTH, diffuser: BOTH, scoop: BOTH, vents: FIXED, cover: FIXED });
export const KITS = Object.freeze({
  // the modelled cars (carFiles.js): the green prototype and the white hypercar. A generated stand-in has the diffuser alone and ignores the other slots.
  dart_mk1: MODELLED_KIT,
  interceptor_v8: MODELLED_KIT,
  titan_rig: GENERATED_KIT,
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
/** All 81 builds in a fixed order. */
export function allBuilds(table = PARTS) {
  const ids = (slot) => Object.keys(table).filter((id) => table[id].slot === slot); const out = [];
  for (const chassis of ids('chassis')) for (const wheels of ids('wheels')) for (const reactor of ids('reactor')) for (const wing of ids('wing')) out.push({ chassis, wheels, reactor, wing });
  return out;
}
/** The highest topSpeed any build reaches on `base`: what main.js passes as RaceConfig.designTopSpeed (through PartLoadoutHooks.fastestTopSpeed). */
export function fastestTopSpeed(base, table = PARTS) {
  let top = 0; for (const parts of allBuilds(table)) top = Math.max(top, resolveSpec(parts, base, table).topSpeed);
  return top;
}
