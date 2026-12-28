// src/ui/touchControls.js — the on-screen controls: the DOM half of touchCore.js (mobile plan section 6).
//
// createTouchControls(root, { input, tilt, settings, onPress }) -> { frame(s), dispose() }
//   frame({ visible, race, dt })   once per drawn frame, before the UI actions are read. While visible it writes the
//                                  fingers into input.touch and their presses through input.press; hidden, it lets go of
//                                  everything. The race is only read.
//   With settings.controlMode 'tilt' and a sensor that reads (tilt.js), the phone steers and the buttons change places. The
//   way it is held becomes level when the controls appear (a start, a resume), as the countdown begins, and on LEVEL.
//
// One layer takes every finger and touchCore's circles decide what it hit, so a thumb can slide from button to button and
// a gap between two buttons is never dead. The circles are drawn where the layout says and carry no listeners.
// DOM writes happen only when a shown value changes.
import { TUNING } from '../engine/tuning.js';
import { createTouchCore, layout } from './touchCore.js';
import { viewSize } from './viewport.js';

const DRIFT_FULL = TUNING.car.DRIFT_T2;
const LABELS = Object.freeze({
  gas: 'GAS', brake: 'BRAKE', drift: 'DRIFT', overdrive: 'OVER\nDRIVE', fire: 'FIRE', absorb: 'ABSORB', roll: 'ROLL',
  level: 'LEVEL', steerLeft: '◀', steerRight: '▶', reset: '↺', camera: 'CAM', pause: 'II',
});
const SPOKEN = Object.freeze({ level: 'This is level', reset: 'Reset the car (hold)', camera: 'Change the camera', pause: 'Pause' });

export function createTouchControls(root, { input, tilt = null, settings = {}, onPress = () => {} }) {
  const el = (cls, parent, text = '') => { const e = document.createElement('div'); e.className = cls; e.textContent = text; parent.appendChild(e); return e; };
  const layer = el('touch-layer hidden', root);
  const base = el('tc-stick', layer), knob = el('tc-knob', layer), probe = el('tc-insets', layer);
  const core = createTouchCore(), nodes = new Map(), shown = new Map();
  let visible = false, key = '', kindWas = '', phaseWas = '';

  const write = (id, name, value, apply) => { const k = `${id}.${name}`; if (shown.get(k) !== value) { shown.set(k, value); apply(value); } };

  /** The safe area (a notch, rounded corners, the home bar), read from the probe's padding: env() exists only in CSS. */
  function insets() {
    const s = getComputedStyle(probe), px = (v) => parseFloat(v) || 0;
    return { left: px(s.paddingLeft), right: px(s.paddingRight), top: px(s.paddingTop), bottom: px(s.paddingBottom) };
  }
  function arrange(o, keep) {
    const swap = settings.touchSwap === true;
    root.classList.toggle('swap', swap);                      // the race readouts change sides with the buttons (mobile.css)
    core.setPlan(layout({ ...viewSize(), insets: insets(), swap, scale: settings.touchScale, arrows: settings.touchSteer === 'arrows', ...o }), keep);
    for (const n of nodes.values()) n.remove();
    nodes.clear(); shown.clear();
    for (const b of core.plan.buttons) {
      const n = el(`tc tc-${b.id}`, layer, LABELS[b.id]);
      n.style.cssText = `left:${b.x - b.d / 2}px;top:${b.y - b.d / 2}px;width:${b.d}px;height:${b.d}px;font-size:${Math.max(9, Math.round(12 * core.plan.k))}px`;
      n.setAttribute('role', 'button'); n.setAttribute('aria-label', SPOKEN[b.id] || LABELS[b.id].replace('\n', ''));
      nodes.set(b.id, n);
    }
    const on = !!core.plan.zone, r = core.plan.radius;
    base.classList.toggle('hidden', !on); knob.classList.toggle('hidden', !on);
    base.style.width = base.style.height = `${2 * r + 16}px`; knob.style.width = knob.style.height = `${r}px`;
  }

  const onDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const id = core.down(e.pointerId, e.clientX, e.clientY);
    if (id && id !== 'stick') onPress(id);                     // a buzz where a key would have clicked (main.js)
    if (id) { try { layer.setPointerCapture(e.pointerId); } catch { /* the finger is already up */ } }
  };
  const onMove = (e) => core.move(e.pointerId, e.clientX, e.clientY);
  const onUp = (e) => core.up(e.pointerId);
  const onMenu = (e) => e.preventDefault();                  // a long press is a held button, not a menu
  const onResize = () => { key = ''; };                       // arranged again on the next frame
  layer.addEventListener('pointerdown', onDown); layer.addEventListener('pointermove', onMove);
  for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) layer.addEventListener(t, onUp);
  layer.addEventListener('contextmenu', onMenu);
  window.addEventListener('resize', onResize);

  function draw(me, phase, jet) {
    const p = core.plan, s = core.stick, cx = s.active ? s.cx : p.rest ? p.rest.x : 0, cy = s.active ? s.cy : p.rest ? p.rest.y : 0;
    if (p.zone) {
      const kx = s.active ? s.x : cx, ky = s.active ? s.y : cy;
      write('stick', 'at', `translate(${cx.toFixed(1)}px,${cy.toFixed(1)}px) translate(-50%,-50%)`, (v) => { base.style.transform = v; });
      write('knob', 'at', `translate(${kx.toFixed(1)}px,${ky.toFixed(1)}px) translate(-50%,-50%)`, (v) => { knob.style.transform = v; });
      write('stick', 'lit', s.active, (v) => { base.classList.toggle('lit', v); knob.classList.toggle('lit', v); });
    }
    const ring = (id, f) => write(id, 'ring', Math.round(Math.max(0, Math.min(1, f)) * 50) / 50, (v) => nodes.get(id).style.setProperty('--p', v));
    for (const [id, n] of nodes) write(id, 'lit', core.isLit(id), (v) => n.classList.toggle('lit', v));
    if (nodes.has('gas')) write('gas', 'text', phase === 'racing' || phase === 'finished' ? 'GAS' : 'REV', (v) => { nodes.get('gas').textContent = v; });
    if (nodes.has('drift')) {
      write('drift', 'text', jet ? 'AIR\nBRAKE' : 'DRIFT', (v) => { nodes.get('drift').textContent = v; });
      ring('drift', !jet && me.driftDir !== 0 ? me.driftCharge / DRIFT_FULL : 0);
      write('drift', 'tier', me.driftDir !== 0 ? me.driftTier : 0, (v) => { nodes.get('drift').dataset.tier = v; });
    }
    ring('overdrive', me.capacitor / 100);
    write('overdrive', 'on', !!me.isOverdrive, (v) => nodes.get('overdrive').classList.toggle('on', v));
    if (nodes.has('fire')) write('fire', 'idle', !me.heldWeapon, (v) => nodes.get('fire').classList.toggle('idle', v));
    ring('reset', core.resetProgress());
  }

  function frame({ visible: want, race, dt }) {
    if (want !== visible) { visible = want; layer.classList.toggle('hidden', !want); core.release(); input.releaseTouch(); key = kindWas = ''; if (want && tilt) tilt.setLevel(); }
    if (!want) return;
    const jet = !!race.jetRace, combat = race.config.mode === 'combat', rev = race.phase === 'grid' || race.phase === 'countdown';
    const tilted = !!tilt && settings.controlMode === 'tilt' && tilt.ready, tiltGas = tilted && settings.tiltGas === true && !jet;
    if (tilted && race.phase !== phaseWas && race.phase === 'countdown') tilt.setLevel();
    phaseWas = race.phase;
    // the layout follows the race; at GO only a jet's differs (and a car's that drives by itself), and the fingers on the rest stay down, as they do when only
    // the size changes (a browser bar that comes or goes in mid-race)
    const kind = `${jet}|${combat}|${tilted}|${tiltGas}|${settings.touchSteer}|${settings.touchThrottle}|${settings.touchSwap}|${settings.touchScale}`, auto = settings.touchThrottle === 'auto' && !jet && !tiltGas, now = `${kind}|${(jet || auto) && rev}`;
    if (now !== key) { arrange({ jet, combat, rev, auto, tilt: tilted, tiltGas }, kind === kindWas); key = now; kindWas = kind; }
    const me = race.racers[0];
    const lean = tilted ? tilt.read({ jet, gas: tiltGas }) : null;
    for (const name of core.tick(input.touch, { phase: race.phase, isOverdrive: !!me.isOverdrive, auto: auto || jet, dt, tilt: lean })) {
      if (name === 'level') tilt.setLevel(true); else input.press(name);
    }
    draw(me, race.phase, jet);
  }

  function dispose() {
    core.release(); input.releaseTouch(); layer.remove();
    window.removeEventListener('resize', onResize);
  }
  return { frame, dispose };
}
