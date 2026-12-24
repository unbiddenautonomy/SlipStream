// src/garage/garageStats.js — what the garage screen says about a build (Stage 3 prompt section 6.3).
// Pure functions of a resolved VehicleSpec: no three.js, no DOM. Every figure is derived with the car solver's own terms
// and constants, so the screen can never promise something the physics does not do.
import { DEFAULT_CAR_SPEC } from '../contracts.js';
import { TUNING } from '../engine/tuning.js';
import { PARTS, SLOTS, resolveSpec, allBuilds, fitParts } from './carParts.js';

const T = TUNING.car, BASE_SPEC = DEFAULT_CAR_SPEC;
const lerp = (a, b, k) => a + (b - a) * k, G = 9.81, KMH = 3.6;
const mu = (s) => s.lateralGrip * lerp(T.MU_HOVER, T.MU_TACTILE, s.surfaceGripFactor);
const loadSens = (s) => lerp(T.LOADSENS_HOVER, T.LOADSENS_TACTILE, s.surfaceGripFactor);
/** Cornering acceleration (m/s^2) on a road whose normal has the world-up component nY and the vertical curvature term kv2 = kappa_n * v^2 (plan 05, step 8b). */
export const gripAt = (s, nY = 1, kv2 = 0) => mu(s) * Math.max(T.LOAD_MIN, s.magDownforce + loadSens(s) * (T.G_LOAD * nY + Math.min(T.LOAD_CURVE_MAX, Math.max(T.LOAD_CURVE_MIN, kv2))));
/** Seconds from rest to v (m/s) at full throttle on a level road: the solver's aLong = accel * (1 - (v / topSpeed)^2) integrated. */
export const sprintTime = (s, v) => (s.topSpeed / s.accel) * Math.atanh(Math.min(0.999, v / s.topSpeed));

/**
 * The ten bars of the performance panel. `better` is +1 when a larger value is better and -1 when a smaller one is.
 * `digits` is the number of decimals shown. Every value is a plain number in the unit of `unit`.
 */
export const STATS = Object.freeze([
  { id: 'topSpeed', label: 'Top speed', unit: 'km/h', digits: 0, better: 1, value: (s) => s.topSpeed * KMH },
  { id: 'overdrive', label: 'Overdrive speed', unit: 'km/h', digits: 0, better: 1, value: (s) => s.topSpeed * (1 + s.overdriveSpeedBonus) * KMH },
  { id: 'sprint', label: '0 to 200 km/h', unit: 's', digits: 2, better: -1, value: (s) => sprintTime(s, 200 / KMH) },
  { id: 'grip', label: 'Cornering grip', unit: 'g', digits: 2, better: 1, value: (s) => gripAt(s) / G },
  { id: 'gripFast', label: 'High-speed grip', unit: 'g', digits: 2, better: 1, value: (s) => gripAt(s) * s.highSpeedGrip / G },
  { id: 'gripWall', label: 'Wall and banking grip', unit: 'g', digits: 2, better: 1, value: (s) => gripAt(s, 0) * s.bankedGrip / G },
  { id: 'driftCharge', label: 'Drift boost charge', unit: 's', digits: 2, better: -1, value: (s) => T.DRIFT_T2 / (s.driftChargeRate * T.DRIFT_CHARGE_MAX) },
  { id: 'overdriveTime', label: 'Overdrive time', unit: 's', digits: 1, better: 1, value: (s) => s.capacitorMax / s.overdriveDrain },
  { id: 'recharge', label: 'Recharge', unit: '/s', digits: 2, better: 1, value: (s) => s.passiveRecharge },
  { id: 'air', label: 'Air control', unit: '%', digits: 0, better: 1, value: (s) => 100 * s.airPitchAuthority / BASE_SPEC.airPitchAuthority },
]);

/**
 * Traits: spec fields the bars do not cover. A trait is listed for a build when it differs from the base car by more than 0.5%.
 * `better`: +1 larger is better, -1 smaller is better, 0 neither (shown without a colour).
 */
export const TRAITS = Object.freeze([
  { id: 'mass', label: 'Mass', better: 0, text: (s) => Math.round(s.mass) + ' kg', note: 'A heavier car gives way less when two cars touch.' },
  { id: 'capacitorMax', label: 'Capacitor', better: 1, note: 'More charge to spend, and more hits before Limp Mode.' },
  { id: 'limpDuration', label: 'Limp Mode', better: -1, text: (s) => s.limpDuration.toFixed(1) + ' s', note: 'How long the car crawls after the capacitor is emptied.' },
  { id: 'wallScrapeDrain', label: 'Wall scrape drain', better: -1, note: 'Charge lost per second against a wall.' },
  { id: 'siphonGain', label: 'Drafting recharge', better: 1, note: 'Charge gained in the tow of the car ahead.' },
  { id: 'padRecharge', label: 'Pad recharge', better: 1, note: 'Charge gained from recharge pads and, in Speed races, weapon pads.' },
  { id: 'driftScrub', label: 'Drift drag', better: -1, note: 'Speed lost while sliding.' },
  { id: 'maxSlipAngle', label: 'Drift angle', better: 0, note: 'How far the tail steps out.' },
  { id: 'airBrakeTurnRate', label: 'Drift rotation', better: 1, note: 'How quickly the car turns in a drift.' },
  { id: 'landingBoost', label: 'Landing boost', better: 1, note: 'The push from a clean landing.' },
  { id: 'landingStability', label: 'Landing window', better: 1, note: 'How far off level a landing may be and still count as clean.' },
  { id: 'flowComboGain', label: 'Flow gain', better: 1, note: 'How fast the Flow multiplier builds.' },
  { id: 'aerodynamicDrag', label: 'Coasting drag', better: -1, note: 'Speed lost off the throttle.' },
]);
/** How the grip is made: decides how it behaves over crests and in compressions. */
export function gripCharacter(s) {
  const f = s.surfaceGripFactor;
  return f >= 0.6 ? { id: 'tyre', label: 'Tyre-led grip', note: 'Peaks in compressions and banking valleys, fades over crests.' }
    : f < 0.4 ? { id: 'magnet', label: 'Magnet-led grip', note: 'Stays even over crests and through compressions.' }
      : { id: 'balanced', label: 'Balanced grip', note: 'Between tyre and magnet.' };
}

/** { id: value } for the ten stats of a spec. */
export function deriveStats(spec) { const out = {}; for (const st of STATS) out[st.id] = st.value(spec); return out; }
/** Smallest and largest value of each stat over all builds of the catalog on `base`: { id: [min, max] }. */
export function statRanges(base = BASE_SPEC, table = PARTS) {
  const out = {}; for (const st of STATS) out[st.id] = [Infinity, -Infinity];
  for (const parts of allBuilds(table)) { const d = deriveStats(resolveSpec(parts, base, table)); for (const st of STATS) { const r = out[st.id]; if (d[st.id] < r[0]) r[0] = d[st.id]; if (d[st.id] > r[1]) r[1] = d[st.id]; } }
  return out;
}
/** Bar length 0..1 of a stat value: FLOOR at the worst build of the catalog, 1 at the best, whatever the stat's direction. */
export const BAR_FLOOR = 0.14;
export function barLength(stat, value, ranges) {
  const [lo, hi] = ranges[stat.id], k = hi > lo ? (value - lo) / (hi - lo) : 1, good = stat.better > 0 ? k : 1 - k;
  return BAR_FLOOR + (1 - BAR_FLOOR) * Math.min(1, Math.max(0, good));
}
/**
 * The rows of the performance panel: equipped build against a candidate (the hovered part fitted). With no candidate pass the
 * equipped spec twice. Each row: { id, label, unit, text, from, to, delta, verdict } with bar lengths `from` (equipped) and `to`
 * (candidate), `delta` in the stat's unit and `verdict` +1 better, -1 worse, 0 same.
 */
export function compareStats(equipped, candidate, ranges) {
  return STATS.map((st) => {
    const a = st.value(equipped), b = st.value(candidate), eps = 0.5 * 10 ** -st.digits, d = Math.abs(b - a) < eps ? 0 : b - a;
    return { id: st.id, label: st.label, unit: st.unit, text: b.toFixed(st.digits), from: barLength(st, a, ranges), to: barLength(st, b, ranges), delta: d, deltaText: d === 0 ? '' : (d > 0 ? '+' : '−') + Math.abs(d).toFixed(st.digits), verdict: d === 0 ? 0 : Math.sign(d) * st.better };
  });
}
const pct = (k) => (k >= 1 ? '+' : '−') + Math.abs(Math.round((k - 1) * 100)) + '%';
/** The traits of a build: [{ id, label, text, verdict, note }], the grip character first. */
export function traits(spec, base = BASE_SPEC) {
  const g = gripCharacter(spec), out = [{ id: 'gripCharacter', label: g.label, text: '', verdict: 0, note: g.note }];
  for (const t of TRAITS) {
    const k = spec[t.id] / base[t.id]; if (Math.abs(k - 1) <= 0.005) continue;
    out.push({ id: t.id, label: t.label, text: t.text ? t.text(spec) : pct(k), verdict: t.better * Math.sign(k - 1) || 0, note: t.note });
  }
  return out;
}
/**
 * What fitting `partId` would change on the build `parts`: the largest differences first, at most `limit` of them, as
 * [{ label, text, verdict }]. Bars count by their change in bar length, traits by their relative change.
 */
export function partEffects(parts, partId, base = BASE_SPEC, ranges = statRanges(base), limit = 4, table = PARTS) {
  const p = table[partId]; if (!p || parts[p.slot] === partId) return [];
  const a = resolveSpec(parts, base, table), b = resolveSpec(fitParts({ ...parts, [p.slot]: partId }, table), base, table), list = [];      // another chassis swaps the parts that do not fit it
  for (const r of compareStats(a, b, ranges)) if (r.verdict !== 0) list.push({ label: r.label, text: r.deltaText + (r.unit === '%' ? '%' : ' ' + r.unit), verdict: r.verdict, weight: Math.abs(r.to - r.from) });
  for (const t of TRAITS) { const k = b[t.id] / a[t.id]; if (Math.abs(k - 1) > 0.005) list.push({ label: t.label, text: pct(k), verdict: t.better * Math.sign(k - 1) || 0, weight: Math.min(1, Math.abs(k - 1)) * 0.9 }); }
  const ga = gripCharacter(a), gb = gripCharacter(b); if (ga.id !== gb.id) list.push({ label: gb.label, text: '', verdict: 0, weight: 0.3 });
  return list.sort((x, y) => y.weight - x.weight).slice(0, limit).map(({ label, text, verdict }) => ({ label, text, verdict }));
}
/** One line per part for its card. The numbers are in the part table; these lines say what the part is for. */
export const PART_TEXT = Object.freeze({
  interceptor_v8: 'Mid-engined hypercar and the all-round baseline. No strength to lean on, no weakness to drive around.',
  basilisk_xp: 'Low, light endurance prototype. Turns in a little harder, but carries a smaller capacitor, reboots slowly and gets shoved around in a pack.',
  argent_lt: 'Long-tail streamliner in bare metal. Heavy, with a big capacitor and a thick skin against walls and rivals, paid for with a slower launch. Its reactor and tail are part of the body and come with it.',
  obsidian_r: 'Wide, angular mid-engined coupe. Heavier and harder to shove, with a little more grip and a bigger capacitor, and slower off the line.',
  riptide_rs: 'Open two-seat roadster. Light, quick off the line and eager to rotate in a drift, with a smaller capacitor.',
  hybrid_tread: 'Ten-spoke all-rounder. Steady grip, a quicker drift charge and a wider window for clean landings.',
  vortex_blades: 'Turbine rims on magnetised low-profile tyres. The most grip, and far more of it on banking and walls. Drift boosts build slowly.',
  aero_discs: 'Narrow wheels under riveted disc covers. Less drag off the throttle and more grip at very high speed. Drift boosts build a little slower.',
  drift_forged: 'Wide forged ten-spokes on slicks that slide early and charge a drift boost fastest. They give up grip, most of all at very high speed.',
  diamond_cuts: 'Wide Y-spokes with cut-bright edges. Tyre-led grip that holds its speed through a slide and forgives a rough landing, with a little less bite.',
  capacitor_bank: 'Twin round nozzles and extra cells. Recharges a third faster and reboots from Limp Mode much sooner.',
  hex_drive: 'Twin hexagonal nozzles. The highest top speed and the hardest Overdrive, which empties the capacitor sooner.',
  triport_siphon: 'Three ports in a row under the long tail. Recharges fast in another car’s tow and on pads, and drifts with less drag. The slowest reactor on an empty road.',
  quad_pulse: 'Four small nozzles in the rear bumper. A gentler Overdrive that lasts longer, and more charge from pads.',
  delta_burners: 'Two angular twin-pipe outlets. A harder push out of every corner and a quicker reboot from Limp Mode, for a little top speed.',
  active_canards: 'Rear wing with a moving flap. Tighter drifts, strong pitch control in the air and faster Flow.',
  swan_neck_wing: 'Tall wing hung from above between hexagonal end plates. Corner grip and bigger landing boosts, at the cost of top speed.',
  longtail_fin: 'Tail fin and low wing of the long tail. Top speed for long straights and grip that grows with speed, with less pitch control in the air.',
  gilt_blade: 'Thin, wide blade with a gold edge on lattice struts. A little grip for very little drag, faster Flow and a wider landing window.',
  clubsport_wing: 'Wide track-day wing on twin uprights. More grip, most of it at very high speed, for a little top speed.',
});
export const SLOT_LABEL = Object.freeze({ chassis: 'Chassis', wheels: 'Wheels', reactor: 'Reactor', wing: 'Aero' });
export { SLOTS };
