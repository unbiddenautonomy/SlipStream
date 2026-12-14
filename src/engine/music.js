// src/engine/music.js — the voices and the look-ahead scheduler of the procedural music (plan 06 section 6.9).
// WebAudio code that uses only the AudioContext audio.js hands it; scripts/tests/music.test.mjs drives it with the fake
// context of scripts/lib/fakeAudio.mjs. Port of plan reference/music-voices.mjs.
//
// Rules that keep it click-free and portable:
//   - every node is created once; a note is only AudioParam automation (no node is created per note);
//   - only setValueAtTime and setTargetAtTime are used. Ramps and cancelScheduledValues are not: a ramp that is still running
//     when the next note starts would be re-targeted, and cancelAndHoldAtTime is missing in Firefox;
//   - every voice is monophonic, and the song format guarantees that its notes do not overlap.
import { STEPS, TOTAL } from './musicPattern.js';

/** Seconds per sixteenth-note step. `tempoScale` is 1, or MUSIC.FINAL_LAP_TEMPO on the final lap. */
export const stepSeconds = (bpm, tempoScale = 1) => 15 / (bpm * tempoScale);
/** Equal-tempered frequency of a MIDI note (A4 = 69 = 440 Hz). */
export const midiHz = (n) => 440 * Math.pow(2, (n - 69) / 12);

export const MUSIC = {
  LOOKAHEAD: 0.2,            // s of audio scheduled ahead of AudioContext.currentTime
  FINAL_LAP_TEMPO: 1.06,
  INTENSITY_TAU: 1.2,        // s, smoothing of the intensity value
  SPEED_REF: 100,            // m/s: speedFrac = player speed / SPEED_REF
  // layer gain = smoothstep((intensity - lo) / (hi - lo)); the pad is always on
  LAYER: { kick: [0.10, 0.22], bass: [0.16, 0.30], hat: [0.26, 0.40], snare: [0.34, 0.48], arp: [0.48, 0.64], lead: [0.68, 0.84] },
};
/** Intensity of the music in 0..1 from the player's state. */
export function musicIntensity({ phase, speedFrac, flowMult, isOverdrive, finalLap }) {
  if (phase === 'grid' || phase === 'countdown') return 0.05;
  if (phase === 'finished') return 0.3;
  let v = 0.18 + 0.42 * Math.max(0, Math.min(1, speedFrac)) + 0.08 * (Math.max(1, Math.min(5, flowMult)) - 1);
  if (isOverdrive) v += 0.15;
  if (finalLap) v = Math.max(v, 0.7);
  return Math.max(0, Math.min(1, v));
}
export const layerGain = (name, intensity) => {
  const [lo, hi] = MUSIC.LAYER[name]; const u = Math.max(0, Math.min(1, (intensity - lo) / (hi - lo)));
  return u * u * (3 - 2 * u);
};

export const LAYERS = ['pad', 'kick', 'snare', 'hat', 'bass', 'arp', 'lead'];
/** Mix level of each layer at full layer gain, measured with run-music-render.mjs. */
export const MIX = { pad: 0.16, kick: 0.46, snare: 0.34, hat: 0.12, bass: 0.20, arp: 0.10, lead: 0.085 };
export const MUSIC_BUS_GAIN = 0.55;       // level of the whole music bus at musicVolume 1
export const MUFFLE_HZ = { open: 18000, limp: 900, paused: 500 };

/**
 * createMusic(ctx, out, noiseBuffer) -> { setSong, hold, start, stop, setTempoScale, setIntensity, update, scheduleStep, nodes }
 * Modes: 'off' (silent), 'hold' (the pad sustains the chord of bar 1, nothing is stepped: grid and countdown), 'play'.
 * `ctx` is an AudioContext (or OfflineAudioContext), `out` the node the music bus feeds, `noiseBuffer` a mono white-noise buffer.
 */
export function createMusic(ctx, out, noiseBuffer) {
  const gain = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
  const filter = (type, f, q) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; if (q !== undefined) n.Q.value = q; return n; };
  const osc = (type, detune = 0) => { const n = ctx.createOscillator(); n.type = type; n.detune.value = detune; n.start(); return n; };

  const bus = gain(0), tone = filter('lowpass', MUFFLE_HZ.open, 0.7);
  tone.connect(bus); bus.connect(out);
  const layer = {}; for (const n of LAYERS) { layer[n] = gain(0); layer[n].connect(tone); }
  const noise = ctx.createBufferSource(); noise.buffer = noiseBuffer; noise.loop = true; noise.start();

  const kickOsc = osc('sine'), kickEnv = gain(0); kickOsc.connect(kickEnv); kickEnv.connect(layer.kick);
  const snareF = filter('bandpass', 1900, 0.7), snareEnv = gain(0); noise.connect(snareF); snareF.connect(snareEnv); snareEnv.connect(layer.snare);
  const hatF = filter('highpass', 7500, 0.7), hatEnv = gain(0); noise.connect(hatF); hatF.connect(hatEnv); hatEnv.connect(layer.hat);
  const bassA = osc('sawtooth'), bassB = osc('square'), bassBMix = gain(0.5), bassF = filter('lowpass', 380, 1.2), bassEnv = gain(0);
  bassA.connect(bassF); bassB.connect(bassBMix); bassBMix.connect(bassF); bassF.connect(bassEnv); bassEnv.connect(layer.bass);
  const arpOsc = osc('square'), arpF = filter('lowpass', 2600, 0.7), arpEnv = gain(0), arpPan = ctx.createStereoPanner();
  arpOsc.connect(arpF); arpF.connect(arpEnv); arpEnv.connect(arpPan); arpPan.connect(layer.arp);
  const leadA = osc('sawtooth', -6), leadB = osc('sawtooth', 6), leadF = filter('lowpass', 3400, 0.7), leadEnv = gain(0);
  leadA.connect(leadF); leadB.connect(leadF); leadF.connect(leadEnv); leadEnv.connect(layer.lead);
  const padOsc = [-5, 4, -3, 6].map((d) => osc('triangle', d)), padSum = gain(0.25), padF = filter('lowpass', 1500, 0.7);
  for (const o of padOsc) o.connect(padSum); padSum.connect(padF); padF.connect(layer.pad);

  let song = null, step = 0, nextTime = 0, mode = 'off', tempoScale = 1, pendingTempo = 1, intensity = 0, arpCount = 0, padSet = false;
  /** The pad glides to a chord (the very first chord is set directly, so the pad never sweeps up from 0 Hz). */
  const setPad = (chord, t) => { for (let k = 0; k < 4; k++) { if (padSet) padOsc[k].frequency.setTargetAtTime(midiHz(chord[k]), t, 0.06); else padOsc[k].frequency.setValueAtTime(midiHz(chord[k]), t); } padSet = true; };
  const sent = {};                                   // last value sent to each smoothed parameter

  /** Schedules everything that starts on step `i` at context time `t`. `dur` is the length of one step in seconds. */
  function scheduleStep(i, t, dur) {
    if (i % STEPS === 0) setPad(song.pad[i / STEPS], t);
    if (song.kick[i]) {
      kickOsc.frequency.setValueAtTime(150, t); kickOsc.frequency.setTargetAtTime(46, t, 0.028);
      kickEnv.gain.setTargetAtTime(1, t, 0.0015); kickEnv.gain.setTargetAtTime(0, t + 0.012, 0.07);
    }
    if (song.snare[i]) { snareEnv.gain.setValueAtTime(1, t); snareEnv.gain.setTargetAtTime(0, t + 0.004, 0.05); }
    if (song.hat[i] === 1) { hatEnv.gain.setValueAtTime(0.6, t); hatEnv.gain.setTargetAtTime(0, t, 0.014); }
    else if (song.hat[i] === 2) { hatEnv.gain.setValueAtTime(0.9, t); hatEnv.gain.setTargetAtTime(0, t + 0.015, 0.07); }
    if (song.bass[i] >= 0) {
      const f = midiHz(song.bass[i]), end = t + song.bassLen[i] * dur;
      bassA.frequency.setValueAtTime(f, t); bassB.frequency.setValueAtTime(f, t);
      bassF.frequency.setValueAtTime(1500, t); bassF.frequency.setTargetAtTime(380, t, 0.07);
      bassEnv.gain.setTargetAtTime(1, t, 0.003); bassEnv.gain.setTargetAtTime(0, end - 0.03, 0.012);
    }
    if (song.arp[i] >= 0) {
      arpOsc.frequency.setValueAtTime(midiHz(song.arp[i]), t); arpPan.pan.setValueAtTime((arpCount++ & 1) ? 0.35 : -0.35, t);
      arpEnv.gain.setTargetAtTime(1, t, 0.002); arpEnv.gain.setTargetAtTime(0, t + 0.01, 0.05);
    }
    if (song.lead[i] >= 0) {
      const f = midiHz(song.lead[i]), end = t + song.leadLen[i] * dur;
      leadA.frequency.setTargetAtTime(f, t, 0.006); leadB.frequency.setTargetAtTime(f, t, 0.006);
      leadEnv.gain.setTargetAtTime(1, t, 0.006); leadEnv.gain.setTargetAtTime(0, end - 0.04, 0.03);
    }
  }
  const send = (key, param, value, tau, eps) => { if (sent[key] === undefined || Math.abs(sent[key] - value) > eps) { param.setTargetAtTime(value, ctx.currentTime, tau); sent[key] = value; } };

  return {
    setSong(s) { song = s; },
    /** Grid and countdown: the pad holds the chord of bar 1. No step is scheduled, so start() finds nothing stale ahead of it. */
    hold() { if (!song) return; mode = 'hold'; step = 0; tempoScale = pendingTempo = 1; setPad(song.pad[0], ctx.currentTime); },
    /** Starts the loop from bar 1 with its first step at context time `at`. */
    start(at) { step = 0; nextTime = at; mode = 'play'; tempoScale = pendingTempo = 1; arpCount = 0; },
    stop() { mode = 'off'; bus.gain.setTargetAtTime(0, ctx.currentTime, 0.12); sent.bus = 0; },
    /** 1, or MUSIC.FINAL_LAP_TEMPO. Applied at the next bar line so the change never lands inside a bar. */
    setTempoScale(v) { pendingTempo = v; },
    /** Jumps the smoothed intensity (used at GO so the drums enter on the first beat). */
    setIntensity(v) { intensity = v; },
    get intensity() { return intensity; }, get step() { return step; }, get playing() { return mode === 'play'; }, get mode() { return mode; },
    /** The tempo scale in use, and the one asked for (it takes over at the next bar line). */
    get tempoScale() { return tempoScale; }, get pendingTempo() { return pendingTempo; },
    /**
     * Once per rendered frame. `target` is musicIntensity(...), `level` = musicVolume when music is on, else 0,
     * `muffle` is 'open' | 'limp' | 'paused'.
     */
    update(target, level, muffle, dt) {
      if (!song) return;
      const now = ctx.currentTime;
      intensity += (target - intensity) * (1 - Math.exp(-dt / MUSIC.INTENSITY_TAU));
      send('bus', bus.gain, mode !== 'off' ? MUSIC_BUS_GAIN * level * (muffle === 'paused' ? 0.5 : 1) : 0, 0.08, 0.005);
      send('tone', tone.frequency, MUFFLE_HZ[muffle], 0.15, 1);
      for (const n of LAYERS) send(n, layer[n].gain, MIX[n] * (n === 'pad' ? 1 : layerGain(n, intensity)), 0.08, 0.004);
      if (mode !== 'play') return;
      if (nextTime < now) nextTime = now + 0.03;                       // the tab was stalled: resume from the present
      while (nextTime < now + MUSIC.LOOKAHEAD) {
        if (step % STEPS === 0) tempoScale = pendingTempo;
        const dur = stepSeconds(song.bpm, tempoScale);
        scheduleStep(step, nextTime, dur);
        nextTime += dur; step = (step + 1) % TOTAL;
      }
    },
    scheduleStep,
    nodes: { bus, tone, layer },
  };
}
