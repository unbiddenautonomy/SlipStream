// Music (plan 06 section 6.9, 07 slice 12): the song generator's vectors and properties, the scheduler against a fake
// audio clock, and the wiring in audio.js. Port of the checks of plan reference/run-music.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from '../../src/tracks/catalog.js';
import { hashStep } from '../../src/engine/prng.js';
import { buildSong, songHash, MUSIC_THEMES, BARS, STEPS, TOTAL, LEAD_LO, LEAD_HI, OCT } from '../../src/engine/musicPattern.js';
import { createMusic, MUSIC, MUSIC_BUS_GAIN, MIX, stepSeconds, midiHz, musicIntensity, layerGain } from '../../src/engine/music.js';
import { createAudio } from '../../src/engine/audio.js';
import { createFakeAudioContext, fakeAudioContextClass, lastEvent } from '../lib/fakeAudio.mjs';

const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ------------------------------------------------------------------------------------------------ pattern

test('music pattern: the four buildSong vectors of 06 section 6.9', () => {
  const vec = [
    [1, 'cyber_grid', 3311119549, 130, 34, [0, 0, 5, 5, 3, 3, 4, 4], [46, 53, 56, 61]],
    [2, 'astral_vortex', 2837778739, 133, 33, [0, 0, 3, 3, 6, 6, 4, 4], [45, 52, 55, 60]],
    [3, 'solar_ruins', 2790618641, 101, 35, [0, 0, 1, 1, 6, 6, 0, 0], [47, 54, 57, 63]],
    [0xC0FFEE, 'arctic_overdrive', 3931641363, 148, 34, [0, 0, 4, 4, 5, 5, 1, 1], [46, 53, 57, 62]],
  ];
  for (const [seed, theme, hash, bpm, root, chords, pad0] of vec) {
    const s = buildSong(seed, theme);
    assert.equal(s.hash, hash, `${seed} ${theme} hash`);
    assert.equal(s.bpm, bpm); assert.equal(s.root, root);
    assert.deepEqual(Array.from(s.chords), chords); assert.deepEqual(s.pad[0], pad0);
    assert.equal(songHash(s), s.hash);
  }
});

test('music pattern: bar 1 of buildSong(1, cyber_grid)', () => {
  const s = buildSong(1, 'cyber_grid');
  const bar = (a) => Array.from(a.subarray(0, 16));
  const at = (a) => bar(a).map((v, i) => (v >= 0 ? [i, v] : null)).filter(Boolean);
  assert.deepEqual(bar(s.kick).map((v, i) => (v ? i : -1)).filter((i) => i >= 0), [0, 4, 8, 12]);
  assert.deepEqual(bar(s.hat), [1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0, 1, 0, 2, 0]);
  assert.deepEqual(at(s.bass), [[0, 34], [3, 34], [6, 34], [8, 34], [11, 34], [14, 46]]);
  assert.deepEqual(at(s.arp), [[0, 58], [3, 61], [6, 65], [8, 70], [11, 58], [14, 61]]);
  assert.deepEqual(at(s.lead), [[0, 70], [6, 72]]);
});

test('music pattern: catalog song hashes, the property list on 120 songs, fallback and repeatability', () => {
  const cat = buildCatalog();
  assert.equal(cat.length, 120);
  const first = buildSong(cat[0].seed, cat[0].themeId);
  assert.equal(cat[0].id, 'cyber_grid-novice-01');
  assert.equal(first.hash, 1171176852); assert.equal(first.bpm, 130);
  let fp = 0x811c9dc5; const hashes = new Set(), problems = [], leadCounts = [], leaps = [];
  const fail = (id, msg) => problems.push(`${id}: ${msg}`);
  for (const rc of cat) {
    const s = buildSong(rc.seed, rc.themeId), th = MUSIC_THEMES[rc.themeId];
    fp = hashStep(fp, s.hash); hashes.add(s.hash);
    if (s.bpm < th.bpm[0] || s.bpm > th.bpm[1] || s.root < th.root[0] || s.root > th.root[1]) fail(rc.id, 'tempo or key out of range');
    const inScale = (n) => th.scale.includes((((n - s.root) % 12) + 12) % 12);
    const noteOf = (deg, oct) => s.root + 12 * (oct + Math.floor(deg / 7)) + th.scale[((deg % 7) + 7) % 7];
    const chordPc = (b) => [0, 2, 4].map((o) => ((noteOf(s.chords[b] + o, 0) - s.root) % 12 + 12) % 12);
    for (const [name, a] of [['bass', s.bass], ['arp', s.arp], ['lead', s.lead]]) {
      for (let i = 0; i < TOTAL; i++) if (a[i] >= 0 && (!inScale(a[i]) || a[i] > 108)) fail(rc.id, `${name} note ${a[i]} at ${i}`);
    }
    for (const c of s.pad) { if (c.length !== 4) fail(rc.id, 'pad chord size'); for (const x of c) if (!inScale(x)) fail(rc.id, 'pad note outside the scale'); }
    for (let b = 0; b < BARS; b++) if (!s.kick[b * STEPS]) fail(rc.id, `no kick on bar ${b + 1}`);
    for (const [name, a, len] of [['bass', s.bass, s.bassLen], ['lead', s.lead, s.leadLen]]) {
      for (let i = 0; i < TOTAL; i++) {
        if (a[i] < 0) { if (len[i] !== 0) fail(rc.id, `${name} length without a note at ${i}`); continue; }
        if (len[i] < 1 || i + len[i] > TOTAL) fail(rc.id, `${name} length at ${i}`);
        for (let k = 1; k < len[i]; k++) if (a[i + k] >= 0) fail(rc.id, `${name} overlap at ${i}`);
      }
    }
    const lo = noteOf(LEAD_LO, OCT.lead), hi = noteOf(LEAD_HI, OCT.lead); let prev = -1, prevPhrase = -1, lastI = -1, count = 0;
    for (let i = 0; i < TOTAL; i++) {
      const x = s.lead[i]; if (x < 0) continue; lastI = i; count++;
      if (x < lo || x > hi) fail(rc.id, `lead note ${x} outside ${lo}..${hi}`);
      if (i % 8 === 0 && !chordPc(i >> 4).includes(((x - s.root) % 12 + 12) % 12)) fail(rc.id, `lead on strong step ${i} not a chord tone`);
      const phrase = i >> 5;
      if (phrase === prevPhrase && prev >= 0) leaps.push(Math.abs(x - prev));
      prev = x; prevPhrase = phrase;
    }
    if (lastI < 0) fail(rc.id, 'no lead');
    else if (!chordPc(lastI >> 4).includes(((s.lead[lastI] - s.root) % 12 + 12) % 12)) fail(rc.id, 'last lead note not a chord tone');
    leadCounts.push(count);
  }
  assert.deepEqual(problems, []);
  assert.equal(hashes.size, 120);
  assert.equal(fp >>> 0, 1135969977);
  assert.ok(Math.min(...leadCounts) >= 18 && Math.max(...leadCounts) <= 48, `lead notes per loop ${Math.min(...leadCounts)}..${Math.max(...leadCounts)}`);
  assert.ok(Math.max(...leaps) <= 6, `largest lead step inside a phrase ${Math.max(...leaps)}`);
  assert.equal(buildSong(1, 'nope').hash, buildSong(1, 'cyber_grid').hash);
  assert.deepEqual(buildSong(77, 'solar_ruins'), buildSong(77, 'solar_ruins'));
});

// ------------------------------------------------------------------------------------------------ voices

test('music voices: midiHz, stepSeconds, intensity and layer-gain vectors', () => {
  assert.equal(midiHz(69), 440); assert.ok(near(midiHz(33), 55, 1e-9));
  assert.equal(stepSeconds(128), 0.1171875); assert.ok(near(stepSeconds(128, 1.06), 0.110554, 5e-7));
  const I = (o) => musicIntensity({ phase: 'racing', speedFrac: 0, flowMult: 1, isOverdrive: false, finalLap: false, ...o });
  assert.equal(I({ phase: 'grid' }), 0.05); assert.equal(I({ phase: 'countdown' }), 0.05); assert.equal(I({ phase: 'finished' }), 0.3);
  assert.ok(near(I({}), 0.18)); assert.ok(near(I({ speedFrac: 0.7 }), 0.474)); assert.ok(near(I({ speedFrac: 1 }), 0.6));
  assert.ok(near(I({ speedFrac: 1, flowMult: 3 }), 0.76)); assert.ok(near(I({ speedFrac: 1, flowMult: 3, isOverdrive: true }), 0.91));
  assert.ok(near(I({ speedFrac: 0.2, finalLap: true }), 0.7));
  // the table of 06 section 6.9, to two decimals
  const row = (v) => ['kick', 'bass', 'hat', 'snare', 'arp', 'lead'].map((k) => +layerGain(k, v).toFixed(2));
  assert.deepEqual(row(0.05), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(row(0.18), [0.74, 0.06, 0, 0, 0, 0]);
  assert.deepEqual(row(0.3), [1, 1, 0.2, 0, 0, 0]);
  assert.deepEqual(row(0.474), [1, 1, 1, 0.99, 0, 0]);
  assert.deepEqual(row(0.6), [1, 1, 1, 1, 0.84, 0]);
  assert.deepEqual(row(0.76), [1, 1, 1, 1, 1, 0.5]);
  assert.deepEqual(row(0.91), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(row(0.7), [1, 1, 1, 1, 1, 0.04]);
});

test('music voices: hold, the look-ahead scheduler, stalls, tempo at the bar line, pause, stop and quiet steady state', () => {
  const ctx = createFakeAudioContext({ state: 'running' }), m = createMusic(ctx, { name: 'out' }, null);
  const song = buildSong(1, 'cyber_grid'), dur = stepSeconds(song.bpm), frame = 1 / 60;
  m.setSong(song); m.update(0.6, 0.6, 'open', frame);
  assert.ok(ctx.log.every((e) => !/osc/.test(e.name)) && m.step === 0 && m.mode === 'off', 'nothing before hold() or start()');
  m.setIntensity(0.05); m.hold();
  for (let f = 0; f < 60 * 4; f++) { ctx.currentTime += frame; m.update(0.05, 0.6, 'open', frame); }
  const oscEv = ctx.log.filter((e) => /osc/.test(e.name));
  assert.equal(oscEv.length, 4, 'hold() schedules exactly the four pad notes of bar 1');
  oscEv.forEach((e, k) => { assert.equal(e.kind, 'set'); assert.ok(near(e.v, midiHz(song.pad[0][k]))); });
  assert.equal(m.mode, 'hold'); assert.equal(m.step, 0);
  const busName = m.nodes.bus.gain.name;
  assert.ok(near(lastEvent(ctx, busName).v, MUSIC_BUS_GAIN * 0.6, 1e-12), 'hold() opens the bus');

  const t0 = ctx.currentTime + 0.05; m.setIntensity(Math.max(m.intensity, 0.3)); m.start(t0);
  let steps = 0, prev = 0, maxAhead = 0, late = 0;
  const tick = (dt) => {
    const n0 = ctx.log.length; ctx.currentTime += dt; m.update(0.6, 0.6, 'open', dt);
    const d = (m.step - prev + TOTAL) % TOTAL; prev = m.step; steps += d;
    for (let k = n0; k < ctx.log.length; k++) { const e = ctx.log[k]; if (e.t < ctx.currentTime - 1e-9) late++; maxAhead = Math.max(maxAhead, e.t - ctx.currentTime); }
    return d;
  };
  for (let f = 0; f < 60 * 30; f++) tick(frame);
  const expect = Math.floor((ctx.currentTime + MUSIC.LOOKAHEAD - t0) / dur) + 1;
  assert.ok(Math.abs(steps - expect) <= 1, `30 s at 60 fps: ${steps} steps, expected ${expect}`);
  assert.equal(late, 0, 'nothing scheduled in the past');
  assert.ok(maxAhead <= MUSIC.LOOKAHEAD + 8 * dur + 1e-9, `scheduled ${maxAhead.toFixed(3)} s ahead`);
  const burst = tick(5);
  assert.ok(burst <= Math.ceil(MUSIC.LOOKAHEAD / dur) + 1, `a 5 s stall resumes with ${burst} steps`);
  assert.equal(late, 0, 'after a stall nothing is in the past');

  // tempo: asked mid-bar, it lands on the next bar line
  const padName = ctx.log.filter((e) => e.kind === 'target' && e.tau === 0.06)[0].name;
  const barTimes = () => ctx.log.filter((e) => e.name === padName).map((e) => e.t);
  for (let f = 0; f < 60 * 9; f++) tick(frame);
  while (m.step % STEPS !== 7) tick(frame / 4);                      // mid-bar
  m.setTempoScale(MUSIC.FINAL_LAP_TEMPO); const nBars = barTimes().length;
  assert.equal(m.tempoScale, 1); assert.equal(m.pendingTempo, MUSIC.FINAL_LAP_TEMPO);
  for (let f = 0; f < 60 * 8; f++) tick(frame);
  const bt = barTimes(), gaps = bt.slice(1).map((t, k) => t - bt[k]);
  const slow = 16 * dur, fast = 16 * stepSeconds(song.bpm, MUSIC.FINAL_LAP_TEMPO), after = gaps.slice(nBars);
  assert.ok(gaps.slice(nBars - 3, nBars).every((g) => near(g, slow)), 'the bar the change was asked in keeps its length');
  assert.ok(after.length >= 3 && after.every((g) => near(g, fast)), `later bars are ${fast.toFixed(4)} s`);
  assert.equal(m.tempoScale, MUSIC.FINAL_LAP_TEMPO);

  m.update(0.6, 0.6, 'paused', frame);
  assert.ok(near(lastEvent(ctx, busName).v, MUSIC_BUS_GAIN * 0.3, 1e-12), 'pause halves the bus level');
  assert.equal(lastEvent(ctx, m.nodes.tone.frequency.name).v, 500, 'pause closes the music filter to 500 Hz');
  m.stop();
  assert.equal(lastEvent(ctx, busName).v, 0); assert.equal(m.playing, false);
  const n1 = ctx.log.length; for (let f = 0; f < 30; f++) tick(frame);
  assert.ok(ctx.log.slice(n1).every((e) => !/osc/.test(e.name)), 'no note after stop()');

  // steady state: once the intensity has settled nothing is re-sent
  const c2 = createFakeAudioContext({ state: 'running' }), m2 = createMusic(c2, { name: 'out' }, null);
  m2.setSong(song); m2.hold();
  for (let f = 0; f < 60 * 20; f++) { c2.currentTime += frame; m2.update(0.05, 0.6, 'open', frame); }
  const n2 = c2.log.length;
  for (let f = 0; f < 60; f++) { c2.currentTime += frame; m2.update(0.05, 0.6, 'open', frame); }
  assert.equal(c2.log.length, n2, 'a steady state re-sends no parameter');
  assert.ok(c2.log.filter((e) => e.name === m2.nodes.bus.gain.name).length < 12);
});

// ------------------------------------------------------------------------------------------------ wiring in audio.js

const player = (o = {}) => ({ t: 0.1, speed: 60, throttle: 1, isLimpMode: false, isOverdrive: false, capacitor: 50, isAirborne: false,
  yawSlip: 0, isScraping: false, slipstream: 0, flowMultiplier: 1, lap: 1, finished: false, ...o });

/** audio.update reads only frames[i].profileType / profileBlend, and startRace the recipe. */
const fakeTrack = () => ({ recipe: { seed: 1, themeId: 'cyber_grid' }, frames: Array.from({ length: 100 }, () => ({ profileType: 'open', profileBlend: 0 })) });

function setup() {
  const Ctor = fakeAudioContextClass(), audio = createAudio({ AudioContext: Ctor });
  const track = fakeTrack();
  audio.unlock();
  const ctx = Ctor.instances[0];
  return { audio, ctx, track };
}

test('music wiring: startRace holds, GO plays with intensity >= 0.3, the final lap asks for 1.06, setMusic(false) closes only the music', () => {
  const { audio, ctx, track } = setup();
  audio.startRace(track, {});
  const m = audio.music;
  assert.equal(m.mode, 'hold');
  audio.update(player({ speed: 0 }), track, 1 / 60, { phase: 'countdown', finalLap: false, paused: false });
  assert.equal(m.mode, 'hold', 'the countdown holds the pad');
  audio.onEvent({ type: 'go', racerId: -1, time: 0, value: 0, detail: '', otherId: -1 });
  assert.equal(m.mode, 'play'); assert.ok(m.intensity >= 0.3);
  for (let f = 0; f < 120; f++) { ctx.currentTime += 1 / 60; audio.update(player(), track, 1 / 60, { phase: 'racing', finalLap: false, paused: false }); }
  assert.equal(m.pendingTempo, 1);
  audio.update(player({ lap: 3 }), track, 1 / 60, { phase: 'racing', finalLap: true, paused: false });
  assert.equal(m.pendingTempo, MUSIC.FINAL_LAP_TEMPO);
  const busName = m.nodes.bus.gain.name, engineName = audio.nodes.levels.engine.gain.name;
  const engineBefore = lastEvent(ctx, engineName).v;
  assert.ok(lastEvent(ctx, busName).v > 0);
  audio.setMusic(false);
  ctx.currentTime += 1 / 60; audio.update(player({ lap: 3 }), track, 1 / 60, { phase: 'racing', finalLap: true, paused: false });
  assert.equal(lastEvent(ctx, busName).v, 0, 'music off sends bus level 0');
  assert.equal(lastEvent(ctx, engineName).v, engineBefore, 'the engine voice is unaffected');
  assert.ok(engineBefore > 0);
  audio.endRace();
  assert.equal(m.mode, 'off');
  assert.ok(MIX.pad > 0);
});
