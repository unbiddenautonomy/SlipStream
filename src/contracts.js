/**
 * src/contracts.js — Slipstream cross-stage contracts (locked in Stage 1).
 *
 * Source of truth for every data shape that crosses a module or stage boundary:
 * TrackFrame, VehicleSpec, ObstacleDef, RacerState, InputState, TrackRecipe, TrackDef,
 * RaceConfig, RaceEvent and the three hook interfaces (ThemeHooks, PartLoadoutHooks,
 * ProgressionHooks).
 *
 * Rules for this file
 *  - No DOM, no rendering, no side effects at import. Only `three` math classes.
 *  - After Stage 1 merges, changes are ADDITIVE ONLY (new optional fields, new enum
 *    members appended at the end). Never rename, retype or remove a field.
 *  - Additive sets so far are listed in ARCHITECTURE.md section 7.
 *  - Every factory returns a fresh, fully populated object so shapes stay monomorphic.
 *
 * Units and sign conventions (apply everywhere in the codebase)
 *  - SI units: metres, seconds, radians, kilograms. Capacitor is in percent points (0..100).
 *  - World space: right-handed, +Y up. A new track starts at the origin heading -Z.
 *  - Track space: (t, x, y).
 *      t  normalised arc position in [0, 1). Arc length s = t * track.length.
 *      x  lateral offset in metres along `binormal`. Positive = driver's right.
 *      y  height in metres above the road surface along `normal`. 0 = on the road.
 *  - Frame basis: `tangent` (forward), `normal` (road up), `binormal` = tangent x normal
 *    (driver's right). The basis is right-handed and orthonormal.
 *  - Positive yaw, positive lateral curvature, positive roll (bank) and positive steer
 *    all mean "to the right".
 *  - Positive pitch means nose up. Positive vertical curvature means the road bends
 *    toward +normal (a dip, compression).
 */

import { Vector3 } from 'three';

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Bump only for additive contract changes after Stage 1. */
export const CONTRACT_VERSION = 15;

/**
 * Version of the track generator (chunk tables, closure constants, PRNG usage).
 * Any change that makes an existing seed produce different geometry MUST bump this.
 * Recipes, ghosts and Stage 5 share codes carry it.
 *   1  a walked chain closed by one return arc (trackGrammar.js)
 *   2  folded plans with hairpins, esses and crossings (trackLayout.js)
 *   3  version 2 with vertical loops, spiral ramps, higher hills and rows spaced by what they ask of a driver
 *   4  version 3 without the narrow slot between a middle turret and the barricades or the crusher beside it (obstacles.js)
 */
export const GRAMMAR_VERSION = 4;
/** The generator a recipe asks for: 1 for recipes of version 1 and for every chunk sequence (a hand-built circuit, a jet course), 2 or 3 for recipes of that version, else 4. */
export function layoutVersion(recipe) { return recipe.v === 1 || recipe.chunkSequence ? 1 : recipe.v === 2 || recipe.v === 3 ? recipe.v : 4; }

// ---------------------------------------------------------------------------
// Fixed numeric contracts
// ---------------------------------------------------------------------------

/** Number of uniform arc-length frames per track. */
export const FRAME_COUNT = 800;
/** Fixed physics step in seconds. */
export const FIXED_DT = 1 / 120;
/** Maximum physics steps consumed per rendered frame (spiral-of-death guard). */
export const MAX_SUBSTEPS = 8;
/** Racers on the grid: 1 player + 7 AI rivals. */
export const RACER_COUNT = 8;
/** Lanes used by obstacles, pads and AI. Lane centre x = lane * width / 3. */
export const LANE_COUNT = 3;
/** Ghost sampling rate in Hz (one sample every 6 fixed steps). */
export const GHOST_HZ = 20;
/** Default race length in laps. */
export const DEFAULT_LAPS = 3;
/** Flow multiplier bounds. */
export const FLOW_MIN = 1;
export const FLOW_MAX = 5;

/** Physical car envelope shared by physics, debug render and the Stage 3 assembler. */
export const CAR_DIMENSIONS = Object.freeze({
  length: 4.2,
  width: 1.8,
  height: 1.1,
  halfWidth: 0.9,
  rideHeight: 0.35,
});

/**
 * Physical jet envelope (contract set 5): shared by the jet solver, the jet model and the hit tests. `halfSpan` is the
 * half-width a jet is tested with against obstacles and walls, `halfHeight` the half-height against aerial hazards.
 */
export const JET_DIMENSIONS = Object.freeze({
  length: 5.4,
  span: 4.8,
  height: 1.3,
  halfSpan: 2.4,
  halfHeight: 0.8,
});

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** @typedef {'car'|'jet'} VehicleType */
export const VEHICLE_TYPES = Object.freeze(['car', 'jet']);

/**
 * Capability flags per vehicle type. Car physics must never implement a capability
 * that is false here. `jet` is reserved for Stage 4 and has no solver in Stage 1.
 */
export const VEHICLE_CAPABILITIES = Object.freeze({
  car: Object.freeze({ barrelRoll: false, freeFlight: false, wheelSuspension: true, magLock: true }),
  jet: Object.freeze({ barrelRoll: true, freeFlight: true, wheelSuspension: false, magLock: false }),
});

/** @typedef {'open'|'halfpipe'|'tunnel'|'split'} ProfileType */
export const PROFILE_TYPES = Object.freeze(['open', 'halfpipe', 'tunnel', 'split']);

/** @typedef {'none'|'boost'|'weapon'|'recharge'} PadType */
export const PAD_TYPES = Object.freeze(['none', 'boost', 'weapon', 'recharge']);

/** @typedef {1|2|3|4} SpeedClass  1 = technical, 2 = medium, 3 = fast, 4 = flat out. */
export const SPEED_CLASSES = Object.freeze([1, 2, 3, 4]);

/** @typedef {-1|0|1} Lane  -1 = left, 0 = centre, 1 = right. */
export const LANES = Object.freeze([-1, 0, 1]);

/** @typedef {'pylon'|'barrier_low'|'laser_sweep'|'crusher'|'pulse_ring'} ObstacleKind */
export const OBSTACLE_KINDS = Object.freeze(['pylon', 'barrier_low', 'laser_sweep', 'crusher', 'pulse_ring']);
/** Kinds whose blocked interval changes with time. */
export const DYNAMIC_OBSTACLE_KINDS = Object.freeze(['laser_sweep', 'crusher', 'pulse_ring']);

/** @typedef {'PLASMA_BOLT'|'SEEKER_MISSILE'|'SHOCK_MINE'|'AEGIS_SHIELD'} WeaponId */
export const WEAPONS = Object.freeze(['PLASMA_BOLT', 'SEEKER_MISSILE', 'SHOCK_MINE', 'AEGIS_SHIELD']);

/** @typedef {0|1|2} DriftTier */
export const DRIFT_TIERS = Object.freeze([0, 1, 2]);

/** @typedef {'speed'|'combat'} RaceMode */
export const RACE_MODES = Object.freeze(['speed', 'combat']);

/** @typedef {'studio'|'grid'|'countdown'|'racing'|'finished'} RacePhase */
export const RACE_PHASES = Object.freeze(['studio', 'grid', 'countdown', 'racing', 'finished']);

/** @typedef {'CHASE'|'FIRST_PERSON'} CameraMode */
export const CAMERA_MODES = Object.freeze(['CHASE', 'FIRST_PERSON']);

/** Difficulty tiers. A recipe stores the index (0..3). */
export const DIFFICULTY_TIERS = Object.freeze(['Novice', 'Pro', 'Master', 'Hyper']);

/** @typedef {'cyber_grid'|'astral_vortex'|'solar_ruins'|'arctic_overdrive'} ThemeId */
export const THEME_IDS = Object.freeze(['cyber_grid', 'astral_vortex', 'solar_ruins', 'arctic_overdrive']);

/** Render quality levels, lowest first (Stage 2). Their numbers live in src/render/quality.js. */
export const QUALITY_LEVELS = Object.freeze(['LOW', 'MEDIUM', 'HIGH']);
/** @typedef {'LOW'|'MEDIUM'|'HIGH'} QualityLevel */

/** The 20 parametric chunk types. Order is part of the contract (adjacency matrix rows/cols). */
export const CHUNK_IDS = Object.freeze([
  'straight_sprint',
  'sweeping_bank_left',
  'sweeping_bank_right',
  's_chicane',
  'hairpin_banked',
  'corkscrew_360_cw',
  'corkscrew_360_ccw',
  'mobius_half_flip',
  'inverted_ceiling_tunnel',
  'halfpipe_canyon',
  'split_fork_lateral',
  'split_fork_vertical',
  'zero_g_launch_ramp',
  'wide_landing_deck',
  'vertical_dive_drop',
  'upward_spire_climb',
  'wave_undulation',
  'overdrive_recharge_strip',
  'narrow_abyss_bridge',
  'gauntlet_weave',
]);

/**
 * Chunk types only the planner of version 3 lays (contract set 12; src/engine/trackLayout.js). No chunk sequence and no
 * share code names one, so CHUNK_IDS keeps its 20 and its order.
 *   vertical_loop  the road climbs over its own back and comes down beside itself
 *   spiral_ramp    a full banked turn that climbs over, or drops under, the road it came from
 */
export const LAYOUT_CHUNK_IDS = Object.freeze(['vertical_loop', 'spiral_ramp']);

/**
 * The six jet-only chunk types (contract set 5). They exist only in the sequences of jet courses (recipes with
 * `vehicle: 'jet'`, built by src/tracks/jetCourses.js); the car generator never draws one. A frame of a jet course
 * carries one of these or one of CHUNK_IDS as its chunkId.
 */
export const JET_CHUNK_IDS = Object.freeze([
  'abyss_canyon_slalom',
  'vertical_reactor_shaft',
  'inverted_sky_rings',
  'orbital_debris_field',
  'twin_helix_weave',
  'atmosphere_reentry_dive',
]);

/** Kinds of aerial hazard a jet race places above the road (contract set 5; src/engine/jetElements.js). */
export const AERIAL_KINDS = Object.freeze(['sky_net', 'drone_curtain', 'debris_block', 'shutter']);

/** @typedef {'flat'|'air'} SocketSlope */
/** @typedef {'upright'|'inverted'} SocketRollState */
/**
 * Entry or exit socket of a chunk.
 * @typedef {Object} ChunkSocket
 * @property {SocketSlope} slope            'air' exists only between zero_g_launch_ramp and wide_landing_deck.
 * @property {SocketRollState} rollState    Designed roll modulo 2*PI is 0 (upright) or PI (inverted).
 * @property {ProfileType} profileType      Cross-section at the socket.
 * @property {number} minEntrySpeed         m/s. The previous chunk's exitSpeed must be >= this.
 * @property {number} maxEntrySpeed         m/s. Fable addition: the previous chunk's exitSpeed must be <= this.
 */

/** Kinds of chunk-bound landmark anchors emitted for Stage 2. */
export const ANCHOR_KINDS = Object.freeze(['start', 'corkscrew', 'inversion', 'jump', 'drop', 'spire', 'canyon', 'fork', 'bridge']);

/**
 * Event type strings pushed by the engine and consumed by HUD, camera, audio and hooks.
 * The engine never calls presentation code directly.
 */
export const RACE_EVENTS = Object.freeze({
  COUNTDOWN_TICK: 'countdown_tick', // value: 3 | 2 | 1
  GO: 'go',
  LAUNCH_RESULT: 'launch_result', // detail: 'perfect' | 'good' | 'none' | 'stall'
  LAP: 'lap', // value: lap time in seconds
  FINISH: 'finish', // value: total time in seconds
  BOOST: 'boost', // value: boost power, detail: 'start' | 'drift' | 'pad' | 'landing' | 'slingshot' | 'vortex' | 'ring' (set 5, jets)
  DRIFT_START: 'drift_start',
  DRIFT_TIER: 'drift_tier', // value: 1 | 2
  DRIFT_RELEASE: 'drift_release', // value: tier released (0 = no turbo)
  DRIFT_CANCEL: 'drift_cancel',
  OVERDRIVE_ON: 'overdrive_on',
  OVERDRIVE_OFF: 'overdrive_off',
  WALL_SCRAPE: 'wall_scrape', // value: lateral impact speed in m/s
  BUMP: 'bump', // two racers touch. otherId: the other racer, value: closing speed in m/s (0 between jets), detail (set 10, cars): 'rub' | 'knock' | 'crash'
  HIT: 'hit', // value: capacitor points drained, detail: ObstacleKind | WeaponId | 'car' (set 10: a crash with another car), otherId: attacker id or -1
  SHIELD_BLOCK: 'shield_block', // detail: what was blocked
  LIMP_ENTER: 'limp_enter',
  LIMP_EXIT: 'limp_exit',
  WRECK: 'wreck', // detail: 'limp_hit' | 'gap' | 'abyss' | 'manual' | 'corridor' (set 5: a jet past the hard ceiling) | 'crash' (set 10: a car stopped by an obstacle)
  RESPAWN: 'respawn',
  JUMP_LAUNCH: 'jump_launch', // value: launch vertical speed in m/s (0 for a crest hop), detail: '' ramp | 'crest' crest hop
  JUMP_LAND: 'jump_land', // value: impact speed in m/s, detail: 'perfect' | 'clean' | 'hard' | 'hop' (end of a crest hop)
  NEAR_MISS: 'near_miss', // value: clearance in metres, detail: ObstacleKind
  FLOW_UP: 'flow_up', // value: new multiplier
  FLOW_RESET: 'flow_reset',
  PAD: 'pad', // detail: PadType
  WEAPON_PICKUP: 'weapon_pickup', // detail: WeaponId
  WEAPON_FIRE: 'weapon_fire', // detail: WeaponId
  ABSORB: 'absorb', // detail: WeaponId absorbed
  SLIPSTREAM: 'slipstream', // value: 1 on enter, 0 on exit, otherId: the leader
  PROJECTILE_BLOCK: 'projectile_block', // racerId: owner of the shot, value: id of the obstacle that stopped it, detail: WeaponId
  // (set 5: in a jet race a negative value v names the aerial hazard with id -1 - v)
  // --- contract set 5 (jets) ---
  BARREL_ROLL: 'barrel_roll', // value: -1 left | 1 right at the start of a roll, 0 at its end (the Vortex burst follows as a `boost`)
  DEFLECT: 'deflect', // a barrel roll turned a shot away. detail: WeaponId, otherId: the attacker
  RING: 'ring', // a jet flew through a boost ring. value: ring id, detail (set 16): 'line' for the last ring of a line of which it missed none
  BOUNDARY: 'boundary', // value: 1 on leaving the flight corridor, 0 on returning
  // --- contract set 7 (impacts) ---
  IMPACT: 'impact', // a car hit an obstacle and the hit landed. value: side * squareness (sign: the side the car is thrown to, + is right; size 0.01..1, 1 = head on), detail: obstacle kind
  OBSTACLE_BREAK: 'obstacle_break', // racerId drove through barricades. value: the obstacle's id (race.panelsDown[id]: which are down, race.brokenUntil[id]: the race time all stand again), detail: obstacle kind
  // --- contract set 10 (contacts) ---
  SPIN: 'spin', // another car hit it so that it spins once round (state.spinTimer). value: -1 left, 1 right
  // --- contract set 14 (jet gates) ---
  GATE: 'gate', // a jet flew through a gate of the route. value: gate id
  GATE_MISS: 'gate_miss', // a jet flew past one: its engines cut out for a moment and its Flow is gone. value: gate id
});

/**
 * Keyboard map (KeyboardEvent.code). Reserved entries stop later stages from colliding.
 * Ctrl and Alt are never used: Ctrl+W would close the tab while accelerating.
 */
export const KEYMAP = Object.freeze({
  steerLeft: Object.freeze(['KeyA', 'ArrowLeft']),
  steerRight: Object.freeze(['KeyD', 'ArrowRight']),
  throttle: Object.freeze(['KeyW', 'ArrowUp']), // airborne: pitch nose down
  brake: Object.freeze(['KeyS', 'ArrowDown']), // airborne: pitch nose up
  airBrake: Object.freeze(['ShiftLeft', 'ShiftRight', 'Space']),
  overdrive: Object.freeze(['KeyE']),
  fire: Object.freeze(['KeyF']),
  absorb: Object.freeze(['KeyR']),
  camera: Object.freeze(['KeyC']),
  pause: Object.freeze(['Escape']),
  respawn: Object.freeze(['Backspace']),
  mute: Object.freeze(['KeyM']),
  ghostToggle: Object.freeze(['KeyG']),
  debugOverlay: Object.freeze(['Backquote']),
  reservedThemeKeys: Object.freeze(['Digit1', 'Digit2', 'Digit3', 'Digit4']), // Stage 2
  reservedPhotoMode: Object.freeze(['KeyP']), // Stage 5. Deprecated: read photoMode (same key); kept so nothing that reads it breaks
  musicToggle: Object.freeze(['KeyN']), // music on / off; `mute` still silences everything
  qualityCycle: Object.freeze(['KeyV']), // Stage 2: LOW -> MEDIUM -> HIGH -> LOW
  themeReset: Object.freeze(['Digit0']), // Stage 2: back to the track's own theme (reservedThemeKeys 1..4 pick a look)
  garage: Object.freeze(['KeyB']), // Stage 3: opens the garage from the Track Studio and closes it again
  rollLeft: Object.freeze(['KeyZ']), // Stage 4, jets only: barrel roll to the left. A double tap of a steerLeft key does the same.
  rollRight: Object.freeze(['KeyX']), // Stage 4, jets only: barrel roll to the right. A double tap of a steerRight key does the same.
  photoMode: Object.freeze(['KeyP']), // Stage 5: Photo Mode, wherever a race exists (countdown, race, pause, results)
  // Contract set 13: in a jet race these four are read in place of throttle and brake, so the speed and the height have their own keys.
  jetThrottle: Object.freeze(['KeyW']),
  jetBrake: Object.freeze(['KeyS']), // the air-brake, as airBrake is
  jetClimb: Object.freeze(['ArrowDown']), // the stick pulled back: nose up
  jetDive: Object.freeze(['ArrowUp']),
});

/**
 * Gamepad map: indices into Gamepad.axes and Gamepad.buttons of the W3C "standard" mapping.
 * Only a pad that reports `mapping === 'standard'` is read. Numbers are single indices,
 * arrays are "any of these buttons". Triggers are analog (GamepadButton.value).
 */
export const GAMEPAD_MAP = Object.freeze({
  steerAxis: 0, // left stick X, positive = right
  pitchAxis: 1, // left stick Y, positive (stick pulled back) = nose up
  steerLeft: Object.freeze([14]), // d-pad left
  steerRight: Object.freeze([15]), // d-pad right
  throttle: 7, // right trigger
  brake: 6, // left trigger
  airBrake: Object.freeze([0, 5]), // bottom face button, right bumper
  overdrive: Object.freeze([1, 4]), // right face button, left bumper
  fire: Object.freeze([2]), // left face button
  absorb: Object.freeze([3]), // top face button
  camera: Object.freeze([12]), // d-pad up
  ghostToggle: Object.freeze([13]), // d-pad down
  respawn: Object.freeze([8]), // back / select
  pause: Object.freeze([9]), // start
  rollLeft: Object.freeze([10]), // Stage 4, jets only: left stick press
  rollRight: Object.freeze([11]), // Stage 4, jets only: right stick press
});

/** localStorage keys. All values are JSON with a `v` field. */
export const STORAGE_KEYS = Object.freeze({
  settings: 'slipstream.v1.settings',
  customTracks: 'slipstream.v1.customTracks',
  ghostIndex: 'slipstream.v1.ghostIndex',
  ghostPrefix: 'slipstream.v1.ghost.',
  bestLaps: 'slipstream.v1.bestLaps',
  progression: 'slipstream.v1.progression', // Stage 5
  curation: 'slipstream.v1.curation', // the owner's catalog curation picks (Studio ?curate=1)
  garage: 'slipstream.v1.garage', // Stage 3: the fitted build, { v: 1, loadout: PartLoadout }
  jetGarage: 'slipstream.v1.jetGarage', // contract set 11: the fitted jet build, { v: 1, loadout: JetLoadout }
});

// ---------------------------------------------------------------------------
// TrackFrame
// ---------------------------------------------------------------------------

/**
 * One of FRAME_COUNT uniform arc-length samples of the closed centreline.
 *
 * @typedef {Object} TrackFrame
 * @property {number} t            Normalised arc position, index / FRAME_COUNT, in [0, 1).
 * @property {number} arcLength    Metres from the start line, t * track.length.
 * @property {Vector3} position    World position of the centreline on the road surface.
 * @property {Vector3} tangent     Unit forward vector.
 * @property {Vector3} normal      Unit road-up vector (level-locked parallel transport + designed roll).
 * @property {Vector3} binormal    Unit right vector, tangent x normal.
 * @property {number} width        Drivable width in metres (transverse arc length for curved profiles).
 * @property {number} roll         Designed roll about the tangent in radians, UNWRAPPED (can exceed 2*PI).
 *                                 Informational: orientation is carried by normal/binormal. Never lerp it across t = 0.
 * @property {ProfileType} profileType
 * @property {number} splitOffset  'split' only: lateral distance in metres from the centreline to each branch centre
 *                                 (width / 4 plus the fork's extra separation). 0 otherwise.
 * @property {boolean} isGap       True where there is no road (jump gap). Cars are airborne or fall here.
 * @property {PadType} padType
 * @property {number} padX         Lateral centre of the pad in metres. 0 when padType is 'none'.
 * @property {SpeedClass} speedClass  Advisory speed band from local curvature.
 * @property {string} chunkId      Chunk TYPE id (one of CHUNK_IDS).
 * --- Fable additions (Stage 1 critique, adopted) ---
 * @property {number} chunkIndex   Index into TrackDef.chunks (the chunk INSTANCE).
 * @property {number} curveLat     Signed lateral curvature in 1/m in the road plane. Positive = right turn.
 * @property {number} curveVert    Signed vertical curvature in 1/m. Positive = road bends toward +normal (dip).
 * @property {number} profileBlend 0..1 morph weight between a flat ribbon (0) and the full profileType shape (1).
 * @property {number} splitLift    'split' only: vertical half-separation in metres. Left branch +lift, right branch -lift.
 * @property {boolean} hasRails    False where the road edge is open (narrow_abyss_bridge): leaving the road means falling.
 */

/**
 * @param {Partial<TrackFrame>} [init]
 * @returns {TrackFrame}
 */
export function createTrackFrame(init = {}) {
  /** @type {TrackFrame} */
  const frame = {
    t: 0,
    arcLength: 0,
    position: new Vector3(),
    tangent: new Vector3(0, 0, -1),
    normal: new Vector3(0, 1, 0),
    binormal: new Vector3(1, 0, 0),
    width: 26,
    roll: 0,
    profileType: 'open',
    splitOffset: 0,
    isGap: false,
    padType: 'none',
    padX: 0,
    speedClass: 4,
    chunkId: 'straight_sprint',
    chunkIndex: 0,
    curveLat: 0,
    curveVert: 0,
    profileBlend: 0,
    splitLift: 0,
    hasRails: true,
  };
  return Object.assign(frame, init);
}

// ---------------------------------------------------------------------------
// VehicleSpec
// ---------------------------------------------------------------------------

/**
 * Tunable description of one vehicle. Stage 3 parts produce these through
 * PartLoadoutHooks.resolveVehicleSpec. Physics reads it, never writes it.
 *
 * @typedef {Object} VehicleSpec
 * @property {VehicleType} type
 * @property {number} mass                 kg. Used for car-to-car bumps and hit impulses.
 * @property {number} topSpeed             m/s on level road with no bonuses.
 * @property {number} accel                m/s^2 at standstill under full throttle.
 * @property {number} airBrakeTurnRate     rad/s of extra turn rate while drifting on the air-brake.
 * @property {number} lateralGrip          Dimensionless grip coefficient (mu).
 * @property {number} surfaceGripFactor    0 = pure mag-lock/hover feel, 1 = pure tactile surface grip feel.
 * @property {number} driftChargeRate      Charge units per second while drifting (1.0 = tiers at 0.9 s and 2.0 s).
 * @property {number} maxSlipAngle         rad. Largest drift slip angle.
 * @property {number} magDownforce         m/s^2 of magnetic clamp toward the road.
 * @property {number} airPitchAuthority    rad/s of pitch rate at full input while airborne.
 * @property {number} aerodynamicDrag      1/m. Coasting deceleration = drag * speed^2.
 * @property {number} capacitorMax         Percent points. 100 in Stage 1.
 * @property {number} passiveRecharge      Percent points per second.
 * @property {number} overdriveSpeedBonus  Fraction of topSpeed added while Overdrive is held.
 * @property {number} overdriveDrain       Percent points per second while Overdrive is held.
 * @property {number} limpDuration         Seconds of System Limp Mode.
 * @property {number} wallScrapeDrain      Percent points per second while scraping a rail.
 * @property {number} flowComboGain        Flow progress added per unit-weight Flow event.
 * @property {number} [highSpeedGrip]      Contract set 4, optional, neutral at 1. Grip factor that fades in from 60 to 100 m/s (speeds at speedScale 1).
 * @property {number} [bankedGrip]         Contract set 4, optional, neutral at 1. Grip factor that fades in as the road turns away from level: full on a vertical wall.
 * @property {number} [landingStability]   Contract set 4, optional, neutral at 1. Scales the angles of the clean and the perfect landing window.
 * @property {number} [landingBoost]       Contract set 4, optional, neutral at 1. Scales the boost a clean or perfect landing gives.
 * @property {number} [driftScrub]         Contract set 4, optional, neutral at 1. Scales the speed a drift scrubs off.
 * @property {number} [siphonGain]         Contract set 4, optional, neutral at 1. Scales the Capacitor gain from a slipstream.
 * @property {number} [padRecharge]        Contract set 4, optional, neutral at 1. Scales the Capacitor gain from recharge pads and from weapon pads in Speed mode.
 */

/** Reference space car. Every tuning number in the Stage 1 plan assumes this spec. */
export const DEFAULT_CAR_SPEC = Object.freeze(
  /** @type {VehicleSpec} */ ({
    type: 'car',
    mass: 1200,
    topSpeed: 100,
    accel: 26,
    airBrakeTurnRate: 0.06,
    lateralGrip: 1.0,
    surfaceGripFactor: 0.5,
    driftChargeRate: 1.0,
    maxSlipAngle: 0.61,
    magDownforce: 24,
    airPitchAuthority: 1.4,
    aerodynamicDrag: 0.00085,
    capacitorMax: 100,
    passiveRecharge: 2.5,
    overdriveSpeedBonus: 0.18,
    overdriveDrain: 16,
    limpDuration: 2.5,
    wallScrapeDrain: 14,
    flowComboGain: 0.34,
    highSpeedGrip: 1,
    bankedGrip: 1,
    landingStability: 1,
    landingBoost: 1,
    driftScrub: 1,
    siphonGain: 1,
    padRecharge: 1,
  }),
);

/**
 * Placeholder so `type: 'jet'` is representable today. Stage 4 replaces the numbers
 * and registers a jet solver. Car physics must reject this spec.
 */
export const JET_SPEC_PLACEHOLDER = Object.freeze(
  /** @type {VehicleSpec} */ ({ ...DEFAULT_CAR_SPEC, type: 'jet' }),
);

/**
 * The reference jet (contract set 5). The jet solver reads the fields a jet has a use for and gives three of them a
 * flight meaning: lateralGrip scales the turn a full bank gives, airPitchAuthority is the fastest change of the climb
 * angle in rad/s, airBrakeTurnRate the extra turn rate of an air-brake turn, and wallScrapeDrain the Capacitor drain
 * outside the flight corridor. The grip, drift, suspension and landing fields are carried but never read.
 */
export const DEFAULT_JET_SPEC = Object.freeze(
  /** @type {VehicleSpec} */ ({
    ...DEFAULT_CAR_SPEC,
    type: 'jet',
    mass: 1500,
    topSpeed: 110,
    accel: 30,
    airBrakeTurnRate: 0.3,
    surfaceGripFactor: 0,
    airPitchAuthority: 1.6,
    wallScrapeDrain: 18,
  }),
);

/**
 * @param {Partial<VehicleSpec>} [overrides]
 * @returns {VehicleSpec} A fresh mutable spec based on DEFAULT_JET_SPEC.
 */
export function createJetSpec(overrides = {}) {
  return { ...DEFAULT_JET_SPEC, ...overrides };
}

/** Allowed numeric range per VehicleSpec field: [min, max]. */
export const VEHICLE_SPEC_RANGES = Object.freeze({
  mass: [400, 4000],
  topSpeed: [40, 200],
  accel: [5, 80],
  airBrakeTurnRate: [0, 0.4],
  lateralGrip: [0.4, 2.0],
  surfaceGripFactor: [0, 1],
  driftChargeRate: [0.25, 3],
  maxSlipAngle: [0.2, 1.0],
  magDownforce: [5, 80],
  airPitchAuthority: [0.2, 4],
  aerodynamicDrag: [0, 0.01],
  capacitorMax: [50, 200],
  passiveRecharge: [0, 20],
  overdriveSpeedBonus: [0, 0.5],
  overdriveDrain: [1, 100],
  limpDuration: [0.5, 6],
  wallScrapeDrain: [0, 100],
  flowComboGain: [0.05, 1],
});

/**
 * Allowed range per OPTIONAL VehicleSpec field (contract set 4). A spec may leave any of them out: the engine reads a
 * missing one as its neutral value 1 (completeVehicleSpec). validateVehicleSpec checks only the ones that are present.
 */
export const VEHICLE_SPEC_OPTIONAL_RANGES = Object.freeze({
  highSpeedGrip: [0.5, 1.5],
  bankedGrip: [0.5, 2.0],
  landingStability: [0.5, 2.0],
  landingBoost: [0.5, 2.0],
  driftScrub: [0.5, 1.5],
  siphonGain: [0, 4],
  padRecharge: [0.5, 2.0],
});

/**
 * @param {Partial<VehicleSpec>} [overrides]
 * @returns {VehicleSpec} A fresh mutable spec based on DEFAULT_CAR_SPEC.
 */
export function createVehicleSpec(overrides = {}) {
  return { ...DEFAULT_CAR_SPEC, ...overrides };
}

/**
 * @param {VehicleSpec} spec
 * @returns {string[]} Human-readable problems. Empty when the spec is valid.
 */
export function validateVehicleSpec(spec) {
  const problems = [];
  if (!spec || typeof spec !== 'object') return ['spec is not an object'];
  if (!VEHICLE_TYPES.includes(spec.type)) problems.push(`type "${spec.type}" is not one of ${VEHICLE_TYPES.join(', ')}`);
  for (const [key, [min, max]] of Object.entries(VEHICLE_SPEC_RANGES)) {
    const value = spec[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) problems.push(`${key} is not a finite number`);
    else if (value < min || value > max) problems.push(`${key} = ${value} is outside [${min}, ${max}]`);
  }
  for (const [key, [min, max]] of Object.entries(VEHICLE_SPEC_OPTIONAL_RANGES)) {
    const value = spec[key];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) problems.push(`${key} is not a finite number`);
    else if (value < min || value > max) problems.push(`${key} = ${value} is outside [${min}, ${max}]`);
  }
  return problems;
}

/**
 * A spec with every optional field present (contract set 4): `spec` itself when nothing is missing, otherwise a copy
 * with each missing field at its neutral value 1. The engine calls it wherever a spec enters (race.createAux and
 * ai.prepAi), so the solver never tests for a missing field.
 * @param {VehicleSpec} spec
 * @returns {VehicleSpec}
 */
export function completeVehicleSpec(spec) {
  let out = spec;
  for (const key of Object.keys(VEHICLE_SPEC_OPTIONAL_RANGES)) {
    if (typeof out[key] === 'number') continue;
    if (out === spec) out = { ...spec };
    out[key] = 1;
  }
  return out;
}

/**
 * A per-vehicle-type physics solver. Stage 1 registers only `car`.
 * Stage 4 adds `jet` without touching the car solver.
 *
 * @typedef {Object} VehicleSolver
 * @property {VehicleType} type
 * @property {(state: RacerState, input: InputState, env: Object, dt: number) => void} step
 */

// ---------------------------------------------------------------------------
// ObstacleDef
// ---------------------------------------------------------------------------

/**
 * A hazard on the road. All geometry derives from these seven fields plus the frame
 * width at `t`, so Stage 2 can skin obstacles without touching engine math.
 *
 * Blocked lateral interval, with W = frame width at t and c = lane * W / 3:
 *  - pylon, barrier_low: [c - widthRatio*W/2, c + widthRatio*W/2], always.
 *  - laser_sweep: same width, centre sweeps as c + A * sin(2*PI*(frequency*time + phaseOffset)).
 *  - crusher: [c - widthRatio*W/2, c + widthRatio*W/2], only while frac(frequency*time + phaseOffset) < duty.
 *  - pulse_ring: everything EXCEPT a gate of width (1 - widthRatio)*W, only while pulsing. The gate is centred on c,
 *    clamped so the whole gate lies on the road.
 *
 * @typedef {Object} ObstacleDef
 * @property {number} id            Unique within the track, ascending with t.
 * @property {number} t             Normalised arc position in [0, 1).
 * @property {Lane} lane
 * @property {ObstacleKind} kind
 * @property {number} phaseOffset   Cycle offset in [0, 1). 0 for static kinds.
 * @property {number} frequency     Cycles per second. 0 for static kinds.
 * @property {number} widthRatio    Fraction of track width (see per-kind meaning above).
 * @property {-2|-1|1|2} [fromRail] Contract set 12, turrets of version 3: the place counted from the rail on that side instead
 *                                  of the lane's middle (obstacles.js, obstacleX). Absent: the middle of the lane.
 * @property {number} [railGap]     With fromRail: metres free between the rail and the first turret, and between two turrets.
 * @property {number} [centre]      Contract set 15, barricades and crushers of version 4 that reach to the turret in the middle: where
 *                                  their middle stands, as a share of the road's width from the centreline, instead of the lane's middle.
 */

/**
 * @param {Partial<ObstacleDef>} [init]
 * @returns {ObstacleDef}
 */
export function createObstacleDef(init = {}) {
  /** @type {ObstacleDef} */
  const def = { id: 0, t: 0, lane: 0, kind: 'pylon', phaseOffset: 0, frequency: 0, widthRatio: 0.14 };
  return Object.assign(def, init);
}

/**
 * @param {ObstacleDef} def
 * @returns {string[]} Problems. Empty when valid.
 */
export function validateObstacleDef(def) {
  const problems = [];
  if (!def || typeof def !== 'object') return ['obstacle is not an object'];
  if (!Number.isInteger(def.id) || def.id < 0) problems.push('id must be a non-negative integer');
  if (!(def.t >= 0 && def.t < 1)) problems.push('t must be in [0, 1)');
  if (!LANES.includes(def.lane)) problems.push('lane must be -1, 0 or 1');
  if (!OBSTACLE_KINDS.includes(def.kind)) problems.push(`kind "${def.kind}" is unknown`);
  if (!(def.phaseOffset >= 0 && def.phaseOffset < 1)) problems.push('phaseOffset must be in [0, 1)');
  if (!(def.frequency >= 0)) problems.push('frequency must be >= 0');
  if (!(def.widthRatio > 0 && def.widthRatio < 1)) problems.push('widthRatio must be in (0, 1)');
  if (def.fromRail !== undefined && !(def.kind === 'pylon' && [-2, -1, 1, 2].includes(def.fromRail))) problems.push('fromRail must be -2, -1, 1 or 2, on a pylon');
  if ((def.fromRail === undefined) !== (def.railGap === undefined) || (def.railGap !== undefined && !(def.railGap > 0))) problems.push('railGap must be > 0 and come with fromRail');
  if (def.centre !== undefined && !(['barrier_low', 'crusher'].includes(def.kind) && Math.abs(def.centre) + def.widthRatio / 2 <= 0.5)) problems.push('centre must keep barricades or a crusher on the road');
  const dynamic = DYNAMIC_OBSTACLE_KINDS.includes(def.kind);
  if (dynamic && !(def.frequency > 0)) problems.push(`${def.kind} needs frequency > 0`);
  if (!dynamic && def.frequency !== 0) problems.push(`${def.kind} is static: frequency must be 0`);
  return problems;
}

// ---------------------------------------------------------------------------
// RacerState
// ---------------------------------------------------------------------------

/**
 * Public simulation state of one racer. Plain numbers and booleans only, so it can
 * be copied, interpolated, recorded and replayed. The engine owns writes; everything
 * else reads. Engine-private per-racer scratch (velocity angle, timers, latches) lives
 * in `race.aux` and is not part of this contract.
 *
 * @typedef {Object} RacerState
 * @property {number} id                 0..7. The player is 0.
 * @property {boolean} isPlayer
 * @property {boolean} isGhost           True for the best-lap ghost: rendered, never collides, never ranked.
 * @property {VehicleType} vehicleType
 * @property {number} t                  Normalised arc position in [0, 1).
 * @property {number} x                  Lateral offset in metres. Positive = right.
 * @property {number} y                  Height above the road in metres. 0 when grounded.
 * @property {number} vx                 Lateral velocity in m/s.
 * @property {number} vy                 Vertical velocity in m/s (airborne only).
 * @property {number} speed              Ground speed magnitude in m/s (what the HUD shows).
 * @property {number} yawSlip            rad. Body heading minus velocity direction. Positive = nose right of travel.
 * @property {number} roll               rad. Cosmetic body lean relative to the road. Cars never exceed +-0.21.
 * @property {number} pitch              rad. Body pitch relative to the road tangent. Positive = nose up.
 * @property {boolean} isAirborne
 * @property {DriftTier} driftTier
 * @property {number} driftCharge        Charge units accumulated in the current drift.
 * @property {number} capacitor          Percent points, 0..capacitorMax.
 * @property {boolean} isLimpMode
 * @property {number} limpTimer          Seconds of Limp Mode remaining.
 * @property {number} flowMultiplier     Integer 1..5.
 * @property {number} flowProgress       Progress to the next multiplier in [0, 1].
 * @property {WeaponId|null} heldWeapon
 * @property {number} aegisTimer         Seconds of shield remaining.
 * @property {number} lap                Current lap, 1-based. 0 until the racer first crosses the start line.
 * @property {number} lapTime            Seconds elapsed in the current lap.
 * @property {number|null} bestLapTime   Best completed lap in seconds, or null.
 * @property {number} totalTime          Seconds since GO. Frozen at finish.
 * @property {boolean} finished
 * --- Fable additions (Stage 1 critique, adopted) ---
 * @property {number} steer              Smoothed steering actually applied, -1..1.
 * @property {number} throttle           Throttle actually applied, 0..1.
 * @property {-1|0|1} driftDir           Direction of the active drift, 0 when not drifting.
 * @property {boolean} isOverdrive
 * @property {number} boostTimer         Seconds of timed boost remaining.
 * @property {number} boostPower         Fraction of topSpeed added by the active timed boost.
 * @property {number} slipstream         Draft intensity 0..1.
 * @property {boolean} isScraping        True while in contact with a rail.
 * @property {number} suspension         Cosmetic suspension travel in metres. Negative = compressed.
 * @property {number} stunTimer          Seconds of reduced steering after a hit.
 * @property {number} damage             0 (whole) to 1 (battered): what the hits and hard rail impacts of the last seconds left on the
 *                                      vehicle. For the eye and the ear only: nothing in the engine reads it. Repairs itself.
 * @property {number} empTimer           Seconds Overdrive stays locked after a SHOCK_MINE.
 * @property {number} invulnTimer        Seconds during which heavy hits are ignored.
 * @property {number} respawnTimer       Seconds left on the drone tether. Above 0 the racer is out of play.
 * @property {-1|0|1} branch             Branch taken inside a split: -1 left, 1 right, 0 outside a split.
 * @property {number} launchRev          Start-boost rev meter during the countdown, 0..1.3.
 * @property {number} rank               Race position 1..8.
 * @property {number} progress           Laps completed plus t. Monotonic. Used for ranking.
 * @property {number} spinTimer          Contract set 10. Seconds left of a spin after a contact with another car; the body turns once
 *                                      round (yawSlip) and faces forward again at 0. Nobody drives it meanwhile. Always 0 for a jet.
 * --- contract set 5 (jets; a car leaves all three at 0) ---
 * @property {number} barrelTimer        Seconds left of the active barrel roll. Above 0 the jet deflects bolts and seekers.
 * @property {number} barrelCooldown     Seconds until the next barrel roll can start.
 * @property {number} boundary           0 inside the flight corridor, up to 1 at the hard bound (the HUD warning).
 * @property {number} airBrakeOpen       Contract set 13. How far a jet's air-brake is open, 0..1. A jet that coasts has no throttle
 *                                      and a closed brake, so the throttle alone does not tell. Always 0 for a car.
 */

/**
 * @param {number} id
 * @param {Partial<RacerState>} [init]
 * @returns {RacerState}
 */
export function createRacerState(id, init = {}) {
  /** @type {RacerState} */
  const state = {
    id,
    isPlayer: id === 0,
    isGhost: false,
    vehicleType: 'car',
    t: 0,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    speed: 0,
    yawSlip: 0,
    roll: 0,
    pitch: 0,
    isAirborne: false,
    driftTier: 0,
    driftCharge: 0,
    capacitor: 100,
    isLimpMode: false,
    limpTimer: 0,
    flowMultiplier: 1,
    flowProgress: 0,
    heldWeapon: null,
    aegisTimer: 0,
    lap: 0,
    lapTime: 0,
    bestLapTime: null,
    totalTime: 0,
    finished: false,
    steer: 0,
    throttle: 0,
    driftDir: 0,
    isOverdrive: false,
    boostTimer: 0,
    boostPower: 0,
    slipstream: 0,
    isScraping: false,
    suspension: 0,
    stunTimer: 0,
    damage: 0,
    spinTimer: 0,
    empTimer: 0,
    invulnTimer: 0,
    respawnTimer: 0,
    branch: 0,
    launchRev: 0,
    rank: id + 1,
    progress: 0,
    barrelTimer: 0,
    barrelCooldown: 0,
    boundary: 0,
    airBrakeOpen: 0,
  };
  return Object.assign(state, init);
}

/**
 * Body heading relative to the track tangent, in radians. Positive = pointing right.
 * @param {RacerState} state
 * @returns {number}
 */
export function racerHeading(state) {
  // a jet's speed has a vertical part (vy) that a heading in the track plane must leave out; a car's has none
  const up = state.vehicleType === 'jet' ? state.vy * state.vy : 0;
  const along = Math.sqrt(Math.max(0, state.speed * state.speed - state.vx * state.vx - up));
  return Math.atan2(state.vx, Math.max(along, 1e-6)) + state.yawSlip;
}

// ---------------------------------------------------------------------------
// InputState
// ---------------------------------------------------------------------------

/**
 * One fixed step of control input. The keyboard, the AI and (later) replays all
 * produce this shape, so every racer runs through the same solver.
 *
 * @typedef {Object} InputState
 * @property {number} steer      Target steering, -1 (left) .. 1 (right).
 * @property {number} throttle   0..1.
 * @property {number} brake      0..1.
 * @property {boolean} airBrake  Held. With steering it starts a drift, alone it brakes.
 * @property {boolean} overdrive Held.
 * @property {boolean} fire      True for exactly one step per press.
 * @property {boolean} absorb    True for exactly one step per press.
 * @property {number} pitch      Airborne pitch command, -1 (nose down) .. 1 (nose up).
 * @property {boolean} respawn   True for exactly one step per press (manual drone tether).
 * @property {-1|0|1} roll       Contract set 5. Barrel-roll command: -1 (left) or 1 (right) for exactly one step per
 *                               double tap, else 0. Read by the jet solver only; the car solver never reads it.
 */

/** @returns {InputState} */
export function createInputState() {
  return { steer: 0, throttle: 0, brake: 0, airBrake: false, overdrive: false, fire: false, absorb: false, pitch: 0, respawn: false, roll: 0 };
}

// ---------------------------------------------------------------------------
// Track recipe and built track
// ---------------------------------------------------------------------------

/**
 * Everything needed to rebuild a track deterministically. Small enough to store in
 * localStorage and, in Stage 5, in a share URL.
 *
 * @typedef {Object} TrackRecipe
 * @property {number} v                 GRAMMAR_VERSION the recipe was made with. Version 1 recipes keep their old layout.
 * @property {string} id                Stable id, e.g. 'cyber_grid-pro-03' or 'custom-<seed hex>'.
 * @property {string} name              Display name.
 * @property {ThemeId} themeId
 * @property {number} tier              Index into DIFFICULTY_TIERS, 0..3.
 * @property {number} seed              Unsigned 32-bit integer.
 * @property {string[]|null} chunkSequence  Custom outbound chain of CHUNK_IDS, or null to generate from the seed.
 * @property {'catalog'|'custom'|'random'|'daily'|'shared'} source
 * @property {VehicleType} [vehicle]    Contract set 5, optional. 'jet' marks a jet course: built by
 *                                      src/tracks/jetCourses.js, its chunkSequence may name JET_CHUNK_IDS, and only jets
 *                                      race it. Missing or 'car': a circuit of the car generator, open to both.
 */

/**
 * @param {Partial<TrackRecipe>} [init]
 * @returns {TrackRecipe}
 */
export function createTrackRecipe(init = {}) {
  /** @type {TrackRecipe} */
  const recipe = {
    v: GRAMMAR_VERSION,
    id: 'custom-00000000',
    name: 'Untitled Circuit',
    themeId: 'cyber_grid',
    tier: 1,
    seed: 0,
    chunkSequence: null,
    source: 'custom',
  };
  return Object.assign(recipe, init);
}

/**
 * @param {TrackRecipe} recipe
 * @returns {string[]} Problems. Empty when valid.
 */
export function validateTrackRecipe(recipe) {
  const problems = [];
  if (!recipe || typeof recipe !== 'object') return ['recipe is not an object'];
  if (!THEME_IDS.includes(recipe.themeId)) problems.push(`themeId "${recipe.themeId}" is unknown`);
  if (!Number.isInteger(recipe.tier) || recipe.tier < 0 || recipe.tier >= DIFFICULTY_TIERS.length) problems.push('tier must be 0..3');
  if (!Number.isInteger(recipe.seed) || recipe.seed < 0 || recipe.seed > 0xffffffff) problems.push('seed must be an unsigned 32-bit integer');
  if (recipe.chunkSequence !== null) {
    if (!Array.isArray(recipe.chunkSequence)) problems.push('chunkSequence must be an array or null');
    else for (const id of recipe.chunkSequence) {
      if (!CHUNK_IDS.includes(id) && !(recipe.vehicle === 'jet' && JET_CHUNK_IDS.includes(id))) problems.push(`chunkSequence has unknown chunk "${id}"`);
    }
  }
  if (recipe.vehicle !== undefined && !VEHICLE_TYPES.includes(recipe.vehicle)) problems.push(`vehicle "${recipe.vehicle}" is unknown`);
  return problems;
}

/**
 * One chunk instance placed on the circuit.
 * @typedef {Object} ChunkInstance
 * @property {number} index        Position in TrackDef.chunks.
 * @property {string} chunkId      Chunk type id.
 * @property {number} tStart       Normalised start, inclusive.
 * @property {number} tEnd         Normalised end, exclusive. The last chunk ends at 1.
 * @property {boolean} isReturn    True for chunks laid on the Hermite return spine.
 * @property {boolean} hazardFree  True where the obstacle planner may not place anything.
 * @property {'outbound'|'exit'|'return'|'leadin'} role  Which part of the lap the chunk belongs to: the generated
 *                                 outbound chain, the exit straight, the Hermite return spine, or the lead-in straight.
 */

/**
 * A contiguous run of pad frames.
 * @typedef {Object} PadRun
 * @property {number} id
 * @property {PadType} type
 * @property {number} tStart
 * @property {number} tEnd
 * @property {number} x            Lateral centre in metres.
 * @property {number} halfWidth    Half of the pad's lateral extent in metres.
 */

/**
 * A contiguous run of gap frames (one jump).
 * @typedef {Object} GapRun
 * @property {number} id
 * @property {number} tStart       First gap frame.
 * @property {number} tEnd         First frame after the gap.
 * @property {number} length       Arc length of the gap in metres.
 * @property {number} deckEndT     End of the landing deck chunk that follows.
 */

/**
 * Chunk-bound landmark hook for Stage 2 (surroundings layer). Stage 1 only emits them.
 * @typedef {Object} AnchorDef
 * @property {number} id
 * @property {string} kind         One of ANCHOR_KINDS.
 * @property {number} chunkIndex
 * @property {string} chunkId
 * @property {number} t            Centre of the chunk.
 * @property {Vector3} position    Suggested world position, clear of the road.
 * @property {Vector3} up          Suggested up vector.
 * @property {number} radius       Suggested bounding radius in metres.
 */

/**
 * @typedef {Object} GridSlot
 * @property {number} index        0 = pole. The player starts in slot 7.
 * @property {number} t
 * @property {number} x
 */

/**
 * Build diagnostics of a track. Angles in radians, lengths in metres.
 * @typedef {Object} TrackStats
 * @property {number} ds           Frame spacing, length / FRAME_COUNT.
 * @property {number} kMax         Largest unsmoothed curvature magnitude in 1/m.
 * @property {number} pitchMax     Steepest pitch.
 * @property {number} holonomy     Parallel-transport holonomy removed by the level lock.
 * @property {number} maxDrift     Largest level-lock twist.
 * @property {number} wrapGap      Angle between the normals of the last and the first frame.
 * @property {number} maxStep      Largest angle between the normals of neighbouring frames.
 * @property {number} returnFrac   Share of the lap laid on the return spine and the lead-in.
 * @property {number} returnMinR   Tightest radius of the return spine.
 * @property {number} exitLen      Length of the exit straight.
 * @property {number} leadIn       Length of the lead-in straight.
 */

/**
 * A fully built circuit: the three world layers plus query functions.
 *   Layer 1 (road):         frames, chunks, pads, gaps, grid
 *   Layer 2 (obstacles):    obstacles
 *   Layer 3 (surroundings): anchors
 *
 * @typedef {Object} TrackDef
 * @property {TrackRecipe} recipe
 * @property {number} grammarVersion         The generator that built it (layoutVersion of the recipe): 1 to 4.
 * @property {{tA: number, tB: number, over: 1|-1}[]} crossings  Contract set 9. Where the lap crosses itself in plan: the two
 *                                           arc positions, and which branch is on top (1: the one at tA). Empty for version 1.
 * @property {number} attempt                Generator attempt index that produced this track.
 * @property {number} length                 Total centreline length in metres.
 * @property {number} baseWidth              Tier base width in metres.
 * @property {number} rollWinding            Total designed roll over one lap. Always a multiple of 2*PI.
 * @property {TrackFrame[]} frames           Exactly FRAME_COUNT entries.
 * @property {ChunkInstance[]} chunks
 * @property {PadRun[]} pads
 * @property {GapRun[]} gaps
 * @property {GridSlot[]} grid               RACER_COUNT entries.
 * @property {ObstacleDef[]} obstacles
 * @property {AnchorDef[]} anchors
 * @property {number} geometryHash           uint32 fingerprint of the 800 frame positions rounded to 1 cm.
 * @property {number} attrHash               uint32 fingerprint of the per-frame attributes (width, normal, profile, flags).
 * @property {number} exactHash              uint32 fingerprint of every number in frames, pads, grid and anchors, bit for bit.
 *                                           Identical on every JavaScript engine: the generator uses engine/dmath.js only.
 * @property {TrackStats} stats              Build diagnostics.
 * @property {(t: number, out?: TrackFrame) => TrackFrame} getFrameAt   Interpolated frame at any t (wraps).
 * @property {(worldPos: Vector3, hintT?: number, out?: {t: number, x: number, y: number}) => {t: number, x: number, y: number}} worldToTrack
 * @property {(t: number, x: number, y: number, out?: Vector3) => Vector3} trackToWorld
 * @property {{roadWidth: number, obstacles: number}} [options]   Contract set 12. Only on a copy made by
 *                                           engine/roadOptions.js for a race with other rules: the factors it was made with.
 * @property {TrackDef} [standardTrack]      ... and the track it was made from. Both are absent on a track of the generator.
 */

// ---------------------------------------------------------------------------
// Race configuration, results and events
// ---------------------------------------------------------------------------

/**
 * @typedef {Object} RaceConfig
 * @property {RaceMode} mode
 * @property {number} laps
 * @property {number} aiCount        0..7.
 * @property {number} aiSkill        0..1. Scales rival pace and decision quality.
 * @property {number} speedScale     Multiplier on every racer's topSpeed and accel. 1 in the baseline, validated
 *                                   from 0.7 to 1.5. Above 1 the race activates fewer obstacle rows, so the
 *                                   time between rows at design speed never drops below 1.35 s
 *                                   (2 s before a hard row of a track of version 3: obstacles.js, O3).
 * @property {boolean} ghostEnabled
 * @property {VehicleSpec} playerSpec
 * @property {number} raceSeed       Unsigned 32-bit integer. Varies rival order, AI decisions and weapon grants.
 *                                   Never affects the track.
 * @property {boolean} crestHops     true (default): a car can leave the road briefly over a sharp crest.
 *                                   false keeps every car on the road over crests.
 * @property {boolean} breakables    Contract set 7, true by default since set 10: the kinds marked `breaks` in
 *                                   TUNING.impact.BY_KIND (the barricades of barrier_low) go down where a car drives into
 *                                   them, for TUNING.impact.BREAK_TIME. false: they are as solid as a turret.
 * @property {VehicleSpec[]} [rivalSpecs]  Contract set 4, optional. rivalSpecs[k] is the spec of racer k + 1. A missing
 *                                   list or entry means the default car. Each given spec must be valid.
 * @property {PartLoadout[]} [loadouts]    Contract set 4, optional. loadouts[id] is the build racer `id` shows (0 = the
 *                                   player). The engine only carries it: the car rig, the results and the ghost read it.
 *                                   In a jet race (contract set 11) the entries are JetLoadouts.
 * @property {number} [designTopSpeed]     Contract set 4, optional, m/s. The race's design speed is speedScale times the
 *                                   larger of this and the fastest topSpeed on the grid. main.js passes the fastest top
 *                                   speed any build can reach, so a track has the same active obstacle rows in every
 *                                   race, whoever is on the grid.
 * @property {boolean} [flightAssist]      Contract set 5, optional, jets only. Missing or true: the envelope assist keeps
 *                                   the pitch stick from flying a jet through the ceiling or into the deck. false: the
 *                                   stick alone decides, and the soft corridor and the drone are the only limits.
 * @property {boolean} [steerAssist]       Contract set 13, optional, the player's jet only. true: the steering assist
 *                                   (jetPhysics.js, easyStick) holds the bends, and the stick is a sideways speed across
 *                                   the road. Missing or false: the stick is the bank itself, as every rival flies.
 *                                   main.js sets it with the Flight assist setting; an autopilot never flies with it.
 * @property {boolean} [manualThrust]      Contract set 13, optional, the player's jet only. true: the jet's thrust is
 *                                   InputState.throttle and InputState.brake opens the air-brake, as the pedals of a
 *                                   car. Missing or false: full thrust by itself, as every rival and an autopilot fly.
 */

/**
 * @param {Partial<RaceConfig>} [init]
 * @returns {RaceConfig}
 */
export function createRaceConfig(init = {}) {
  /** @type {RaceConfig} */
  const config = {
    mode: 'speed',
    laps: DEFAULT_LAPS,
    aiCount: RACER_COUNT - 1,
    aiSkill: 0.6,
    speedScale: 1,
    ghostEnabled: true,
    playerSpec: createVehicleSpec(),
    raceSeed: 0,
    crestHops: true,
    breakables: true,
  };
  return Object.assign(config, init);
}

/**
 * @typedef {Object} RaceEvent
 * @property {string} type       One of the RACE_EVENTS values.
 * @property {number} racerId    Racer the event is about, or -1 for race-wide events.
 * @property {number} time       Race clock in seconds (negative during the countdown).
 * @property {number} value      Numeric payload, 0 when unused.
 * @property {string} detail     String payload, '' when unused.
 * @property {number} otherId    Second racer involved, or -1.
 */

/**
 * @param {string} type
 * @param {number} racerId
 * @param {number} time
 * @param {number} [value]
 * @param {string} [detail]
 * @param {number} [otherId]
 * @returns {RaceEvent}
 */
export function createRaceEvent(type, racerId, time, value = 0, detail = '', otherId = -1) {
  return { type, racerId, time, value, detail, otherId };
}

/**
 * @typedef {Object} RaceResult
 * @property {number} racerId
 * @property {boolean} isPlayer
 * @property {number} rank
 * @property {boolean} finished
 * @property {number} totalTime
 * @property {number|null} bestLapTime
 */

/**
 * What hooks receive about the race in progress.
 * @typedef {Object} RaceContext
 * @property {TrackDef} track
 * @property {RaceConfig} config
 * @property {RacerState[]} racers
 * @property {number} time
 * @property {RaceMeta} [meta]   Stage 5: what kind of race this is, for the progression
 * @property {object} [race]     Stage 5: the live race (read only)
 */

/**
 * What kind of race this is, for the progression (frozen; made by metaGame.begin). Stage 5, contract set 6.
 * @typedef {Object} RaceMeta
 * @property {'single'|'cup'|'daily'|'challenge'|'testDrive'} kind
 * @property {TrackRecipe|null} recipe
 * @property {VehicleType} vehicle
 * @property {boolean} standard    speedScale 1, crest hops on and the road as the generator made it (no TrackDef.options):
 *                                 the only races that count for medals
 * @property {boolean} autopilot   the developer autopilot drove: nothing is paid or recorded
 * @property {number} multiplier   3 for the day's first Daily Challenge run, else 1
 * @property {string} dayKey       'YYYY-MM-DD', the UTC date of the day a daily run started on, else ''
 * @property {number} attempt      which seed of the day built the daily track (0 for the first), else 0
 */

// ---------------------------------------------------------------------------
// Hook interfaces
// ---------------------------------------------------------------------------

/**
 * Flat colours (0xRRGGBB). Stage 1's debug scene uses them directly. Stage 2 themes
 * keep the same keys as base tints for their procedural materials.
 *
 * @typedef {Object} ThemePalette
 * @property {number} sky
 * @property {number} fog
 * @property {number} road
 * @property {number} roadAlt
 * @property {number} rail
 * @property {number} gapLip
 * @property {number} boostPad
 * @property {number} weaponPad
 * @property {number} rechargePad
 * @property {number} obstacle
 * @property {number} hazardGlow
 * @property {number} playerCar
 * @property {number} rivalCar
 * @property {number} ghostCar
 */

/**
 * Presentation-only theme plug-in (layer 3 plus skins). A theme can never change
 * road geometry, obstacle placement or physics. Generation bias per theme lives in
 * the engine, keyed by ThemeId.
 *
 * @typedef {Object} ThemeHooks
 * @property {ThemeId} id
 * @property {string} label
 * @property {ThemePalette} palette
 * @property {(ctx: {track: TrackDef, scene: Object, quality: string}) => void} buildEnvironment   Sky, lights, scenery.
 * @property {(ctx: {track: TrackDef, scene: Object}) => void} skinRoad                            Road materials and meshes.
 * @property {(def: ObstacleDef, ctx: {track: TrackDef, scene: Object}) => Object|null} skinObstacle Returns a renderable or null for the default.
 * @property {(anchor: AnchorDef, ctx: {track: TrackDef, scene: Object}) => Object|null} buildAnchor Returns a landmark or null.
 * @property {(dt: number, ctx: {time: number, player: RacerState}) => void} update
 * @property {() => void} dispose
 */

/**
 * What the Stage 2 world scene passes to ThemeHooks.buildEnvironment and ThemeHooks.skinRoad. It is a superset of
 * the Stage 1 contexts, so a hook written against `{track, scene, quality}` keeps working.
 * @typedef {Object} ThemeBuildContext
 * @property {TrackDef} track
 * @property {Object} scene       THREE.Scene. `scene.fog` is a FogExp2: restyle it, never replace it.
 * @property {string} quality     A QualityLevel.
 * @property {number} [density]   Scenery density of the quality level, 0..1.
 * @property {Object} [pipeline]  src/render/pipeline.js: `makeEnvironment(envScene, sigma)`.
 * @property {{hemi: Object, sun: Object}} [lights]  The scene's HemisphereLight and DirectionalLight. Restyle them;
 *                                never add or remove a light.
 * @property {{group: Object, deck: Object, trim: Object}} [road]  The road's group and its two lit materials.
 * @property {boolean} [jet]     True in a jet race: a theme with land (src/render/terrain.js) keeps it, and what stands
 *                                on it, out of the flight corridor.
 */

/** Debug palettes per theme, used until Stage 2 themes replace them. */
export const THEME_PALETTES = Object.freeze({
  cyber_grid: Object.freeze({
    sky: 0x05070f, fog: 0x0a1024, road: 0x1c2740, roadAlt: 0x243356, rail: 0x22e0ff, gapLip: 0xff3df2,
    boostPad: 0x2bff88, weaponPad: 0xff4b4b, rechargePad: 0x3d8bff, obstacle: 0xffa500, hazardGlow: 0xff2d55,
    playerCar: 0xffffff, rivalCar: 0x8fa3c8, ghostCar: 0x66ffee,
  }),
  astral_vortex: Object.freeze({
    sky: 0x0b0418, fog: 0x1a0b33, road: 0x2a1d4a, roadAlt: 0x35255e, rail: 0xc77dff, gapLip: 0xffd166,
    boostPad: 0x7dffb0, weaponPad: 0xff5d8f, rechargePad: 0x64b5ff, obstacle: 0xffb703, hazardGlow: 0xff4d6d,
    playerCar: 0xffffff, rivalCar: 0xa99bd6, ghostCar: 0xd0b3ff,
  }),
  solar_ruins: Object.freeze({
    sky: 0x1a0e07, fog: 0x2e1a0c, road: 0x4a3524, roadAlt: 0x5c4330, rail: 0xffb347, gapLip: 0xff5e3a,
    boostPad: 0xb6ff5c, weaponPad: 0xff3b30, rechargePad: 0x4fc3f7, obstacle: 0xd9d0c1, hazardGlow: 0xff7a1a,
    playerCar: 0xffffff, rivalCar: 0xc9a27a, ghostCar: 0xffe0a3,
  }),
  arctic_overdrive: Object.freeze({
    sky: 0x07131c, fog: 0x10293a, road: 0x25465c, roadAlt: 0x2f5870, rail: 0x9be7ff, gapLip: 0xffffff,
    boostPad: 0x5cffc9, weaponPad: 0xff6b6b, rechargePad: 0x4d9fff, obstacle: 0xe6f7ff, hazardGlow: 0xff4d6a,
    playerCar: 0xffffff, rivalCar: 0x9cc3d6, ghostCar: 0xbff4ff,
  }),
});

const noop = () => {};
const returnNull = () => null;

/**
 * @param {ThemeId} [themeId]
 * @param {Partial<ThemeHooks>} [overrides]
 * @returns {ThemeHooks} No-op hooks carrying the debug palette for the theme.
 */
export function createThemeHooks(themeId = 'cyber_grid', overrides = {}) {
  const id = THEME_IDS.includes(themeId) ? themeId : 'cyber_grid';
  return {
    id,
    label: id,
    palette: THEME_PALETTES[id],
    buildEnvironment: noop,
    skinRoad: noop,
    skinObstacle: returnNull,
    buildAnchor: returnNull,
    update: noop,
    dispose: noop,
    ...overrides,
  };
}

/**
 * A build. `parts` maps a category id to a part id. Stage 3 (src/garage) defines the ids: the categories are SLOTS of
 * garage/carParts.js, the paints LIVERIES and the glow palettes GLOWS of garage/loadouts.js. Treat a loadout as
 * immutable; one that comes from storage, a share code or a ghost record goes through sanitizeLoadout first.
 * @typedef {Object} PartLoadout
 * @property {Object<string, string>} parts
 * @property {string} liveryId
 * @property {string} glowId
 * @property {Object<string, string>} [look]  Contract set 8, optional. One id per CAR_LOOK_SLOTS entry (paint finish,
 *   accent colour, rims, window tint, decal, trail colour): looks that need no fitting. A missing field or id means the default look.
 * @property {Object<string, string>} [kit]   Contract set 8, optional. One id per CAR_KIT_SLOTS entry: the body kit
 *   pieces, which are made per chassis. A missing field or id means the chassis' own ('stock') piece.
 */

// ---------------------------------------------------------------------------------------------------------------------
// Contract set 8: the car customization standard. One saved model file per PART, never one per build: the game puts
// the parts together at load. Every chassis carries the same named mounts with the same seats, so any wheel, reactor
// or wing fits any chassis; every part uses the same material names, so paint, finish, rims, tint and glow reach all
// of them. Jets get their own mounts in a later set and share `mount_reactor` and CAR_MATERIALS.
//
// A part file is in car space as glTF writes it: metres, +Y up, +X right, the nose toward -Z, the origin 0.35 m above
// the road for a car at rest. A wheel, reactor or wing file has its origin at its mount.

/** The slots whose parts change the VehicleSpec (garage/carParts.js SLOTS). Each has one mount, or four for the wheels. */
export const CAR_PART_SLOTS = Object.freeze(['chassis', 'wheels', 'reactor', 'wing']);
/**
 * Body kit slots: front splitter, side skirts, rear diffuser, roof scoop, front fender vents, engine cover. These
 * pieces follow one body's skin, so each chassis brings its own. No effect on the VehicleSpec. Canopy and lamps are
 * not slots: they stay in the body and take their colour through CAR_MATERIALS.
 */
export const CAR_KIT_SLOTS = Object.freeze(['splitter', 'skirts', 'diffuser', 'scoop', 'vents', 'cover']);
/** Look slots: settings of the shared materials and effects. They fit every part and need no model file. */
export const CAR_LOOK_SLOTS = Object.freeze(['finish', 'accent', 'rims', 'tint', 'decal', 'trail']);
/** The ids every chassis shares in a kit slot: its own piece, and no piece at all. */
export const KIT_STOCK = 'stock', KIT_NONE = 'none';
/** The kit slots a car can go without. Vents and engine cover close a hole in the body, so they are always fitted. */
export const CAR_KIT_REMOVABLE = Object.freeze(['splitter', 'skirts', 'diffuser', 'scoop']);

/**
 * The nominal footprint of a car (car space, metres) and the hitbox of all of them. A saved chassis may differ by some
 * centimetres: its axles are read from its markers.
 */
export const CAR_FOOTPRINT = Object.freeze({ halfWidth: 0.9, nose: -2.1, tail: 2.1, top: 0.75, road: -0.35, axleFront: -1.30, axleRear: 1.25 });

/**
 * The mounts of a car chassis: the name of the marker (an empty node) in the chassis' model file, the slot that
 * plugs into it, and its seat, the room the chassis keeps free there (metres).
 *   wheel    marker at the hub centre of the largest wheel that fits. Seat: `radius`, `width`. A narrower wheel is
 *            set flush with the seat's outer face; every wheel stands on the road (hub height = its own radius).
 *   reactor  marker at the tail centre, +Z rearward. Seat: a box `width` x `height`, reaching `depth` ahead of it.
 *   wing     marker on the rear deck. Seat: a level pad `width` x `length`, its normal +Y.
 *   roof, nose, side_l, side_r   spare pads for parts to come (scoops, lamps, canards, pods). side pads face outward.
 *   trail_l, trail_r             no part: where the light trails leave the car.
 * A chassis file may save its own seat sizes as custom properties of the marker (glTF extras: `radius`, `width`,
 * `height`, `depth`, `length`). The wheels and the reactor are scaled from the seat below to that one.
 * `required`: a chassis file without it is rejected (garage/partStandard.js).
 */
export const CAR_MOUNTS = Object.freeze({
  wheel_fl: Object.freeze({ node: 'mount_wheel_fl', slot: 'wheels', required: true, seat: Object.freeze({ radius: 0.34, width: 0.28 }) }),
  wheel_fr: Object.freeze({ node: 'mount_wheel_fr', slot: 'wheels', required: true, seat: Object.freeze({ radius: 0.34, width: 0.28 }) }),
  wheel_rl: Object.freeze({ node: 'mount_wheel_rl', slot: 'wheels', required: true, seat: Object.freeze({ radius: 0.36, width: 0.34 }) }),
  wheel_rr: Object.freeze({ node: 'mount_wheel_rr', slot: 'wheels', required: true, seat: Object.freeze({ radius: 0.36, width: 0.34 }) }),
  reactor: Object.freeze({ node: 'mount_reactor', slot: 'reactor', required: true, seat: Object.freeze({ width: 0.90, height: 0.44, depth: 0.64 }) }),
  wing: Object.freeze({ node: 'mount_wing', slot: 'wing', required: true, seat: Object.freeze({ width: 0.60, length: 0.25 }) }),
  roof: Object.freeze({ node: 'mount_roof', slot: null, required: false, seat: Object.freeze({ width: 0.30, length: 0.30 }) }),
  nose: Object.freeze({ node: 'mount_nose', slot: null, required: false, seat: Object.freeze({ width: 0.20, length: 0.15 }) }),
  side_l: Object.freeze({ node: 'mount_side_l', slot: null, required: false, seat: Object.freeze({ width: 0.25, length: 0.15 }) }),
  side_r: Object.freeze({ node: 'mount_side_r', slot: null, required: false, seat: Object.freeze({ width: 0.25, length: 0.15 }) }),
  trail_l: Object.freeze({ node: 'mount_trail_l', slot: null, required: false, seat: null }),
  trail_r: Object.freeze({ node: 'mount_trail_r', slot: null, required: false, seat: null }),
});
export const CAR_MOUNT_IDS = Object.freeze(Object.keys(CAR_MOUNTS));

/** Mesh nodes of a chassis file: `body` is everything fixed to the chassis, `kit_<slot>` its own piece for a kit slot. */
export const CAR_BODY_NODE = 'body';
export const kitNodeName = (slot) => 'kit_' + slot;

/**
 * A wheel, a reactor or a wing saved as a model file: one file per part, never per chassis. `CAR_PART_NODES[slot]` is
 * the node that holds the part's meshes. The node's origin is the part's origin, the axes are the car's (+X right,
 * +Y up, +Z rearward), the sizes are metres, the materials are CAR_MATERIALS. The game puts the origin on the mount.
 *   wheel    the right-hand wheel and everything that spins. Origin at the hub centre, axle along X, outer face +X.
 *            Custom properties `radius`, `width` (measured from the mesh when missing). The game mirrors it for the
 *            left and scales radius and width to each seat. `wheel_fixed` (optional, beside it, same origin): what
 *            does not spin (calliper, disc, upright).
 *   reactor  origin on `mount_reactor`: the housing reaches ahead of it (-Z), the nozzle behind (+Z). Custom properties
 *            `width`, `height`, `depth`. Scaled uniformly to the smaller of seat width / width and seat height /
 *            height, and moved forward until its rearmost point is inside the footprint. Every empty whose name starts
 *            with `nozzle` (one to four, custom property `radius`) is the centre of an outlet: a flame leaves it toward +Z.
 *   wing     origin on `mount_wing`: the middle of its base on the deck, span along X, trailing edge +Z. Custom
 *            properties `width`, `length` of the base. Never stretched; shrunk uniformly where the pad, or the room
 *            above and behind the mount, is smaller. It is the rear element alone.
 *            `flap` (optional, a child): an air brake, turned about X through its own origin (trailing edge up).
 */
export const CAR_PART_NODES = Object.freeze({ wheels: 'wheel', reactor: 'reactor', wing: 'wing' });
export const CAR_WHEEL_FIXED_NODE = 'wheel_fixed';
export const CAR_WING_FLAP_NODE = 'flap';
export const CAR_NOZZLE_PREFIX = 'nozzle';
export const CAR_NOZZLE_MAX = 4;

/**
 * What fits what. Every wheel set, reactor and wing goes on every chassis unless a file says otherwise with the custom
 * property CAR_OWN_ONLY (`own_only`, 1 or true):
 *   on a mount marker of a chassis file (`mount_wheel_*`, `mount_reactor`, `mount_wing`): this chassis takes only the
 *     part that was made for it in that slot. On the wheel mounts it is set on all four or on none.
 *   on the node of a part file (`wheel`, `reactor`, `wing`): this part goes only on the chassis it was made for.
 * A body kit slot needs no property: a chassis has exactly the kit pieces its file has `kit_<slot>` nodes for.
 * The game's part table (carParts.PARTS: `of`, `ownOnly`) repeats what the files say, because builds are checked before
 * a file has loaded; a test compares the table with the shipped files. The garage offers only what fits the chosen
 * chassis, a stored build is repaired, and rivals drive only builds that fit.
 */
export const CAR_OWN_ONLY = 'own_only';
/** The part slot a mount carries. */
export const CAR_MOUNT_SLOT = Object.freeze({ wheel_fl: 'wheels', wheel_fr: 'wheels', wheel_rl: 'wheels', wheel_rr: 'wheels', reactor: 'reactor', wing: 'wing' });

/**
 * The material names of a part file and what the game does with each. A material whose name STARTS with one of these
 * (so `.001` or `ss_glass_quarter` is fine) is driven by the build; any other material keeps its saved look. A mesh's
 * vertex colour (COLOR_0) multiplies the colour either way: it holds baked shading. Glass keeps its saved opacity.
 * Only the front of a face is drawn: every visible face points outward, and a thin sheet seen from both sides has two.
 * Textures are not drawn.
 *   paint      the livery's main colour, in the chosen finish, with the chosen decal
 *   trim       the livery's second colour (wings, reactor housing, mirrors)
 *   accent     the accent colour: small painted details (brake callipers, pinstripes, badges)
 *   glass      the window tint
 *   glow       the accent strips: the glow palette colour
 *   rim        the wheel rims: the chosen rim finish
 *   tyre       fixed rubber
 *   lamp_head, lamp_tail   the lamps: the game drives their brightness (braking, Limp Mode hazard)
 */
export const CAR_MATERIALS = Object.freeze({
  paint: 'ss_paint', trim: 'ss_trim', accent: 'ss_accent', glass: 'ss_glass', glow: 'ss_glow', rim: 'ss_rim', tyre: 'ss_tyre', lamp_head: 'ss_lamp_head', lamp_tail: 'ss_lamp_tail',
});
/** The CAR_MATERIALS key a material name stands for, or null for a material that keeps its saved look. Longest prefix wins. */
export function carMaterialRole(name) {
  let best = null;
  if (typeof name === 'string') for (const k of Object.keys(CAR_MATERIALS)) if (name.startsWith(CAR_MATERIALS[k]) && (best === null || CAR_MATERIALS[k].length > CAR_MATERIALS[best].length)) best = k;
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Contract set 11: the jet part standard, beside set 8. One saved model file per PART, never one per build: an
// airframe (the body), a wing, an engine nozzle, a tail fin. An airframe carries named mounts with their sizes, and a
// part is scaled to the mount it goes on, so a wing, a nozzle or a fin of one jet can be fitted to another. Jet parts
// change what a jet looks like and nothing else: every jet flies on the one jet spec and is hit as JET_DIMENSIONS.
//
// A part file is in jet space as glTF writes it: metres, +Y up, +X right, the nose toward -Z. The origin of an
// airframe is the middle of its body (the point the engine calls (x, y)), NOT a height above a road: a jet never
// lands, so it has no wheels, no landing gear and no stand. A wing, nozzle or fin file has its origin at its mount.

/** The slots of a jet build (garage/jetParts.js JET_SLOTS). The airframe has the mounts the other three plug into. */
export const JET_PART_SLOTS = Object.freeze(['airframe', 'wings', 'nozzle', 'fins']);
/** In a jet build: the id of a slot the airframe has no mount for (an airframe without bolt-on wings or fins). */
export const JET_PART_NONE = 'none';
/**
 * Body pieces: nose, foreplanes, air intakes, air brake, engine cover, belly pieces. They follow one airframe's skin,
 * so each airframe brings its own (`kit_<slot>` nodes, as on a car) and has only the slots its file has nodes for.
 * `airbrake` is the one that moves: it opens about X through its own origin, which is its hinge at its front edge.
 */
export const JET_KIT_SLOTS = Object.freeze(['nose', 'foreplanes', 'intakes', 'airbrake', 'cover', 'belly']);
/** The body pieces a jet can go without. The others close a hole in the body, so they are always fitted. */
export const JET_KIT_REMOVABLE = Object.freeze(['foreplanes', 'belly']);
/** Look slots of a jet: the car's, less the rims. */
export const JET_LOOK_SLOTS = Object.freeze(['finish', 'accent', 'tint', 'decal', 'trail']);

/**
 * The nominal envelope of a jet (jet space, metres): the built-in jet's, and the box JET_DIMENSIONS stands for. A saved
 * airframe is modelled to this length. A wing is never drawn past `halfSpan`, a fin never above `top`, each plus
 * JET_FIT_SLACK: a part of another jet that would reach further is shrunk.
 */
export const JET_FOOTPRINT = Object.freeze({ halfSpan: 2.4, nose: -2.9, tail: 2.5, top: 0.96, belly: -0.34 });
export const JET_FIT_SLACK = 0.05;

/** The outline of an engine's mounting face and of the nozzle that goes on it. A nozzle fits a face of its own shape only. */
export const JET_ENGINE_SHAPES = Object.freeze(['round', 'rect', 'tri']);
export const JET_ENGINE_MAX = 4;
/** The most a nozzle tilts with the stick (radians): `gimbal` of a nozzle file is clamped to it. */
export const JET_GIMBAL_MAX = 16 * Math.PI / 180;
/** The most an air brake opens and a wing sweeps back (radians). */
export const JET_BRAKE_MAX = 60 * Math.PI / 180, JET_SWEEP_MAX = 30 * Math.PI / 180;

/**
 * The mounts of an airframe: markers (empty nodes) in its model file. A marker's position is the mount, its rotation
 * turns the part (a tail fin leans as its marker leans), its custom properties (glTF extras) give the seat: the size
 * of the mounting face, in metres. A marker without its size gets the seat below, which is the built-in jet's.
 *   wing     `mount_wing_l`: the middle of the flat face the LEFT wing ends on, a face in the direction of flight
 *            (its normal is -X). Seat `chord`: the length of that face. The right wing is the mirror image; a
 *            `mount_wing_r` is not needed and, if present, must be that mirror image.
 *   fin      `mount_fin_l`: the middle of the base of the LEFT fin of a pair, mirrored for the right. `mount_fin`: a
 *            single fin on the centre line. Seat `chord`: the length of the base. An airframe may have both.
 *   engine   `mount_engine_1` to `mount_engine_4`: the centre of each engine's rear face, +Z rearward. Seat `radius`:
 *            half the height of the face. Custom property `shape` on the first: 'round' (default), 'rect' or 'tri'.
 * An airframe without `mount_wing_l` has no wing slot, one without a fin marker no fin slot; at least one engine is
 * required. `own_only` (CAR_OWN_ONLY) on a marker: this airframe takes only the part that was made for it there.
 */
export const JET_MOUNTS = Object.freeze({
  wing: Object.freeze({ node: 'mount_wing_l', mirror: 'mount_wing_r', slot: 'wings', seat: Object.freeze({ chord: 2.54 }) }),
  fin: Object.freeze({ node: 'mount_fin_l', mirror: 'mount_fin_r', centre: 'mount_fin', slot: 'fins', seat: Object.freeze({ chord: 1.0 }) }),
  engine: Object.freeze({ prefix: 'mount_engine_', slot: 'nozzle', seat: Object.freeze({ radius: 0.24 }) }),
});

/** Mesh nodes of an airframe file: `airframe` is everything fixed to it, `kit_<slot>` (kitNodeName) a body piece. */
export const JET_BODY_NODE = 'airframe';
/**
 * A wing, a nozzle or a fin saved as a model file. `JET_PART_NODES[slot]` is the node that holds its meshes; the
 * node's origin goes on the mount. Sizes are metres and custom properties of the node, measured from the mesh when
 * missing. The materials are JET_MATERIALS.
 *   jet_wing    the LEFT wing: its root face lies in the plane x = 0 around the origin, the wing reaches toward -X,
 *               the leading edge toward -Z. `chord`: the length of the root face. Scaled uniformly to the seat's
 *               chord. `sweep` (degrees, optional) with a child empty `pivot`: the wing swings back about the vertical
 *               axis through the pivot in Overdrive. A child empty `tip` (optional): where the wingtip vapour leaves.
 *   jet_nozzle  ONE nozzle, drawn once per engine: its front face in the plane z = 0 around the origin, the exit
 *               toward +Z, dark inside (the game draws the flame). `radius`: half the height of the front face.
 *               `shape` as on the engine. Scaled uniformly to the seat's radius. A child empty `flame` (optional):
 *               the centre of the exit, with `radius`, or `width` and `height` for a flame that is not round.
 *               `gimbal` (degrees, optional; default 16 for a round nozzle, 0 for any other): how far it tilts.
 *   jet_fin     the LEFT fin of a pair, or a single one: its base in the plane y = 0 around the origin, the fin
 *               reaches toward +Y, the leading edge toward -Z. `chord`: the length of the base. Scaled uniformly
 *               to the seat's chord. It stands as its mount stands: the lean is the marker's.
 */
export const JET_PART_NODES = Object.freeze({ wings: 'jet_wing', nozzle: 'jet_nozzle', fins: 'jet_fin' });
export const JET_WING_PIVOT_NODE = 'pivot', JET_WING_TIP_NODE = 'tip', JET_FLAME_NODE = 'flame';

/**
 * The material names of a jet's part files: CAR_MATERIALS without the wheels', and one more.
 *   lamp_nav   a navigation light: red on the left of the jet, green on the right. The game picks the side: by where
 *              the light is on an airframe, and by the side a wing or a fin is fitted on.
 * `lamp_tail` is a red light on either side. A jet has no head lamps: `ss_lamp_head` is drawn as a dark lens.
 */
export const JET_MATERIALS = Object.freeze({
  paint: 'ss_paint', trim: 'ss_trim', accent: 'ss_accent', glass: 'ss_glass', glow: 'ss_glow', lamp_nav: 'ss_lamp_nav', lamp_tail: 'ss_lamp_tail', lamp_head: 'ss_lamp_head',
});
/** The JET_MATERIALS key a material name stands for, or null for a material that keeps its saved look. Longest prefix wins. */
export function jetMaterialRole(name) {
  let best = null;
  if (typeof name === 'string') for (const k of Object.keys(JET_MATERIALS)) if (name.startsWith(JET_MATERIALS[k]) && (best === null || JET_MATERIALS[k].length > JET_MATERIALS[best].length)) best = k;
  return best;
}

/**
 * A jet build. `parts` maps each JET_PART_SLOTS entry to a part id of garage/jetParts.js JET_PARTS, or JET_PART_NONE
 * where the airframe has no mount for the slot. Paints and glow palettes are the cars' (garage/loadouts.js).
 * Treat it as immutable; one from storage or a ghost record goes through sanitizeJetLoadout first.
 * @typedef {Object} JetLoadout
 * @property {'jet'} vehicle             Tells a jet build from a car's PartLoadout.
 * @property {Object<string, string>} parts
 * @property {string} liveryId
 * @property {string} glowId
 * @property {Object<string, string>} [look]  One id per JET_LOOK_SLOTS entry. Missing: the default look.
 * @property {Object<string, string>} [kit]   One id per JET_KIT_SLOTS entry the airframe has. Missing: its own piece.
 */

/**
 * @typedef {Object} PartLoadoutHooks
 * @property {() => PartLoadout} getDefaultLoadout
 * @property {(loadout: PartLoadout, base: VehicleSpec) => VehicleSpec} resolveVehicleSpec  Must return a valid VehicleSpec of the same type.
 * @property {(loadout: PartLoadout) => {body: number, glow: number, trail?: number}} describeLivery   Flat colours for the debug car.
 *   `trail` (contract set 8, optional): the colour of the exhaust flame and the light trails; missing means `glow`.
 * @property {ShipModelFactory|null} [createShipModel]  Stage 3: builds the model of one racer. null = the stock car.
 * @property {(spec: VehicleSpec, loadout: PartLoadout) => void} [onLoadoutChanged]
 *   Contract set 4. Called by the garage after the fitted build changed and was stored. Stage 5 listens here.
 * @property {(request: {seed: number, raceSeed: number, count: number, player: PartLoadout}) => PartLoadout[]} [rivalLoadouts]
 *   Contract set 4. One build per rival, index k for racer k + 1. Deterministic in (seed, raceSeed). The default
 *   returns [], which means default cars in the stock look.
 * @property {(base: VehicleSpec) => number} [fastestTopSpeed]
 *   Contract set 4. The highest topSpeed any build reaches from `base`, in m/s. main.js passes it as
 *   RaceConfig.designTopSpeed.
 * @property {() => JetLoadout|null} [getJetLoadout]
 *   Contract set 11. The fitted jet build, or null (the default): the built-in jet in the colours of the request.
 * @property {(request: {seed: number, raceSeed: number, count: number, player: JetLoadout|null}) => JetLoadout[]} [rivalJetLoadouts]
 *   Contract set 11. One jet build per rival of a jet race, index k for racer k + 1. Deterministic in (seed, raceSeed).
 *   The default returns [], which means the built-in jet for every rival.
 */

/**
 * What the ship rig tells a model each rendered frame. Plain values copied from the public RacerState.
 * @typedef {Object} ShipCue
 * @property {number} speed        m/s.
 * @property {number} steer        -1..1, positive = right.
 * @property {number} throttle     0..1.
 * @property {number} suspension   Metres, negative = compressed.
 * @property {boolean} isAirborne
 * @property {number} boost        0..1: smoothed, 1 while a timed boost or Overdrive is active.
 * @property {-1|0|1} driftDir
 * @property {DriftTier} driftTier
 * @property {boolean} isLimpMode
 * @property {number} time         Render clock in seconds.
 * @property {number} [bank]       Contract set 4, optional. Radians added to the body's roll about its long axis (the
 *                                 model's own lean). Set by the garage's drift test only; the race rig never sets it.
 *                                 Not a barrel roll: |bank| <= 0.05.
 * @property {number} [airBrake]   Contract set 13, optional, jets only: 0..1, how far the air-brake is open. Missing: 1 - throttle.
 */

/**
 * One racer's model for the Stage 2 ship rig. Nose toward local -Z, up +Y, origin on the hull floor (0.35 m above
 * the road for a car at rest). The rig owns `root.matrix`; the model owns everything below `root`.
 * @typedef {Object} ShipModel
 * @property {Object} root             THREE.Object3D.
 * @property {Object[]} wheels         [front left, front right, rear left, rear right], or [] for a model without wheels.
 *                                     The rig moves `position.y` (suspension), turns `rotation.y` of the front pair (steer)
 *                                     and spins `children[0]` about its local X.
 * @property {Object[]} flames         Thruster flame meshes. The rig scales them along local Z and sets their material's `color`.
 * @property {Object[]} glowMaterials  Unlit emitters (light strips, rims, thruster cores). The rig sets `color` (Limp Mode flicker).
 * @property {Object[]} bodyMaterials  Lit livery materials. The rig sets `color` on rivals.
 * @property {(cue: ShipCue, dt: number) => void} [update]  If present, the rig calls it INSTEAD of animating wheels and flames.
 * @property {() => void} dispose
 * @property {{trail?: number[][]}} [anchors]  Contract set 4, optional. Model-space points. trail: [left, right], the
 *                                     two points a car's trails leave from. A model without anchors gets no trails.
 */

/**
 * @typedef {Object} ShipModelRequest
 * @property {VehicleType} vehicleType
 * @property {'player'|'rival'|'ghost'} role
 * @property {number} body             0xRRGGBB.
 * @property {number} glow             0xRRGGBB.
 * @property {number} [trail]          Contract set 8, optional. 0xRRGGBB of the exhaust flame and the trails. Default: `glow`.
 * @property {PartLoadout|null} loadout  The racer's build. Since contract set 4 also set for a rival and for the ghost
 *                                     when the race carries one (RaceConfig.loadouts, race.ghost.loadout); null still
 *                                     means "no build": the stock look. For a jet (contract set 11) a JetLoadout;
 *                                     anything else means the built-in jet in the colours `body` and `glow`.
 * @property {string} quality          A QualityLevel.
 * @property {number} [racerId]        Contract set 4, optional. 0 the player, 1 to 7 rivals, 8 the ghost.
 * @property {Object|null} [envMap]    Contract set 4, optional. A PMREM texture for the model's own materials, or null
 *                                     for scene.environment.
 * @property {number} [envMapIntensity]  Contract set 4, optional. Default 1.
 */

/** @typedef {(request: ShipModelRequest) => ShipModel|null} ShipModelFactory  Return null to get the stock model. */

/**
 * @param {Partial<PartLoadoutHooks>} [overrides]
 * @returns {PartLoadoutHooks} Stage 1 default: one stock car.
 */
export function createPartLoadoutHooks(overrides = {}) {
  return {
    getDefaultLoadout: () => ({ parts: {}, liveryId: 'stock', glowId: 'stock' }),
    resolveVehicleSpec: (loadout, base) => ({ ...base }),
    describeLivery: () => ({ body: 0xffffff, glow: 0x22e0ff }),
    createShipModel: null,
    onLoadoutChanged: noop,
    rivalLoadouts: () => [],
    fastestTopSpeed: (base) => base.topSpeed,
    getJetLoadout: () => null,
    rivalJetLoadouts: () => [],
    ...overrides,
  };
}

/**
 * Stage 5 fills this in. The race director calls these and ignores return values,
 * except isUnlocked.
 *
 * @typedef {Object} ProgressionHooks
 * @property {(ctx: RaceContext) => void} onRaceStart
 * @property {(racer: RacerState, lapTime: number, ctx: RaceContext) => void} onLapComplete
 * @property {(results: RaceResult[], ctx: RaceContext) => void} onRaceFinish
 * @property {(event: RaceEvent, ctx: RaceContext) => void} onRaceEvent
 * @property {(recipe: TrackRecipe) => void} onTrackApproved
 * @property {(kind: 'track'|'part'|'theme'|'cup'|'livery'|'glow'|'jetTier', id: string) => boolean} isUnlocked
 *   'livery' and 'glow' since contract set 4: the garage asks for every card it shows. 'jetTier' since contract set 6
 *   (Stage 5): ids 'jet-tier-0' to 'jet-tier-3' (JET_TIER_IDS in src/meta/progression.js).
 */

/**
 * @param {Partial<ProgressionHooks>} [overrides]
 * @returns {ProgressionHooks} Stage 1 default: record nothing, everything unlocked.
 */
export function createProgressionHooks(overrides = {}) {
  return {
    onRaceStart: noop,
    onLapComplete: noop,
    onRaceFinish: noop,
    onRaceEvent: noop,
    onTrackApproved: noop,
    isUnlocked: () => true,
    ...overrides,
  };
}

/**
 * The hook bundle passed to the race director and the render layer.
 * @typedef {Object} StageHooks
 * @property {ThemeHooks} theme
 * @property {PartLoadoutHooks} parts
 * @property {ProgressionHooks} progression
 */

/**
 * @param {Partial<StageHooks>} [overrides]
 * @returns {StageHooks}
 */
export function createStageHooks(overrides = {}) {
  return {
    theme: createThemeHooks(),
    parts: createPartLoadoutHooks(),
    progression: createProgressionHooks(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Small pure helpers shared by every layer
// ---------------------------------------------------------------------------

/**
 * Wrap any real number into [0, 1).
 * @param {number} t
 * @returns {number}
 */
export function wrap01(t) {
  const w = t - Math.floor(t);
  return w >= 1 ? 0 : w;
}

/**
 * Signed shortest distance from a to b on the unit loop, in [-0.5, 0.5).
 * Positive means b is ahead of a.
 * @param {number} a
 * @param {number} b
 * @returns {number}
 */
export function deltaT(a, b) {
  let d = (b - a) % 1;
  if (d < -0.5) d += 1;
  else if (d >= 0.5) d -= 1;
  return d;
}

/**
 * Lateral centre of a lane in metres.
 * @param {Lane} lane
 * @param {number} width  Track width at that point in metres.
 * @returns {number}
 */
export function laneCenterX(lane, width) {
  return (lane * width) / LANE_COUNT;
}
