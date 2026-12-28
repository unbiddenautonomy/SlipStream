// src/ui/input.js — keyboard, gamepad and touch (plan 06 section 6.2; 01 item F4; mobile plan section 5.1).
//
// createInput(target = window, nav = globalThis.navigator)
//   -> { sample(out, jet), consumeAction(name), pollGamepad(), padId, dispose(), setDoubleTap(on),
//        touch, press(name), releaseTouch(), lastDevice, useDevice(name) }
//
// touch holds the on-screen controls' values (touchControls.js writes them once per frame) and press() sets one edge.
// lastDevice is the device used last ('keys' | 'pad' | 'touch'): a bound key or any pad input takes over by itself, a
// finger through useDevice('touch'). The touch values are let go when another device takes over.
//
// All devices feed one held state and one set of edge flags, so nothing downstream knows which device was used.
// Poll the pad once per rendered frame; sample once per fixed step. An edge set by a key press or a poll stays set
// until the next `sample` (step actions) or `consumeAction` (UI actions) takes it: a press is never lost in a frame
// that runs no step, and never delivered twice in a frame that runs several.
import { KEYMAP, GAMEPAD_MAP } from '../contracts.js';
import { TUNING } from '../engine/tuning.js';

const I = TUNING.input;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Held actions (key down to key up). */
const HELD = ['steerLeft', 'steerRight', 'throttle', 'brake', 'airBrake', 'overdrive', 'jetThrottle', 'jetBrake', 'jetClimb', 'jetDive'];
/** Edge actions delivered to exactly one fixed step by `sample`. */
const STEP_EDGES = ['fire', 'absorb', 'respawn', 'rollLeft', 'rollRight'];
/** Edge actions taken by the UI with `consumeAction`. */
const UI_EDGES = ['camera', 'pause', 'mute', 'musicToggle', 'ghostToggle', 'debugOverlay', 'qualityCycle', 'theme1', 'theme2', 'theme3', 'theme4', 'themeReset', 'garage', 'photoMode'];
/** Stage 2 look keys (keyboard only): theme1..theme4 are KEYMAP.reservedThemeKeys[0..3], themeReset is KEYMAP.themeReset. */
const LOOK_KEYS = Object.freeze({
  theme1: [KEYMAP.reservedThemeKeys[0]], theme2: [KEYMAP.reservedThemeKeys[1]], theme3: [KEYMAP.reservedThemeKeys[2]], theme4: [KEYMAP.reservedThemeKeys[3]],
  themeReset: KEYMAP.themeReset,
});
/** Edges a pad press can set (06 section 6.2). */
const PAD_EDGES = ['fire', 'absorb', 'respawn', 'camera', 'ghostToggle', 'pause', 'rollLeft', 'rollRight'];
/**
 * Menu navigation, for the pause overlay, the results screen and the Studio only (06 sections 6.2 "Menus" and 6.5
 * "Results"). Not gameplay bindings, so they are not in KEYMAP: arrows and W/S move the highlight, Enter activates (and
 * returns to the Studio from the results), R restarts. On a pad: d-pad up and down, button 0 activates (restarts on the
 * results), button 1 backs out (resumes, or returns to the Studio from the results).
 */
const MENU_KEYS = Object.freeze({ menuUp: ['ArrowUp', 'KeyW'], menuDown: ['ArrowDown', 'KeyS'], menuLeft: ['ArrowLeft', 'KeyA'], menuRight: ['ArrowRight', 'KeyD'], enter: ['Enter', 'NumpadEnter'], restart: ['KeyR'] });
const MENU_PAD = Object.freeze({ menuUp: [12], menuDown: [13], menuLeft: [14], menuRight: [15], menuOk: [0], menuBack: [1] });
const MENU_EDGES = Object.keys({ ...MENU_KEYS, ...MENU_PAD });

/** A stick axis, -1 ... 1, through the deadzone and the 1.5-power curve. */
export function shape(a) {
  const u = clamp((Math.abs(a) - I.PAD_DEADZONE) / (1 - I.PAD_DEADZONE), 0, 1);
  return Math.sign(a) * u * Math.sqrt(u);
}
/** An analog trigger button. */
export function trigger(b) {
  const v = b ? b.value : 0;
  return v < I.PAD_TRIGGER_MIN ? 0 : Math.min(v, 1);
}

// code -> list of actions, built once
const CODE_ACTIONS = new Map();
const bind = (action, codes) => { for (const c of codes) { if (!CODE_ACTIONS.has(c)) CODE_ACTIONS.set(c, []); CODE_ACTIONS.get(c).push(action); } };
for (const a of [...HELD, ...STEP_EDGES, ...UI_EDGES]) bind(a, LOOK_KEYS[a] || KEYMAP[a]);
const MENU_CODE_ACTIONS = new Map();
for (const [a, codes] of Object.entries(MENU_KEYS)) for (const c of codes) { if (!MENU_CODE_ACTIONS.has(c)) MENU_CODE_ACTIONS.set(c, []); MENU_CODE_ACTIONS.get(c).push(a); }
const BOUND = new Set([...CODE_ACTIONS.keys(), ...MENU_CODE_ACTIONS.keys()]);

const isTextField = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable === true);
/** Keys pressed in a text field, or inside a panel marked data-own-keys (the Studio), belong to that element. */
const ownsKeys = (el) => isTextField(el) || !!(el && typeof el.closest === 'function' && el.closest('[data-own-keys]'));

export function createInput(target = globalThis.window, nav = globalThis.navigator) {
  const keysDown = new Set();               // codes held
  const edges = new Set();                  // pending edge flags, shared by both devices
  const pad = { steer: 0, pitch: 0, throttle: 0, brake: 0, airBrake: false, overdrive: false };
  const padPrev = new Map();                // edge action -> held at the previous poll
  let padId = null;
  // Stage 4: a double tap of a steer key is a barrel roll. `tap` is the last short press of one: its code, when it
  // went down (ms) and whether it came up again within TAP_HOLD.
  const tap = { code: '', down: 0, released: false };
  let doubleTap = true;
  let lastSteer = 0;                        // -1 or 1: the steer key pressed last, which wins while both are held
  const touch = { steer: 0, pitch: 0, throttle: 0, brake: 0, airBrake: false, overdrive: false };
  let device = 'keys';
  function releaseTouch() { touch.steer = 0; touch.pitch = 0; touch.throttle = 0; touch.brake = 0; touch.airBrake = false; touch.overdrive = false; }
  function useDevice(name) { if (name !== device) { device = name; if (name !== 'touch') releaseTouch(); } }
  const stamp = (e) => (Number.isFinite(e.timeStamp) && e.timeStamp > 0 ? e.timeStamp : Date.now());

  const held = (action) => { for (const c of KEYMAP[action]) if (keysDown.has(c)) return true; return false; };

  function onKeyDown(e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;          // Ctrl and Alt are never bound
    if (!BOUND.has(e.code) || ownsKeys(e.target)) return;
    e.preventDefault();
    if (e.repeat) return;
    useDevice('keys');
    keysDown.add(e.code);
    for (const a of CODE_ACTIONS.get(e.code) || []) if (!HELD.includes(a)) edges.add(a);
    const side = KEYMAP.steerLeft.includes(e.code) ? 'rollLeft' : KEYMAP.steerRight.includes(e.code) ? 'rollRight' : null;
    if (side) {
      lastSteer = side === 'rollLeft' ? -1 : 1;
      const now = stamp(e);
      if (doubleTap && tap.code === e.code && tap.released && now - tap.down <= I.DOUBLE_TAP * 1000) { edges.add(side); tap.code = ''; }
      else { tap.code = e.code; tap.down = now; tap.released = false; }
    }
    for (const a of MENU_CODE_ACTIONS.get(e.code) || []) edges.add(a);
  }
  function onKeyUp(e) {
    if (BOUND.has(e.code) && !ownsKeys(e.target)) e.preventDefault();
    keysDown.delete(e.code);
    if (e.code === tap.code) { if (stamp(e) - tap.down <= I.TAP_HOLD * 1000) tap.released = true; else tap.code = ''; }
  }
  function onBlur() { keysDown.clear(); tap.code = ''; lastSteer = 0; }

  if (target && target.addEventListener) {
    target.addEventListener('keydown', onKeyDown);
    target.addEventListener('keyup', onKeyUp);
    target.addEventListener('blur', onBlur);
  }

  function clearPad() {
    pad.steer = 0; pad.pitch = 0; pad.throttle = 0; pad.brake = 0; pad.airBrake = false; pad.overdrive = false;
    padPrev.clear();
    padId = null;
  }

  function pollGamepad() {
    if (!nav || typeof nav.getGamepads !== 'function') return;
    const list = nav.getGamepads() || [];
    let gp = null;
    for (const p of list) if (p && p.connected && p.mapping === 'standard') { gp = p; break; }
    if (!gp) { if (padId !== null) clearPad(); return; }
    if (gp.id !== padId) { padPrev.clear(); padId = gp.id; }
    const b = gp.buttons || [], ax = gp.axes || [];
    const any = (list2) => { for (const i of list2) if (b[i] && b[i].pressed) return true; return false; };
    const M = GAMEPAD_MAP;
    pad.steer = clamp(shape(ax[M.steerAxis] || 0) + (any(M.steerRight) ? 1 : 0) - (any(M.steerLeft) ? 1 : 0), -1, 1);
    pad.pitch = shape(ax[M.pitchAxis] || 0);
    pad.throttle = trigger(b[M.throttle]);
    pad.brake = trigger(b[M.brake]);
    pad.airBrake = any(M.airBrake);
    pad.overdrive = any(M.overdrive);
    if (pad.steer || pad.pitch || pad.throttle || pad.brake || b.some((x) => x && x.pressed)) useDevice('pad');
    const edge = (name, list2) => {
      const h = any(list2), was = padPrev.get(name) === true;
      if (h && !was) edges.add(name);
      padPrev.set(name, h);
    };
    for (const a of PAD_EDGES) edge(a, M[a]);
    for (const [a, list2] of Object.entries(MENU_PAD)) edge(a, list2);
  }

  function take(name) { const v = edges.has(name); edges.delete(name); return v; }

  /**
   * Fill an InputState for one fixed step. In a car W and Up are the gas, S and Down the brake, and in the air all four
   * tip the nose. `jet`: W and S are the thrust and the air-brake, Up and Down dive and climb, and neither pair does the
   * other's job.
   */
  function sample(out, jet = false) {
    // both steer keys held: the one pressed last wins (a quick change of direction never passes through a dead stick)
    const kL = held('steerLeft'), kR = held('steerRight'), keySteer = kL && kR ? lastSteer : (kR ? 1 : 0) - (kL ? 1 : 0);
    const kT = held(jet ? 'jetThrottle' : 'throttle') ? 1 : 0, kB = held(jet ? 'jetBrake' : 'brake') ? 1 : 0;
    const kPitch = jet ? (held('jetClimb') ? 1 : 0) - (held('jetDive') ? 1 : 0) : kB - kT;
    out.steer = clamp(keySteer + pad.steer + touch.steer, -1, 1);
    out.pitch = clamp(kPitch + pad.pitch + touch.pitch, -1, 1);
    out.throttle = Math.max(kT, pad.throttle, touch.throttle);
    out.brake = Math.max(kB, pad.brake, touch.brake);
    out.airBrake = held('airBrake') || pad.airBrake || touch.airBrake;
    out.overdrive = held('overdrive') || pad.overdrive || touch.overdrive;
    out.fire = take('fire');
    out.absorb = take('absorb');
    out.respawn = take('respawn');
    const rollR = take('rollRight'), rollL = take('rollLeft');     // both taken every step: a roll press never waits
    out.roll = (rollR ? 1 : 0) - (rollL ? 1 : 0);
    return out;
  }

  /** Return and clear a UI edge: camera, pause, mute, musicToggle, ghostToggle, debugOverlay, qualityCycle, theme1..4, themeReset, or a menu edge. */
  function consumeAction(name) {
    if (!UI_EDGES.includes(name) && !MENU_EDGES.includes(name)) throw new Error(`input: unknown action ${name}`);
    return take(name);
  }

  /** One press of an edge action, from the on-screen controls. */
  function press(name) {
    if (!STEP_EDGES.includes(name) && !UI_EDGES.includes(name)) throw new Error(`input: unknown action ${name}`);
    edges.add(name);
  }

  /** Drop every pending edge (used when a menu opens or closes, so a press does not leak across). */
  function clearEdges() { edges.clear(); }

  function dispose() {
    if (target && target.removeEventListener) {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
    }
    keysDown.clear(); edges.clear(); clearPad(); releaseTouch();
  }

  /** Stage 4: turn the double tap of a steer key on or off (settings.doubleTapRoll). The roll keys always work. */
  function setDoubleTap(on) { doubleTap = !!on; tap.code = ''; }

  return { sample, consumeAction, pollGamepad, clearEdges, dispose, setDoubleTap, touch, press, releaseTouch, useDevice,
    get padId() { return padId; }, get lastDevice() { return device; } };
}
