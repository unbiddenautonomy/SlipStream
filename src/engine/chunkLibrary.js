// src/engine/chunkLibrary.js — the 20 parametric chunks: sockets, adjacency, weights, caps, tier tables and builders
// (plan 03 sections 3.2 to 3.4). GENERATOR FILE, ported from the Stage 1 reference: data and pure functions only, same
// constants, builders draw rng values in the order written. CHUNK_IDS and THEME_IDS come from contracts.js.
// The last two rows of every table, vertical_loop and spiral_ramp (LAYOUT_CHUNK_IDS), are laid by version 3 only.
import { CHUNK_IDS, THEME_IDS } from '../contracts.js';
import { uniform as U } from './prng.js';
import { DEG } from './dmath.js';

export { CHUNK_IDS, DEG };
/** Theme list in contract order (the reference calls it THEMES). */
export const THEMES = THEME_IDS;

// Socket table: [entrySlope, exitSlope, minEntrySpeed, maxEntrySpeed, exitSpeed, entryProfile, exitProfile]
// rollState is dynamic for mobius/tunnel (see the grammar); every other chunk is upright -> upright.
export const SOCK = {
  straight_sprint: ['flat', 'flat', 0, 999, 98, 'open', 'open'],
  sweeping_bank_left: ['flat', 'flat', 0, 125, 88, 'open', 'open'],
  sweeping_bank_right: ['flat', 'flat', 0, 125, 88, 'open', 'open'],
  s_chicane: ['flat', 'flat', 0, 110, 76, 'open', 'open'],
  hairpin_banked: ['flat', 'flat', 0, 100, 56, 'open', 'open'],
  corkscrew_360_cw: ['flat', 'flat', 60, 125, 92, 'open', 'open'],
  corkscrew_360_ccw: ['flat', 'flat', 60, 125, 92, 'open', 'open'],
  mobius_half_flip: ['flat', 'flat', 55, 115, 88, 'open', 'open'],
  inverted_ceiling_tunnel: ['flat', 'flat', 55, 120, 90, 'tunnel', 'tunnel'],
  halfpipe_canyon: ['flat', 'flat', 0, 115, 84, 'open', 'open'],
  split_fork_lateral: ['flat', 'flat', 0, 115, 90, 'open', 'open'],
  split_fork_vertical: ['flat', 'flat', 0, 115, 90, 'open', 'open'],
  zero_g_launch_ramp: ['flat', 'air', 62, 999, 95, 'open', 'open'],
  wide_landing_deck: ['air', 'flat', 0, 999, 90, 'open', 'open'],
  vertical_dive_drop: ['flat', 'flat', 0, 110, 122, 'open', 'open'],
  upward_spire_climb: ['flat', 'flat', 70, 999, 64, 'open', 'open'],
  wave_undulation: ['flat', 'flat', 0, 120, 86, 'open', 'open'],
  overdrive_recharge_strip: ['flat', 'flat', 0, 999, 98, 'open', 'open'],
  narrow_abyss_bridge: ['flat', 'flat', 0, 100, 84, 'open', 'open'],
  gauntlet_weave: ['flat', 'flat', 0, 110, 86, 'open', 'open'],
  vertical_loop: ['flat', 'flat', 60, 999, 88, 'open', 'open'],
  spiral_ramp: ['flat', 'flat', 0, 110, 70, 'open', 'open'],
};

const NO_SELF = new Set(['s_chicane', 'hairpin_banked', 'vertical_dive_drop', 'upward_spire_climb', 'wave_undulation',
  'narrow_abyss_bridge', 'gauntlet_weave', 'halfpipe_canyon', 'split_fork_lateral', 'split_fork_vertical',
  'overdrive_recharge_strip', 'zero_g_launch_ramp', 'wide_landing_deck']);
const CORK = new Set(['corkscrew_360_cw', 'corkscrew_360_ccw']);
const SPLIT = new Set(['split_fork_lateral', 'split_fork_vertical']);

/** Static adjacency: may chunk `b` directly follow chunk `a`? Returns 0 or 1. */
export function adjacency(a, b) {
  const A = SOCK[a], B = SOCK[b];
  if (A[1] !== B[0]) return 0;                       // slope socket
  if (A[4] < B[2] || A[4] > B[3]) return 0;          // speed window: exitSpeed(a) in [minEntry(b), maxEntry(b)]
  if (a === b && NO_SELF.has(a)) return 0;
  if (CORK.has(a) && CORK.has(b)) return 0;
  if (SPLIT.has(a) && SPLIT.has(b)) return 0;
  if (b === 'inverted_ceiling_tunnel' && !(a === 'mobius_half_flip' || a === 'inverted_ceiling_tunnel')) return 0;
  if (a === 'inverted_ceiling_tunnel' && !(b === 'mobius_half_flip' || b === 'inverted_ceiling_tunnel')) return 0;
  if (a === 'straight_sprint' && b === 'straight_sprint') return 0;
  if (a === 'overdrive_recharge_strip' && b === 'straight_sprint') return 0;
  if (a === 'straight_sprint' && b === 'overdrive_recharge_strip') return 0;
  if (a === 'wide_landing_deck' && b === 'zero_g_launch_ramp') return 0;
  if (a === 'narrow_abyss_bridge' && b === 'hairpin_banked') return 0;
  if (a === 'gauntlet_weave' && b === 'narrow_abyss_bridge') return 0;
  return 1;
}

// Base selection weight per tier [Novice, Pro, Master, Hyper].
export const TIER_W = {
  straight_sprint: [3.0, 2.4, 2.0, 1.6], sweeping_bank_left: [3.0, 2.8, 2.4, 2.2], sweeping_bank_right: [3.0, 2.8, 2.4, 2.2],
  s_chicane: [1.2, 1.8, 2.2, 2.4], hairpin_banked: [0.5, 1.0, 1.5, 1.8], corkscrew_360_cw: [0.25, 0.7, 1.0, 1.3],
  corkscrew_360_ccw: [0.25, 0.7, 1.0, 1.3], mobius_half_flip: [0, 0.5, 1.0, 1.4], inverted_ceiling_tunnel: [1, 1, 1, 1],
  halfpipe_canyon: [1.0, 1.2, 1.2, 1.2], split_fork_lateral: [0.8, 1.0, 1.0, 1.0], split_fork_vertical: [0.3, 0.7, 0.9, 1.0],
  zero_g_launch_ramp: [0.8, 1.0, 1.2, 1.3], wide_landing_deck: [1, 1, 1, 1], vertical_dive_drop: [0.2, 0.6, 1.0, 1.3],
  upward_spire_climb: [0.3, 0.6, 0.9, 1.1], wave_undulation: [1.0, 1.0, 1.0, 1.0], overdrive_recharge_strip: [1.2, 1.0, 0.9, 0.8],
  narrow_abyss_bridge: [0, 0.4, 0.8, 1.2], gauntlet_weave: [0.3, 0.7, 1.0, 1.3],
  vertical_loop: [1, 1, 1, 1], spiral_ramp: [1, 1, 1, 1],
};
// Per-theme weight multipliers (generation bias is engine data; themes never change geometry rules).
export const THEME_MUL = {
  cyber_grid: { s_chicane: 1.4, split_fork_lateral: 1.5, split_fork_vertical: 1.5, gauntlet_weave: 1.5, straight_sprint: 1.1 },
  astral_vortex: { corkscrew_360_cw: 1.8, corkscrew_360_ccw: 1.8, mobius_half_flip: 1.8, halfpipe_canyon: 1.2, wave_undulation: 1.2 },
  solar_ruins: { hairpin_banked: 1.5, vertical_dive_drop: 1.6, upward_spire_climb: 1.6, halfpipe_canyon: 1.4, narrow_abyss_bridge: 1.3 },
  arctic_overdrive: { sweeping_bank_left: 1.4, sweeping_bank_right: 1.4, wave_undulation: 1.5, narrow_abyss_bridge: 1.4, overdrive_recharge_strip: 1.4, zero_g_launch_ramp: 1.3 },
};
// Maximum instances per generated track (not enforced for custom sequences).
export const CAPS = {
  straight_sprint: 9, sweeping_bank_left: 4, sweeping_bank_right: 4, s_chicane: 2, hairpin_banked: 2, corkscrew_360_cw: 1, corkscrew_360_ccw: 1,
  mobius_half_flip: 2, inverted_ceiling_tunnel: 2, halfpipe_canyon: 1, split_fork_lateral: 1, split_fork_vertical: 1, zero_g_launch_ramp: 2,
  wide_landing_deck: 2, vertical_dive_drop: 1, upward_spire_climb: 1, wave_undulation: 2, overdrive_recharge_strip: 1, narrow_abyss_bridge: 1, gauntlet_weave: 1,
  vertical_loop: 1, spiral_ramp: 1,
};
export const SIGNATURE = new Set(['corkscrew_360_cw', 'corkscrew_360_ccw', 'mobius_half_flip', 'halfpipe_canyon', 'split_fork_lateral',
  'split_fork_vertical', 'zero_g_launch_ramp', 'vertical_dive_drop', 'upward_spire_climb', 'narrow_abyss_bridge', 'gauntlet_weave', 'vertical_loop', 'spiral_ramp']);
/** Signature family: both corkscrew directions count as one family. */
export const sigFamily = (id) => id.replace(/_c?cw$/, '');

export const TIER_SIG_MIN = [2, 3, 4, 4];
export const TIER_LEN = [[3800, 4800], [4600, 5800], [5400, 6800], [6200, 7600]];
export const TIER_WIDTH = [30, 27, 25, 23];
export const TIER_TIGHT = [0.8, 0.92, 1.0, 1.08];

// Chunks inside which the obstacle planner may never place a row.
export const HAZARD_FREE = new Set(['hairpin_banked', 's_chicane', 'corkscrew_360_cw', 'corkscrew_360_ccw', 'mobius_half_flip',
  'inverted_ceiling_tunnel', 'halfpipe_canyon', 'split_fork_lateral', 'split_fork_vertical', 'zero_g_launch_ramp', 'wide_landing_deck',
  'vertical_dive_drop', 'upward_spire_climb', 'wave_undulation', 'overdrive_recharge_strip', 'narrow_abyss_bridge',
  'vertical_loop', 'spiral_ramp']);
// Chunks whose END starts a 130 m clear zone.
export const CLEAR_AFTER = new Set(['wide_landing_deck', 'corkscrew_360_cw', 'corkscrew_360_ccw', 'mobius_half_flip', 'inverted_ceiling_tunnel',
  'vertical_dive_drop', 'upward_spire_climb', 'narrow_abyss_bridge', 'split_fork_lateral', 'split_fork_vertical', 'halfpipe_canyon',
  'vertical_loop', 'spiral_ramp']);
export const ANCHOR_KIND = {
  corkscrew_360_cw: 'corkscrew', corkscrew_360_ccw: 'corkscrew', mobius_half_flip: 'inversion', inverted_ceiling_tunnel: 'inversion',
  zero_g_launch_ramp: 'jump', vertical_dive_drop: 'drop', upward_spire_climb: 'spire', halfpipe_canyon: 'canyon',
  split_fork_lateral: 'fork', split_fork_vertical: 'fork', narrow_abyss_bridge: 'bridge',
};
// Nominal chunk length in metres (mean of the parameter ranges). Used only to size custom sequences.
export const NOMINAL_LEN = {
  straight_sprint: 300, sweeping_bank_left: 360, sweeping_bank_right: 360, s_chicane: 280, hairpin_banked: 385, corkscrew_360_cw: 370,
  corkscrew_360_ccw: 370, mobius_half_flip: 220, inverted_ceiling_tunnel: 360, halfpipe_canyon: 440, split_fork_lateral: 590,
  split_fork_vertical: 400, zero_g_launch_ramp: 196, wide_landing_deck: 240, vertical_dive_drop: 320, upward_spire_climb: 345,
  wave_undulation: 400, overdrive_recharge_strip: 360, narrow_abyss_bridge: 490, gauntlet_weave: 600,
};

// Primitive: { len, turn, dPitch, bank, dRoll, w, profile, gap, rails, split, lift }
//   len     metres of centreline
//   turn    total heading change (rad, + = right), eased by smoothstep
//   dPitch  total pitch change (rad, + = nose up), eased by smoothstep
//   bank    peak roll offset (rad, + = right side down), shaped sin^2(pi*u): zero at both ends
//   dRoll   permanent designed roll added (rad), eased by smootherstep
//   w       width multiplier reached at the END of the primitive (smoothstep from the current value)
//   profile cross-section type for every control point of the primitive (default 'open')
//   gap     true = no road (jump gap)
//   rails   false = open edges
//   split   extra lateral half-separation in metres reached at the END of the primitive (default: hold)
//   lift    vertical half-separation in metres reached at the END of the primitive (default: hold)
//   shift   metres the road moves sideways (+ = right) while its heading stays, eased by smoothstep
//   loop    true = dPitch goes all the way round: the road stays square to the way in, also upside down
//   arc     a turn of trackLayout.js instead of a primitive: { theta, R, rise }, rise = metres climbed on the way round
// Builders receive (rng, ctx) with ctx = { dir: +1|-1, tier, tight } and must draw rng values in the order written.
export const BUILD = {
  straight_sprint: (r) => [{ len: U(r, 240, 360) }],
  sweeping_bank_left: (r, c) => { const a = U(r, 60, 120) * c.tight; return [{ len: U(r, 300, 420), turn: -a * DEG, bank: -(14 + 16 * (a - 48) / 82) * DEG }]; },
  sweeping_bank_right: (r, c) => { const a = U(r, 60, 120) * c.tight; return [{ len: U(r, 300, 420), turn: a * DEG, bank: (14 + 16 * (a - 48) / 82) * DEG }]; },
  s_chicane: (r, c) => { const a = U(r, 40, 58) * c.tight * DEG, l = U(r, 120, 160), d = c.dir; return [{ len: l, turn: d * a, bank: d * 12 * DEG }, { len: l, turn: -d * a, bank: -d * 12 * DEG }]; },
  hairpin_banked: (r, c) => { const a = U(r, 165, 180) * DEG, d = c.dir; return [{ len: 70, w: 1.15 }, { len: U(r, 230, 280), turn: d * a, bank: d * 30 * DEG, w: 1.15 }, { len: 60, w: 1 }]; },
  corkscrew_360_cw: (r) => [{ len: 30 }, { len: U(r, 280, 340), dRoll: 360 * DEG }, { len: 30 }],
  corkscrew_360_ccw: (r) => [{ len: 30 }, { len: U(r, 280, 340), dRoll: -360 * DEG }, { len: 30 }],
  mobius_half_flip: (r) => [{ len: U(r, 200, 240), dRoll: (r() < 0.5 ? 1 : -1) * 180 * DEG, profile: 'tunnel' }],
  inverted_ceiling_tunnel: (r, c) => [{ len: U(r, 300, 420), turn: c.dir * U(r, 0, 16) * DEG, profile: 'tunnel' }],
  halfpipe_canyon: (r, c) => { const a = U(r, 30, 50) * DEG, l = U(r, 200, 240), d = c.dir; return [{ len: l, turn: d * a, profile: 'halfpipe', w: 1.25 }, { len: l, turn: -d * a, profile: 'halfpipe', w: 1 }]; },
  split_fork_lateral: (r, c) => [{ len: 150, profile: 'split', split: 9, w: 1.2 }, { len: U(r, 200, 280), turn: c.dir * U(r, 0, 8) * DEG, profile: 'split', split: 9, w: 1.2 }, { len: 200, profile: 'split', split: 0, w: 1 }],
  split_fork_vertical: (r) => [{ len: 80, profile: 'split', lift: 7, w: 1.2 }, { len: U(r, 200, 280), profile: 'split', lift: 7, w: 1.2 }, { len: 80, profile: 'split', lift: 0, w: 1 }],
  zero_g_launch_ramp: () => [{ len: 150, dPitch: 9 * DEG, w: 1.5 }, { len: 46, dPitch: -15 * DEG, gap: true, w: 1.5 }],
  wide_landing_deck: () => [{ len: 100, w: 1.5 }, { len: 140, dPitch: 6 * DEG, w: 1 }],
  vertical_dive_drop: (r) => [{ len: 90, dPitch: -58 * DEG }, { len: U(r, 60, 100) }, { len: 150, dPitch: 58 * DEG }],
  upward_spire_climb: (r) => [{ len: 130, dPitch: 48 * DEG }, { len: U(r, 60, 110) }, { len: 130, dPitch: -48 * DEG }],
  wave_undulation: () => [{ len: 80, dPitch: 7 * DEG }, { len: 80, dPitch: -14 * DEG }, { len: 80, dPitch: 14 * DEG }, { len: 80, dPitch: -14 * DEG }, { len: 80, dPitch: 7 * DEG }],
  overdrive_recharge_strip: (r) => [{ len: U(r, 320, 400) }],
  narrow_abyss_bridge: (r, c) => [{ len: 150, w: 0.42 }, { len: U(r, 160, 220), turn: c.dir * U(r, 0, 12) * DEG, rails: false, w: 0.42 }, { len: 150, w: 1 }],
  gauntlet_weave: () => [{ len: 60, w: 1.1 }, { len: 480, w: 1.1 }, { len: 60, w: 1 }],
  // The road leans half its offset to one side, goes round, and leans back: no net step to the side. `c.width` = road width;
  // the offset leaves room for a road a fifth wider (roadOptions.js).
  vertical_loop: (r, c) => { const d = (r() < 0.5 ? 1 : -1) * (1.36 * c.width + 4), a = U(r, 150, 175); return [{ len: a, shift: -d / 2 }, { len: U(r, 410, 450), dPitch: 360 * DEG, shift: d, loop: true }, { len: a, shift: -d / 2 }]; },
  spiral_ramp: (r) => [{ arc: { kind: 'spiral', theta: (r() < 0.5 ? 1 : -1) * 360 * DEG, R: U(r, 62, 82), rise: (r() < 0.5 ? 1 : -1) * U(r, 38, 52) } }],
};

/**
 * Socket of a chunk end (contracts ChunkSocket). Roll state is upright everywhere except that the tunnel is inverted
 * at both ends and the half-flip toggles it (reported as upright at entry, inverted at exit: the flip into inversion).
 * @param {string} id
 * @param {'entry'|'exit'} end
 * @returns {{slope: string, rollState: string, profileType: string, minEntrySpeed: number, maxEntrySpeed: number}}
 */
export function socketOf(id, end) {
  const s = SOCK[id];
  if (!s) throw new Error(`socketOf: unknown chunk "${id}"`);
  const exit = end === 'exit';
  let rollState = 'upright';
  if (id === 'inverted_ceiling_tunnel') rollState = 'inverted';
  else if (id === 'mobius_half_flip' && exit) rollState = 'inverted';
  return { slope: exit ? s[1] : s[0], rollState, profileType: exit ? s[6] : s[5], minEntrySpeed: s[2], maxEntrySpeed: s[3] };
}
