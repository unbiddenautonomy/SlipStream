// scripts/validate.mjs — whole-catalog and statistical checks (Stage 1, 07 section 7.3).
//
//   node scripts/validate.mjs                    every check that exists so far, default sample
//   node scripts/validate.mjs --only=golden,laps only the named checks
//   node scripts/validate.mjs --full             races and the road check on all 120 tracks instead of every 4th
//   node scripts/validate.mjs --accept           also the 480-recipe generator acceptance run
//   node scripts/validate.mjs --verbose          per-track lines
//   node scripts/validate.mjs --only=race-fast --speedScale=1.5
//
// Each check prints `name  PASS|FAIL  summary  (seconds)` and a metric table. Exit code 1 if any hard or soft
// limit is broken. Report-only metrics never fail.

import fs from 'node:fs';
import { Vector3 } from 'three';
import { FRAME_COUNT, GRAMMAR_VERSION, THEME_IDS } from '../src/contracts.js';
import { buildCatalog } from '../src/tracks/catalog.js';
import { buildTrack } from '../src/engine/trackGrammar.js';
import { padHash, obstacleHash, validateFairness, prepRows, activeObstacles, nextRowAfter, rowAfter, MIN_SPACING, O } from '../src/engine/obstacles.js';
import { runLap } from '../src/engine/lapSim.js';
import { hashStep } from '../src/engine/prng.js';
import { runRace, sumRaces } from './lib/raceHarness.mjs';
import { createRoadAccumulator, measureTrack, ROAD_TYPES } from './lib/roadMeasure.mjs';
import { THEME_DEFS } from '../src/themes/themeManager.js';
import { createArtAccumulator, measureObstacles, measureLandmarks, measureSigns, measureScenery, worstBeaconReach } from './lib/artMeasure.mjs';
import { surfaceSteps } from './lib/synthTracks.mjs';
import { garageCheck, balanceCheck } from './lib/garageChecks.mjs';
import { carsCheck } from './lib/carChecks.mjs';
import { jetsCheck } from './lib/jetChecks.mjs';
import { metaCheck } from './lib/metaChecks.mjs';
import { seamsCheck, feelCheck } from './lib/hardeningChecks.mjs';
import { impactCheck } from './lib/impactChecks.mjs';
import { rivalsCheck } from './lib/rivalChecks.mjs';

// ---------------------------------------------------------------------------------------------------------------
// Limits. Every limit lives here, so a changed limit is visible in a diff.
// class: 'hard' (invariant), 'soft' (band around measured or designed behaviour), 'report' (never fails)
// ---------------------------------------------------------------------------------------------------------------
export const LIMITS = Object.freeze({
  golden: { matches: 120, fairness: 0 },
  rows: {
    // re-measured for the circuits of grammar version 3: hard rows need 2 s of clear road (obstacles.O3), and loops and
    // spirals carry no rows (version 2: 1750 placed; version 1: 1252 placed, 1185 raced)
    planned: 1652,              // rows that race at the default speed
    floors: [135, 150, 168.75, 202.5, 270],
    placed: 1652,               // rows the planner placed on the 120 circuits (track.obstacles)
    kept: [1652, 1348, 1205, 1037, 886],
    nextRowEps: 1e-9,
    walkEps: 1e-6,
    walkLaps: 50,
  },
  frames: {
    basisEps: 1e-9,             // unit length, orthogonality, B - T x N
    arcEps: 1e-9,               // arcLength = t * length
    wrapDot: 0.999,             // normal[799] . normal[0] and tangent[799] . tangent[0] above this
    normalStepDeg: 30,          // largest rotation between neighbouring normals (reference 21.7)
    tangentStepDeg: 15,         // ... and tangents (reference 11.1)
    surfaceStep: 0.001,         // metres (reference under 0.0001 over 371 profile switches)
    gridSlots: 8,
  },
  accept: { built: 480, fairness: 0 },
  laps: {                       // one car, pace 0.78, every catalog track (07 section 7.4)
    timeouts: 0,                // hard
    nonFinite: 0,               // hard
    falls: 0,                   // soft
    // the bands below are for the circuits of version 3: longer laps (a loop or a spiral), and fewer jumps
    cleanMin: 44, hardMax: 2,   // soft (reference 51 clean, 0 hard)
    wallTracksMax: 3, wallSecondsMax: 0.5,   // soft (reference 0, 0)
    hitsMax: 8,                 // soft, of 1652 rows (reference 2)
    lapMean: [79.3, 82],        // soft, s (reference 80.6)
    driftMin: 35, driftT2Min: 15,            // soft (reference 516, 108 of tier 2)
    hops: [75, 130], hopTracks: [68, 105],   // soft (reference 99 on 84 tracks)
    hopAirMax: 0.9,             // soft, s (reference 0.85)
    hopHits: 0,                 // soft
    noHopsEvery: 4,             // hard: crestHops false on every 4th track gives no crest event
  },
  race: { sampleEvery: 4, laps: 2, aiCount: 7, aiSkill: 0.6 },   // 30 tracks, 8 cars; --full races all 120
  'race-speed': {               // Speed mode, raceSeed 1 (07 section 7.4)
    raceSeed: 1,
    unfinished: 0,              // hard
    falls: 12,                  // soft, wrecks 'gap' or 'abyss': rivals leave an open bridge now and then (ai.js, rule 8)
    stuck: 0,                   // soft, wrecks 'manual'
    hardLandingPct: 3,          // soft, % of landings
    wallPerCarLap: 0.30,        // soft, s
    slingshotsPerCarLap: 8,     // soft: one for each pull out of a tow (about 40 when what was left of the tow fired it again)
    bumpsPerCarLap: 2.5,        // soft
    obstacleHitPct: 3,          // soft, % of row crossings
    vMax: 150,                  // soft, m/s
    winnerLap: [76, 87],        // soft, s (reference 81.2)
    overdriveMin: 3,            // soft, s per car-lap
    boostPadsMin: 0.8,          // soft, per car-lap
    hops: [0.3, 1.8],           // soft, per car-lap
  },
  'race-fast': {                // Speed mode at speedScale 1.25, raceSeed 3
    raceSeed: 3, speedScale: 1.25,
    unfinished: 0,              // hard
    rowsActive: [301, 409],     // hard, over the 30-track sample; with --full the rows check's 1205 of the 1652 placed
    falls: 12,                  // soft
    wallPerCarLap: 0.40,        // soft, s
    obstacleHitPct: 4,          // soft
    vMax: 187.5,                // soft, m/s
    winnerLap: [71, 84],        // soft, s (reference 77.1)
  },
  'race-combat': {              // Combat mode, raceSeed 2; every band is a designed guess (07 section 7.4)
    raceSeed: 2,
    unfinished: 1,              // soft, of 240
    firedMin: 30,               // soft, each of the four weapons over the sample
    weaponHitsMin: 30,          // soft
    shieldBlocksMin: 1,         // soft
    falls: 12, stuck: 0, hardLandingPct: 3,  // soft, as race-speed
    wallPerCarLap: 0.5,         // soft, s
    bumpsPerCarLap: 3.0,        // soft
    obstacleHitPct: 4,          // soft
    winnerLap: [76, 88],        // soft, s (reference 81.7)
  },
  determinism: { tracks: [0, 60], raceSeed: 1, modes: ['speed', 'combat'] },   // hard: same seeds same hash, raceSeed + 1 another
  road: {                       // Stage 2 prompt 8.3; every limit hard, totals report. Every 4th track, all with --full.
    sampleEvery: 4,
    nonFinite: 0,
    conform: 0.001,             // m, deck vertex against the surface point it models (reference 0.000136)
    residual: 0.04,             // m, inside the deck triangles against surface + visualOffset (reference 0.0268 worst, open)
    badNormal: 0, badWinding: 0, badIndex: 0, openEdges: 0, hullCross: 0,
    hullClear: 0.3,             // m (reference 0.461)
    capAreaErr: 1e-9,
    rings: 2550,                // per track (reference max 2455, mean 2021: a lap of version 3 has a loop or a spiral more)
    tris: { deck: 60000, trim: 56000, canopy: 18000, median: 6200, paint: 2600 },   // per track (reference 53592, 49300, 15936, 5520, 2228)
    voOpen: [-0.12, 0], voHalfpipe: 0.15, voTunnel: 0.105,           // m (reference -0.12 .. 0, 0.1461, 0.0948); split exactly 0
  },
  art: {                        // Stage 2 prompt 8.3; every limit hard, totals report. All 120 tracks, each with its own theme's kit.
    hitMismatch: 0, intrusion: 0, overCount: 0,
    paintItems: 28, paintTris: 800, paintBad: 0,                     // obstacle paint per track (reference 21, 560, 0)
    beaconReach: 30,                                                 // m, each kind (reference 28.1 to 29.6)
    badBasis: 0, lmParts: 140, hoops: 40,                            // landmark parts and hoops per track (reference 119, 34)
    badBoard: 0, turnBoards: 48, forkBoards: 6,                      // per track (reference 43, 4)
    propGap: 40, props: 300,                                         // m from a road edge; props per track at density 1 (reference 44.0; 258)
  },
  garage: {                     // Stage 3: the part table, the rivals' builds, one solver lap per build on four tracks
    topSpeed: 104.0375,         // soft: the design speed (carParts.fastestTopSpeed: never under the fastest build of the first catalog); main.js passes it as designTopSpeed
    builds: 325, rivalRaces: 1300,   // hard: every build that fits (carParts.allBuilds); grids drawn, the player's build walking through every build 4 times
    lapTracks: [3, 41, 79, 116], pace: 0.9,   // one catalog track per theme and tier
    // the spread was 3.78 (limit 4) on the circuits of version 2. Loops, spirals and hills ask for more grip, so the Swan-Neck Wing
    // gains on them: over twelve circuits the spread is 3.18 on version 2 and 3.93 on version 3 (3.86 with the turrets where they were)
    falls: 0, wallSeconds: 1.0, spreadMax: 4.3,   // soft
    ref: { wall: '0.04', spread: '4.09' },   // 3.76 with the white and green cars alone; 1.82 on the tracks of grammar version 1
  },
  cars: {                       // Stage 3: every part and every build as geometry, both detail levels, and their streamlines
    builds: 325, clipMax: 0.001, groundMin: 0.005, flowRatioMin: 1.01,   // hard (reference 0.0000 / 0.0004 m, 0.008 m, 1.0150)
    trisHigh: 42000, trisLow: 18000, meshes: 24,                         // soft (reference 39,108, 16,674; 23)
    kitTrisHigh: 230000, kitTrisLow: 95000,                              // soft (reference 212,020, 87,316)
  },
  jets: {                       // Stage 4: jet courses, corridor, ring and hazard plans, held-stick flights, all-AI jet races
    courses: 30, ringsMin: 4,   // hard
    scales: [1, 1.25, 1.5, 2],  // the speed classes: a plan is made and judged at each spacing floor
    sampleEvery: 4, stickSeconds: 60,          // every 4th circuit (all with --full) and every jet course
    laps: 2, aiCount: 7, aiSkill: 0.6, raceSeed: 1,
    corridorWrecks: 0, outsidePerLap: 0.1, bumpsPerLap: 1.5, hitsPerLap: 0.28, ringsPerLap: 4,   // soft
    // hitsPerLap was 0.25 until the pacing pass put more hazards on the route: three race seeds now give 0.225, 0.234 and 0.253
    lapCircuits: [76, 88], lapCourses: [58, 76], vMax: 185, deflectPct: [5, 30],                  // soft
  },
  meta: {                       // Stage 5: medal times, Daily Challenges, share codes, cups and the pace of the economy
    tracks: 150, cups: 16, unlocks: 29, unlockTotal: 105500,              // hard
    sampleEvery: 4,                                                      // reference laps on every 4th circuit and every 2nd jet course (all with --full)
    aceBand: [0.91, 1.07], aceMean: [0.98, 1.02],                        // soft: Ace time / solo reference lap (0.918 to 1.055 on all 270 pairs)
    year: 2028, dayEvery: 3, jetShare: [0.2, 0.46],                      // every 3rd day of a leap year (all 366 with --full)
    shareTracks: [0, 40, 80, 119, 120, 125, 149], carChars: 2000, jetChars: 2400, playbackErr: 0.5,   // soft
    fuzz: 5000, damageMax: 1,                                            // a changed character passes a 16-bit checksum once in 65,536
    firstPartMax: 12, everything: [40, 160],                             // soft: races of a newcomer to the first part, of a regular to everything
  },
  balance: {                    // Stage 3, --balance: time trials and pack races of every build (prompt section 8.3)
    trackEvery: 3, trialLaps: 3,              // 40 tracks, laps 2 and 3 timed
    falls: 0, wallSeconds: 6, spreadMax: 3.0, fastestMin: -3.0, slowestMax: 0.75, slotGapMax: 1.0,   // soft
    packSeeds: 9, packSeed: 5, packLaps: 2, packSkill: 0.8, packMode: 'speed', placeBand: [3.7, 5.3],   // soft
    // Measured on the circuits of grammar version 2. Spread, fastest and slot gap are over their limits there, and were
    // with the white and green cars alone (3.53, -4.05, 2.23): the Swan-Neck Wing against the Active Wing, whose numbers
    // were set on the faster tracks of version 1 (then 1.11, -1.97, 0.50). The limits stand until those two are retuned.
    // Wall seconds and falls are totals over every time trial, so they grow with the build count: 5.77 s and 9 falls in
    // 13,000 trials of 325 builds, 2.06 s and 2 falls in 4,480 trials of the 112 builds before the graphite car.
    ref: { wall: '5.77', spread: '3.70', fastest: '-4.18', slowest: '-0.48', slotGap: '2.16', placeBest: '4.02', placeWorst: '4.88',
      fastestBuild: 'basilisk_xp + aero_discs + hex_drive + swan_neck_wing', slowestBuild: 'interceptor_v8 + vortex_blades + delta_burners + active_canards' },
  },
  // Physics fingerprints, one row per Node major. The solver uses Math.sin, cos and exp, which repeat exactly on one
  // engine and are not promised to across engines: a fingerprint is hard on a major that has a row and a report on any
  // other. A row changes only in a commit whose purpose is to change how default cars drive, and that commit says so.
  seams: {                      // hardening pass: joints, steps, gaps and the race rules for rows, on the 150 official tracks
    widthRate: 0.17,            // m per m on a circuit (reference 0.160, the landing deck)
    widthRateJet: 0.31,         // ... on a jet course (reference 0.295; the courses are 25 % wider than the chunks were drawn for)
    curveStep: 5.0,             // 1/km between two frames (reference 4.60, into the tightest corners)
    curveStepJoint: 4.0,        // ... at a joint between two chunks (reference 3.65)
    pitchStep: 4.7,             // 1/km of vertical curvature between two frames (reference 3.89, inside the dive)
    pitchStepJoint: 3.9,        // ... at a joint (reference 3.23, corkscrew into dive)
    rollRate: 2.9,              // degrees the road's normal turns per metre (reference 2.38, inside a corkscrew)
    rollRateJoint: 1.1,         // ... at a joint (reference 0.97, into the tightest corners)
    spacing: 0.005,             // share of the mean frame spacing (reference 0.0018): a jump in position would be far above it
    gap: [36, 56],              // m (reference 39.1 to 52.3 over 84 gaps)
    rampEvery: 6, clearSpeed: 40, fallSpeed: 20,
    planned: 1977, dropped: '0 entry, 5 bank', leastKept: 0.5,
    rowMinWidth: 18,            // obstacles.O.MIN_WIDTH (reference 23.0)
  },
  feel: {                       // hardening pass: stress drives (random stick, the rail, the open bridge)
    every: 12, courseEvery: 6, railEvery: 24, bridgeEvery: 6,
    tapLoss: 8,                 // m/s lost to a touch on the rail with the stick let go (reference 2.5; 27 before the pass)
    tapContact: 0.15,           // s in contact after it (reference 0.02; over 2.7 before the pass)
    hitLoss: [12, 30],          // m/s lost to a hit at about 19 degrees (reference 20.4)
    knockBack: 0.2,             // m back along the road in one step: the knock of an obstacle, and nothing else moves a car back
    still: 4,                   // s a car stands still at most, whatever it drove into (a crash and the drone: 2.3)
    railLap: 1.12,              // a lap without steering over the reference lap (reference 1.15 at least on all 120 circuits)
    fallStep: 0.5,              // m sideways in one step while falling from the bridge (reference 0.31; 15.8 before the pass)
  },
  impact: {                     // a car against an obstacle (the rig, a closing crusher) and a driver who aims at every obstacle
    headLost: [1.2, 2.3],       // s a head-on turret or crusher costs at 90 m/s: the crash, the drone, the way back to speed
    slowLost: [1.5, 5],         // s a head-on turret costs a car at 30 m/s against one at 90: it bounces and drives round it
    clipLost: [0.15, 0.6],      // s a clipped corner costs
    clipThrown: [2, 5],         // m the clip throws the car aside
    clipYaw: [10, 30],          // degrees of fishtail after it
    mirror: 0.001,              // m: the same contact from the left and from the right ends mirrored
    wallKeep: [0.45, 0.55], wallLost: [0.5, 1.3],   // a barricade head on: share of the speed kept, s it costs
    nip: 2.1,                   // m along the road in one step: a car that slips out from under a closing crusher
    beamLost: 0.5,              // s a laser costs at most; it never throws the car
    deep: 0.05,                 // m a car may be inside a solid, or another car, after a step
    // two cars: a rub pushes and costs less than (m, m/s); a slam pushes (m); a tap swings the tail (degrees); a rear-end
    // shifts speed (m/s); what is left of 90 m/s against a car that stands
    rub: [1.2, 1], slam: [1.2, 3], tap: [3, 20], shunt: [4, 9], ram: [30, 50],
    every: 4, minImpacts: 250, minBreaks: 40,   // the rammer on every 4th circuit
    maxStep: 1, airMax: 1,      // m sideways in one step; s in the air after an impact
  },
  rivals: {                     // scripted drivers against the pack: each skill setting has the driver it is made for
    every: 10,                  // 12 circuits, 3 laps
    // [driver, setting, band of the mean place]: Rookie is a race for a casual driver and an average one wins it, Pro a
    // race for an average driver, Elite one for a good driver. Before this pass casual and average were 8th on every setting
    pairs: [['casual', 'Rookie', [2, 5]], ['average', 'Rookie', [1, 2.5]], ['average', 'Pro', [3, 6]], ['good', 'Pro', [1, 2.5]], ['good', 'Elite', [3, 7]]],
    mistakes: [4, 24],          // rivals' crashes in a Pro race of 3 laps, all seven together
  },
  physics: {
    // re-pinned by the hardening pass (the rail, the race rules for rows, the tunnel-mouth cone): before it
    // laps 0xb6503688, speed 0xc1fa889b, combat 0x15d02e75, fast 0xf981d37b, jets 0x6e7c8ee2, 0x3e0083e7, 0xe120d453, 0x47dca346
    // speed, combat and fast re-pinned by the impact pass (what a car does when it hits an obstacle): before it
    // speed 0x4ec453ae, combat 0x7e5220b1, fast 0xe2a3e2cb. laps (no row is hit) and the four jet values did not move.
    // all but laps (one car, no rival) re-pinned by the rivals pass (effort by skill, mistakes): before it
    // speed 0xb6d92289, combat 0x19d62d29, fast 0xfcabef84, jets 0xc22a1b3a, 0x3b9e266c, 0xf11cf8e4, 0x547bfe6e
    // re-pinned for the circuits of grammar version 2 and the rivals tuned on them: before it laps 0x6d82543b, speed
    // 0xb3a98d88, combat 0x2086534a, fast 0x59fe338c, jets 0xd8d1bd66, 0x971cd347, 0x79ba4835, 0xb6c4c2ca. The three car races once more
    // when a fall began to end at the far side (FALL_LIP): before it speed 0xff741a08, combat 0x3d3bde91, fast 0xc64028c2
    // speed, combat and fast re-pinned by the contact pass (solid turrets and crushers, barricades that break): before it
    // speed 0x74d56c30, combat 0x7d4e3f20, fast 0x58a6193a. laps (no row is hit) and the four jet values did not move
    // speed, combat and fast re-pinned when cars began to hit each other by shape and mass (engine/carContact.js; rivals that
    // notice a row late, not never): before it speed 0xdb6c8237, combat 0x75c6c16a, fast 0x1f486b6b. laps and jets did not move
    // once more when a spin began to need a harder hit (SPIN_W 1.7 to 2.3): before it speed 0x9076db43, combat 0x7156108c, fast 0x6b280e80
    // all but laps (one car, no tow) re-pinned when a slingshot began to fire once for each pull out of a tow (and, combat alone, when a
    // car between two solids began to be held straight): before it speed 0x488c0f8a, combat 0x82ae5061, fast 0x0db5b1e8,
    // jets 0x0e98f684, 0x72d383c6, 0x786cc2aa, 0x9839f62a
    // re-pinned when the reset got shorter (RESPAWN_TIME 1.4 to 0.7) and cars tougher (DURABILITY): before it speed 0xda097365, combat
    // 0x398d42f6, fast 0x07c00d82, jets in Combat 0x08d33607, 0x2c33e3b1. laps and the jets in Speed did not move
    // re-pinned for the circuits of grammar version 3 (loops, spirals, higher hills, hard rows 2 s apart, turrets 4 or 3.3 m from the rail) and the wreck speed of
    // 260 km/h: before it laps 0xac1e7147, speed 0xed30a77c, combat 0xd653b340, fast 0xc6c644d2, jets 0x423b2ecd, 0xf330685b.
    // The jet courses are what they were, and their two values did not move
    // the four jet values re-pinned when the gates came and the jet courses got wider: before it 0x423b2ecd, 0xf330685b, 0x9cbc5e1f,
    // 0xcfa2099d, and on the circuits of version 3 without gates 0xbde40e74, 0x51f7de17. The car races did not move
    // re-pinned for the circuits of grammar version 4 (no slot beside a middle turret): before it speed 0xb57fbd05, combat 0xf1bb5c81,
    // fast 0xda8b6b22, jets on the circuits 0xb35efe22, 0xb36fc012. laps and the jet courses did not move
    // re-pinned by the pacing pass (gates first, rings in lines, hazards on the route), jets only: before it 0x1bff032a, 0x14810ab0,
    // 0xbc3e462b, 0x7fbce5b5. The car races did not move
    22: { laps: 0xf7736355, speed: 0x11c09343, combat: 0x945148b3, fast: 0xbce13263,
      jetSpeed: 0x67484849, jetCombat: 0xb3504aa1, jetCourseSpeed: 0xaf45aa8a, jetCourseCombat: 0xe8e7f4ba },
    24: { laps: 0xf7736355, speed: 0x11c09343, combat: 0x945148b3, fast: 0xbce13263,
      jetSpeed: 0x67484849, jetCombat: 0xb3504aa1, jetCourseSpeed: 0xaf45aa8a, jetCourseCombat: 0xe8e7f4ba },
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------------------------------------------
function parseFlags(argv) {
  const flags = { only: null, full: false, accept: false, balance: false, verbose: false, speedScale: null };
  for (const arg of argv) {
    const [k, v] = arg.replace(/^--/, '').split('=');
    if (k === 'only') flags.only = new Set(v.split(',').map((s) => s.trim()).filter(Boolean));
    else if (k === 'full') flags.full = true;
    else if (k === 'accept') flags.accept = true;
    else if (k === 'balance') flags.balance = true;
    else if (k === 'verbose') flags.verbose = true;
    else if (k === 'speedScale') flags.speedScale = Number(v);
    else throw new Error(`validate: unknown flag ${arg}`);
  }
  return flags;
}

// ---------------------------------------------------------------------------------------------------------------
// Metric helpers. A check returns { summary, metrics: [ {name, value, limit, cls, ref, ok} ] }.
// ---------------------------------------------------------------------------------------------------------------
export function metric(name, value, ok, limit, cls = 'hard', ref = '') {
  return { name, value, ok: cls === 'report' ? true : !!ok, limit: limit ?? '', cls, ref };
}
/** A physics fingerprint (LIMITS.physics): hard where this Node major has a recorded value, a report elsewhere. */
function printMetric(name, value, key, comparable = true) {
  const row = LIMITS.physics[process.versions.node.split('.')[0]];
  const want = comparable && row ? row[key] : undefined;
  const hex = (v) => '0x' + (v >>> 0).toString(16).padStart(8, '0');
  return metric(name, hex(value), want === undefined || value === want, want === undefined ? '' : hex(want), want === undefined ? 'report' : 'hard');
}
/** Fold one runLap result into a fingerprint. */
const foldLap = (h, s) => [s.lapTime * 1e6, s.meanSpeed * 1e6, s.wall * 1e6, s.falls, s.clean, s.hard, s.hits, s.t1, s.t2, s.hops]
  .reduce((a, v) => hashStep(a, Math.round(v)), h);
const fmtVal = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toPrecision(4)) : String(v));

// ---------------------------------------------------------------------------------------------------------------
// Check registry. Order is the order of execution. `optIn` checks run only with their flag.
// ---------------------------------------------------------------------------------------------------------------
const CHECKS = [];
function register(name, run, opts = {}) { CHECKS.push({ name, run, optIn: opts.optIn || null }); }

// Shared context: the 120 catalog tracks are built once and shared by all checks.
const ctx = { flags: null, cache: new Map() };
export function shared(key, make) {
  if (!ctx.cache.has(key)) ctx.cache.set(key, make());
  return ctx.cache.get(key);
}


// ---------------------------------------------------------------------------------------------------------------
// The catalog, built once
// ---------------------------------------------------------------------------------------------------------------
const goldenPath = (v) => new URL(`./golden/catalog.v${v}.json`, import.meta.url), GOLDEN_PATH = goldenPath(GRAMMAR_VERSION);
const golden = () => shared('golden', () => JSON.parse(fs.readFileSync(GOLDEN_PATH, 'utf8')));
const catalogTracks = () => shared('tracks', () => {
  const g = golden();
  return buildCatalog(g.masterSeed).map((recipe) => ({ recipe, track: buildTrack(recipe) }));
});

// ---------------------------------------------------------------------------------------------------------------
// golden: rebuild the 120 catalog tracks and compare with the fixture (reference verify-golden.mjs), and the same 120
// recipes as versions 1, 2 and 3, which old share links and saved tracks still build
// ---------------------------------------------------------------------------------------------------------------
register('golden', () => {
  const g = golden(), OLD = [1, 2, 3];
  const lines = [];
  let viol = 0;
  const compare = (g, tracks) => { let match = 0, mismatch = 0; const byId = new Map(g.tracks.map((t) => [t.id, t])); for (const { recipe, track: tr } of tracks) {
    const e = byId.get(recipe.id);
    if (!e || tr.error) { mismatch++; lines.push(`MISSING/FAILED ${recipe.id}`); continue; }
    if ((e.chunkSequence || []).join(',') !== (recipe.chunkSequence || []).join(',')) { mismatch++; lines.push(`MISMATCH ${recipe.id} chunkSequence`); continue; }
    const got = {
      name: recipe.name, seed: recipe.seed, attempt: tr.attempt, length: Math.round(tr.length * 100) / 100,
      geometryHash: tr.geometryHash, attrHash: tr.attrHash, padHash: padHash(tr.pads), obstacleHash: obstacleHash(tr.obstacles), exactHash: tr.exactHash,
    };
    const v = validateFairness(tr);
    viol += v.length;
    for (const m of v) lines.push(`FAIRNESS ${recipe.id} ${m}`);
    let bad = null;
    for (const k of Object.keys(got)) if (got[k] !== e[k]) { bad = `${k} expected ${e[k]} got ${got[k]}`; break; }
    if (bad) { mismatch++; lines.push(`MISMATCH ${recipe.id} ${bad}`); } else match++;
  } return mismatch ? Math.min(match, 119) : match; };
  const match = compare(g, catalogTracks());
  const matchOld = OLD.map((v) => compare(JSON.parse(fs.readFileSync(goldenPath(v), 'utf8')), buildCatalog().map((r) => ({ ...r, v })).map((recipe) => ({ recipe, track: buildTrack(recipe) }))));
  return {
    summary: `${match} of ${g.tracks.length} tracks match on all nine fields, ${matchOld.join(', ')} as versions ${OLD.join(', ')}, ${viol} fairness violations`,
    metrics: [
      metric('tracks matching the fixture on nine fields', match, match === LIMITS.golden.matches, `${LIMITS.golden.matches} of 120`, 'hard', '120'),
      ...OLD.map((v, k) => metric(`  the same recipes as version ${v} (old links, saved tracks)`, matchOld[k], matchOld[k] === LIMITS.golden.matches, `${LIMITS.golden.matches} of 120`, 'hard', '120')),
      metric('validateFairness violations', viol, viol === LIMITS.golden.fairness, LIMITS.golden.fairness, 'hard', '0'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// frames: frame, chunk, pad and grid invariants, and surface continuity, on every catalog track
// ---------------------------------------------------------------------------------------------------------------
register('frames', () => {
  const L = LIMITS.frames, N = FRAME_COUNT;
  const tmp = new Vector3();
  let basis = 0, tExact = 0, arc = 0, wrapN = 1, wrapT = 1, nStep = 0, tStep = 0, chunkBad = 0, padBad = 0, gapBad = 0, gridBad = 0, surf = 0, switches = 0;
  const lines = [];
  const ang = (a, b) => Math.acos(Math.max(-1, Math.min(1, a.dot(b) / (a.length() * b.length())))) * 180 / Math.PI;
  for (const { recipe, track: tr } of catalogTracks()) {
    if (tr.error) { chunkBad++; continue; }
    const F = tr.frames;
    for (let i = 0; i < N; i++) {
      const f = F[i];
      basis = Math.max(basis, Math.abs(f.tangent.length() - 1), Math.abs(f.normal.length() - 1), Math.abs(f.binormal.length() - 1),
        Math.abs(f.tangent.dot(f.normal)), Math.abs(f.tangent.dot(f.binormal)), Math.abs(f.normal.dot(f.binormal)),
        tmp.crossVectors(f.tangent, f.normal).sub(f.binormal).length());
      if (f.t !== i / N) tExact++;
      arc = Math.max(arc, Math.abs(f.arcLength - f.t * tr.length));
      const g = F[(i + 1) % N];
      nStep = Math.max(nStep, ang(f.normal, g.normal)); tStep = Math.max(tStep, ang(f.tangent, g.tangent));
    }
    wrapN = Math.min(wrapN, F[N - 1].normal.dot(F[0].normal)); wrapT = Math.min(wrapT, F[N - 1].tangent.dot(F[0].tangent));
    const C = tr.chunks;
    let cOk = C.length > 0 && C[0].tStart === 0 && C[C.length - 1].tEnd === 1;
    for (let k = 0; k + 1 < C.length; k++) if (C[k].tEnd !== C[k + 1].tStart) cOk = false;
    if (!cOk) { chunkBad++; lines.push(`${recipe.id}: chunks not contiguous`); }
    for (const p of tr.pads) if (!(p.tStart >= 0 && p.tStart < p.tEnd && p.tEnd <= 1)) { padBad++; lines.push(`${recipe.id}: pad ${p.id}`); }
    const gapFrames = new Set();
    for (const gp of tr.gaps) {
      const a = Math.round(gp.tStart * N), b = Math.round(gp.tEnd * N);
      for (let i = a; i !== b; i = (i + 1) % N) gapFrames.add(i);
    }
    for (let i = 0; i < N; i++) if (F[i].isGap !== gapFrames.has(i)) { gapBad++; lines.push(`${recipe.id}: gap frame ${i}`); break; }
    if (tr.grid.length !== L.gridSlots) gridBad++;
    const st = surfaceSteps(tr);
    switches += st.switches;
    if (st.worst > surf) surf = st.worst;
    if (st.worst > L.surfaceStep) lines.push(`${recipe.id}: surface step ${st.worst.toFixed(5)} m at frame ${st.at}`);
  }
  return {
    summary: `120 tracks, ${switches} profile switches, largest surface step ${surf.toExponential(1)} m`,
    metrics: [
      metric('frame bases: unit, orthogonal, B = T x N (worst)', basis, basis <= L.basisEps, L.basisEps, 'hard', '4.4e-16'),
      metric('frames whose t is not i / 800', tExact, tExact === 0, 0),
      metric('arcLength - t * length (worst)', arc, arc <= L.arcEps, L.arcEps),
      metric('normal[799] . normal[0] (lowest)', wrapN, wrapN > L.wrapDot, `> ${L.wrapDot}`),
      metric('tangent[799] . tangent[0] (lowest)', wrapT, wrapT > L.wrapDot, `> ${L.wrapDot}`),
      metric('largest normal step (deg)', nStep, nStep <= L.normalStepDeg, L.normalStepDeg, 'hard', '21.7'),
      metric('largest tangent step (deg)', tStep, tStep <= L.tangentStepDeg, L.tangentStepDeg, 'hard', '11.1'),
      metric('tracks with chunks that are not contiguous', chunkBad, chunkBad === 0, 0),
      metric('pads outside 0 <= tStart < tEnd <= 1', padBad, padBad === 0, 0),
      metric('tracks whose gap frames differ from isGap', gapBad, gapBad === 0, 0),
      metric('tracks without 8 grid slots', gridBad, gridBad === 0, 0),
      metric('largest surface step at a frame (m)', surf, surf <= L.surfaceStep, L.surfaceStep, 'hard', '< 0.0001'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// rows: row thinning and row tracking on every catalog track (reference run-rows.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('rows', () => {
  const R = LIMITS.rows;
  const tracks = catalogTracks().map((x) => x.track).filter((t) => !t.error);
  const planned = tracks.reduce((a, tr) => a + prepRows(tr).length, 0);
  const lines = [];
  let bad = 0;
  const fail = (msg) => { bad++; if (lines.length < 40) lines.push('FAIL ' + msg); };
  const keptAt = [];
  let propTracks = 0;
  for (const F of R.floors) {
    let kept = 0, okTracks = 0;
    for (const tr of tracks) {
      const before = bad;
      const L = tr.length, all = prepRows(tr), rows = prepRows(tr, F), id = tr.recipe.id;
      kept += rows.length;
      const cyc = (a, b) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
      if (F <= MIN_SPACING + O.TIE_EPS && rows.length !== all.length) fail(`${id} F=${F}: ${rows.length} of ${all.length} rows at the canonical floor`);
      const byI = new Map(all.map((r) => [r.i, r]));
      for (const r of rows) { const p = byI.get(r.i); if (!p || p.defs.length !== r.defs.length || p.defs.some((d, k) => d !== r.defs[k])) fail(`${id} F=${F}: row at frame ${r.i} is not a planned row`); }
      if (F > MIN_SPACING + O.TIE_EPS) for (let a = 0; a < rows.length; a++) for (let b = a + 1; b < rows.length; b++) { const gp = cyc(rows[a].s, rows[b].s); if (gp < F - O.TIE_EPS) fail(`${id} F=${F}: rows ${rows[a].i} and ${rows[b].i} are ${gp.toFixed(2)} m apart`); }
      const again = prepRows({ ...tr, obstacles: rows.flatMap((r) => r.defs) }, F);
      if (again.length !== rows.length || again.some((r, k) => r.i !== rows[k].i)) fail(`${id} F=${F}: not idempotent`);
      const groups = new Map(), plannedG = new Map();
      for (const r of rows) { const f = tr.frames[r.i], c = tr.chunks[f.chunkIndex]; if (c.chunkId === 'gauntlet_weave' && !c.isReturn) { if (!groups.has(f.chunkIndex)) groups.set(f.chunkIndex, []); groups.get(f.chunkIndex).push(r); } }
      for (const r of all) { const f = tr.frames[r.i], c = tr.chunks[f.chunkIndex]; if (c.chunkId === 'gauntlet_weave' && !c.isReturn) plannedG.set(f.chunkIndex, (plannedG.get(f.chunkIndex) || 0) + 1); }
      for (const gr of groups.values()) if (gr.length === 2 && plannedG.get(tr.frames[gr[0].i].chunkIndex) > 2) {
        const side = (r) => Math.sign(r.defs.reduce((a, d) => a + d.lane, 0));
        if (!(side(gr[0]) !== 0 && side(gr[0]) === -side(gr[1]))) fail(`${id} F=${F}: gauntlet pair on the same side`);
      }
      const act = activeObstacles(tr, F);
      const want = rows.flatMap((r) => r.defs).sort((a, b) => a.id - b.id);
      if (act.length !== want.length || act.some((d, k) => d !== want[k])) fail(`${id} F=${F}: activeObstacles disagrees with prepRows`);
      if (bad === before) okTracks++;
    }
    keptAt.push(kept);
    if (okTracks === tracks.length) propTracks++;
  }
  let probes = 0, walked = 0, sameRowTwice = 0;
  for (const tr of tracks) {
    const L = tr.length, rows = prepRows(tr), tk = { rows, L }, NR = rows.length;
    for (const s of [-50, 0, 1, L / 3, L - 1, L, 2.4971 * L, -1.25 * L]) {
      probes++; const got = nextRowAfter(tk, s);
      let want = Infinity, wk = -1;
      for (let lap = Math.floor(s / L) - 1; lap <= Math.floor(s / L) + 1; lap++) rows.forEach((r, k) => { const u = lap * L + r.s; if (u > s && u < want) { want = u; wk = k; } });
      if (got.k !== wk || (NR ? Math.abs(got.s - want) > R.nextRowEps : got.s !== Infinity)) fail(`${tr.recipe.id}: nextRowAfter(${s}) = ${JSON.stringify(got)}, expected ${wk} at ${want}`);
    }
    for (const r of rows) if (r.W !== tr.frames[r.i].width || Math.abs(r.s - r.i * (L / tr.frames.length)) > 1e-12) fail(`${tr.recipe.id}: row fields at frame ${r.i}`);
    if (!NR) continue;
    let cur = nextRowAfter(tk, -1);
    for (let n = 0; n < R.walkLaps * NR; n++) {
      const lap = Math.floor(n / NR), k = n % NR; walked++;
      if (cur.k !== k || Math.abs(cur.s - (lap * L + rows[k].s)) > R.walkEps) { fail(`${tr.recipe.id}: walk step ${n} is row ${cur.k} at ${cur.s}`); break; }
      const nx = rowAfter(tk, cur.k, cur.s); if (!(nx.s > cur.s)) { fail(`${tr.recipe.id}: rowAfter does not advance`); break; }
      if (nextRowAfter(tk, cur.s).k === cur.k) sameRowTwice++;
      cur = nx;
    }
  }
  const keptOk = keptAt.every((k, i) => k === R.kept[i]);
  return {
    summary: `${planned} planned rows; kept ${keptAt.join(', ')} at ${R.floors.join(', ')} m; ${walked} tracking steps, nextRowAfter would repeat a row ${sameRowTwice} times`,
    metrics: [
      metric('planned rows over the catalog', planned, planned === R.planned, R.planned, 'hard', '1252'),
      metric('floors at which the five properties hold on 120 tracks', propTracks, propTracks === R.floors.length && bad === 0, `${R.floors.length} of ${R.floors.length}`, 'hard'),
      metric(`rows kept at ${R.floors.join(', ')} m`, keptAt.join(', '), keptOk, R.kept.join(', '), 'hard'),
      metric('nextRowAfter probes against brute force', probes, bad === 0, 'all agree', 'hard', '960'),
      metric('rowAfter walk steps (every row once per lap, in order)', walked, bad === 0, 'all in order', 'hard', '62600'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// laps: one car, one timed lap on every catalog track (lapSim.runLap, reference run-sim.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('laps', () => {
  const R = LIMITS.laps;
  const lines = [];
  const t = { n: 0, timeouts: 0, nonFinite: 0, falls: 0, clean: 0, hard: 0, wallTracks: 0, wall: 0, rows: 0, hits: 0, t1: 0, t2: 0, hops: 0, hopTracks: 0, hopAirMax: 0, hopHits: 0, laps: [], speeds: [] };
  let noHops = 0, noHopsBad = 0, print = 0x811c9dc5;
  catalogTracks().forEach(({ recipe, track: tr }, k) => {
    if (tr.error) { t.timeouts++; lines.push(`${recipe.id}: build failed`); return; }
    const s = runLap(tr);
    t.n++; print = foldLap(print, s);
    if (s.timeout) { t.timeouts++; lines.push(`${recipe.id}: timeout`); }
    if (s.nonFinite) { t.nonFinite++; lines.push(`${recipe.id}: non-finite state`); }
    t.falls += s.falls; t.clean += s.clean; t.hard += s.hard; t.rows += s.rows; t.hits += s.hits; t.t1 += s.t1; t.t2 += s.t2;
    if (s.wall > 0) { t.wallTracks++; t.wall += s.wall; lines.push(`${recipe.id}: wall ${s.wall.toFixed(2)} s`); }
    t.hops += s.hops; if (s.hops) t.hopTracks++; t.hopAirMax = Math.max(t.hopAirMax, s.hopAirMax); t.hopHits += s.hopHits;
    if (s.finished) { t.laps.push(s.lapTime); t.speeds.push(s.meanSpeed); }
    if (s.hits) lines.push(`${recipe.id}: ${s.hits} of ${s.rows} rows hit`);
    if (s.falls || s.hard) lines.push(`${recipe.id}: ${s.falls} falls, ${s.hard} hard landings`);
    if (ctx.flags.verbose) lines.push(`${recipe.id}: lap ${s.lapTime.toFixed(2)} s, ${s.meanSpeed.toFixed(1)} m/s, ${s.hops} hops, drifts t1 ${s.t1} t2 ${s.t2}`);
    if (k % R.noHopsEvery === 0) {
      const off = runLap(tr, { crestHops: false });
      noHops++;
      if (off.crestEvents) { noHopsBad++; lines.push(`${recipe.id}: ${off.crestEvents} crest events with crestHops off`); }
    }
  });
  const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  const lapMean = mean(t.laps), drifts = t.t1 + t.t2;
  const inBand = (v, [lo, hi]) => v >= lo && v <= hi;
  return {
    summary: `${t.n} tracks: mean lap ${lapMean.toFixed(1)} s at ${mean(t.speeds).toFixed(1)} m/s, ${t.hits} of ${t.rows} rows hit, ${t.hops} crest hops on ${t.hopTracks} tracks`,
    metrics: [
      printMetric('physics fingerprint of the 120 laps', print, 'laps'),
      metric('timeouts', t.timeouts, t.timeouts <= R.timeouts, R.timeouts, 'hard', '0'),
      metric('non-finite state', t.nonFinite, t.nonFinite <= R.nonFinite, R.nonFinite, 'hard', '0'),
      metric('falls', t.falls, t.falls <= R.falls, R.falls, 'soft', '0'),
      metric('clean landings', t.clean, t.clean >= R.cleanMin, `>= ${R.cleanMin}`, 'soft', '84'),
      metric('hard landings', t.hard, t.hard <= R.hardMax, `<= ${R.hardMax}`, 'soft', '0'),
      metric('tracks with wall contact', t.wallTracks, t.wallTracks <= R.wallTracksMax, `<= ${R.wallTracksMax}`, 'soft', '0'),
      metric('wall contact in total (s)', t.wall, t.wall <= R.wallSecondsMax, `<= ${R.wallSecondsMax}`, 'soft', '0'),
      metric(`obstacle rows hit (of ${t.rows})`, t.hits, t.hits <= R.hitsMax, `<= ${R.hitsMax}`, 'soft', '1 of 1252'),
      metric('mean lap time (s)', lapMean, inBand(lapMean, R.lapMean), R.lapMean.join(' to '), 'soft', '61.8'),
      metric('drift releases at tier 1 or 2', drifts, drifts >= R.driftMin, `>= ${R.driftMin}`, 'soft', '39'),
      metric('  of which tier 2', t.t2, t.t2 >= R.driftT2Min, `>= ${R.driftT2Min}`, 'soft', '39'),
      metric('crest hops', t.hops, inBand(t.hops, R.hops), R.hops.join(' to '), 'soft', '86'),
      metric('tracks with crest hops', t.hopTracks, inBand(t.hopTracks, R.hopTracks), R.hopTracks.join(' to '), 'soft', '46'),
      metric('longest crest hop (s)', t.hopAirMax, t.hopAirMax <= R.hopAirMax, `<= ${R.hopAirMax}`, 'soft', '0.85'),
      metric('obstacle hits in a hop or within 0.5 s of landing', t.hopHits, t.hopHits <= R.hopHits, R.hopHits, 'soft', '0'),
      metric(`crest events with crestHops off (${noHops} tracks)`, noHopsBad, noHopsBad === 0, 0, 'hard', '0'),
      metric('mean speed (m/s)', mean(t.speeds), true, '', 'report', '90.5'),
      metric('lap time range (s)', `${Math.min(...t.laps).toFixed(1)} to ${Math.max(...t.laps).toFixed(1)}`, true, '', 'report', '37.3 to 85.7'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// race-speed, race-fast: 8-car all-AI races on every 4th catalog track (07 sections 7.3 and 7.4)
// ---------------------------------------------------------------------------------------------------------------
function raceSample(mode, raceSeed, speedScale) {
  const R = LIMITS.race, lines = [], list = [];
  let print = 0x811c9dc5;
  catalogTracks().forEach(({ recipe, track: tr }, k) => {
    if (!ctx.flags.full && k % R.sampleEvery !== 0) return;
    if (tr.error) { lines.push(`${recipe.id}: build failed`); return; }
    const st = runRace(tr, { mode, laps: R.laps, aiCount: R.aiCount, aiSkill: R.aiSkill, raceSeed, speedScale });
    st.race = null;
    list.push(st); print = hashStep(print, st.hash);
    if (st.unfinished) lines.push(`${recipe.id}: ${st.unfinished} racers did not finish`);
    for (const v of st.violations) lines.push(v);
    if (ctx.flags.verbose) {
      lines.push(`${recipe.id}: winner lap ${st.winnerLap === null ? '-' : st.winnerLap.toFixed(2)} s, spread ${st.spread === null ? '-' : st.spread.toFixed(1)} s, ` +
        `${st.obstacleHits} of ${st.rowCrossings} rows hit, ${st.falls} falls, ${st.bumps} bumps, wall ${st.wall.toFixed(2)} s, top ${st.vMax.toFixed(1)} m/s`);
    }
  });
  const t = sumRaces(list), cl = Math.max(1, t.carLaps || 0);
  const mean = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
  t.cl = cl; t.winnerLap = mean(t.winnerLaps); t.spread = mean(t.spreads); t.hitPct = (100 * (t.obstacleHits || 0)) / Math.max(1, t.rowCrossings || 0);
  t.racersAll = list.length * (1 + R.aiCount);
  return { t, lines, tracks: list.length, print };
}
const inBand = (v, [lo, hi]) => v >= lo && v <= hi;
const raceSummary = (t, tracks) => `${tracks} tracks: winner lap ${t.winnerLap.toFixed(2)} s, ${t.unfinished} unfinished, ` +
  `${t.obstacleHits} of ${t.rowCrossings} rows hit (${t.hitPct.toFixed(2)}%), top ${t.vMax.toFixed(1)} m/s, ${(t.ms / t.steps).toFixed(3)} ms per step`;
const invariantMetric = (t) => metric('invariant violations (07 section 7.3, items 1 to 8)', t.violations.length, t.violations.length === 0, 0, 'hard', '0');

register('race-speed', () => {
  const R = LIMITS['race-speed'];
  const { t, lines, tracks, print } = raceSample('speed', R.raceSeed, 1);
  const cl = t.cl, hardPct = (100 * t.hardLandings) / Math.max(1, t.landings);
  return {
    summary: raceSummary(t, tracks),
    metrics: [
      invariantMetric(t),
      printMetric('physics fingerprint of the races', print, 'speed', !ctx.flags.full),
      metric(`racers that did not finish (of ${t.racersAll})`, t.unfinished, t.unfinished <= R.unfinished, R.unfinished, 'hard', '0'),
      metric('falls (wreck gap or abyss)', t.falls, t.falls <= R.falls, `<= ${R.falls}`, 'soft', '0'),
      metric('stuck respawns (wreck manual)', t.stuck, t.stuck <= R.stuck, R.stuck, 'soft', '0'),
      metric(`hard landings (% of ${t.landings})`, hardPct, hardPct <= R.hardLandingPct, `<= ${R.hardLandingPct}%`, 'soft', '0'),
      metric('wall contact per car-lap (s)', t.wall / cl, t.wall / cl <= R.wallPerCarLap, `<= ${R.wallPerCarLap}`, 'soft', '0.00'),
      metric('bumps per car-lap', t.bumps / cl, t.bumps / cl <= R.bumpsPerCarLap, `<= ${R.bumpsPerCarLap}`, 'soft', '1.24'),
      metric(`obstacle hits (% of ${t.rowCrossings} row crossings)`, t.hitPct, t.hitPct <= R.obstacleHitPct, `<= ${R.obstacleHitPct}%`, 'soft', '11 of 4928'),
      metric('highest speed (m/s)', t.vMax, t.vMax <= R.vMax, `<= ${R.vMax}`, 'soft', '137.0'),
      metric("winner's mean lap (s)", t.winnerLap, inBand(t.winnerLap, R.winnerLap), R.winnerLap.join(' to '), 'soft', '57.3'),
      metric('Overdrive per car-lap (s)', t.overdrive / cl, t.overdrive / cl >= R.overdriveMin, `>= ${R.overdriveMin}`, 'soft', '13.4'),
      metric('boost pads per car-lap', t.boostPads / cl, t.boostPads / cl >= R.boostPadsMin, `>= ${R.boostPadsMin}`, 'soft', '1.79'),
      metric('crest hops per car-lap', t.hops / cl, inBand(t.hops / cl, R.hops), R.hops.join(' to '), 'soft', '0.62'),
      metric('mean Flow multiplier', t.flowSum / Math.max(1, t.flowSamples), true, '', 'report'),
      metric('Limp entries per car-lap', t.limps / cl, true, '', 'report'),
      metric('finish spread, mean (s)', t.spread, true, '', 'report'),
      metric('running-order changes', t.orderChanges, true, '', 'report'),
      metric('near misses per car-lap', t.nearMisses / cl, true, '', 'report'),
      metric('slingshots per car-lap', (t.counts['boost:slingshot'] || 0) / cl, (t.counts['boost:slingshot'] || 0) / cl <= R.slingshotsPerCarLap, `<= ${R.slingshotsPerCarLap}`, 'soft'),
      metric('milliseconds per step (8 racers)', t.ms / t.steps, true, '', 'report', '< 0.25 on a laptop'),
    ],
    lines,
  };
});

register('race-combat', () => {
  const R = LIMITS['race-combat'];
  const { t, lines, tracks, print } = raceSample('combat', R.raceSeed, 1);
  const cl = t.cl, hardPct = (100 * t.hardLandings) / Math.max(1, t.landings);
  const fired = (w) => t.fired[w] || 0;
  const weaponsLow = ['PLASMA_BOLT', 'SEEKER_MISSILE', 'SHOCK_MINE', 'AEGIS_SHIELD'].filter((w) => fired(w) < R.firedMin);
  const shots = fired('PLASMA_BOLT') + fired('SEEKER_MISSILE');
  return {
    summary: `${raceSummary(t, tracks)}; fired ${JSON.stringify(t.fired)}, ${t.weaponHits} weapon hits, ${t.projectileBlocks} shots stopped by obstacles`,
    metrics: [
      invariantMetric(t),
      printMetric('physics fingerprint of the races', print, 'combat', !ctx.flags.full),
      metric(`racers that did not finish (of ${t.racersAll})`, t.unfinished, t.unfinished <= R.unfinished, `<= ${R.unfinished}`, 'soft', ''),
      metric('weapons fired fewer than 30 times', weaponsLow.length ? weaponsLow.join(' ') : 'none', weaponsLow.length === 0, `each >= ${R.firedMin}`, 'soft'),
      metric('hits by weapons', t.weaponHits, t.weaponHits >= R.weaponHitsMin, `>= ${R.weaponHitsMin}`, 'soft'),
      metric('shield blocks', t.shieldBlocks, t.shieldBlocks >= R.shieldBlocksMin, `>= ${R.shieldBlocksMin}`, 'soft'),
      metric('falls (wreck gap or abyss)', t.falls, t.falls <= R.falls, `<= ${R.falls}`, 'soft'),
      metric('stuck respawns (wreck manual)', t.stuck, t.stuck <= R.stuck, R.stuck, 'soft'),
      metric(`hard landings (% of ${t.landings})`, hardPct, hardPct <= R.hardLandingPct, `<= ${R.hardLandingPct}%`, 'soft'),
      metric('wall contact per car-lap (s)', t.wall / cl, t.wall / cl <= R.wallPerCarLap, `<= ${R.wallPerCarLap}`, 'soft'),
      metric('bumps per car-lap', t.bumps / cl, t.bumps / cl <= R.bumpsPerCarLap, `<= ${R.bumpsPerCarLap}`, 'soft'),
      metric(`obstacle hits (% of ${t.rowCrossings} row crossings)`, t.hitPct, t.hitPct <= R.obstacleHitPct, `<= ${R.obstacleHitPct}%`, 'soft'),
      metric("winner's mean lap (s)", t.winnerLap, inBand(t.winnerLap, R.winnerLap), R.winnerLap.join(' to '), 'soft'),
      metric('wrecks by limp_hit per car-lap', t.limpHitWrecks / cl, true, '', 'report'),
      metric('weapons absorbed', t.absorbs, true, '', 'report'),
      metric('pickups per car-lap', t.pickups / cl, true, '', 'report'),
      metric('shots stopped by obstacles (share of bolts and seekers)', `${t.projectileBlocks} of ${shots} (${((100 * t.projectileBlocks) / Math.max(1, shots)).toFixed(1)}%)`, true, '', 'report'),
      metric('Limp entries per car-lap', t.limps / cl, true, '', 'report'),
      metric('milliseconds per step (8 racers)', t.ms / t.steps, true, '', 'report'),
    ],
    lines,
  };
});

register('race-fast', () => {
  const R = LIMITS['race-fast'];
  const scale = ctx.flags.speedScale ?? R.speedScale, std = scale === R.speedScale;
  const cls = std ? 'soft' : 'report';
  const { t, lines, tracks, print } = raceSample('speed', R.raceSeed, scale);
  const cl = t.cl;
  const rowsWant = ctx.flags.full ? [LIMITS.rows.kept[2], LIMITS.rows.placed] : R.rowsActive;
  return {
    summary: `speedScale ${scale}, ${raceSummary(t, tracks)}`,
    metrics: [
      invariantMetric(t),
      printMetric('physics fingerprint of the races', print, 'fast', !ctx.flags.full && std),
      metric(`racers that did not finish (of ${t.racersAll})`, t.unfinished, t.unfinished <= R.unfinished, R.unfinished, 'hard', '0'),
      metric('rows active over the sample', `${t.rowsActive} of ${t.rowsAll}`, t.rowsActive === rowsWant[0] && t.rowsAll === rowsWant[1], `${rowsWant[0]} of ${rowsWant[1]}`, std ? 'hard' : 'report', '280 of 308'),
      metric('falls (wreck gap or abyss)', t.falls, t.falls <= R.falls, `<= ${R.falls}`, cls, '0'),
      metric('wall contact per car-lap (s)', t.wall / cl, t.wall / cl <= R.wallPerCarLap, `<= ${R.wallPerCarLap}`, cls, '0.02'),
      metric(`obstacle hits (% of ${t.rowCrossings} row crossings)`, t.hitPct, t.hitPct <= R.obstacleHitPct, `<= ${R.obstacleHitPct}%`, cls, '18 of 4484'),
      metric('highest speed (m/s)', t.vMax, t.vMax <= R.vMax, `<= ${R.vMax}`, cls, '165.8'),
      metric("winner's mean lap (s)", t.winnerLap, inBand(t.winnerLap, R.winnerLap), R.winnerLap.join(' to '), cls, '51.5'),
      metric('milliseconds per step (8 racers)', t.ms / t.steps, true, '', 'report'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// determinism: same seeds give the same race hash, another raceSeed another (07 section 7.3)
// ---------------------------------------------------------------------------------------------------------------
register('determinism', () => {
  const R = LIMITS.determinism, tracks = catalogTracks(), lines = [];
  let same = 0, differ = 0, n = 0;
  for (const k of R.tracks) for (const mode of R.modes) {
    const { recipe, track: tr } = tracks[k];
    const opts = { mode, laps: LIMITS.race.laps, aiCount: LIMITS.race.aiCount, aiSkill: LIMITS.race.aiSkill };
    const a = runRace(tr, { ...opts, raceSeed: R.raceSeed }), b = runRace(tr, { ...opts, raceSeed: R.raceSeed });
    const c = runRace(tr, { ...opts, raceSeed: R.raceSeed + 1 });
    n++;
    if (a.hash === b.hash) same++;
    if (c.hash !== a.hash) differ++;
    lines.push(`${recipe.id} ${mode}: ${a.hash.toString(16)} ${b.hash.toString(16)}, raceSeed + 1: ${c.hash.toString(16)}`);
  }
  return {
    summary: `${R.tracks.length} tracks x ${R.modes.length} modes: ${same} identical reruns, ${differ} distinct with raceSeed + 1`,
    metrics: [
      metric('same seeds give the same raceHash', `${same} of ${n}`, same === n, `${n} of ${n}`, 'hard'),
      metric('raceSeed + 1 gives another raceHash', `${differ} of ${n}`, differ === n, `${n} of ${n}`, 'hard'),
    ],
    lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// road: the road mesh mathematics (Stage 2 prompt 8.3; ports reference run-road.mjs, run-closed.mjs, run-cell.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('road', () => {
  const R = LIMITS.road, acc = createRoadAccumulator();
  catalogTracks().forEach(({ recipe, track: tr }, k) => {
    if (!ctx.flags.full && k % R.sampleEvery !== 0) return;
    if (tr.error) { acc.nan++; acc.lines.push(`${recipe.id}: build failed`); return; }
    measureTrack(recipe.id, tr, acc);
  });
  const n = Math.max(1, acc.tracks), f4 = (v) => v.toFixed(4);
  const residMax = Math.max(0, ...Object.values(acc.resid));
  const residText = ['open', 'switch', 'split', 'halfpipe', 'tunnel'].filter((key) => key in acc.resid).map((key) => `${key} ${f4(acc.resid[key])}`).join(', ');
  const vo = acc.vo, has = (key) => vo[key][0] <= vo[key][1];
  const voSplit = has('split') ? Math.max(Math.abs(vo.split[0]), Math.abs(vo.split[1])) : 0;
  // halfpipe and tunnel: the limit holds for visualOffset and for the drawn deck's measured height above the surface
  // (run-cell's raw deviation, which is what the reference column 0.1411 / 0.1011 reports)
  const up = (key) => Math.max(has(key) ? vo[key][1] : 0, acc.raw[key] ?? 0);
  const voOk = (!has('open') || (vo.open[0] >= R.voOpen[0] - 1e-12 && vo.open[1] <= R.voOpen[1]))
    && voSplit === 0 && up('halfpipe') <= R.voHalfpipe && up('tunnel') <= R.voTunnel;
  const voText = ROAD_TYPES.filter(has).map((key) => `${key} ${f4(vo[key][0])} … ${f4(vo[key][1])}`).join(', ') +
    `; deck above surface: halfpipe ${f4(acc.raw.halfpipe ?? 0)}, tunnel ${f4(acc.raw.tunnel ?? 0)}`;
  for (const [key, where] of Object.entries(acc.residWorst)) acc.lines.push(`worst residual ${key}: ${where}`);
  const T = acc.tris, TL = R.tris;
  return {
    summary: `${acc.tracks} tracks: rings max ${acc.rings.max} mean ${Math.round(acc.rings.sum / n)}, conformance ${acc.maxConform.toExponential(2)} m, ` +
      `residual ${f4(residMax)} m, ${acc.openEdges} open hull edges, ${acc.lips} lips for ${acc.gaps} gaps`,
    metrics: [
      metric('non-finite numbers in rings and buffers', acc.nan, acc.nan === R.nonFinite, R.nonFinite, 'hard', '0'),
      metric('deck conformance (m)', acc.maxConform, acc.maxConform <= R.conform, `<= ${R.conform}`, 'hard', '0.000136'),
      metric(`residual in the deck triangles (m): ${residText}`, residMax, residMax <= R.residual, `<= ${R.residual}`, 'hard', 'open 0.0268, switch 0.0139, split 0.0064, halfpipe 0.0233, tunnel 0.0195'),
      metric('normals of deck, trim, median, caps off unit length', acc.badNormal, acc.badNormal === R.badNormal, R.badNormal, 'hard', '0'),
      metric('triangles whose face normal opposes their vertex normals', acc.badWinding, acc.badWinding === R.badWinding, R.badWinding, 'hard', '0'),
      metric('indices out of range', acc.badIndex, acc.badIndex === R.badIndex, R.badIndex, 'hard', '0'),
      metric(`hull edges not shared by exactly two triangles (worst ${acc.openWorstId || '-'})`, acc.openEdges, acc.openEdges === R.openEdges, R.openEdges, 'hard', '0'),
      metric('hull crossing the deck in a ring plane', acc.hullCross, acc.hullCross === R.hullCross, R.hullCross, 'hard', '0'),
      metric('smallest hull clearance from the deck (m)', acc.hullMinClear, acc.hullMinClear >= R.hullClear, `>= ${R.hullClear}`, 'hard', '0.461'),
      metric(`gap caps: tracks without 2 lips per gap (${acc.lips} lips, ${acc.gaps} gaps)`, acc.lipsBad, acc.lipsBad === 0, 0, 'hard', '168 lips for 84 gaps'),
      metric('gap cap area against outline area (relative)', acc.capAreaErr, acc.capAreaErr <= R.capAreaErr, `<= ${R.capAreaErr}`, 'hard', '1.1e-16'),
      metric(`rings per track, max (mean ${Math.round(acc.rings.sum / n)})`, acc.rings.max, acc.rings.max <= R.rings, `<= ${R.rings}`, 'hard', 'max 2246, mean 1846'),
      metric('deck triangles per track, max', T.deck, T.deck <= TL.deck, `<= ${TL.deck}`, 'hard', '53592'),
      metric('trim triangles per track, max', T.trim, T.trim <= TL.trim, `<= ${TL.trim}`, 'hard', '49300'),
      metric('canopy triangles per track, max', T.canopy, T.canopy <= TL.canopy, `<= ${TL.canopy}`, 'hard', '15936'),
      metric('median triangles per track, max', T.median, T.median <= TL.median, `<= ${TL.median}`, 'hard', '5520'),
      metric(`static paint triangles per track, max (${acc.paintItems} items, ${acc.paintTris} triangles in all)`, T.paint, T.paint <= TL.paint, `<= ${TL.paint}`, 'hard', '2228 (2489 items, 153936 in all)'),
      metric(`visualOffset (m): ${voText}`, voOk ? 'in range' : 'OUT', voOk, 'open [-0.12, 0], split 0, halfpipe <= 0.145, tunnel <= 0.105', 'hard', '-0.12 … 0; 0; 0.1411; 0.1011'),
      metric('fork cap triangles (total)', acc.forkCaps, true, '', 'report', '190 on 120'),
      metric('canopy runs (total)', acc.canopyRuns, true, '', 'report', '30 on 120'),
      metric('build ms per track: rings + buffers', `${(acc.msRings / n).toFixed(1)} + ${(acc.msBuffers / n).toFixed(1)}`, true, '', 'report', '3.1 + 10.5'),
    ],
    lines: acc.lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// art: what stands on and beside the road (Stage 2 prompt 8.3; ports reference run-obstacles.mjs, run-landmarks.mjs, run-plan.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('art', () => {
  const R = LIMITS.art, acc = createArtAccumulator();
  for (const { recipe, track: tr } of catalogTracks()) {
    if (tr.error) { acc.lines.push(`${recipe.id}: build failed`); continue; }
    acc.tracks++;
    measureObstacles(recipe.id, tr, acc);
    measureLandmarks(recipe.id, tr, acc);
    measureSigns(recipe.id, tr, acc);
    // each track with its own theme's kit; --full: with all four (any look can be shown on any track)
    const kits = ctx.flags.full ? THEME_IDS.map((id) => THEME_DEFS[id].scenery) : [THEME_DEFS[recipe.themeId].scenery];
    for (const kit of kits) measureScenery(recipe.id, tr, kit, acc);
  }
  const reach = worstBeaconReach();
  if (Object.keys(acc.bad).length) acc.lines.push(`failures by kind: ${JSON.stringify(acc.bad)}`);
  const kinds = Object.entries(acc.kinds).map(([k, v]) => `${k} ${v}`).join(', ');
  return {
    summary: `${acc.tracks} tracks: ${acc.obstacles} obstacles, ${acc.samples} poses, ${acc.hitMismatch} HIT mismatches, ${acc.intrusion} intrusions; ` +
      `${acc.lmParts} landmark parts, ${acc.turn + acc.fork} boards, ${acc.props.sum} props in ${acc.sceneryRuns} scenery runs`,
    metrics: [
      metric(`obstacle poses whose HIT parts differ from blockedIntervals (of ${acc.samples})`, acc.hitMismatch, acc.hitMismatch === R.hitMismatch, R.hitMismatch, 'hard', '0 of 181056'),
      metric('parts below 2.0 m inside the road and outside a blocked interval', acc.intrusion, acc.intrusion === R.intrusion, R.intrusion, 'hard', '0'),
      metric(`part counts above PARTS_PER_KIND (most parts on one obstacle ${acc.maxParts})`, acc.overCount, acc.overCount === R.overCount, R.overCount, 'hard', '0; 9'),
      metric('obstacle paint items per track, max', acc.paintItemsMax, acc.paintItemsMax <= R.paintItems, `<= ${R.paintItems}`, 'hard', '16'),
      metric('obstacle paint triangles per track, max', acc.paintTrisMax, acc.paintTrisMax <= R.paintTris, `<= ${R.paintTris}`, 'hard', '496'),
      metric('bad obstacle paint items', acc.paintBad, acc.paintBad === R.paintBad, R.paintBad, 'hard', '0'),
      metric(`beaconReach, largest of the nine kinds (${reach.kind}), m`, reach.reach, reach.reach < R.beaconReach, `< ${R.beaconReach}`, 'hard', '28.1 to 29.6'),
      metric('landmark bases not unit and right-handed, or not finite', acc.badBasis, acc.badBasis === R.badBasis, R.badBasis, 'hard', '0'),
      metric('landmark parts per track, max', acc.lmPartsMax, acc.lmPartsMax <= R.lmParts, `<= ${R.lmParts}`, 'hard', '119'),
      metric('hoops per track, max', acc.hoopsMax, acc.hoopsMax <= R.hoops, `<= ${R.hoops}`, 'hard', '34'),
      metric('boards on a frame that is not open, railed and solid', acc.badBoard, acc.badBoard === R.badBoard, R.badBoard, 'hard', '0'),
      metric('turn boards per track, max', acc.turnMax, acc.turnMax <= R.turnBoards, `<= ${R.turnBoards}`, 'hard', '19'),
      metric('fork boards per track, max', acc.forkMax, acc.forkMax <= R.forkBoards, `<= ${R.forkBoards}`, 'hard', '4'),
      metric(`scenery: lower densities are the density 1 plan filtered by rank (runs)`, `${acc.subset} of ${acc.sceneryRuns}`, acc.subset === acc.sceneryRuns, 'every run', 'hard', '480 of 480 (--full)'),
      metric('scenery: smallest gap between a prop sphere and a road edge, all 800 frames (m)', acc.propGap, acc.propGap >= R.propGap, `>= ${R.propGap}`, 'hard', '44.0'),
      metric(`scenery props per track at density 1, max (mean ${Math.round(acc.props.sum / Math.max(1, acc.sceneryRuns))}, min ${acc.props.min})`, acc.props.max, acc.props.max <= R.props, `<= ${R.props}`, 'hard', 'max 258, mean 182, min 110'),
      metric(`obstacles (total): ${kinds}`, acc.obstacles, true, '', 'report', '1886'),
      metric('instances needed on the busiest track [BOX, PRISM, WALL]', acc.perGeoMax.join(', '), true, '', 'report', '97, 76, 22'),
      metric('beacons of anchors (total)', `${acc.beacons} of ${acc.anchors}`, true, '', 'report', '637 of 637'),
      metric('hoops, gantries, masts, dropped parts (total)', `${acc.hoops}, ${acc.gantries}, ${acc.masts}, ${acc.dropped}`, true, '', 'report', '1266, 204, 120, 0'),
      metric(`turn boards (sharp), fork boards (total; ${acc.noTurn} tracks without a turn board)`, `${acc.turn} (${acc.sharp}), ${acc.fork}`, true, '', 'report', '948 (185), 176'),
    ],
    lines: acc.lines,
  };
});

// ---------------------------------------------------------------------------------------------------------------
// garage, cars, balance (--balance): the Stage 3 part table (scripts/lib/garageChecks.mjs) and the car geometry
// (scripts/lib/carChecks.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('garage', () => garageCheck({ tracks: catalogTracks(), limits: LIMITS.garage, metric }));
register('cars', () => carsCheck({ limits: LIMITS.cars, metric }));
register('jets', () => jetsCheck({ tracks: catalogTracks(), limits: LIMITS.jets, metric, print: printMetric, flags: ctx.flags }));
register('meta', () => metaCheck({ tracks: catalogTracks(), limits: LIMITS.meta, metric, flags: ctx.flags }));
register('seams', () => seamsCheck({ tracks: catalogTracks(), limits: LIMITS.seams, metric }));
register('feel', () => feelCheck({ tracks: catalogTracks(), limits: LIMITS.feel, metric, flags: ctx.flags }));
register('impact', () => impactCheck({ tracks: catalogTracks(), limits: LIMITS.impact, metric }));
register('rivals', () => rivalsCheck({ tracks: catalogTracks(), limits: LIMITS.rivals, metric }));
register('balance', () => balanceCheck({ tracks: catalogTracks(), limits: LIMITS.balance, metric }), { optIn: 'balance' });

// ---------------------------------------------------------------------------------------------------------------
// accept (--accept): 480 recipes outside the catalog (reference run-accept.mjs)
// ---------------------------------------------------------------------------------------------------------------
register('accept', () => {
  const t0 = process.hrtime.bigint();
  const fails = {};
  let ok = 0, total = 0, attSum = 0, worst = 0;
  const lines = [];
  for (let tier = 0; tier < 4; tier++) for (let th = 0; th < 4; th++) for (let k = 0; k < 30; k++) {
    const recipe = { v: 1, id: 'x', name: 'x', themeId: THEME_IDS[th], tier, seed: (0x5117 ^ (tier * 7919 + th * 104729 + k * 1299709)) >>> 0, chunkSequence: null, source: 'random' };
    total++;
    const tr = buildTrack(recipe, (a, r) => { if (r !== 'ok') fails[r] = (fails[r] || 0) + 1; });
    if (tr.error) { lines.push(`FAILED seed ${recipe.seed} ${JSON.stringify(tr.reasons)}`); continue; }
    ok++; attSum += tr.attempt + 1; worst = Math.max(worst, tr.attempt + 1);
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / total;
  return {
    summary: `built ${ok}/${total}, failed attempts by reason ${JSON.stringify(fails)}`,
    metrics: [
      metric('recipes built', ok, ok === LIMITS.accept.built, `${LIMITS.accept.built} of 480`, 'hard', '480'),
      metric('mean attempts', attSum / Math.max(1, ok), true, '', 'report', '2.37'),
      metric('worst attempts', worst, true, '', 'report', '12'),
      metric('ms per track', ms, true, '', 'report', '60'),
    ],
    lines,
  };
}, { optIn: 'accept' });

// ---------------------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------------------
async function main() {
  const flags = parseFlags(process.argv.slice(2));
  ctx.flags = flags;
  let ran = 0, failed = 0;
  for (const c of CHECKS) {
    if (flags.only && !flags.only.has(c.name)) continue;
    if (!flags.only && c.optIn && !flags[c.optIn]) continue;
    const t0 = process.hrtime.bigint();
    let res;
    try { res = await c.run(ctx); } catch (err) {
      res = { summary: `threw: ${err && err.stack ? err.stack : err}`, metrics: [metric('no exception', 'threw', false, 'none')] };
    }
    const secs = Number(process.hrtime.bigint() - t0) / 1e9;
    const ok = res.metrics.every((m) => m.ok);
    ran++; if (!ok) failed++;
    console.log(`${c.name.padEnd(12)} ${ok ? 'PASS' : 'FAIL'}  ${res.summary}  (${secs.toFixed(1)} s)`);
    for (const m of res.metrics) {
      console.log(`    ${m.ok ? ' ' : '!'} ${m.name.padEnd(58)} ${fmtVal(m.value).padStart(12)}  limit ${String(m.limit).padEnd(16)} ${m.cls.padEnd(6)} ${m.ref ? 'ref ' + m.ref : ''}`);
    }
    if (res.lines && flags.verbose) for (const l of res.lines) console.log('      ' + l);
  }
  console.log(`validate: ${ran} checks, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main();
