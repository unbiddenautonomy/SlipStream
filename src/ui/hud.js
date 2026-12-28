// src/ui/hud.js — the race HUD, pause menu and results (plan 06 section 6.5).
//
// createHud(root, { onMenu, isTouch }) -> { update(race, view), onEvent(e), show(name, data), hide(name), toast(text),
//                                  setDebugInfo(info), dispose() }
// show / hide names: race, pause, results, debug, and the four readouts the cockpit visor replaces in first person
// (speed, flow, capacitor, weapon; Stage 2 6.12): hidden with visibility, so nothing else moves.
//
// DOM over the canvas, styled in ui.css, system fonts, no images. DOM writes happen only when a displayed text, width or
// class changes; the speed readout updates at most 10 times a second. Reads RacerState, TrackDef and RaceEvent only.
// Everything in the table of 06 section 6.5. BEST is the better of this race's best lap and the stored record.
// Stage 4 (prompt 8.7), shown only in a jet race: the altitude bar (CHASE view; the ladder has it in first person), the
// boundary warning (after 0.15 s outside the corridor, on the side crossed), the roll indicator in place of the drift
// readout (ready, cooling, unavailable; VORTEX during the burst), the gate and ring counters of the lap, the marker on the next gate, the jet's keys in the pause
// menu, and the toast wreck:corridor. The brake marker (jetPhysics.brakeAhead) says BRAKE, with arrows to the side the bend
// turns to, while the jet is too fast for a bend ahead: it blinks until the brake opens and goes out when the speed fits.
// Stage 5 (prompt 8.3, 8.4): setMedals(times) shows, in a standard race, the next medal time above this race's best lap
// under the lap timer, and a short line at the end of a lap that earns a better medal; the results screen shows the award
// of metaGame.lastSummary() (awardView.js). setConcealed(on) hides the race HUD for Photo Mode without resetting it.
// Hardening pass (prompt 9.2): the lap toast shows the difference to the best lap known before it (lapDeltaText), and
// setHold(text) shows the resume hold's 3, 2, 1.
// Race text pass: the only pop-ups while driving are the lap time (with its difference and a better medal, on one line),
// FINAL LAP and OUT OF BOUNDS. The Flow number pulses when it changes; the drift and slipstream readouts show only in use.
import { THEME_PALETTES, DIFFICULTY_TIERS, deltaT } from '../contracts.js';
import { TUNING } from '../engine/tuning.js';
import { brakeAhead } from '../engine/jetPhysics.js';
import { medalFor } from '../meta/progression.js';
import { controlRows, drawRows } from './controlsCard.js';
import { renderAward, renderCupSummary, renderDailySummary, dailyBestLine, MEDAL_NAMES } from './awardView.js';
import { lettering } from './lettering.js';

const TOAST_TIME = 1.2;        // s
const TOAST_MAX = 3;
const SPEED_HZ = 10;
const DEBUG_HZ = 4;
const REV_MAX = 1.3, REV_PERFECT = [0.62, 0.82];
const DRIFT_MAX = 2.4, DRIFT_TIERS = [0.9, 2.0];
const MAP_SIZE = 180, MAP_PAD = 10;
const MISSILE_WARN = 150;                       // m: the seeker warning
const SEEKER_LOCK = 320, BOLT_REACH = 140, BOLT_ACROSS = 1.5;   // reticle states (06 section 6.5)
const SLIP_SHOW = 0.05;                         // tow strength from which the slipstream readout shows
const FLOW_PULSE = 0.5;                         // s the Flow number pulses after a change
const nowS = () => performance.now() / 1000;
const J = TUNING.jet;
const BOUNDARY_SHOW = 0.15;                    // s outside the corridor before the warning shows (a brush does not flicker)
const BRAKE_HOLD = 0.25;                       // s the brake marker stays once the speed fits (between two bends it does not flicker)
/** The pause menu's items: Resume, Restart, Quit, and in a jet race the five jet settings (prompt 8.9) with their state. */
export const PAUSE_ITEMS = Object.freeze([['Resume', 'resume'], ['Restart', 'restart'], ['Quit to menu', 'quit']]);
export function pauseItems(jet, settings = {}, touch = false) {
  const on = (v) => (v ? 'ON' : 'OFF');
  // on a phone: how it steers (Touch or Tilt), and what no finger can do (the double tap of a key) is left out
  const phone = !touch ? [] : [[`Controls: ${settings.controlMode === 'tilt' ? 'TILT' : 'TOUCH'}`, 'controlMode'],
    ...(settings.controlMode === 'tilt' && !jet ? [[`Tilt gas: ${on(settings.tiltGas === true)}`, 'tiltGas']] : [])];
  const photo = [['Photo', 'photo']];                     // on a phone there is no P key
  if (!jet) return touch ? [...PAUSE_ITEMS, ...phone, ...photo] : PAUSE_ITEMS;
  const items = [...PAUSE_ITEMS, ...phone,
    [`Flight assist: ${on(settings.flightAssist !== false)} (next race)`, 'flightAssist'],
    [`Level camera: ${on(settings.levelCamera !== false)}`, 'levelCamera'],
    [`Invert pitch: ${on(settings.invertPitch === true)}`, 'invertPitch'],
    [`Double-tap roll: ${on(settings.doubleTapRoll !== false)}`, 'doubleTapRoll'],
    [`Roll camera: ${settings.rollCamera === 'spin' ? 'SPIN' : 'STEADY'}`, 'rollCamera']];
  return touch ? [...items.filter((x) => x[1] !== 'doubleTapRoll'), ...photo] : items;
}

/** The results screen's items. A cup race goes on to the next race, never restarts a booked race (Stage 5). */
export const RESULT_ITEMS = Object.freeze([['Restart (R)', 'restart'], ['Menu (Enter)', 'menu'], ['Share', 'share']]);
export function resultItems(summary, touch = false) {
  const cup = summary && summary.cup, photo = touch ? [['Photo', 'photo']] : [];
  if (!cup) return touch ? [...RESULT_ITEMS, ...photo] : RESULT_ITEMS;
  return [...(cup.done ? [['Cups (Enter)', 'cups'], ['Menu', 'menu'], ['Share', 'share']] : [['Next race (Enter)', 'next'], ['Cups', 'cups'], ['Share', 'share']]), ...photo];
}

/** The jet's keys for the pause menu's controls card. */
export const JET_KEYS = Object.freeze([
  ['W / S or Shift', 'speed up / brake'], ['Down / Up arrow', 'climb / dive'], ['A / D', 'bank and turn'], ['Z / X, double tap A / D', 'barrel roll'],
  ['E', 'Overdrive (wings sweep)'], ['F / R', 'fire / absorb'], ['C', 'camera'],
]);

/** A menu label without its key: 'Restart (R)' -> 'Restart'. */
export const touchLabel = (label) => label.replace(/ \((R|Enter)\)$/, '');

/** m:ss.mmm */
export function formatTime(s) {
  if (s === null || s === undefined || !Number.isFinite(s)) return '-:--.---';
  const ms = Math.max(0, Math.round(s * 1000));
  const m = Math.floor(ms / 60000), sec = Math.floor((ms % 60000) / 1000), milli = ms % 1000;
  return `${m}:${String(sec).padStart(2, '0')}.${String(milli).padStart(3, '0')}`;
}
const hex = (n) => '#' + (n >>> 0).toString(16).padStart(6, '0');
const hex8 = (n) => (n >>> 0).toString(16).padStart(8, '0');

// Race text rule: a pop-up says only what nothing else on the screen says. What the car, the sparks, the sound or a readout
// already show gets no words: tows, drift boosts, landings, near misses, Flow, hits, wrecks, pickups, rings.
const TOASTS = {
  wreck: (e) => WRECK_CAUSES[e.detail] || null,
  lap: (e, ctx) => {
    const d = lapDeltaText(e.value, ctx.lapRef);
    return [formatTime(e.value), d, ctx.medal].filter(Boolean).join('  ');
  },
};

/** What a wreck toast names, by the event's detail: only the cause a driver cannot see. */
export const WRECK_CAUSES = Object.freeze({ corridor: 'OUT OF BOUNDS' });
/**
 * The difference of a lap to the best lap known before it (hardening prompt 9.2 c): '−0.412' when faster, '+0.394' when
 * slower (a true minus sign, three decimals), '' with no reference.
 */
export function lapDeltaText(lapSeconds, referenceSeconds) {
  if (!Number.isFinite(lapSeconds) || !Number.isFinite(referenceSeconds) || !(referenceSeconds > 0)) return '';
  const d = Math.round((lapSeconds - referenceSeconds) * 1000) / 1000;
  return `${d < 0 ? '\u2212' : '+'}${Math.abs(d).toFixed(3)}`;
}

/**
 * The toast the HUD shows for an event, or null: only the player's (racer 0) events toast.
 * ctx: { lapRef: the best lap known before this one (s) or null, medal: the better medal this lap earned or '' }
 */
export function toastFor(e, ctx = {}) {
  if (e.racerId !== 0) return null;
  const f = TOASTS[e.type];
  return (f && f(e, ctx)) || null;
}

export function createHud(root, handlers = {}) {
  const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; (parent || hud).appendChild(e); return e; };
  const hud = document.createElement('div');
  hud.className = 'hud hidden';
  root.appendChild(hud);

  // cached writes
  const cache = new WeakMap();
  const memo = (node) => { let m = cache.get(node); if (!m) { m = {}; cache.set(node, m); } return m; };
  const setText = (node, s) => { const m = memo(node); if (m.text !== s) { m.text = s; node.textContent = s; } };
  const setWidth = (node, f) => { const v = `${Math.round(Math.max(0, Math.min(1, f)) * 1000) / 10}%`; const m = memo(node); if (m.w !== v) { m.w = v; node.style.width = v; } };
  const setClass = (node, cls, on) => { const m = memo(node), k = 'c:' + cls; if (m[k] !== on) { m[k] = on; node.classList.toggle(cls, on); } };
  const bar = (parent, cls) => { const b = el('div', `bar ${cls || ''}`, parent); const fill = el('div', 'fill', b); return { b, fill }; };

  // top left: position and lap
  const tl = el('div', 'hud-tl');
  const pos = el('div', 'pos', tl, '- / -');
  const lapEl = el('div', 'lap', tl, 'LAP - / -');
  // top right: times and minimap
  const tr = el('div', 'hud-tr');
  const times = el('div', 'times', tr);
  const row = (label) => { const r = el('div', 'trow', times); el('span', 'tlabel', r, label); return el('span', 'tval', r, formatTime(null)); };
  const tLap = row('LAP'), tBest = row('BEST');
  const medalEl = el('div', 'medal-target hidden', tr, '');
  let medalTimes = null, raceMedal = -1, lastSummary = null;
  const map = el('canvas', 'minimap', tr);
  const mapCtx = map.getContext ? map.getContext('2d') : null;
  let mapBase = null, mapTrack = null, mapXf = null;
  // bottom centre: speed and Flow
  const bc = el('div', 'hud-bc');
  const speedEl = el('div', 'speed', bc, '0');
  const unitEl = el('div', 'unit', bc, 'km/h');
  const flowRow = el('div', 'flow', bc);
  const flowMul = el('span', 'flow-mul', flowRow, '×1');
  const flowBar = bar(flowRow, 'flow-bar');
  // bottom left: Capacitor and drift
  const bl = el('div', 'hud-bl');
  const capLabel = el('div', 'label cap-label', bl, '');
  const capBar = bar(bl, 'cap-bar');
  const driftLabel = el('div', 'label', bl, 'DRIFT');
  const driftBar = bar(bl, 'drift-bar');
  for (const t of DRIFT_TIERS) { const m = el('div', 'mark', driftBar.b); m.style.left = `${(100 * t) / DRIFT_MAX}%`; }
  const pips = el('div', 'pips', bl);
  const pip1 = el('span', 'pip', pips), pip2 = el('span', 'pip', pips);
  // Stage 4: the roll indicator takes the drift readout's place in a jet race
  const rollRow = el('div', 'roll hidden', bl);
  const rollDial = el('span', 'roll-dial', rollRow), rollText = el('span', 'roll-text', rollRow, 'ROLL');
  const gatesEl = el('div', 'gates hidden', bl, ''), ringsEl = el('div', 'rings hidden', bl, '');
  const driftParts = [driftLabel, driftBar.b, pips];
  // bottom right: weapon slot (Combat mode, slice 9) and slipstream
  const br = el('div', 'hud-br');
  const weaponEl = el('div', 'weapon hidden', br, '');
  const slipLabel = el('div', 'label', br, 'SLIPSTREAM');
  const slipBar = bar(br, 'slip-bar');
  // centre: countdown, rev meter, toasts, reticle
  const centre = el('div', 'hud-centre');
  const countEl = el('div', 'count', centre, '');
  const revWrap = el('div', 'rev hidden', centre);
  const revBar = bar(revWrap, 'rev-bar');
  const band = el('div', 'band', revBar.b);
  band.style.left = `${(100 * REV_PERFECT[0]) / REV_MAX}%`; band.style.width = `${(100 * (REV_PERFECT[1] - REV_PERFECT[0])) / REV_MAX}%`;
  el('div', 'label', revWrap, 'LAUNCH');
  const toastBox = el('div', 'toasts', centre);
  const brakeEl = el('div', 'brake-mark hidden', centre);
  for (const part of ['left', 'word', 'right']) el('span', part, brakeEl, part === 'word' ? 'BRAKE' : '');
  const missEl = el('div', 'gate-miss hidden', centre, 'GATE MISSED');
  // the marker on the next gate: a frame around it with the distance, or an arrow on the margin toward it
  const gateEl = el('div', 'gate-mark hidden', hud), gateArrow = el('div', 'arrow', gateEl), gateDist = el('div', 'dist', gateEl, '');
  const reticle = el('div', 'reticle hidden', hud);
  // Stage 4: the altitude bar (left edge) and the boundary warning
  const altEl = el('div', 'alt hidden', hud);
  const altCeil = el('div', 'alt-ceil', altEl), altFloor = el('div', 'alt-floor', altEl), altCaret = el('div', 'alt-caret', altEl);
  const altVal = el('div', 'alt-val', altEl, '0');
  const edgeEl = el('div', 'edge hidden', hud), edgeText = el('div', 'edge-text', edgeEl, 'LEAVING CORRIDOR');
  const missileEl = el('div', 'missile hidden', hud, '!');
  missileEl.setAttribute('role', 'img'); missileEl.setAttribute('aria-label', 'Missile');
  // debug overlay
  const debugEl = el('div', 'debug hidden', root);
  const parts = { speed: [speedEl, unitEl], flow: [flowRow], capacitor: [capLabel, capBar.b], weapon: [weaponEl] };
  const partVisible = (name, on) => { for (const n of parts[name]) n.style.visibility = on ? '' : 'hidden'; };
  let debugInfo = {}, debugNext = 0;
  // menus: pause and results
  const pauseEl = el('div', 'menu pause hidden', root);
  const resultsEl = el('div', 'menu results hidden', root);

  let lastFlow = 0, flowUp = false, flowUntil = 0;
  let lastSpeedAt = -1, countUntil = 0, lastLap = -1, toasts = [];
  let curView = null, raceBestLap = Infinity;          // hardening: the lap toast's reference
  let jetShown = false, outsideSince = -1, vortexUntil = 0, ringsLap = 0, gatesLap = 0, ringsLapOf = -1;   // Stage 4
  let brakeUntil = -1, brakeSide = 0;                  // the brake marker, on the race clock
  const shown = new Set();

  // ---------------------------------------------------------------------------------------------- minimap
  function drawMapBase(track) {
    mapTrack = track; mapBase = null; mapXf = null;
    if (!mapCtx) return;
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2), px = Math.round(MAP_SIZE * dpr);
    map.width = px; map.height = px;
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const f of track.frames) { x0 = Math.min(x0, f.position.x); x1 = Math.max(x1, f.position.x); z0 = Math.min(z0, f.position.z); z1 = Math.max(z1, f.position.z); }
    const k = (MAP_SIZE - 2 * MAP_PAD) * dpr / Math.max(x1 - x0, z1 - z0, 1);
    const ox = (px - (x1 - x0) * k) / 2, oz = (px - (z1 - z0) * k) / 2;
    mapXf = { k, ox, oz, x0, z0, dpr };
    const off = document.createElement('canvas'); off.width = px; off.height = px;
    const c = off.getContext('2d');
    c.lineWidth = 3 * dpr; c.strokeStyle = 'rgba(200, 220, 255, 0.55)'; c.lineJoin = 'round';
    c.beginPath();
    track.frames.forEach((f, i) => { const X = ox + (f.position.x - x0) * k, Y = oz + (f.position.z - z0) * k; if (i === 0) c.moveTo(X, Y); else c.lineTo(X, Y); });
    c.closePath(); c.stroke();
    const f0 = track.frames[0];
    c.fillStyle = '#ffffff'; c.fillRect(ox + (f0.position.x - x0) * k - 3 * dpr, oz + (f0.position.z - z0) * k - 3 * dpr, 6 * dpr, 6 * dpr);
    mapBase = off;
  }
  const P = { x: 0, y: 0, z: 0 };
  function drawMap(race, view) {
    if (!mapCtx || !mapBase) return;
    const { k, ox, oz, x0, z0, dpr } = mapXf;
    mapCtx.clearRect(0, 0, map.width, map.height);
    mapCtx.drawImage(mapBase, 0, 0);
    const pal = THEME_PALETTES[race.track.recipe ? race.track.recipe.themeId : 'cyber_grid'] || THEME_PALETTES.cyber_grid;
    const frames = race.track.frames;
    if (view && view.ghost) {                       // the ghost: translucent, under the racers
      const f = frames[Math.floor(view.ghost.t * frames.length) % frames.length];
      mapCtx.globalAlpha = 0.55; mapCtx.fillStyle = hex(pal.ghostCar);
      mapCtx.beginPath(); mapCtx.arc(ox + (f.position.x - x0) * k, oz + (f.position.z - z0) * k, 4 * dpr, 0, 2 * Math.PI); mapCtx.fill();
      mapCtx.globalAlpha = 1;
    }
    const order = race.racers.slice().sort((a, b) => (a.isPlayer ? 1 : 0) - (b.isPlayer ? 1 : 0));   // the player on top
    for (const r of order) {
      const f = race.track.frames[Math.floor(r.t * race.track.frames.length) % race.track.frames.length];
      P.x = f.position.x; P.z = f.position.z;
      mapCtx.fillStyle = r.isPlayer ? '#ffffff' : hex(pal.rivalCar);
      mapCtx.beginPath(); mapCtx.arc(ox + (P.x - x0) * k, oz + (P.z - z0) * k, (r.isPlayer ? 4.5 : 3.2) * dpr, 0, 2 * Math.PI); mapCtx.fill();
    }
  }

  // ---------------------------------------------------------------------------------------------- toasts
  function toast(text) {
    if (!text) return;
    const node = el('div', 'toast', toastBox, text);
    toasts.push({ node, until: nowS() + TOAST_TIME });
    while (toasts.length > TOAST_MAX) toasts.shift().node.remove();
  }
  function ageToasts() {
    const t = nowS();
    while (toasts.length && toasts[0].until <= t) toasts.shift().node.remove();
  }

  // ---------------------------------------------------------------------------------------------- per frame
  function update(race, view) {
    if (!race) return;
    curView = view;
    if (race.track !== mapTrack) drawMapBase(race.track);
    const me = race.racers[0], n = race.racers.length, laps = race.config.laps;
    setText(pos, `${me.rank} / ${n}`);
    setText(lapEl, `LAP ${Math.max(1, Math.min(me.lap, laps))} / ${laps}`);
    if (me.lap !== lastLap) {
      if (lastLap >= 0 && laps >= 2 && me.lap === laps && !me.finished) toast('FINAL LAP');
      lastLap = me.lap;
    }
    setText(tLap, formatTime(me.lap >= 1 && !me.finished ? me.lapTime : null));
    const stored = view && Number.isFinite(view.storedBestLap) ? view.storedBestLap : null;   // the track's record (slice 10)
    setText(tBest, formatTime(me.bestLapTime !== null && (stored === null || me.bestLapTime < stored) ? me.bestLapTime : stored));
    if (medalTimes) {
      const k = me.bestLapTime !== null ? medalFor(me.bestLapTime, medalTimes) : -1, next = k + 1;
      setText(medalEl, next < medalTimes.length ? `${MEDAL_NAMES[next]} ${formatTime(medalTimes[next])}` : `${MEDAL_NAMES[k]} reached`);
    }
    const t = nowS();
    if (t - lastSpeedAt >= 1 / SPEED_HZ) { lastSpeedAt = t; setText(speedEl, String(Math.round(me.speed * 3.6))); }
    setText(flowMul, `×${me.flowMultiplier}`);
    if (me.flowMultiplier !== lastFlow) { if (lastFlow > 0) { flowUp = me.flowMultiplier > lastFlow; flowUntil = t + FLOW_PULSE; } lastFlow = me.flowMultiplier; }
    setClass(flowMul, 'up', t < flowUntil && flowUp); setClass(flowMul, 'lost', t < flowUntil && !flowUp);
    setWidth(flowBar.fill, me.flowMultiplier >= 5 ? 1 : me.flowProgress);
    setWidth(capBar.fill, me.capacitor / 100);
    setClass(capBar.b, 'overdrive', me.isOverdrive);
    setClass(capBar.b, 'low', !me.isLimpMode && me.capacitor < 15);
    setClass(capBar.b, 'limp', me.isLimpMode);
    setText(capLabel, me.isLimpMode ? `SYSTEM LIMP ${me.limpTimer.toFixed(1)}` : '');
    setWidth(driftBar.fill, me.driftDir !== 0 ? me.driftCharge / DRIFT_MAX : 0);
    setClass(pip1, 'on', me.driftDir !== 0 && me.driftTier >= 1);
    setClass(pip2, 'on', me.driftDir !== 0 && me.driftTier >= 2);
    for (const n of driftParts) setClass(n, 'idle', me.driftDir === 0);
    const combat = race.config.mode === 'combat';
    setClass(weaponEl, 'hidden', !combat);
    if (combat) setText(weaponEl, me.aegisTimer > 0 ? `AEGIS ${me.aegisTimer.toFixed(1)}` : me.heldWeapon ? me.heldWeapon.replace(/_/g, ' ') : '—');
    setClass(missileEl, 'hidden', !(combat && race.threatDistance && race.threatDistance(0) < MISSILE_WARN));
    setWidth(slipBar.fill, me.slipstream);
    setClass(slipLabel, 'idle', me.slipstream < SLIP_SHOW); setClass(slipBar.b, 'idle', me.slipstream < SLIP_SHOW);
    const counting = race.phase === 'grid' || race.phase === 'countdown';
    setClass(revWrap, 'hidden', !counting || race.playerAutopilot);
    if (counting) setWidth(revBar.fill, me.launchRev / REV_MAX);
    setClass(revBar.b, 'perfect', me.launchRev >= REV_PERFECT[0] && me.launchRev <= REV_PERFECT[1]);
    setClass(revBar.b, 'over', me.launchRev >= 1.05);
    if (countUntil && t >= countUntil) { setText(countEl, ''); countUntil = 0; }
    const fp = !!(view && view.cameraMode === 'FIRST_PERSON');
    setClass(reticle, 'hidden', !fp);
    if (fp) {
      let lock = false, line = false;
      if (combat && (me.heldWeapon === 'SEEKER_MISSILE' || me.heldWeapon === 'PLASMA_BOLT')) {
        const L = race.track.length;
        for (const r of race.racers) {
          if (r === me || r.respawnTimer > 0 || r.finished || r.isGhost) continue;
          const d = deltaT(me.t, r.t) * L;
          if (d > 0 && d <= SEEKER_LOCK) lock = true;
          if (d > 0 && d <= BOLT_REACH && Math.abs(r.x - me.x) < BOLT_ACROSS) line = true;
        }
      }
      setClass(reticle, 'brackets', me.heldWeapon === 'SEEKER_MISSILE' && lock);
      setClass(reticle, 'solid', me.heldWeapon === 'PLASMA_BOLT' && line);
    }
    updateJet(race, view, me, fp, t);
    drawMap(race, view);
    ageToasts();
    if (shown.has('debug') && t >= debugNext) { debugNext = t + 1 / DEBUG_HZ; writeDebug(race); }
  }

  function writeDebug(race) {
    const me = race.racers[0], tr = race.track, f = tr.frames[Math.floor(me.t * tr.frames.length) % tr.frames.length];
    const d = debugInfo;
    const lines = [
      `fps ${d.fps !== undefined ? d.fps.toFixed(0) : '-'}   physics ${d.msPerStep !== undefined ? d.msPerStep.toFixed(3) : '-'} ms/step (${race.racers.length} racers)`,
      `t ${me.t.toFixed(4)}   x ${me.x.toFixed(2)}   ${me.speed.toFixed(1)} m/s   damage ${me.damage.toFixed(2)}`,
      `chunk ${f.chunkId} #${f.chunkIndex}   speed class ${f.speedClass}   ${f.profileType}`,
      `track ${tr.recipe ? tr.recipe.id : '-'} ${tr.recipe ? DIFFICULTY_TIERS[tr.recipe.tier] : ''}   attempt ${tr.attempt}`,
      `geometryHash ${hex8(tr.geometryHash)}   exactHash ${tr.exactHash}`,
      `speedScale ${race.config.speedScale}   obstacles ${race.obstacles.length} of ${tr.obstacles.length}   crestHops ${race.config.crestHops ? 'on' : 'off'}   breakables ${race.config.breakables ? 'on' : 'off'}`,
      `song ${d.song || '-'}   pad ${d.padId || '-'}   storage ${d.storage || '-'}`,
    ];
    if (d.render) {
      const r = d.render, m = d.memory || {};
      lines.push(`quality ${r.quality}   pixel ratio ${r.pixelRatio.toFixed(3)}   msaa ${r.samples}   ${r.width}x${r.height}   calls ${r.calls}   triangles ${r.triangles}`
        + `   geometries ${m.geometries ?? '-'}   textures ${m.textures ?? '-'}   programs ${m.programs ?? '-'}`);
    }
    setText(debugEl, lines.join('\n'));
  }

  // ---------------------------------------------------------------------------------------------- events
  /** The jet race's readouts; in a car race they stay hidden and the drift readout stays. */
  function updateJet(race, view, me, fp, t) {
    const jet = !!race.jetRace && !!(view && view.corridor);
    if (jet !== jetShown) {
      jetShown = jet;
      for (const n of driftParts) setClass(n, 'hidden', jet);
      setClass(rollRow, 'hidden', !jet); setClass(ringsEl, 'hidden', !jet); setClass(gatesEl, 'hidden', !jet);
      if (!jet) { setClass(altEl, 'hidden', true); setClass(edgeEl, 'hidden', true); for (const n of [brakeEl, missEl, gateEl]) setClass(n, 'hidden', true); }
    }
    if (!jet) return;
    const tk = view.corridor, p = view.player || me, i = Math.floor(p.t * tk.N) % tk.N, xs = tk.jet.xs[i], yh = tk.jet.yh[i];
    // altitude bar, CHASE only: 0 to the hard ceiling
    setClass(altEl, 'hidden', fp);
    if (!fp) {
      const pc = (v) => Math.max(0, Math.min(1, v / J.HARD_UP));
      const mm = memo(altCaret), bottom = `${Math.round(pc(p.y) * 1000) / 10}%`;
      if (mm.b !== bottom) { mm.b = bottom; altCaret.style.bottom = bottom; }
      const mc = memo(altCeil), cb = `${Math.round(pc(yh) * 1000) / 10}%`;
      if (mc.b !== cb) { mc.b = cb; altCeil.style.bottom = cb; }
      const mf = memo(altFloor), fb = `${Math.round(pc(J.Y_MIN) * 1000) / 10}%`;
      if (mf.b !== fb) { mf.b = fb; altFloor.style.bottom = fb; }
      setClass(altCeil, 'near', yh - p.y < 4); setClass(altFloor, 'near', p.y - J.Y_MIN < 4);
      setText(altVal, String(Math.round(p.y)));
    }
    // boundary warning: on the side crossed, after BOUNDARY_SHOW s outside, for as long as it is
    const side = p.x > xs ? 'right' : p.x < -xs ? 'left' : p.y > yh ? 'top' : p.y < J.Y_MIN ? 'bottom' : '';
    if (side && !(me.respawnTimer > 0)) { if (outsideSince < 0) outsideSince = race.time; } else outsideSince = -1;
    const warn = outsideSince >= 0 && race.time - outsideSince >= BOUNDARY_SHOW;
    setClass(edgeEl, 'hidden', !warn);
    for (const sd of ['left', 'right', 'top', 'bottom']) setClass(edgeEl, sd, warn && side === sd);
    // the marker on the next gate, and the word when one was missed (in the brake marker's place)
    const g = view.gate, missed = race.aux[0].jet.missT > 0 && !(me.respawnTimer > 0);
    setClass(gateEl, 'hidden', !g); setClass(missEl, 'hidden', !missed);
    if (g) {
      const mg = memo(gateEl), pos = `translate(${(100 * g.x).toFixed(2)}vw, ${(100 * g.y).toFixed(2)}vh)`, turn = `rotate(${Math.round((g.angle * 180) / Math.PI)}deg)`;
      if (mg.p !== pos) { mg.p = pos; gateEl.style.transform = pos; }
      if (mg.a !== turn) { mg.a = turn; gateArrow.style.transform = turn; }
      setClass(gateEl, 'off', g.off);
      setText(gateDist, `${10 * Math.round(g.d / 10)} m`);
    }
    // brake marker
    const bend = race.phase === 'racing' && !me.finished && !(me.respawnTimer > 0) ? brakeAhead(me, race.aux[0], tk) : 0;
    if (bend) { brakeSide = bend; brakeUntil = race.time + BRAKE_HOLD; }
    const markLeft = brakeUntil - race.time;               // a new race's clock starts lower: an old time is no reason to show
    setClass(brakeEl, 'hidden', !(markLeft > 0 && markLeft <= BRAKE_HOLD) || race.phase !== 'racing' || me.finished || missed);
    setClass(brakeEl, 'turn-left', brakeSide < 0); setClass(brakeEl, 'turn-right', brakeSide > 0); setClass(brakeEl, 'braking', me.airBrakeOpen > 0.5);
    // roll indicator: ready, cooling down (an arc over the cooldown), unavailable; VORTEX +22 % during the burst
    const able = !me.isLimpMode && me.capacitor > J.ROLL_COST, cooling = me.barrelCooldown > 0;
    setClass(rollRow, 'off', !able); setClass(rollRow, 'cooling', able && cooling); setClass(rollRow, 'ready', able && !cooling);
    const f = cooling ? 1 - Math.min(1, me.barrelCooldown / J.ROLL_COOLDOWN) : 1, mr = memo(rollDial), deg = `${Math.round(f * 36) * 10}deg`;
    if (mr.d !== deg) { mr.d = deg; rollDial.style.setProperty('--roll', deg); }
    setText(rollText, t < vortexUntil ? `VORTEX +${Math.round(J.VORTEX.power * 100)} %` : !able ? 'ROLL —' : cooling ? 'ROLL' : 'ROLL READY');
    // gates and rings of this lap
    if (me.lap !== ringsLapOf) { ringsLapOf = me.lap; ringsLap = 0; gatesLap = 0; }
    setText(gatesEl, `gates ${gatesLap} / ${race.jetElements ? race.jetElements.gates.length : 0}`);
    setText(ringsEl, `rings ${ringsLap} / ${race.jetElements ? race.jetElements.rings.length : 0}`);
  }

  function onEvent(e) {
    if (e.racerId === 0 && e.type === 'ring') ringsLap++;
    if (e.racerId === 0 && e.type === 'gate') gatesLap++;
    let medal = '';
    if (e.racerId === 0 && e.type === 'lap' && medalTimes) {             // Stage 5: a lap that earns a better medal, on the lap's own line
      const m = medalFor(e.value, medalTimes);
      if (m > raceMedal) { raceMedal = m; medal = MEDAL_NAMES[m]; }
    }
    if (e.racerId === 0 && e.type === 'boost' && e.detail === 'vortex') vortexUntil = nowS() + J.VORTEX.time;
    if (e.type === 'countdown_tick') { setText(countEl, String(e.value)); countUntil = 0; return; }
    if (e.type === 'go') { setText(countEl, 'GO'); countUntil = nowS() + 0.8; return; }
    let lapRef = null;
    if (e.racerId === 0 && e.type === 'lap') {                          // the best lap known before this one
      const stored = curView && Number.isFinite(curView.storedBestLap) ? curView.storedBestLap : Infinity;
      const ref = Math.min(stored, raceBestLap);
      lapRef = Number.isFinite(ref) ? ref : null;
      raceBestLap = Math.min(raceBestLap, e.value);
    }
    toast(toastFor(e, { lapRef, medal }));
  }

  // ---------------------------------------------------------------------------------------------- menus
  const isTouch = () => !!(handlers.isTouch && handlers.isTouch());
  function menu(node, title, items, index, menuName) {
    node.textContent = '';
    if (title) el('div', 'menu-title', node).appendChild(lettering(title));
    items.forEach(([label, key], i) => {
      const b = el('button', `menu-item${i === index ? ' hi' : ''}`, node, label);
      b.type = 'button';
      b.addEventListener('click', () => { if (handlers.onMenu) handlers.onMenu(menuName, key); });
    });
  }

  function renderResults(data) {
    resultsEl.textContent = '';
    el('div', 'menu-title', resultsEl).appendChild(lettering('Results'));
    const table = el('table', 'results-table', resultsEl);
    const head = el('tr', '', table);
    for (const h of ['#', '', 'TOTAL', 'BEST LAP']) el('th', '', head, h);
    for (const r of data.results) {
      const rowEl = el('tr', r.isPlayer ? 'me' : '', table);
      el('td', '', rowEl, String(r.rank));
      el('td', '', rowEl, r.isPlayer ? 'YOU' : `RIVAL ${r.racerId}`);
      el('td', '', rowEl, (r.finished ? '' : 'DNF ') + formatTime(r.totalTime));
      el('td', '', rowEl, formatTime(r.bestLapTime));
    }
    // Stage 5: the award; it counts up only the first time this summary is shown (a menu move redraws the screen)
    if (data.summary && data.summary.cup) renderCupSummary(resultsEl, data.summary.cup, data.results, data.cupInfo || {});
    if (data.summary && data.summary.daily) renderDailySummary(resultsEl, data.summary.daily, data.dailyInfo || {});
    else if (data.dailyInfo && data.dailyInfo.counted === false) el('div', 'award-note daily-best', resultsEl, dailyBestLine(null, { counted: false }));
    if (data.challengeLine) el('div', 'challenge-line', resultsEl, data.challengeLine);
    renderAward(resultsEl, data.summary || null, { credits: data.credits === null ? null : data.credits || 0, animate: data.summary !== lastSummary });
    lastSummary = data.summary || null;
    const box = el('div', 'menu-items', resultsEl);
    resultItems(data.summary, isTouch()).forEach(([label, key], i) => {
      const b = el('button', `menu-item${i === (data.index || 0) ? ' hi' : ''}`, box, isTouch() ? touchLabel(label) : label);
      b.type = 'button';
      b.addEventListener('click', () => { if (handlers.onMenu) handlers.onMenu('results', key); });
    });
  }

  function show(name, data = {}) {
    shown.add(name);
    if (name === 'race') { hud.classList.remove('hidden'); raceMedal = -1; lastLap = -1; lastFlow = 0; flowUntil = 0; raceBestLap = Infinity; ringsLapOf = -1; vortexUntil = 0; outsideSince = -1; toasts.forEach((q) => q.node.remove()); toasts = []; setText(countEl, ''); }
    else if (name === 'pause') {
      menu(pauseEl, 'Paused', pauseItems(!!data.jet, data.settings, isTouch()), data.index || 0, 'pause');
      const rows = isTouch() ? controlRows(!!data.jet, data.settings) : data.jet ? JET_KEYS : null;     // Stage 4: the jet's keys; on a phone, the on-screen controls
      if (rows) drawRows(el('div', 'menu-keys', pauseEl), rows);
      pauseEl.classList.remove('hidden');
    }
    else if (name === 'results') { renderResults(data); resultsEl.classList.remove('hidden'); }
    else if (name === 'debug') { debugEl.classList.remove('hidden'); debugNext = 0; }
    else if (parts[name]) partVisible(name, true);
  }
  function hide(name) {
    shown.delete(name);
    if (name === 'race') hud.classList.add('hidden');
    else if (name === 'pause') pauseEl.classList.add('hidden');
    else if (name === 'results') resultsEl.classList.add('hidden');
    else if (name === 'debug') debugEl.classList.add('hidden');
    else if (parts[name]) partVisible(name, false);
  }

  function dispose() {
    hud.remove(); debugEl.remove(); pauseEl.remove(); resultsEl.remove();
  }

  return {
    update, onEvent, show, hide, toast, dispose,
    setDebugInfo(info) { debugInfo = info; },
    /** Stage 5: the four medal times of a standard race ([bronze, silver, gold, ace], s), or null to show none. */
    setMedals(times) { medalTimes = times; medalEl.classList.toggle('hidden', !times); },
    isShown: (name) => shown.has(name),
    /** Stage 5 Photo Mode: hide the race HUD (true) or show it again (false) without resetting it, as show('race') does. */
    setConcealed(on) { hud.classList.toggle('concealed', !!on); },
    /** Hardening: the resume hold's 3, 2, 1 in the countdown element ('' clears it). */
    setHold(text) { setText(countEl, text); countUntil = 0; },
    menuSize: { pause: PAUSE_ITEMS.length, results: RESULT_ITEMS.length },
  };
}
