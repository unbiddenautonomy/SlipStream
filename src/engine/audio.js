// src/engine/audio.js — the WebAudio synthesizer (plan 06 sections 6.8 and 6.9). No audio files.
//
// createAudio() -> { unlock, setMuted, setVolume, setMusic, setMusicVolume, startRace, endRace, update, onEvent, onContact, dispose }
// It reads public state only (RacerState, TrackFrame, RaceEvent) and owns the AudioContext, which it creates in
// unlock(): browsers block audio until a key or pointer press, so there is no sound before the first one. Without an
// AudioContext (Node, or blocked) every method is a silent no-op. No other engine module imports this one.
//
// Graph:
//   continuous voices ─┐
//   one-shot voices  ──┴─► bus ─► tunnelFilter (lowpass) ─► master ─► DynamicsCompressor ─► destination
//                                    ▲            │             ▲
//                                    └─ fbGain ◄─ tunnelDelay   └── music bus (music.js): the tunnel never muffles the music
import { TUNING } from './tuning.js';
import { mulberry32, clamp } from './prng.js';
import { buildSong } from './musicPattern.js';
import { createMusic, musicIntensity, MUSIC } from './music.js';

const A = TUNING.audio;
const ONE_SHOT_RELEASE = 0.02;    // s an oscillator runs past its envelope before it stops
const SHOT_ATTACK = 0.005;        // 5 ms attack of every one-shot
/**
 * Stage 4 (prompt 8.8): the jet's voice, which replaces the car's engine (and its tyres and scrape) in a jet race: a
 * turbine whine of two saws 7 cents apart through a band-pass sweeping 900 -> 2600 Hz with speed / 154, a low-passed
 * noise roar following throttle and Overdrive, a high-passed hiss at 0.25 with the air-brake, and the boundary warning:
 * a 440 Hz pulse at 3 Hz at -18 dB for as long as the jet is outside the corridor (isScraping).
 */
export const JET_AUDIO = Object.freeze({
  SPEED_REF: 154, SAW_F0: 110, SAW_F_SPEED: 160, DETUNE_CENTS: 7, BP0: 900, BP1: 2600, BP_Q: 3, TURBINE: 0.10, TURBINE_THROTTLE: 0.05,
  ROAR_F: 420, ROAR: 0.12, ROAR_OVERDRIVE: 1.4, HISS_F: 3800, HISS: 0.25 * 0.4, PULSE_F: 440, PULSE_HZ: 3, PULSE: 0.126,
  VORTEX_THIRD: 1.25,               // a major third above the boost sound
});

// the small sounds in a contact: [Hz, seconds after the blow]
const TEAR = Object.freeze([[2400, 0.03], [1700, 0.09], [3100, 0.16]]), FALL = Object.freeze([[620, 0.34], [810, 0.47], [540, 0.63]]);
const CRACK = Object.freeze([[1300, 0.02], [1900, 0.05], [1000, 0.09]]), CLATTER = Object.freeze([[430, 0.18], [560, 0.27], [380, 0.36], [500, 0.5]]);

/**
 * @param {{AudioContext?: Function|null}} [options]  Tests pass a fake constructor; null means "no audio".
 */
/** The song in the menus: how much of it plays (musicIntensity's scale) and how loud against a race. */
const MENU_MUSIC = Object.freeze({ open: 0.56, soft: 0.40, level: 0.7 });

export function createAudio(options = {}) {
  let Ctor = 'AudioContext' in options ? options.AudioContext : (globalThis.AudioContext || globalThis.webkitAudioContext || null);
  const prefs = { muted: false, volume: 0.8, music: true, musicVolume: 0.6 };
  /** @type {any} */ let ctx = null;
  /** @type {any} */ let n = null;          // the nodes, once the context exists
  /** @type {any} */ let music = null;
  let ringAt = -Infinity, ringRun = 0;                // rings taken one after the other
  let song = null, raceOn = false, menuOn = false, burstOffset = 0;

  const masterLevel = () => (prefs.muted ? 0 : A.MASTER * prefs.volume);

  function build() {
    try { ctx = new Ctor(); } catch { Ctor = null; ctx = null; return; }
    const gain = (v) => { const g = ctx.createGain(); g.gain.value = v; return g; };
    const filter = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; if (q !== undefined) b.Q.value = q; return b; };
    const osc = (type, f = 0) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(); return o; };

    const master = gain(masterLevel()), comp = ctx.createDynamicsCompressor();
    master.connect(comp); comp.connect(ctx.destination);
    const T = A.TUNNEL;
    const tunnelFilter = filter('lowpass', T.OPEN_CUTOFF, 0.7), tunnelDelay = ctx.createDelay(0.5), fbGain = gain(0);
    tunnelDelay.delayTime.value = T.DELAY;
    tunnelFilter.connect(master); tunnelFilter.connect(tunnelDelay); tunnelDelay.connect(fbGain); fbGain.connect(tunnelFilter);
    const bus = gain(1); bus.connect(tunnelFilter);

    // one 2 s white-noise buffer from mulberry32(1), looped (06 section 6.8)
    const sr = ctx.sampleRate, noiseBuffer = ctx.createBuffer(1, Math.round(A.NOISE_SECONDS * sr), sr), d = noiseBuffer.getChannelData(0), r = mulberry32(1);
    for (let i = 0; i < d.length; i++) d[i] = r() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = noiseBuffer; noise.loop = true; noise.start();

    // continuous voices: every node made once; update() only moves parameters
    const E = A.ENGINE;
    const eSaw = osc('sawtooth', E.F0), eSquare = osc('square', E.F0 / 2), eSquareMix = gain(0.5), eHigh = osc('sawtooth', 1.5 * E.F0 + 3), eHighMix = gain(0);
    const eFilter = filter('lowpass', E.LP0), eTrem = gain(1), eLfo = osc('sine', E.LIMP_TREMOLO_HZ), eLfoDepth = gain(0), engine = gain(0);
    eSaw.connect(eFilter); eSquare.connect(eSquareMix); eSquareMix.connect(eFilter); eHigh.connect(eHighMix); eHighMix.connect(eFilter);
    eFilter.connect(eTrem); eLfo.connect(eLfoDepth); eLfoDepth.connect(eTrem.gain); eTrem.connect(engine); engine.connect(bus);
    const whineOsc = osc('sine', A.WHINE.F0), whine = gain(0); whineOsc.connect(whine); whine.connect(bus);
    const noiseVoice = (type, f, q) => { const b = filter(type, f, q), g = gain(0); noise.connect(b); b.connect(g); g.connect(bus); return { filter: b, level: g }; };
    const wind = noiseVoice('bandpass', A.WIND.F0, A.WIND.Q);
    const tyres = noiseVoice('bandpass', A.TYRES.F, A.TYRES.Q);
    const scrape = noiseVoice('highpass', A.SCRAPE.F);
    const slip = noiseVoice('bandpass', A.SLIPSTREAM.F, A.SLIPSTREAM.Q);

    // Stage 4: the jet's voices, silent outside a jet race (n.jet.levels, apart from the car's six)
    const JA = JET_AUDIO;
    const tA = osc('sawtooth', JA.SAW_F0), tB = osc('sawtooth', JA.SAW_F0), tFilter = filter('bandpass', JA.BP0, JA.BP_Q), turbine = gain(0);
    tB.detune.value = JA.DETUNE_CENTS;
    tA.connect(tFilter); tB.connect(tFilter); tFilter.connect(turbine); turbine.connect(bus);
    const roar = noiseVoice('lowpass', JA.ROAR_F), hiss = noiseVoice('highpass', JA.HISS_F);
    const pOsc = osc('sine', JA.PULSE_F), pGate = gain(0.5), pLfo = osc('square', JA.PULSE_HZ), pDepth = gain(0.5), pulse = gain(0);
    pLfo.connect(pDepth); pDepth.connect(pGate.gain); pOsc.connect(pGate); pGate.connect(pulse); pulse.connect(bus);   // the gate opens and shuts 3 times a second

    n = {
      jet: { tA, tB, tFilter, levels: { turbine, roar: roar.level, hiss: hiss.level, pulse } },
      master, comp, bus, tunnelFilter, tunnelDelay, fbGain, noiseBuffer,
      eSaw, eSquare, eHigh, eHighMix, eFilter, eTrem, eLfoDepth, whineOsc, wind, tyres, scrape, slip,
      levels: { engine, whine, wind: wind.level, tyres: tyres.level, scrape: scrape.level, slipstream: slip.level },
    };
    music = createMusic(ctx, master, noiseBuffer);
    if (raceOn && song) { music.setSong(song); music.setIntensity(0.05); music.hold(); }
    if (menuOn && song) music.setSong(song);
  }

  const running = () => ctx && ctx.state === 'running';
  const target = (param, v, tau = A.PARAM_TAU) => param.setTargetAtTime(v, ctx.currentTime, tau);

  function silence() {
    if (!n) return;
    for (const k in n.levels) target(n.levels[k].gain, 0);
    for (const k in n.jet.levels) target(n.jet.levels[k].gain, 0);
  }

  /** An oscillator sweeping f0 -> f1 exponentially, 5 ms attack, linear release to 0 at the end. */
  function tone(type, f0, f1, dur, level, delay = 0) {
    const t = ctx.currentTime + delay, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(level, t + SHOT_ATTACK); g.gain.linearRampToValueAtTime(0, t + dur);
    o.connect(g); g.connect(n.bus);
    o.onended = () => { o.disconnect(); g.disconnect(); };
    o.start(t); o.stop(t + dur + ONE_SHOT_RELEASE);
  }
  /** Noise through a filter sweeping f0 -> f1, with the same envelope as tone(). */
  function burst(type, f0, f1, dur, level, delay = 0, pan = 0) {
    const t = ctx.currentTime + delay, s = ctx.createBufferSource(), b = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = n.noiseBuffer; b.type = type;
    b.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) b.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(level, t + SHOT_ATTACK); g.gain.linearRampToValueAtTime(0, t + dur);
    s.connect(b); b.connect(g);
    const p = pan && ctx.createStereoPanner ? ctx.createStereoPanner() : null;     // Stage 4: a barrel roll's sweep is panned
    if (p) { p.pan.value = pan; g.connect(p); p.connect(n.bus); } else g.connect(n.bus);
    s.onended = () => { s.disconnect(); b.disconnect(); g.disconnect(); if (p) p.disconnect(); };
    burstOffset = (burstOffset + 0.37) % (A.NOISE_SECONDS - 1);     // a different stretch of the noise each time
    s.start(t, burstOffset); s.stop(t + dur + ONE_SHOT_RELEASE);
  }

  /**
   * The four sounds of a contact (engine/hitFeel.js), louder and lower with its force, from the side it happened on:
   * scrape (metal along metal), knock (a dull push), crunch (a crash: the blow, tearing metal, bits that fall), smash (a
   * barricade: the blow, cracking wood, a clatter of boards). A laser or a ring only crackles.
   */
  function contact(f) {
    const k = f.force, pan = -0.6 * f.nx;
    switch (f.kind) {
      case 'scrape': burst('bandpass', 3200, 2200, 0.12, 0.1 + 0.6 * k, 0, pan); break;
      case 'knock':
        tone('sine', 170 - 50 * k, 70, 0.14 + 0.1 * k, 0.25 + 0.4 * k); burst('lowpass', 1100, 300, 0.1 + 0.08 * k, 0.2 + 0.5 * k, 0, pan);
        break;
      case 'crunch':
        tone('sine', 110, 38, 0.4, 0.35 + 0.3 * k); burst('lowpass', 2600, 180, 0.35 + 0.2 * k, 0.3 + 0.35 * k, 0, pan);
        for (const [f0, at] of TEAR) burst('bandpass', f0, 0.6 * f0, 0.09, 0.45 * k, at, pan);
        for (const [f0, at] of FALL) tone('triangle', f0, 0.8 * f0, 0.05, 0.09 * k, at);
        break;
      case 'smash':
        tone('sine', 130, 50, 0.22, 0.2 + 0.35 * k); burst('highpass', 900, 2600, 0.1, 0.2 + 0.35 * k, 0, pan);
        for (const [f0, at] of CRACK) burst('bandpass', f0, 0.5 * f0, 0.05, 0.2 + 0.4 * k, at, pan);
        for (const [f0, at] of CLATTER) tone('triangle', f0, 0.7 * f0, 0.05, 0.05 + 0.12 * k, at);
        break;
      default: burst('highpass', 2200, 5200, 0.22, 0.2 + 0.3 * k); tone('sawtooth', 240, 90, 0.18, 0.08 + 0.15 * k);
    }
  }

  /** The menus' own sounds: short, low and dry, so that a hundred of them do not tire. */
  function menuSound(kind) {
    switch (kind) {
      case 'move': tone('triangle', 820, 560, 0.045, 0.07); burst('bandpass', 2600, 1700, 0.03, 0.05); break;
      case 'pick': tone('sine', 210, 92, 0.2, 0.3); burst('bandpass', 480, 2600, 0.26, 0.12); tone('triangle', 660, 660, 0.05, 0.05, 0.01); break;
      case 'back': tone('sine', 150, 96, 0.14, 0.2); burst('bandpass', 1900, 420, 0.2, 0.09); break;
      case 'start': tone('sine', 120, 40, 0.8, 0.42); burst('bandpass', 260, 3400, 0.7, 0.2); burst('lowpass', 900, 90, 1.1, 0.16, 0.12); break;
      default: tone('triangle', 520, 400, 0.04, 0.06);
    }
  }

  /** One-shot sounds (06 section 6.8): the player's events and race-wide events. */
  function play(e) {
    switch (e.type) {
      case 'countdown_tick': tone('sine', 440, 440, 0.12, 0.3); break;
      case 'go': tone('sine', 880, 880, 0.35, 0.35); break;
      case 'boost': {
        const k = e.detail === 'vortex' ? JET_AUDIO.VORTEX_THIRD : 1;                  // Stage 4: the Vortex burst a third higher
        burst('bandpass', 400 * k, 3000 * k, 0.4, 0.3); tone('sine', 220 * k, 660 * k, 0.3, 0.2); break;
      }
      // Stage 4: the jet's events
      case 'barrel_roll': if (e.value !== 0) burst('bandpass', 500, 3000, 0.45, 0.3, 0, 0.7 * Math.sign(e.value)); break;
      case 'ring': {                                       // one after the other: each a step higher, and a chord for a whole line
        const t = ctx.currentTime; ringRun = t - ringAt < 1.8 ? Math.min(ringRun + 1, 5) : 0; ringAt = t;
        const f = 880 * 2 ** ((2 * ringRun) / 12);
        tone('sine', f, f, 0.09, 0.25); tone('sine', 1.5 * f, 1.5 * f, 0.09, 0.25, 0.09);
        if (e.detail === 'line') { tone('sine', 2 * f, 2 * f, 0.3, 0.22, 0.18); tone('triangle', 1.25 * f, 1.25 * f, 0.3, 0.16, 0.18); }
        break;
      }
      case 'gate': tone('triangle', 660, 660, 0.12, 0.3); tone('triangle', 990, 990, 0.22, 0.3, 0.07); break;
      case 'gate_miss': tone('sawtooth', 220, 70, 0.55, 0.22); burst('lowpass', 900, 200, 0.5, 0.25); break;
      case 'deflect': tone('sine', 2400, 2400, 0.12, 0.25); break;
      case 'drift_tier':
        if (e.value >= 2) { tone('square', 990, 990, 0.06, 0.2); tone('square', 990, 990, 0.06, 0.2, 0.08); }
        else tone('square', 660, 660, 0.06, 0.2);
        break;
      case 'overdrive_on': tone('sine', 500, 900, 0.15, 0.2); break;
      case 'jump_launch':
        if (e.detail === 'crest') tone('sine', 240, 420, 0.12, 0.12); else tone('sine', 300, 600, 0.2, 0.2);
        break;
      case 'jump_land':
        if (e.detail === 'hop') { tone('sine', 90, 50, 0.15, clamp(e.value / 30, 0.1, 0.25)); break; }
        tone('sine', 90, 40, 0.25, clamp(e.value / 20, 0.2, 0.6));
        if (e.detail === 'perfect') tone('triangle', 1320, 1320, 0.08, 0.2);
        break;
      case 'near_miss': burst('bandpass', 2000, 500, 0.18, 0.3); break;
      case 'wall_scrape': burst('highpass', 3000, 3000, 0.1, 0.3); break;
      case 'bump': tone('sine', 140, 80, 0.1, 0.3); break;
      case 'hit': burst('lowpass', 800, 800, 0.3, 0.5); tone('sine', 120, 50, 0.3, 0.4); break;
      case 'shield_block': tone('sine', 1500, 700, 0.15, 0.3); break;
      case 'projectile_block': burst('highpass', 2500, 800, 0.12, 0.25); tone('square', 700, 300, 0.08, 0.15); break;
      case 'limp_enter': tone('sawtooth', 400, 80, 0.5, 0.3); break;
      case 'limp_exit': tone('sine', 300, 700, 0.25, 0.25); break;
      case 'wreck':
        if (e.detail === 'crash') break;             // the drone fetches the car: the crash was heard when it happened
        burst('lowpass', 2000, 100, 0.6, 0.5); break;
      case 'respawn': tone('sine', 200, 800, 0.3, 0.25); break;
      case 'weapon_pickup': [660, 880, 1100].forEach((f, k) => tone('triangle', f, f, 0.05, 0.2, 0.05 * k)); break;
      case 'weapon_fire':
        if (e.detail === 'PLASMA_BOLT') tone('square', 1200, 200, 0.15, 0.3);
        else if (e.detail === 'SEEKER_MISSILE') tone('sawtooth', 300, 900, 0.4, 0.25);
        else if (e.detail === 'SHOCK_MINE') { tone('sine', 150, 150, 0.1, 0.3); tone('sine', 1000, 1000, 0.04, 0.2, 0.13); tone('sine', 1000, 1000, 0.04, 0.2, 0.21); }
        else if (e.detail === 'AEGIS_SHIELD') burst('bandpass', 600, 1800, 0.4, 0.25);
        break;
      case 'absorb': tone('sine', 500, 1000, 0.2, 0.25); break;
      case 'flow_up': { const f = 500 + 100 * e.value; tone('triangle', f, f, 0.1, 0.2); break; }
      case 'flow_reset': tone('sawtooth', 300, 150, 0.2, 0.2); break;
      case 'lap': tone('sine', 880, 880, 0.08, 0.25); tone('sine', 1175, 1175, 0.08, 0.25, 0.09); break;
      case 'finish': [660, 880, 990, 1320].forEach((f, k) => tone('sine', f, f, 0.12, 0.25, 0.09 * k)); break;
      default: break;
    }
  }

  return {
    /** From the first keydown or pointerdown: creates the context if needed and resumes it. */
    unlock() {
      if (!Ctor) return;
      if (!ctx) build();
      // 'suspended', or 'interrupted' on iOS after a call or a switch to another app
      if (ctx && ctx.state !== 'running' && ctx.state !== 'closed' && ctx.resume) ctx.resume().catch(() => {});
    },
    setMuted(b) { prefs.muted = !!b; if (n) target(n.master.gain, masterLevel(), 0.02); },
    setVolume(v) { prefs.volume = clamp(+v || 0, 0, 1); if (n) target(n.master.gain, masterLevel(), 0.02); },
    /** Music on or off; the next update() sends the level. `M` (setMuted) still silences everything. */
    setMusic(on) { prefs.music = !!on; },
    setMusicVolume(v) { prefs.musicVolume = clamp(+v || 0, 0, 1); },

    /** A race was created (from the Studio, a URL or Restart): its song holds the first chord until GO. */
    startRace(track, config) {
      if (!Ctor) return;
      const rc = track && track.recipe;
      song = buildSong(rc ? rc.seed : 0, rc ? rc.themeId : 'cyber_grid');
      raceOn = true; menuOn = false;
      if (music) { music.setSong(song); music.setIntensity(0.05); music.hold(); }
      silence();
    },
    /** Back to the menus: the race's voices stop, and its song with them. */
    endRace() {
      if (!Ctor) return;
      raceOn = false; menuOn = false;
      if (music) music.stop();
      silence();
    },

    /** The landing menu is up: the song of the track that RACE starts plays from here on through all the menus, until a race or null. */
    menu(track) {
      if (!Ctor || raceOn) return;
      if (!track) { menuOn = false; if (music) music.stop(); return; }
      const next = buildSong(track.recipe.seed, track.recipe.themeId);
      if (menuOn && song && song.hash === next.hash) return;
      song = next; menuOn = true;
      if (music) { music.stop(); music.setSong(song); }
    },
    /** Once per rendered frame in the menus: `soft` is a screen that lies over the landing menu, or another one than it. */
    updateMenu(dt, soft = false) {
      if (!music || !menuOn || raceOn || !running()) return;
      if (music.mode !== 'play') { music.setIntensity(0); music.start(ctx.currentTime + 0.05); target(n.tunnelFilter.frequency, A.TUNNEL.OPEN_CUTOFF); target(n.fbGain.gain, 0); }
      music.update(soft ? MENU_MUSIC.soft : MENU_MUSIC.open, prefs.music ? MENU_MUSIC.level * prefs.musicVolume : 0, soft ? 'limp' : 'open', dt);
    },
    /** A sound of the menus: 'start' | 'move' | 'pick' | 'back' | 'tick'. The first key wakes the sound up, which takes a moment. */
    ui(kind) {
      if (!n) return;
      if (running()) menuSound(kind); else if (ctx.resume) ctx.resume().then(() => { if (running()) menuSound(kind); }).catch(() => {});
    },

    /**
     * Once per rendered frame while a race exists. `player` is the player's RacerState, `info` = { phase, finalLap, paused },
     * rubbing while it slides along another car, and in a jet race (Stage 4) jet: true and airBrake (it is open).
     * @param {any} player @param {any} track @param {number} dt @param {{phase: string, finalLap: boolean, paused: boolean, rubbing?: boolean, jet?: boolean, airBrake?: boolean}} info
     */
    update(player, track, dt, info) {
      if (!n || !player) return;
      const quiet = !raceOn || info.paused;
      const r = clamp(player.speed / A.SPEED_REF, 0, 1), th = clamp(player.throttle, 0, 1), limp = player.isLimpMode;
      const E = A.ENGINE, f1 = E.F0 + E.F_SPEED * r;
      target(n.eSaw.frequency, f1); target(n.eSquare.frequency, f1 / 2); target(n.eHigh.frequency, 1.5 * f1 + 3);
      target(n.eHighMix.gain, 0.25 * th);
      target(n.eFilter.frequency, (E.LP0 + E.LP_SPEED * r + E.LP_THROTTLE * th) * (limp ? 0.5 : 1));
      target(n.eTrem.gain, limp ? 1 - E.LIMP_TREMOLO_DEPTH / 2 : 1);           // 9 Hz tremolo between 0.5 and 1
      target(n.eLfoDepth.gain, limp ? E.LIMP_TREMOLO_DEPTH / 2 : 0);
      target(n.whineOsc.frequency, (A.WHINE.F0 + A.WHINE.F_SPEED * r) * (player.capacitor < 15 ? 1 - A.WHINE.LOW_DROP : 1));
      target(n.wind.filter.frequency, A.WIND.F0 + A.WIND.F_SPEED * r);
      const L = n.levels, jet = !!info.jet;
      target(L.engine.gain, quiet || jet ? 0 : E.LEVEL + E.LEVEL_THROTTLE * th);
      target(L.whine.gain, quiet || !player.isOverdrive ? 0 : A.WHINE.LEVEL);
      target(L.wind.gain, quiet ? 0 : A.WIND.LEVEL * r * r);
      target(L.tyres.gain, quiet || jet || player.isAirborne ? 0 : A.TYRES.LEVEL * clamp(Math.abs(player.yawSlip) / A.TYRES.SLIP_REF, 0, 1));
      target(L.scrape.gain, quiet || jet || !(player.isScraping || info.rubbing) ? 0 : A.SCRAPE.LEVEL);
      // the jet's voice (Stage 4)
      const JA = JET_AUDIO, jl = n.jet.levels, rj = clamp(player.speed / JA.SPEED_REF, 0, 1), fs = JA.SAW_F0 + JA.SAW_F_SPEED * rj;
      target(n.jet.tA.frequency, fs); target(n.jet.tB.frequency, fs);
      target(n.jet.tFilter.frequency, JA.BP0 + (JA.BP1 - JA.BP0) * rj);
      target(jl.turbine.gain, quiet || !jet ? 0 : JA.TURBINE + JA.TURBINE_THROTTLE * th);
      target(jl.roar.gain, quiet || !jet ? 0 : JA.ROAR * (0.4 + 0.6 * th) * (player.isOverdrive ? JA.ROAR_OVERDRIVE : 1));
      target(jl.hiss.gain, quiet || !jet || !info.airBrake ? 0 : JA.HISS);
      target(jl.pulse.gain, quiet || !jet || !player.isScraping ? 0 : JA.PULSE);
      target(L.slipstream.gain, quiet ? 0 : A.SLIPSTREAM.LEVEL * clamp(player.slipstream, 0, 1));

      // tunnel acoustics at the player's frame (nearest sample)
      const fr = track.frames, N = fr.length, f = fr[Math.min(N - 1, Math.floor((((player.t % 1) + 1) % 1) * N))];
      const inTunnel = f.profileType === 'tunnel' && f.profileBlend > A.TUNNEL.BLEND;
      target(n.tunnelFilter.frequency, inTunnel ? A.TUNNEL.CUTOFF : A.TUNNEL.OPEN_CUTOFF, A.TUNNEL.TAU);
      target(n.fbGain.gain, inTunnel ? A.TUNNEL.FEEDBACK : 0, A.TUNNEL.TAU);

      if (!music || !raceOn) return;
      if (music.mode === 'hold' && (info.phase === 'racing' || info.phase === 'finished')) {   // unlocked after GO
        music.setIntensity(Math.max(music.intensity, 0.3)); music.start(ctx.currentTime + 0.03);
      }
      music.setTempoScale(info.finalLap ? MUSIC.FINAL_LAP_TEMPO : 1);
      const want = musicIntensity({ phase: info.phase, speedFrac: player.speed / MUSIC.SPEED_REF, flowMult: player.flowMultiplier,
        isOverdrive: player.isOverdrive, finalLap: info.finalLap });
      music.update(want, prefs.music ? prefs.musicVolume : 0, info.paused ? 'paused' : limp ? 'limp' : 'open', dt);
    },

    /** Player events and race-wide events become one-shots; GO starts the music on the beat. */
    onEvent(e) {
      if (!n) return;
      if (e.type === 'go' && music && raceOn) { music.setIntensity(Math.max(music.intensity, 0.3)); music.start(ctx.currentTime + 0.03); }
      if (e.racerId !== 0 && e.racerId !== -1) return;
      if (!running()) return;                       // a suspended clock would pile the sounds up for later
      play(e);
    },

    /** A contact of the player's car (engine/hitFeel.js). */
    onContact(f) { if (n && f.id === 0 && running()) contact(f); },

    dispose() {
      if (ctx && ctx.close) ctx.close().catch(() => {});
      ctx = null; n = null; music = null; raceOn = false; Ctor = null;
    },

    /** Read-only, for tests and the debug overlay. */
    get nodes() { return n; },
    get music() { return music; },
    /** The current race's song (06 section 6.9), or null. */
    get song() { return song; },
    get context() { return ctx; },
  };
}
