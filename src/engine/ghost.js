// src/engine/ghost.js — the best-lap ghost (plan 06 section 6.7; 01 item D5).
//
// Recording: race.js calls ghostStep(race) at step 11 of every step. On the step the player crosses the line the lap's
// samples become race.ghost.lastLap ({ lapTime, n, t0, samples }); every 6th step while the player is on lap 1 or later
// and not finished, one sample is appended. main.js stores lastLap (storeGhostLap) when it is the best lap of the track.
// Recording never allocates: two fixed buffers of 180 s swap at each line crossing.
//
// Playback: with config.ghostEnabled and a stored ghost, race.ghost.state is a RacerState with isGhost and id 8. It is
// not in race.racers, never collides and is never ranked. It is posed every step from the player's lap time, so it
// always shows "the best lap, starting now".
//
// Sample format: seven unsigned 16-bit values per sample, little-endian, base64 (06 section 6.7).
import { STORAGE_KEYS, RACER_COUNT, createRacerState, deltaT, racerHeading, wrap01 } from '../contracts.js';

export const GHOST_HZ = 20;
export const GHOST_EVERY = 6;                  // steps per sample at 120 Hz
export const GHOST_FIELDS = 7;
export const GHOST_MAX_LAP = 180;              // s: a longer lap is not recorded
export const GHOST_ID = RACER_COUNT;           // 8
const CAP = GHOST_MAX_LAP * GHOST_HZ;          // samples in a buffer

const u16 = (v) => (v < 0 ? 0 : v > 65535 ? 65535 : v);

// ------------------------------------------------------------------------------------------------ samples
/**
 * Flags: bit 0 airborne, 1 drifting, 2 boosting, 3 Overdrive, 4-5 drift tier, 6 Limp Mode, 8-10 Flow multiplier,
 * 11-15 a jet's roll in 32 steps of 11.25 degrees (bank and barrel roll together; 0 for a car, as before Stage 4).
 */
export function packFlags(r) {
  const roll = r.vehicleType === 'jet' ? (Math.round((r.roll / TWO_PI) * ROLL_STEPS) % ROLL_STEPS + ROLL_STEPS) % ROLL_STEPS : 0;
  return (r.isAirborne ? 1 : 0) | (r.driftDir !== 0 ? 2 : 0) | (r.boostTimer > 0 ? 4 : 0) | (r.isOverdrive ? 8 : 0)
    | ((r.driftTier & 3) << 4) | (r.isLimpMode ? 64 : 0) | ((r.flowMultiplier & 7) << 8) | (roll << 11);
}
const TWO_PI = Math.PI * 2, ROLL_STEPS = 32;
/** The roll of a flags word, -pi ... pi. */
export function flagsRoll(flags) { const k = (flags >> 11) & 31; return ((k > 16 ? k - ROLL_STEPS : k) / ROLL_STEPS) * TWO_PI; }

/** Write sample k of `buf` from a RacerState. */
export function writeSample(buf, k, r) {
  const o = k * GHOST_FIELDS;
  buf[o] = u16(Math.round(r.t * 65535));
  buf[o + 1] = u16(Math.round(r.x * 100) + 32768);
  buf[o + 2] = u16(Math.round(r.y * 100) + 32768);
  buf[o + 3] = u16(Math.round(racerHeading(r) * 10000) + 32768);
  buf[o + 4] = u16(Math.round(r.pitch * 10000) + 32768);
  buf[o + 5] = u16(Math.round(r.speed * 100));
  buf[o + 6] = packFlags(r);
}

/** Read sample k of `buf` into out: { t, x, y, heading, pitch, speed, flags }. */
export function readSample(buf, k, out) {
  const o = k * GHOST_FIELDS;
  out.t = buf[o] / 65535;
  out.x = (buf[o + 1] - 32768) / 100;
  out.y = (buf[o + 2] - 32768) / 100;
  out.heading = (buf[o + 3] - 32768) / 10000;
  out.pitch = (buf[o + 4] - 32768) / 10000;
  out.speed = buf[o + 5] / 100;
  out.flags = buf[o + 6];
  return out;
}

/** The first n samples of `buf` as base64 of little-endian 16-bit values. */
export function encodeSamples(buf, n) {
  const count = n * GHOST_FIELDS, bytes = new Uint8Array(count * 2), dv = new DataView(bytes.buffer);
  for (let i = 0; i < count; i++) dv.setUint16(2 * i, buf[i], true);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Inverse of encodeSamples: a Uint16Array of n · 7 values, or null for text that is not such data. */
export function decodeSamples(data) {
  let s;
  try { s = atob(data); } catch { return null; }
  if (s.length % (2 * GHOST_FIELDS) !== 0) return null;
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  const dv = new DataView(bytes.buffer), out = new Uint16Array(s.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = dv.getUint16(2 * i, true);
  return out;
}

// ------------------------------------------------------------------------------------------------ stored ghosts
/**
 * The stored form of a recorded lap: { v, key, lapTime, hz, n, t0, data, loadout? }. `loadout` (contract set 4) is the
 * build the lap was driven with; a record without it is an older ghost and plays with the player's current build.
 */
export function ghostRecord(key, lap) {
  const record = { v: 1, key, lapTime: lap.lapTime, hz: GHOST_HZ, n: lap.n, t0: lap.t0, data: encodeSamples(lap.samples, lap.n) };
  if (lap.loadout) record.loadout = lap.loadout;
  return record;
}

/** Whether a finished lap may replace `stored` (a stored ghost or null): faster, and no longer than 180 s. */
export function isBetterLap(stored, lap) {
  if (!lap || !(lap.lapTime > 0) || lap.lapTime > GHOST_MAX_LAP || lap.n < 2) return false;
  return !stored || !(stored.lapTime <= lap.lapTime);
}

/** Load the ghost of a track, or null. The record is checked against its own n before it is played. */
export function loadGhost(storage, key) {
  const g = storage.get(STORAGE_KEYS.ghostPrefix + key, null);
  if (!g || g.key !== key || g.hz !== GHOST_HZ || !(g.n >= 2) || typeof g.data !== 'string') return null;
  return g;
}

/**
 * Store a finished lap as the track's ghost when it beats the stored one (06 section 6.7, "Recording"), keep the ghost
 * index to the 20 most recent keys and remove the evicted ghosts. Returns true when the ghost was replaced.
 */
export function storeGhostLap(storage, key, lap, keep = GHOST_KEEP) {
  if (!isBetterLap(loadGhost(storage, key), lap)) return false;
  storage.set(STORAGE_KEYS.ghostPrefix + key, ghostRecord(key, lap));
  touchGhostIndex(storage, key, keep);
  return true;
}

export const GHOST_KEEP = 20;
/** Move `key` to the front of the ghost index (most recently used first) and remove the ghosts beyond `keep` keys. */
export function touchGhostIndex(storage, key, keep = GHOST_KEEP) {
  const idx = storage.get(STORAGE_KEYS.ghostIndex, null);
  const order = [key, ...((idx && Array.isArray(idx.order)) ? idx.order : []).filter((k) => k !== key)];
  for (const k of order.slice(keep)) storage.remove(STORAGE_KEYS.ghostPrefix + k);
  storage.set(STORAGE_KEYS.ghostIndex, { v: 1, order: order.slice(0, keep) });
}

// ------------------------------------------------------------------------------------------------ playback
/** A player for a stored ghost, or null when its data does not decode to n samples. */
export function createGhostPlayer(record) {
  if (!record) return null;
  const samples = decodeSamples(record.data);
  if (!samples || samples.length !== record.n * GHOST_FIELDS) return null;
  const a = { t: 0, x: 0, y: 0, heading: 0, pitch: 0, speed: 0, flags: 0, roll: 0 }, b = { ...a };
  return {
    lapTime: record.lapTime, n: record.n, t0: record.t0, samples,
    /** Pose at lap time tau into out; false when tau is outside the recording. */
    pose(tau, out) {
      const q = (tau - record.t0) * GHOST_HZ, i = Math.floor(q), g = q - i;
      if (!(i >= 0) || i + 1 >= record.n) return false;
      readSample(samples, i, a); readSample(samples, i + 1, b);
      out.t = wrap01(a.t + deltaT(a.t, b.t) * g);
      out.x = a.x + (b.x - a.x) * g; out.y = a.y + (b.y - a.y) * g;
      let dh = b.heading - a.heading; dh -= TWO_PI * Math.round(dh / TWO_PI);      // the short way round too: a car that spun
      out.heading = a.heading + dh * g; out.pitch = a.pitch + (b.pitch - a.pitch) * g;
      out.speed = a.speed + (b.speed - a.speed) * g;
      out.flags = a.flags;
      const ra = flagsRoll(a.flags); let dr = flagsRoll(b.flags) - ra;       // the short way round: a barrel roll passes pi
      dr -= TWO_PI * Math.round(dr / TWO_PI);
      out.roll = ra + dr * g;
      return true;
    },
  };
}

// ------------------------------------------------------------------------------------------------ in the race
/** race.ghost: the recorder, and the player with its RacerState when `record` is given. */
export function createGhost(record, vehicleType = 'car') {
  const player = createGhostPlayer(record);
  const state = player ? createRacerState(GHOST_ID, { isPlayer: false, isGhost: true, vehicleType }) : null;
  return {
    player, state, visible: false,
    loadout: player && record.loadout ? record.loadout : null,   // the build of the stored ghost, as stored (not checked here)
    lastLap: null,                                   // the lap finished most recently: { lapTime, n, t0, samples, loadout }
    rec: { bufs: [new Uint16Array(CAP * GHOST_FIELDS), new Uint16Array(CAP * GHOST_FIELDS)], cur: 0, n: 0, t0: 0, overflow: false, lap: 0, lapStart: 0 },
    pose: { t: 0, x: 0, y: 0, heading: 0, pitch: 0, speed: 0, flags: 0, roll: 0 },
  };
}

function applyPose(st, p) {
  st.t = p.t; st.x = p.x; st.y = p.y; st.pitch = p.pitch; st.speed = p.speed;
  st.roll = p.roll;                                // 0 for a car's recording
  st.vx = 0; st.yawSlip = p.heading;               // racerHeading(state) = heading
  const f = p.flags;
  st.isAirborne = (f & 1) !== 0; st.driftDir = (f & 2) ? 1 : 0; st.boostTimer = (f & 4) ? 0.1 : 0; st.isOverdrive = (f & 8) !== 0;
  st.driftTier = (f >> 4) & 3; st.isLimpMode = (f & 64) !== 0; st.flowMultiplier = Math.max(1, (f >> 8) & 7);
}

/** Step 11 of the race step (05 section 5.9): record the player's lap, pose the ghost. */
export function ghostStep(race) {
  const g = race.ghost;
  if (!g) return;
  const me = race.racers[0], a = race.aux[0], rec = g.rec;
  // a line crossing this step: the lap just finished becomes lastLap, and recording starts over
  if (me.lap !== rec.lap) {
    if (rec.lap >= 1 && me.lap === rec.lap + 1 && !rec.overflow && rec.n >= 2) {
      g.lastLap = { lapTime: a.lastCrossTime - rec.lapStart, n: rec.n, t0: rec.t0, samples: rec.bufs[rec.cur], loadout: (race.config.loadouts && race.config.loadouts[0]) || null };
      rec.cur ^= 1;
    }
    rec.lap = me.lap; rec.lapStart = a.lastCrossTime; rec.n = 0; rec.overflow = false;
  }
  if (race.stepIndex % GHOST_EVERY === 0 && me.lap >= 1 && !me.finished && !rec.overflow) {
    if (rec.n >= CAP) rec.overflow = true;
    else {
      if (rec.n === 0) rec.t0 = race.time - a.lastCrossTime;
      writeSample(rec.bufs[rec.cur], rec.n, me); rec.n++;
    }
  }
  // playback
  g.visible = false;
  if (g.player && me.lap >= 1 && !me.finished && g.player.pose(me.lapTime, g.pose)) { applyPose(g.state, g.pose); g.visible = true; }
}
