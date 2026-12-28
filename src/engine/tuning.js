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
  CAR_HALF: 0.9, WALL_IMPACT_LOSS: 0.6, WALL_DECEL: 22, WALL_GRAZE: 0.5, WALL_TOUCH: 0.06, WALL_PRESS_REF: 0.15, WALL_REBOUND: 0.12, WALL_REBOUND_MAX: 2.5, EDGE_FALL: 0.3, FALL_DEPTH: 12, FALL_LIP: 1, SPLIT_EASE: 1.5,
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
const bump = { LEN: 4.2, WID: 1.8, COOLDOWN: 0.5 };     // the box a car is (length, width); COOLDOWN: s between two reports of a pair of jets
// ------------------------------------------------------------------------------------------------ how much a car takes
// Every number of a hit below is written for 1. More: a car takes that much harder a hit before it is a crash, and that
// many more hits before its Capacitor is empty (Limp Mode) or its bodywork smokes. Jets have none of it.
const DURABILITY = 1.25;
// ------------------------------------------------------------------------------------------------ cars against cars (engine/carContact.js)
const contact = {
  REACH: 5.2, HEIGHT: 1.1,      // m along or across the road, and of height, at which two cars can still touch
  E_LAT: 0.2, E_LONG: 0.1, FRICTION: 0.25,  // share of the closing speed a side and an end give back; friction of body on body
  GYRATION: 1.4,                // m: how hard a car is to turn (a box of its size: 1.32)
  // a contact is reported once: again after FRESH s apart, or when it gets much harder than the last report, which fades (1/s)
  FRESH: 0.3, TELL_V: 0.3, FORGET: 6,       // TELL_V: m/s two cars have to close with
  KNOCK_V: 3, CRASH_V: 25 * DURABILITY,     // m/s of closing speed: under the first a rub, from the second a crash for both
  CRASH_KEEP: 0.85,             // share of its new speed a car keeps after a crash
  KICK_MAX: 14,                 // m/s sideways a knock has at most
  EDGE_SOFT: 0.3, EDGE_HARD: 8, // on a road without rails a contact under EDGE_HARD m/s pushes a car outward by this share only
  // turning: from SPIN_W rad/s a car hit behind its middle spins (hit at the nose it takes 1 / NOSE as much); less swings the tail
  SPIN_W: 2.3, NOSE: 0.55, SPIN_V_MIN: 18, SWING: 1, SWING_MAX: 5,
  LEAN: 0.02, LEAN_MAX: 0.12, DIP: 0.16, DIP_MAX: 2.2,       // rad of lean per m/s sideways; m/s into the suspension per m/s lost
  DAMAGE_MIN: 6, DAMAGE: 0.01 / DURABILITY, // racer.damage per m/s of closing speed above the minimum
  ROUNDS: 6,                    // passes in which cars that stand three abreast are moved out of each other
  SINK: 0.25, SINK_V: 12,       // a car that landed on another: deeper than this (m) they slide apart at SINK_V m/s
};

const hit = {
  DURABILITY,                   // the drain and the damage of a hit on a car are divided by it (combat.js, applyHeavyHit)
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
    car: { drain: 15, speed: 1, stun: 0.3 },           // a crash with another car (contact pass)
    // aerial hazards (Stage 4, jets only)
    sky_net: { drain: 25, speed: 0.75, stun: 0.3 },
    drone_curtain: { drain: 30, speed: 0.70, stun: 0.4 },
    debris_block: { drain: 30, speed: 0.65, stun: 0.5 },
    shutter: { drain: 35, speed: 0.70, stun: 0.5 },
  },
};

// ------------------------------------------------------------------------------------------------ impacts (impact pass, contact pass)
// What a car does when it meets an obstacle (engine/solids.js finds the touch, engine/impact.js answers it). `square` is
// the share of the car's front that met the obstacle: 0 for a clipped corner, 1 for head on. hit.BY_KIND keeps the drain
// and the stun of each kind.
const impact = {
  KEEP_CLIP: 0.88,              // share of its speed a car keeps after a clipped corner; BY_KIND.keep is the share head on
  BY_KIND: {
    // solid: nothing drives through it (keep: what a car that slides off its corner with half its front keeps, by GLANCE).
    // breaks: goes down where a car drives into it. shove: x SHOVE_*. damage: added to racer.damage head on.
    pylon:       { solid: true, keep: 0.30, shove: 1.0, breaks: false, damage: 0.40 },     // a turret on a concrete island
    barrier_low: { solid: true, keep: 0.50, shove: 0.4, breaks: true, damage: 0.25 },      // barricades: a car ploughs through
    crusher:     { solid: true, keep: 0.30, shove: 1.0, breaks: false, damage: 0.45 },     // a wall while it is down
    laser_sweep: { solid: false, keep: 0.80, shove: 0, breaks: false, damage: 0.15 },      // energy: nothing to bounce off
    pulse_ring:  { solid: false, keep: 0.72, shove: 0, breaks: false, damage: 0.20 },
  },
  V_FLOOR: 14,                  // m/s: a glancing or energy hit never leaves a car slower than this
  SHOVE_CLIP: 7.5, SHOVE_SQUARE: 3.0,       // m/s sideways, away from the obstacle
  PSI_KICK_MAX: 0.35,           // rad: the most a shove turns the car's path
  YAW_KICK: 4.0, YAW_SQUARE: 0.4,           // rad/s into the fishtail for a clip; the share of it head on
  YAW_OMEGA: 9, YAW_ZETA: 0.32, YAW_MAX: 0.6, YAW_REST: 0.0005,   // the fishtail's spring (rad/s, damping, cap, rest)
  SUSP_KICK: 2.2, SUSP_CLIP: 0.3,           // m/s into the suspension head on (the nose dives); the share of it for a clip
  // the knock: a velocity a contact adds to the car's own drive, spent against the road (1/s, and the speed it ends at)
  KICK_LAMBDA: 4, KICK_REST: 0.05,
  // a spin: s it takes, how fast it starts (1: evenly), the brake meanwhile, s after it in which the car cannot spin again
  SPIN_TIME: 1.2, SPIN_EASE: 1.8, SPIN_BRAKE: 0.7, SPIN_SAFE: 2,
  BREAK_TIME: 7,                // s a broken barricade stays down
  // it is back only when no car is close: REARM_LEAD before its time the race looks REARM_CLEAR metres back along the
  // road, and with a car there it stays down REARM_RETRY longer. The last REARM_LEAD seconds are for showing it rise.
  REARM_LEAD: 1, REARM_CLEAR: 300, REARM_RETRY: 1, REARM_ON: 10,   // REARM_ON: metres past it a car still stands in its place
  DAMAGE_CLIP: 0.4,             // share of a kind's damage for a clipped corner
  DAMAGE_OTHER: 0.2,            // a weapon or an aerial hazard
  DAMAGE_WALL_MIN: 8, DAMAGE_WALL_K: 0.004 / DURABILITY, // a rail: per m/s of closing speed above the minimum
  REPAIR_DELAY: 4, REPAIR_RATE: 0.05,       // s without a hit, then damage repaired per second
};

// ------------------------------------------------------------------------------------------------ solids (contact pass)
const solid = {
  // footprints of the models drawn there (render/obstacleModels.js; solids.test.mjs holds the two together), metres along
  // the road before and behind the row line, and high; a turret's grow with its width: shares of it, with the island's cut corners
  FOOT: {
    pylon: { len: 2.5 / 3.2, cutL: 0.8 / 3.2, cutW: 0.8 / 3.2, height: 2.66 / 3.2 },
    barrier_low: { front: 0.62, back: 1.45, height: 1.7 },
    crusher: { front: 1.0, back: 1.0, height: 5 },
  },
  REACH: 8,                     // m: a row further away than this touches nobody
  FRESH: 0.3,                   // s without touching it before the same obstacle is a new hit
  GLANCE: 0.5,                  // less than this share of the front on it: the car slides off the corner
  SLIDE_V: 18,                  // m/s sideways off a corner, until the car is past it
  CRASH_V: 260 / 3.6,           // m/s (260 km/h) straight into a solid: a crash the drone has to clear. Slower: it bounces off
  CRASH_HOLD: 0.5,              // s the wreck is seen before the drone takes it
  CRASH_KICK: 0.16, CRASH_YAW: 9,           // share of the speed it is thrown back with; rad/s of turn for a hit at the front's end
  PIN_HOLD: 0.45,               // s under a crusher
  BOUNCE: 0.3, BOUNCE_MAX: 12,  // share of the speed a bounce returns, m/s at most
  PRESS_V: 3,                   // m/s: what is left of the drive of a car that leans on a face
  DODGE_V: 9, DODGE_LAMBDA: 7,  // m/s and 1/s: after a bounce the car moves to the open side by itself
  CLEAR: 0.15,                  // m beside the obstacle at which it stops doing so
  STUCK: 2.5,                   // s against a solid until the drone comes
  NIP: 1.2, NIP_SIDE: 0.6, NIP_KICK: 8,     // m of a car under a closing crusher that still slip out; m/s with which they do
  RESPAWN_BEFORE: 40, RESPAWN_AFTER: 14,    // m: a reset in front of a row is moved past it
  // where the drone may set a car down: other cars at least ROOM metres away along the road (plus LEAD seconds of their
  // closing speed behind it) or a place STEP metres aside, EDGE metres off the rail; taken: WAIT seconds, then again
  RESPAWN_ROOM: 6, RESPAWN_LEAD: 0.35, RESPAWN_STEP: 3, RESPAWN_PLACES: 6, RESPAWN_EDGE: 1.6, RESPAWN_WAIT: 0.1,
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

// ------------------------------------------------------------------------------------------------ jets (Stage 4)
const jet = {
  // flight corridor, metres in the track frame: x along the binormal, y along the normal, both from the centreline
  Y_MIN: 1.5, Y_MAX: 48, X_RATIO: 0.85,         // soft bounds: y in [Y_MIN, Y_MAX], |x| <= X_RATIO x width
  HARD_UP: 55, HARD_DOWN: -5, SIDE_MARGIN: 7,   // hard bounds: respawn above and below, a wall SIDE_MARGIN outside the soft side
  SOFT_PUSH: 2.0,                               // 1/s: drift back toward the corridor per metre outside it
  GRID_Y: 2.5, RESPAWN_Y: 12,
  // decks and tunnels
  CLIFF: 3,                                     // m: half-width of the ramp between the two decks of a vertical fork
  LIP: 1.0,                                     // m: a jet that leaves a gap further than this below the deck hits the lip
  TUBE_CLEAR: 1.6, TUBE_SOFT: 0.8, CANOPY_HALF: 110 * DEG,   // a tunnel's canopy (a 220 degree arc) stops a jet TUBE_CLEAR inside it; the last TUBE_SOFT of that is soft zone
  DEN_SOFT: 0.5, CEIL_MIN: 14, XS_MIN: 9,       // the corridor keeps 1 - |kL| x - kV y above DEN_SOFT (see prepJet)
  FUNNEL_X: 0.06, FUNNEL_Y: 0.16,               // m per metre: how fast the corridor closes in ahead of a narrower stretch
  WALL_RISE: 0.4,                               // m in one step: a deck rising faster than this under sideways flight is a wall
  MOUTH_FUNNEL: 0.2, MOUTH_LEAD: 250,           // m per metre and m: the cone that leads a jet into a tunnel mouth (see prepJet)
  FLARE_X: 0.12, FLARE_Y: 0.32,                 // m per metre: how fast it opens again behind one
  // controls
  STEER_RATE_IN: 6, STEER_RATE_OUT: 9, PITCH_RATE_IN: 5, PITCH_RATE_OUT: 8, STEER_DEADZONE: 0.05,
  BANK_MAX: 65 * DEG, BANK_RATE: 4.2,           // rad, rad/s
  PITCH_MAX: 42 * DEG, GAMMA_LAMBDA: 8,         // rad, 1/s: the climb angle follows the stick
  A_TURN: 30, YAW_RATE: 0.10, V_MIN_DYN: 25, K_AUTO: 2.2, PSI_MAX: 0.5,
  // the steering assist of a player's jet (easyStick): it holds the bends, and the stick is a sideways speed across the road
  EASY: {
    SIDE_V: 20, K_PSI: 3.5,                     // m/s across the road at full stick; 1/s: how fast the jet takes that speed up
    SHARE: 0.6, SHARE_STOP: 0.85,               // the most of the full turn it uses for that, and to stop the slide when the stick lets go
    EDGE_K: 1.5, EDGE_MARGIN: 3, LEAD: 0.15,      // 1/s, m: sideways speed <= EDGE_K x the room left; s: it reads the road this far ahead
    STEER_RATE_IN: 4, BANK_RATE: 2.6,           // 1/s, rad/s: slower than the plain stick's 6 and 4.2
    CLIMB_V: 24,                                // m/s up or down at full stick, at any speed
    ROLL_SHARE: 0.6, LEAN: 12 * DEG,            // the jet is drawn at this share of its bank, and leans LEAN more into a held stick
  },
  // the brake marker (brakeAhead): a bend counts from the speed that needs SHARE of the full turn (above 1: short bends and
  // the room beside the line forgive that much), the jet slows by DECEL m/s², and the player has REACT s to press the key
  MARK: { SHARE: 1.25, SHARE_GATE: 1, GATE_BACK: 250, DECEL: 28, REACT: 0.5 },
  FOLLOW: 0.8,                                  // share of the track's vertical curvature a jet follows by itself
  ASSIST_K: 2.5, ASSIST_MARGIN: 0.6, ASSIST_LEAD: 0.3,   // 1/s, m, s: envelope assist, climb or dive speed <= ASSIST_K x headroom
  // speed
  G_CLIMB: 9, TURN_DRAG: 0.04, AIRBRAKE_DECEL: 32, AIRBRAKE_TURN: 1.25, AIRBRAKE_RATE: 6, SDOT_DEN_MIN: 0.35, WALL_IMPACT_LOSS: 0.4,
  // a missed gate (jetGates.js): for TIME s the top speed is down by SLOW, and the air holds the jet back to it
  MISS: { TIME: 2, SLOW: 0.5 },
  // barrel roll
  ROLL_TIME: 0.45, ROLL_COOLDOWN: 1.8, ROLL_COST: 12, ROLL_SIDE: 5, VORTEX: boost(0.22, 1.1),
  // cosmetics (never feed back into the physics)
  SLIP_VIS: 0.07, ALPHA_VIS: 0.05,
  // contact
  BUMP: { LEN: 5.4, WID: 4.6, HGT: 1.8, PUSH: 8, E: 0.3 },
  PAD_CEIL: 9,                                  // a jet takes a pad of the deck below this height
  SLIP_DY: 3,                                   // slipstream: the leader within this height
  // weapons in a jet race
  HIT_UP: 1.3,                                  // half-height of a hit
  SEEKER_RANGE: 180, SEEKER_CONE: 15 * DEG,     // a seeker locks a jet within this range and this half-angle of the nose
  AIM_RANGE: 140, AIM_CONE: 4 * DEG,            // a bolt fired with a rival this close to the nose flies at that rival
  PROJ_HALF: 0.3,                               // half-height of a bolt or seeker against rows, hazards and the deck
  // height in metres up to which a row obstacle of the road blocks a jet
  OBS_HEIGHT: { pylon: 12, barrier_low: 3.2, laser_sweep: 4.5, crusher: 10, pulse_ring: 9 },
};

// ------------------------------------------------------------------------------------------------ jet rivals (Stage 4)
const jetAi = {
  // flight line
  LINE_GAIN: 1400, LINE_MAX: 0.55,              // lateral line: curvature x gain, at most this share of the corridor half-width
  CRUISE_Y: 6, ALT_BIAS: 0.9, LINE_SPREAD: 2.2, FLOOR_MARGIN: 2, CEIL_MARGIN: 4, WALL_MARGIN: 2,
  LOOK_K: 0.6, LOOK_MIN: 30, LOOK_MAX: 90, LOOK_V_K: 0.4, LOOK_V_MIN: 18, LOOK_V_MAX: 50,
  LAT_W: 3.2, LAT_Z: 0.9, LAT_STOP: 0.6, LAT_A_MIN: 3, FF_LEAD: 0.12,   // the lateral loop of the steering
  // speed
  PROFILE_ITERS: 4, BRAKE_PLAN: 24, SPEED_LEAD: 0.12, BRAKE_BAND: 3, BRAKE_OFF: 0.5, V_CAP: 1.45, A_AVAIL_MIN: 6,
  // hazards
  OBS_LOOK_T: 2.2, OBS_LOOK_MIN: 90, OBS_LOOK_MAX: 320, MARGIN_X: 1.7, MARGIN_Y: 1.6, TIME_PAD: 0.18,
  VX_PLAN: 16, VY_PLAN: 26, T_SETTLE: 0.3,      // sideways and vertical speed a dodge is planned with
  BACK_COST: 0.3, FAR_COST: 1.0, T_COMMIT: 0.35, DODGE_V_MIN: 45,
  // gates: from how far ahead a rival flies at the next one, and how far from its centre it still aims (m)
  GATE_LOOK: 240, GATE_IN: 3,
  // rings
  RING_LOOK: 260, RING_REACH_Y: 0.2, RING_SLACK: 2, RING_T_LAG: 0.4, RING_SKILL_MIN: 0.25,
  // traffic
  TRAFFIC_LOOK: 60, TRAFFIC_CLOSING: -1, TRAFFIC_DX: 5.5, TRAFFIC_DY: 2.6, TRAFFIC_SIDE: 7.5, TRAFFIC_OVER: 4.5,
  SIDE_LEN: 9, SIDE_DX: 5.5, SIDE_DY: 2.4, SIDE_GAP: 6.5, UP_GAP: 3.2,
  FOLLOW_DIST: 22, FOLLOW_DX: 4.2, FOLLOW_DY: 2.0, FOLLOW_GAP: 10, FOLLOW_GAIN: 1.0,
  // barrel roll
  ROLL: { THREAT: 16, DODGE_BASE: 0.1, DODGE_SKILL: 0.5, SKILL_MIN: 0.35, STRAIGHT: 300, ABOVE: 75, ROOM: 3 },
};

// ------------------------------------------------------------------------------------------------ race director (05 §5.9)
const race = {
  GRID_HOLD: 1.0, COUNTDOWN: 3,
  GRID_S0: 14, GRID_ROW: 9,      // grid row k sits at s = -(14 + 9 k)
  RESPAWN_TIME: 0.7, RESPAWN_SPEED: 35, RESPAWN_INVULN: 1.5, RESPAWN_MIN_CHARGE: 25,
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
  // a car ahead that is CLOSING m/s slower or more: seen LOOK seconds before the contact (at skill 0 and 1), passed SIDE m beside it
  HAZARD: { CLOSING: 14, LOOK: [1.3, 2.4], SIDE: 4.0, ROOM: 6 },
  AG_DEFAULT: 30,               // aG before the first solver step
  // game layer
  // skill sets two things: the share of the grip a rival plans its corners with (PACE), and the share of the top speed it
  // reaches on a straight (EFFORT). At skill 1 both are what the Ace medal times were fitted to
  PACE_MIN: 0.32, PACE_MAX: 0.90, EFFORT_MIN: 0.70, SKILL_SPREAD: 0.20, LINE_BIAS_STEP: 0.9, DRIFT_SKILL_MIN: 0.5,
  // mistakes: the chance at skill 0, falling to none at skill 1, times PRESSURE while the player's car is within
  // PRESSURE_DIST metres behind. ROW: an obstacle row noticed only LATE seconds before it, per row. CORNER: a corner taken at OVER times the speed
  // the grip allows, per corner. EDGE: a wheel over the side of a road without rails, per bridge
  MISTAKE: { ROW: 0.18, LATE: [0.35, 0.8], CORNER: 0.17, OVER: [1.03, 1.20], EDGE: 0.12, EDGE_OUT: 2.5, PRESSURE: 2, PRESSURE_DIST: 60, CORNER_V: 0.90 },
  // the pack waits for a player who fell behind and keeps up with one who got away: the most it slows and speeds up, at
  // skill 0 and at skill 1
  RUBBER: { ENABLED: true, NEAR: 60, FAR: 300, SLOW: [0.18, 0.10], FAST: [0.02, 0.04], LAMBDA: 0.5 },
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
  ORBIT: { RADIUS_K: 0.80, RATE: 0.05, ELEVATION: 19 * DEG, FOV: 46, FAR_K: 6 },
  FOV_LAMBDA: 4, FOV_V0: 30, FOV_V1: 125, BOOST_FOV: 3,
  ROLLRATE_REF: 1.5, ROLLRATE_LAMBDA: 5, FOV_MAX_ROLLING: 84, FP_FOV_MAX_ROLLING: 88, SHAKE_ROLL_CUT: 0.6,
  TRAUMA_DECAY: 1.6, SHAKE_MAX_ANGLE: 1.2 * DEG, SHAKE_MAX_OFFSET: 0.25, SHAKE_FREQS: [17, 23, 29],
  THUMP_OMEGA: 14, THUMP_ZETA: 0.55, THUMP_KICK: 0.35, THUMP_MAX: 0.45,
  // a contact (engine/hitFeel.js): the view is thrown on toward what was hit, V m/s at full force, on a spring; REDUCED: share of it
  // with reduced motion, which also has no shake; FP: share in first person; TILT: rad of roll per metre sideways; TRAUMA: shake
  KICK: { V: 21, OMEGA: 13, ZETA: 0.5, MAX: 1.1, LOOK: 0.35, FP: 0.2, REDUCED: 0.3, TILT: 0.05, DROP: 5, TRAUMA: 0.75 },
  // trauma added by player events (06 section 6.3, "Shake and thump")
  TRAUMA: { SCRAPE_K: 0.06, SCRAPE_MAX: 0.35, HIT: 0.6, SHIELD: 0.3, BUMP: 0.15, BOOST: 0.15, LAND_DIV: 40, LAND_MIN: 0.1, LAND_MAX: 0.4, WRECK: 0.8 },
  // Stage 4 (prompt 8.4): the jet's cameras, placed in track coordinates and clamped inside the corridor's solids
  JET: {
    BACK: 9.0, RISE: 2.6, LOOK_AHEAD: 14, LOOK_UP: 0.6, PITCH_SHARE: 0.6, OFFSET_LAMBDA: 8,
    DECK_CLEAR: 1.0, TUBE_CLEAR: 0.8, SIDE_IN: 0.5,
    BANK_SHARE: 0.25, BANK_LAMBDA: 5, BANK_MAX: 16 * DEG, FP_BANK_SHARE: 0.6, FP_BANK_LAMBDA: 6,
    // the level camera: its share of the jet's bank (4 degrees at most); the road's own bank is taken out up to LEVEL_FULL
    // and followed again by LEVEL_NONE; not on a road steeper than LEVEL_STEEP (the level share of its direction); 1/s
    LEVEL_BANK_SHARE: 0.06, LEVEL_FULL: 30 * DEG, LEVEL_NONE: 120 * DEG, LEVEL_STEEP: [0.35, 0.7], LEVEL_LAMBDA: 6,
    SPEED_REF: 110 * 1.4,          // speedFrac = v / (speedScale x SPEED_REF)
  },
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
const input = {
  PAD_DEADZONE: 0.15, PAD_TRIGGER_MIN: 0.05,
  DOUBLE_TAP: 0.28,              // s: two presses of the same steer key this close together are a barrel roll (jets)
  TAP_HOLD: 0.2,                 // s: the first of the two must be let go this soon, so holding a turn and tapping again is no roll
};

export const TUNING = deepFreeze({ car, flow, energy, boost: boosts, launch, slip, bump, hit, impact, solid, contact, combat, race, ai, camera, audio, input, jet, jetAi });
