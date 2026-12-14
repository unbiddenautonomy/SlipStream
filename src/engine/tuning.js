// src/engine/tuning.js — every gameplay constant of Stage 1 in one frozen tree, no logic (plan 05 section 5.1).
//
// Names follow plans 05 and 06. Generator and obstacle constants are not here: they are covered by GRAMMAR_VERSION
// (src/engine/trackGrammar.js, src/engine/obstacles.js). Music constants live with the music voices (06 section 6.9).
// Angles are radians unless a name ends in _DEG. Times are seconds, speeds m/s, accelerations m/s².

const DEG = Math.PI / 180;

/** A boost: `power` is added to the speed multiplier for `time` seconds (05 section 5.3, giveBoost). */
const boost = (power, time) => ({ power, time });

function deepFreeze(o) {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  return Object.freeze(o);
}

// ------------------------------------------------------------------------------------------------ car solver (05 §5.1)
const car = {
  // gravity model
  G_SLOPE: 14, G_LAT: 6, G_LOAD: 10, G_AIR: 22,
  // grip
  MU_HOVER: 0.92, MU_TACTILE: 1.12, LOADSENS_HOVER: 0.15, LOADSENS_TACTILE: 1.0,
  LOAD_MIN: 8, LOAD_CURVE_MIN: -12, LOAD_CURVE_MAX: 18,
  HSG_V0: 60, HSG_V1: 100,      // VehicleSpec.highSpeedGrip fades in between these speeds (m/s at speedScale 1)
  BETA_LIN_HOVER: 0.12, BETA_LIN_TACTILE: 0.08, BETA_MAX: 0.22,
  K_AUTO: 4.5, V_STEER_REF: 25, OMEGA_MAX: 1.6, V_MIN_DYN: 12, SCRUB_K: 0.35,
  STEER_RATE_IN: 8, STEER_RATE_OUT: 12, STEER_DEADZONE: 0.05, PSI_MAX: 1.2, SDOT_DEN_MIN: 0.35,
  // longitudinal
  C_ROLL: 1.5, BRAKE: 38, AIRBRAKE_DECEL: 18, BOOST_ACCEL_BONUS: 0.6, OVERDRIVE_ACCEL_BONUS: 0.25, VEFF_MULT_CAP: 1.45,
  // walls and edges
  CAR_HALF: 0.9, WALL_IMPACT_LOSS: 0.6, WALL_DECEL: 22, WALL_HEADING_KEEP: 0.5, WALL_GRAZE: 0.5, EDGE_FALL: 0.3, FALL_DEPTH: 12, SPLIT_EASE: 1.5,
  SPLIT_ACTIVE: 0.05,           // m of divider offset or lift above which a split frame separates the branches
  // drift
  DRIFT_STEER_MIN: 0.3, DRIFT_V_MIN: 30, DRIFT_V_EXIT: 22,
  DRIFT_GRIP_BASE: 0.85, DRIFT_GRIP_STEER: 0.45, DRIFT_CHARGE_MIN: 0.4, DRIFT_CHARGE_MAX: 1.0,
  DRIFT_T1: 0.9, DRIFT_T2: 2.0,
  DRIFT_BOOST: [boost(0, 0), boost(0.12, 0.9), boost(0.20, 1.5)],    // by tier
  DRIFT_SLIP_BASE: 0.30, DRIFT_SLIP_STEER: 0.21, DRIFT_SLIP_REF: 0.61, DRIFT_VIS_LAMBDA: 9,
  DRIFT_SCRUB_BASE: 2.0, DRIFT_SCRUB_K: 0.10,
  // ramp jumps
  RAMP_K: 0.14, GAP_MARGIN: 12, V_FLOOR: 28, VY_MAX: 15.5, GAP_DEFAULT: 46,
  // crest hops (01 item C7)
  HOP_NY_MIN: 0.3, HOP_LIFT_MAX: 44, HOP_LIFT_TIME: 0.25, HOP_CLEAR: 150, HOP_PITCH_K: 0.02, HOP_PITCH_MAX: 0.2,
  // airborne
  AIR_DRAG: 0.00025, AIR_STEER: 0.10, AIR_BETA_LAMBDA: 6,
  PITCH_BIAS: 0.32, PITCH_LAMBDA: 8, PITCH_MAX: 0.9,
  LAND_WINDOW: (18 * Math.PI) / 180, LAND_PERFECT: (6 * Math.PI) / 180,
  LAND_BOOST: [0.14, 0.07],     // power at LAND_PERFECT and at LAND_WINDOW, linear in between
  LAND_BOOST_TIME: 0.8, HARD_LANDING_SPEED: 0.85,
  // cosmetics (never feed back into the physics)
  ROLL_GAIN: 0.14, ROLL_DRIFT: 0.07, ROLL_MAX: 0.21, ROLL_LAMBDA: 8,
  SUSP_OMEGA: 18, SUSP_ZETA: 0.45, SUSP_LAND_K: 0.25, SUSP_LOAD_K: 0.004, SUSP_MIN: -0.22, SUSP_MAX: 0.08,
};

// ------------------------------------------------------------------------------------------------ Flow, energy, boosts (05 §5.4)
const flow = {
  SPEED_PER_TIER: 0.025,
  W_DRIFT_T1: 1.0, W_DRIFT_T2: 1.6, W_NEAR_MISS: 0.8, W_LANDING_CLEAN: 1.2, W_LANDING_PERFECT: 1.6, W_PERFECT_START: 1.0,
  W_HOP: 0.4, HOP_MIN_TIME: 0.4,
  IDLE_TIME: 4, DECAY: 0.03,
  SCRAPE_RESET_TIME: 0.08, SCRAPE_RESET_IMPACT: 4,
  NEAR_MISS_DIST: 1.8, NEAR_MISS_V_MIN: 30,
};

const energy = {
  OVERDRIVE_MIN_START: 5,
  PAD_RECHARGE_RATE: 30, PAD_WEAPON_SPEED_MODE: 12, PAD_REACH: 0.5,
  ABSORB_GAIN: 25,
  SIPHON_GAIN: 3, SIPHON_DRAIN: 1, SIPHON_FLOOR: 5,
  HARD_LANDING_DRAIN: 6,
  LIMP_SPEED: 0.65, LIMP_GRIP: 0.70, LIMP_REBOOT: 25,
  LOW_WARN: 15,
  STUN_STEER: 0.4,
};

const boosts = {
  PAD: boost(0.25, 1.2),
  SLINGSHOT: boost(0.08, 1.0),
  START_PERFECT: boost(0.22, 1.6),
  START_GOOD: boost(0.12, 1.0),
};

const launch = {
  THROTTLE_MIN: 0.5,            // throttle above this revs the meter
  REV_UP: 0.9, REV_DOWN: 1.6, REV_MAX: 1.3,
  PERFECT: [0.62, 0.82], GOOD_LO: 0.45, OVERHEAT: 1.05,
  STALL_TIME: 0.6,
};

const slip = {
  DIST: 35, DX: 2.2, V_MIN: 40, UP: 1.5, DOWN: 2.5, BONUS: 0.06,
  SLINGSHOT_MIN: 0.8,           // tow strength that arms the slingshot
  SLINGSHOT_RELEASE: 0.5,       // tow strength still needed when pulling out
};

// ------------------------------------------------------------------------------------------------ contact (05 §5.5 to 5.7)
const bump = { LEN: 4.2, WID: 1.8, PUSH: 6, POS_FIX: 8, E_LAT: 0.3, E_LONG: 0.2, COOLDOWN: 0.5, VX_CAP: 0.95 };

const hit = {
  IFRAMES: 0.9, HIT_HALF: 0.75, SHIELD_BLOCK_COST: 1.5, SHIELD_BLOCK_IFRAMES: 0.3, MINE_EMP: 1.5,
  BY_KIND: {
    PLASMA_BOLT: { drain: 30, speed: 0.75, stun: 0.4 },
    SEEKER_MISSILE: { drain: 40, speed: 0.60, stun: 0.6 },
    SHOCK_MINE: { drain: 35, speed: 0.55, stun: 0.5 },
    pylon: { drain: 25, speed: 0.70, stun: 0.35 },
    barrier_low: { drain: 20, speed: 0.75, stun: 0.3 },
    laser_sweep: { drain: 30, speed: 0.80, stun: 0.3 },
    crusher: { drain: 40, speed: 0.50, stun: 0.6 },
    pulse_ring: { drain: 30, speed: 0.75, stun: 0.4 },
  },
};

// ------------------------------------------------------------------------------------------------ combat (05 §5.8)
const combat = {
  POOL: 24,
  AEGIS_TIME: 4,
  BOLT: { SPAWN: 3, SPEED: 70, LIFE: 2.0, HALF: 0.6, HIT_ALONG: 2.1, HIT_ACROSS: 1.5 },
  SEEKER: { SPAWN: 3, RANGE: 320, SPEED: 45, HOMING: 14, LIFE: 5, HIT_ALONG: 2.5, HIT_ACROSS: 1.6 },
  MINE: { DROP: 6, ARM: 0.4, LIFE: 20, HIT_ALONG: 2.5, HIT_ACROSS: 2.0, OWNER_IMMUNE: 2.0 },
  PROJECTILE_HALF: 0.3,         // lateral limits of a projectile, as a car of this half-width
  BLOCK_HALF: 0.6,              // half-width of a bolt or seeker against an obstacle row
  // weights of [PLASMA_BOLT, SEEKER_MISSILE, SHOCK_MINE, AEGIS_SHIELD] for ranks 1-2, 3-5 and 6-8
  GRANT: [[0.25, 0.05, 0.40, 0.30], [0.40, 0.25, 0.20, 0.15], [0.30, 0.45, 0.10, 0.15]],
  GRANT_RANK_ROW: [0, 0, 0, 1, 1, 1, 2, 2, 2],   // by rank 1..8 (index 0 unused)
};

// ------------------------------------------------------------------------------------------------ race director (05 §5.9)
const race = {
  GRID_HOLD: 1.0, COUNTDOWN: 3,
  GRID_S0: 14, GRID_ROW: 9,      // grid row k sits at s = -(14 + 9 k)
  RESPAWN_TIME: 1.4, RESPAWN_SPEED: 35, RESPAWN_INVULN: 1.5, RESPAWN_MIN_CHARGE: 25,
  GAP_RESPAWN_AHEAD: 30, GAP_RESPAWN_GUARD: 20,
  FINISH_TIMEOUT: 30,
};

// ------------------------------------------------------------------------------------------------ AI (06 §6.6)
const ai = {
  // driving controller (validated values)
  LINE_GAIN: 900, LINE_MAX: 0.3, LOOK_K: 0.45, LOOK_MIN: 14, LOOK_MAX: 60, FF_LEAD: 0.12, HEADING_GAIN: 5.0, PSI_DAMP: 2.5,
  SPEED_LEAD: 0.10, BRAKE_BAND: 6, BRAKE_DECEL_PLAN: 26, V_CAP: 1.45, WIDTH_HORIZON_T: 1.2, WIDTH_HORIZON_MIN: 60, EDGE_MARGIN: 1.2,
  A_AVAIL_MIN: 4, PROFILE_V_REF: 80, PROFILE_ITERS: 4,
  OBS_LOOK_T: 2.4, OBS_LOOK_MIN: 80, OBS_LOOK_MAX: 300, OBS_MARGIN: 0.9, OBS_TIME_PAD: 0.18, OBS_DEPTH: 2.0, OBS_MIN_GAP: 4.0,
  OBS_NARROW_COST: 100, OBS_T_COMMIT: 0.3, OBS_A_FRAC: 0.5, OBS_EDGE: 0.3, OBS_V_MIN: 20,
  DRIFT_K: 0.010, DRIFT_MIN_LEN: 80,
  SPLIT_SIDE_MIN: 0.5, SPLIT_DECIDE_T: 2.0, SPLIT_DECIDE_MIN: 120, SPLIT_SIDE_COMMIT: 1.0, SPLIT_EXIT_X: 2.5,
  PITCH_GAIN: 8, PITCH_RATE_LEAD: 0.15, GUARD_STEER: 0.98, GUARD_PSI: 0.02, GUARD_BRAKE: 0.5,
  TRAFFIC_LOOK: 45, TRAFFIC_CLOSING: -1, TRAFFIC_WIDTH: 2.6, TRAFFIC_SIDE: 3.2,
  FOLLOW_DIST: 14, FOLLOW_WIDTH: 2.2, FOLLOW_GAP: 7, FOLLOW_GAIN: 1.0, FOLLOW_BAND: 3,
  SIDE_LEN: 5.5, SIDE_GAP: 3.0, LINE_BIAS_MIN_W: 18,
  AG_DEFAULT: 30,               // aG before the first solver step
  // game layer
  PACE_MIN: 0.62, PACE_MAX: 0.90, SKILL_SPREAD: 0.12, LINE_BIAS_STEP: 0.9, DRIFT_SKILL_MIN: 0.5, ROW_MISS: 0.12,
  RUBBER: { ENABLED: true, NEAR: 150, FAR: 600, MAX: 0.03, LAMBDA: 0.5 },
  OVERDRIVE: { START: 60, STOP: 35, STRAIGHT: 250, STRAIGHT_STOP: 60, SKILL_MIN: 0.3 },
  PAD_BOOST: { LOOK: 120, DX: 4, SKILL_MIN: 0.4 },
  RECHARGE_BELOW: 50,
  REACT: [0.6, 0.25],           // reaction time at skill 0 and at skill 1
  BOLT: { RANGE: 120, LATERAL: 1.5 },
  MINE: { BEHIND: 40, LATERAL: 3, HOLD: 8 },
  AEGIS: { THREAT: 60, HOLD: 6 },
  ABSORB: { BELOW: 30, HOLD: 2 },
  LAUNCH: { PERFECT_BASE: 0.15, PERFECT_SKILL: 0.5, GOOD: 0.3 },
  STUCK: { SPEED: 3, TIME: 3 },
  FINISHED_PACE: 0.62,
};

// ------------------------------------------------------------------------------------------------ camera (06 §6.3, 04 §4.4)
const camera = {
  CHASE: { DIST_MIN: 7.5, DIST_MAX: 10.5, HEIGHT: 2.7, LOOK_AHEAD: 14, LOOK_UP: 1.0, UP_LAMBDA: 6.5, DIR_LAMBDA: 8, SLIP_SHARE: 0.35, FOV_MIN: 68, FOV_MAX: 94 },
  FP: { EYE_FORWARD: 1.1, EYE_UP: 0.75, FOV_MIN: 78, FOV_MAX: 98, UP_LAMBDA: 20, SLIP_SHARE: 0.4, SHAKE_SCALE: 0.5, LOOK: 50 },
  ORBIT: { RADIUS_K: 0.75, RATE: 0.08, ELEVATION: 35 * DEG, FOV: 50, FAR_K: 4 },
  FOV_LAMBDA: 4, FOV_V0: 30, FOV_V1: 125, BOOST_FOV: 3,
  ROLLRATE_REF: 1.5, ROLLRATE_LAMBDA: 5, FOV_MAX_ROLLING: 84, FP_FOV_MAX_ROLLING: 88, SHAKE_ROLL_CUT: 0.6,
  TRAUMA_DECAY: 1.6, SHAKE_MAX_ANGLE: 1.2 * DEG, SHAKE_MAX_OFFSET: 0.25, SHAKE_FREQS: [17, 23, 29],
  THUMP_OMEGA: 14, THUMP_ZETA: 0.55, THUMP_KICK: 0.35, THUMP_MAX: 0.45,
  // trauma added by player events (06 section 6.3, "Shake and thump")
  TRAUMA: { SCRAPE_K: 0.06, SCRAPE_MAX: 0.35, HIT: 0.6, SHIELD: 0.3, BUMP: 0.15, BOOST: 0.15, LAND_DIV: 40, LAND_MIN: 0.1, LAND_MAX: 0.4, WRECK: 0.8 },
};

// ------------------------------------------------------------------------------------------------ sound effects (06 §6.8)
const audio = {
  SPEED_REF: 145,               // r = clamp(speed / 145, 0, 1)
  MASTER: 0.8,
  PARAM_TAU: 0.05,              // setTargetAtTime constant of the continuous voices
  TUNNEL: { BLEND: 0.5, CUTOFF: 600, OPEN_CUTOFF: 18000, FEEDBACK: 0.35, DELAY: 0.045, TAU: 0.12 },
  NOISE_SECONDS: 2,
  ENGINE: { F0: 50, F_SPEED: 190, LP0: 300, LP_SPEED: 2600, LP_THROTTLE: 600, LEVEL: 0.18, LEVEL_THROTTLE: 0.10, LIMP_TREMOLO_HZ: 9, LIMP_TREMOLO_DEPTH: 0.5 },
  WHINE: { F0: 900, F_SPEED: 700, LOW_DROP: 0.15, LEVEL: 0.06 },
  WIND: { F0: 500, F_SPEED: 2500, Q: 0.7, LEVEL: 0.22 },
  TYRES: { F: 1400, Q: 4, LEVEL: 0.25, SLIP_REF: 0.5 },
  SCRAPE: { F: 2500, LEVEL: 0.3 },
  SLIPSTREAM: { F: 250, Q: 1, LEVEL: 0.12 },
};

// ------------------------------------------------------------------------------------------------ input (06 §6.2)
const input = { PAD_DEADZONE: 0.15, PAD_TRIGGER_MIN: 0.05 };

export const TUNING = deepFreeze({ car, flow, energy, boost: boosts, launch, slip, bump, hit, combat, race, ai, camera, audio, input });
