// Audio (plan 06 section 6.8, 07 slice 12): a silent no-op without AudioContext; with the fake context, the tunnel
// acoustics, mute, pause silencing the continuous voices, the music routing and the one-shots.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAudio } from '../../src/engine/audio.js';
import { fakeAudioContextClass, lastEvent, targetsOf } from '../lib/fakeAudio.mjs';

const player = (o = {}) => ({ t: 0.25, speed: 80, throttle: 1, isLimpMode: false, isOverdrive: true, capacitor: 50, isAirborne: false,
  yawSlip: 0.3, isScraping: true, slipstream: 0.5, flowMultiplier: 2, lap: 1, finished: false, ...o });
/** Frames 20..39 of 100 are a full tunnel (player.t 0.25 sits inside); the rest is open road. */
const track = { recipe: { seed: 5, themeId: 'solar_ruins' },
  frames: Array.from({ length: 100 }, (_, i) => (i >= 20 && i < 40 ? { profileType: 'tunnel', profileBlend: 1 } : { profileType: 'open', profileBlend: 0 })) };
const RACING = { phase: 'racing', finalLap: false, paused: false };
const ev = (type, o = {}) => ({ type, racerId: 0, time: 1, value: 0, detail: '', otherId: -1, ...o });

function setup(state) {
  const Ctor = fakeAudioContextClass(state ? { state } : undefined), audio = createAudio({ AudioContext: Ctor });
  return { Ctor, audio };
}

test('audio: without AudioContext every method is a silent no-op', () => {
  const audio = createAudio({ AudioContext: null });
  assert.doesNotThrow(() => {
    audio.unlock(); audio.setMuted(true); audio.setVolume(0.3); audio.setMusic(false); audio.setMusicVolume(0.2);
    audio.startRace(track, {}); audio.update(player(), track, 1 / 60, RACING); audio.onEvent(ev('boost'));
    audio.endRace(); audio.dispose();
  });
  assert.equal(audio.nodes, null); assert.equal(audio.music, null);
  // a constructor that throws (audio blocked) behaves the same
  const blocked = createAudio({ AudioContext: function Blocked() { throw new Error('blocked'); } });
  assert.doesNotThrow(() => { blocked.unlock(); blocked.startRace(track, {}); blocked.update(player(), track, 1 / 60, RACING); blocked.onEvent(ev('go')); });
  assert.equal(blocked.nodes, null);
  // under Node there is no global AudioContext
  const node = createAudio();
  node.unlock(); node.update(player(), track, 1 / 60, RACING);
  assert.equal(node.nodes, null);
});

test('audio: no context before unlock(); unlock creates and resumes it once', () => {
  const { Ctor, audio } = setup();
  audio.startRace(track, {}); audio.update(player(), track, 1 / 60, RACING); audio.onEvent(ev('boost'));
  assert.equal(Ctor.instances.length, 0, 'no sound before the first key press');
  audio.unlock(); audio.unlock();
  assert.equal(Ctor.instances.length, 1);
  assert.equal(Ctor.instances[0].state, 'running');
  assert.equal(audio.music.mode, 'hold', 'a race started before the unlock holds its song');
});

test('audio: the tunnel targets the low-pass at 600 Hz with feedback 0.35; open road 18000 Hz and 0', () => {
  const { Ctor, audio } = setup();
  audio.unlock(); const ctx = Ctor.instances[0];
  audio.startRace(track, {});
  const f = audio.nodes.tunnelFilter.frequency.name, fb = audio.nodes.fbGain.gain.name;
  audio.update(player({ t: 0.25 }), track, 1 / 60, RACING);
  assert.deepEqual([lastEvent(ctx, f).v, lastEvent(ctx, fb).v], [600, 0.35]);
  assert.equal(lastEvent(ctx, f).kind, 'target'); assert.equal(lastEvent(ctx, f).tau, 0.12);
  audio.update(player({ t: 0.6 }), track, 1 / 60, RACING);
  assert.deepEqual([lastEvent(ctx, f).v, lastEvent(ctx, fb).v], [18000, 0]);
  // a tunnel that is still morphing in (blend <= 0.5) does not count
  const half = { ...track, frames: track.frames.map((fr) => ({ ...fr, profileBlend: fr.profileType === 'tunnel' ? 0.5 : 0 })) };
  audio.update(player({ t: 0.25 }), half, 1 / 60, RACING);
  assert.equal(lastEvent(ctx, f).v, 18000);
  // the delay loop exists: filter -> delay -> fbGain -> filter
  const n = audio.nodes;
  assert.ok(targetsOf(ctx, n.tunnelFilter.name).includes(n.tunnelDelay.name));
  assert.ok(targetsOf(ctx, n.tunnelDelay.name).includes(n.fbGain.name));
  assert.ok(targetsOf(ctx, n.fbGain.name).includes(n.tunnelFilter.name));
  assert.equal(n.tunnelDelay.delayTime.value, 0.045);
});

test('audio: setMuted(true) sets the master gain to 0; volume scales it by 0.8', () => {
  const { Ctor, audio } = setup();
  audio.unlock(); const ctx = Ctor.instances[0], m = audio.nodes.master.gain.name;
  assert.ok(Math.abs(audio.nodes.master.gain.value - 0.64) < 1e-12, 'default volume 0.8 -> master 0.64');
  audio.setMuted(true); assert.equal(lastEvent(ctx, m).v, 0);
  audio.setVolume(0.5); assert.equal(lastEvent(ctx, m).v, 0, 'still muted');
  audio.setMuted(false); assert.ok(Math.abs(lastEvent(ctx, m).v - 0.4) < 1e-12);
  // muted before the context exists: it starts silent
  const b = setup(); b.audio.setMuted(true); b.audio.unlock();
  assert.equal(b.audio.nodes.master.gain.value, 0);
});

test('audio: paused, every continuous voice targets 0; the Studio is silent', () => {
  const { Ctor, audio } = setup();
  audio.unlock(); const ctx = Ctor.instances[0];
  audio.startRace(track, {});
  const L = audio.nodes.levels, names = Object.keys(L);
  assert.deepEqual(names.sort(), ['engine', 'scrape', 'slipstream', 'tyres', 'whine', 'wind']);
  audio.update(player(), track, 1 / 60, RACING);
  for (const k of names) assert.ok(lastEvent(ctx, L[k].gain.name).v > 0, `${k} plays while racing`);
  audio.update(player(), track, 1 / 60, { ...RACING, paused: true });
  for (const k of names) assert.equal(lastEvent(ctx, L[k].gain.name).v, 0, `${k} is silent while paused`);
  audio.update(player(), track, 1 / 60, RACING);
  audio.endRace();
  for (const k of names) assert.equal(lastEvent(ctx, L[k].gain.name).v, 0, `${k} is silent in the Studio`);
  assert.equal(audio.music.mode, 'off');
});

test('audio: continuous voice formulas (06 section 6.8)', () => {
  const { Ctor, audio } = setup();
  audio.unlock(); const ctx = Ctor.instances[0], n = audio.nodes;
  audio.startRace(track, {});
  const v = (p) => lastEvent(ctx, p.name).v;
  audio.update(player({ speed: 145, throttle: 0.5, yawSlip: -0.25, capacitor: 10 }), track, 1 / 60, RACING);
  assert.equal(v(n.eSaw.frequency), 240); assert.equal(v(n.eSquare.frequency), 120); assert.equal(v(n.eHigh.frequency), 363);
  assert.equal(v(n.eFilter.frequency), 300 + 2600 + 300);
  assert.ok(Math.abs(v(n.levels.engine.gain) - 0.23) < 1e-12);
  assert.ok(Math.abs(v(n.whineOsc.frequency) - 1600 * 0.85) < 1e-9, 'whine 15% lower under 15 capacitor');
  assert.equal(v(n.levels.whine.gain), 0.06);
  assert.ok(Math.abs(v(n.levels.wind.gain) - 0.22) < 1e-12);
  assert.ok(Math.abs(v(n.levels.tyres.gain) - 0.125) < 1e-12);
  assert.equal(v(n.levels.scrape.gain), 0.3);
  assert.ok(Math.abs(v(n.levels.slipstream.gain) - 0.06) < 1e-12);
  assert.equal(lastEvent(ctx, n.eSaw.frequency.name).tau, 0.05);
  // Limp Mode halves the cutoff and turns on the 9 Hz tremolo; airborne silences the tyres
  audio.update(player({ speed: 145, throttle: 0.5, isLimpMode: true, isAirborne: true, isOverdrive: false }), track, 1 / 60, RACING);
  assert.equal(v(n.eFilter.frequency), 1600);
  assert.equal(v(n.eTrem.gain), 0.75); assert.equal(v(n.eLfoDepth.gain), 0.25);
  assert.equal(v(n.levels.tyres.gain), 0); assert.equal(v(n.levels.whine.gain), 0);
});

test('audio: the music bus feeds master, not the tunnel filter', () => {
  const { Ctor, audio } = setup();
  audio.unlock(); const ctx = Ctor.instances[0], n = audio.nodes, busName = audio.music.nodes.bus.name;
  const to = targetsOf(ctx, busName);
  assert.deepEqual(to, [n.master.name]);
  assert.ok(!to.includes(n.tunnelFilter.name) && !to.includes(n.bus.name));
  assert.deepEqual(targetsOf(ctx, n.bus.name), [n.tunnelFilter.name], 'the effects bus goes through the tunnel filter');
  assert.deepEqual(targetsOf(ctx, n.master.name), [n.comp.name]);
  assert.deepEqual(targetsOf(ctx, n.comp.name), ['destination']);
});

test('audio: one-shots for the player and race-wide events only, none while the clock is suspended', () => {
  const { Ctor, audio } = setup('suspended');
  const shots = (ctx) => ctx.nodes.filter((x) => x.kind === 'osc' && x.stopped).length + ctx.nodes.filter((x) => x.kind === 'src' && x.stopped).length;
  const Ct2 = fakeAudioContextClass({ state: 'suspended' }), a2 = createAudio({ AudioContext: Ct2 });
  a2.unlock(); const c2 = Ct2.instances[0];
  c2.state = 'suspended';                            // the browser suspended it again (or the resume has not completed)
  a2.onEvent(ev('boost'));
  assert.equal(shots(c2), 0, 'a suspended clock schedules nothing');

  audio.unlock(); const ctx = Ctor.instances[0];
  audio.startRace(track, {});
  const before = shots(ctx);
  audio.onEvent(ev('boost', { racerId: 3 }));
  assert.equal(shots(ctx), before, 'a rival event makes no sound');
  audio.onEvent(ev('countdown_tick', { racerId: -1, value: 3 }));
  assert.equal(shots(ctx), before + 1);
  audio.onEvent(ev('boost'));
  assert.equal(shots(ctx), before + 3, 'boost = burst + tone');
  for (const [type, o] of [['drift_tier', { value: 2 }], ['jump_land', { value: 30, detail: 'perfect' }], ['jump_land', { value: 5, detail: 'hop' }],
    ['jump_launch', { detail: 'crest' }], ['weapon_fire', { detail: 'SHOCK_MINE' }], ['weapon_pickup', {}], ['finish', { value: 120 }],
    ['projectile_block', { value: 4, detail: 'PLASMA_BOLT' }], ['flow_up', { value: 3 }], ['wreck', { detail: 'gap' }]]) {
    assert.doesNotThrow(() => audio.onEvent(ev(type, o)), type);
  }
  // every exponential ramp went to a positive value (the fake throws otherwise) and every envelope ends at 0
  const envEnds = ctx.log.filter((e) => e.kind === 'linear' && e.v === 0).length;
  assert.ok(envEnds >= 15);
  audio.dispose();
  assert.equal(ctx.closed, true);
  assert.doesNotThrow(() => { audio.onEvent(ev('boost')); audio.update(player(), track, 1 / 60, RACING); });
});

// Stage 4 (prompt 8.8): the jet's voice replaces the car's engine, tyres and scrape in a jet race.
test('audio: in a jet race the turbine, roar, hiss and boundary pulse play, the car engine does not', async () => {
  const { JET_AUDIO: JA } = await import('../../src/engine/audio.js');
  const { Ctor, audio } = setup();
  audio.unlock(); const ctx = Ctor.instances[0], n = audio.nodes, J = n.jet.levels;
  const v = (p) => lastEvent(ctx, p.name).v;
  audio.startRace(track, {});
  audio.update(player({ speed: 154, throttle: 1, isOverdrive: true, isScraping: true }), track, 1 / 60, { ...RACING, jet: true, airBrake: true });
  assert.equal(v(n.levels.engine.gain), 0); assert.equal(v(n.levels.tyres.gain), 0); assert.equal(v(n.levels.scrape.gain), 0);
  assert.ok(Math.abs(v(J.turbine.gain) - (JA.TURBINE + JA.TURBINE_THROTTLE)) < 1e-12);
  assert.ok(Math.abs(v(J.roar.gain) - JA.ROAR * JA.ROAR_OVERDRIVE) < 1e-12);
  assert.equal(v(J.hiss.gain), JA.HISS); assert.equal(v(J.pulse.gain), JA.PULSE);
  assert.equal(v(n.jet.tFilter.frequency), JA.BP1, 'the band-pass at 2600 Hz at 154 m/s');
  assert.equal(n.jet.tB.detune.value, 7, 'two saws 7 cents apart');
  assert.ok(Math.abs(20 * Math.log10(JA.PULSE) - -18) < 0.05, 'the pulse at -18 dB');
  // a car race: the jet voices are silent and the car's engine plays
  audio.update(player(), track, 1 / 60, RACING);
  for (const k of Object.keys(J)) assert.equal(v(J[k].gain), 0, `${k} silent in a car race`);
  assert.ok(v(n.levels.engine.gain) > 0);
  // paused: everything silent
  audio.update(player(), track, 1 / 60, { ...RACING, jet: true, paused: true });
  for (const k of Object.keys(J)) assert.equal(v(J[k].gain), 0, `${k} silent while paused`);
});

test('audio: the jet events: a panned roll sweep, the Vortex a third higher, ring and deflect tones', () => {
  const { Ctor, audio } = setup('running');
  audio.unlock(); const ctx = Ctor.instances[0];
  audio.startRace(track, {});
  const count = (kind) => ctx.nodes.filter((x) => x.kind === kind).length;
  const pans = count('pan');
  audio.onEvent(ev('barrel_roll', { value: -1 }));
  assert.equal(count('pan'), pans + 1, 'the roll sweep is panned');
  const panNode = ctx.nodes.filter((x) => x.kind === 'pan').at(-1);
  assert.ok(panNode.pan.value < 0, 'toward the roll');
  audio.onEvent(ev('barrel_roll', { value: 0 }));
  assert.equal(count('pan'), pans + 1, 'the end of a roll makes no sweep');
  const oscs = count('osc');
  audio.onEvent(ev('ring', { value: 3 })); audio.onEvent(ev('deflect', { detail: 'SEEKER_MISSILE' }));
  assert.equal(count('osc'), oscs + 3);
  audio.onEvent(ev('boost', { detail: 'vortex' }));
  const sweep = ctx.log.filter((e) => e.kind === 'exp').slice(-2);
  assert.deepEqual(sweep.map((e) => e.v), [3000 * 1.25, 660 * 1.25]);
});

test('unlock resumes a context iOS interrupted (a call, another app), and leaves a running or closed one alone', () => {
  const Ctor = fakeAudioContextClass({ state: 'suspended' }), audio = createAudio({ AudioContext: Ctor });
  audio.unlock();
  const ctx = Ctor.instances[0]; let n = 0;
  ctx.resume = () => { n++; return Promise.resolve(); };
  for (const [state, want] of [['interrupted', 1], ['suspended', 2], ['running', 2], ['closed', 2]]) { ctx.state = state; audio.unlock(); assert.equal(n, want, state); }
});

test('audio: the menus have the song of the next track, softer under a screen, and sounds of their own', () => {
  const { audio, Ctor } = setup(); audio.menu(track); audio.updateMenu(1 / 60); audio.ui('pick');      // before the first key: nothing, and no error
  audio.unlock(); const ctx = Ctor.instances[0]; assert.equal(audio.music.mode, 'off');
  const run = (s, soft) => { for (let k = 0; k < s * 60; k++) { ctx.currentTime += 1 / 60; audio.updateMenu(1 / 60, soft); } };
  run(6, false); assert.equal(audio.music.mode, 'play'); assert.ok(audio.music.intensity > 0.5);
  const tone = audio.music.nodes.tone.frequency.name, bus = audio.music.nodes.bus.gain.name; assert.ok(lastEvent(ctx, bus).v > 0);
  run(1, true); assert.ok(lastEvent(ctx, tone).v < 2000, 'behind a wall'); run(1, false); assert.ok(lastEvent(ctx, tone).v > 10000);
  const song = audio.song; audio.menu(track); assert.equal(audio.song, song, 'the same track: it goes on');
  const before = ctx.nodes.length; for (const kind of ['start', 'move', 'pick', 'back', 'tick']) audio.ui(kind); assert.ok(ctx.nodes.length > before);
  audio.setMusic(false); run(0.1, false); assert.equal(lastEvent(ctx, bus).v, 0, 'music off'); audio.setMusic(true);
  audio.startRace(track, {}); assert.equal(audio.music.mode, 'hold', 'a race takes over'); audio.menu(track); assert.equal(audio.music.mode, 'hold');
  audio.endRace(); assert.equal(audio.music.mode, 'off'); audio.menu(track); run(0.1, false); assert.equal(audio.music.mode, 'play'); audio.menu(null); assert.equal(audio.music.mode, 'off');
});
