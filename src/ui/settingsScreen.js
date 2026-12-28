// src/ui/settingsScreen.js — the settings screen of the landing menu: sound, picture, race rules, the phone's controls, progress.
//
//   createSettingsScreen(root, deps) -> { open(), close(), isOpen(), refresh(), dispose() }
//   deps = { settings, saveSettings(), onSound(), quality(), setQuality(level), setRoadSkin(skin), isTouch(), setControls(change),
//            controlNote(), canVibrate, homeHint, notices(), baseSpeed(), resetProgress() or null, onOpen(), onClose(),
//            shop: false while the shop is shelved (Reset does not speak of credits) }
//   baseSpeed() = the standard top speed of the chosen vehicle, m/s
//
// Every change applies at once and is stored; there is nothing to confirm but Reset progress, which asks for a typed word.
// A page over the landing menu like the cups screen (.meta-screen in ui.css); keys pressed inside belong to it.
import { QUALITY_LEVELS } from '../contracts.js';
import { TOUCH_SCALES } from '../engine/storage.js';
import { OPTIONS, OPTION_KEYS, isStandard, optionValue, percent } from '../engine/roadOptions.js';
import { lettering } from './lettering.js';

const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };
const btn = (parent, text, onClick, cls = '') => { const b = el('button', `st-btn ${cls}`, parent, text); b.type = 'button'; b.addEventListener('click', onClick); return b; };

export function createSettingsScreen(root, deps) {
  const { settings } = deps;
  const panel = el('div', 'meta-screen settings-screen hidden', root); panel.dataset.ownKeys = '1'; panel.tabIndex = -1;
  const head = el('div', 'ms-head', panel); const title = el('div', 'ms-title', head); title.appendChild(lettering('Settings'));
  btn(head, 'Close', () => close(), 'small');
  const syncs = [];
  let open = false;

  const group = (name) => { const g = el('section', 'set-group', panel); el('h2', 'set-title', g, name); return g; };
  const row = (g, label, note) => { const r = el('div', 'set-row', g), t = el('div', 'set-label', r); el('span', '', t, label); if (note) el('span', 'ms-note', t, note); return el('div', 'set-value', r); };
  /** A row of choices, one of them on. options = [[value, label]] */
  const choice = (g, label, options, get, set, note) => {
    const box = row(g, label, note); box.setAttribute('role', 'group'); box.setAttribute('aria-label', label);
    const bs = options.map(([v, text]) => btn(box, text, () => { if (get() !== v) set(v); refresh(); }));
    syncs.push(() => bs.forEach((b, k) => { const on = options[k][0] === get(); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }));
    return box.parentElement;
  };
  const onOff = [[true, 'On'], [false, 'Off']];
  /** A share of 1 on a drag bar from `min` to `max` percent. */
  const slider = (g, label, key, { min = 0, max = 100, step = 5, text = percent, note = '', onInput = deps.onSound } = {}) => {
    const box = row(g, label, note), r = el('input', 'st-range', box), out = el('span', 'set-num', box);
    r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step); r.setAttribute('aria-label', label);
    const show = () => { out.textContent = text(settings[key]); r.setAttribute('aria-valuetext', out.textContent); };
    r.addEventListener('input', () => { settings[key] = Number(r.value) / 100; show(); onInput(); });
    r.addEventListener('change', () => deps.saveSettings());
    syncs.push(() => { r.value = String(Math.round(100 * settings[key])); show(); });
  };
  const stored = (key) => (v) => { settings[key] = v; deps.saveSettings(); deps.onSound(); };

  const sound = group('Sound');
  choice(sound, 'All sound', onOff, () => settings.muted !== true, (v) => stored('muted')(!v), deps.isTouch() ? '' : 'The M key switches it too');
  slider(sound, 'Volume', 'volume');
  choice(sound, 'Music', onOff, () => settings.music !== false, stored('music'), deps.isTouch() ? '' : 'The N key switches it too');
  slider(sound, 'Music volume', 'musicVolume');

  const picture = group('Picture');
  choice(picture, 'Quality', QUALITY_LEVELS.map((l) => [l, l[0] + l.slice(1).toLowerCase()]), deps.quality, deps.setQuality, 'Lower is faster');
  choice(picture, 'Road', [['asphalt', 'Asphalt'], ['neon', 'Neon']], () => (settings.roadSkin === 'neon' ? 'neon' : 'asphalt'), deps.setRoadSkin);

  // the player's own race rules (roadOptions.js has their limits)
  const rules = group('Race rules'), rule = (label, key, text, note) => slider(rules, label, key, { min: 100 * OPTIONS[key].min, max: 100 * OPTIONS[key].max, step: 100 * OPTIONS[key].step, text, note, onInput: () => { settings[key] = optionValue(key, settings[key]); showRules(); } });
  rule('Road width', 'roadWidth', percent);
  rule('Top speed', 'topSpeed', (v) => `${Math.round(v * deps.baseSpeed() * 3.6)} km/h`, 'Boosts go beyond it');
  rule('Obstacles', 'obstacles', (v) => (v === 0 ? 'None' : percent(v)));
  const rulesBox = el('div', 'set-row', rules), rulesNote = el('span', 'ms-note', rulesBox);
  const rulesReset = btn(rulesBox, 'Standard rules', () => { for (const k of OPTION_KEYS) settings[k] = 1; deps.saveSettings(); refresh(); });
  const showRules = () => {
    const std = isStandard(settings); rulesReset.disabled = std;
    rulesNote.textContent = std ? 'For your own races and test drives. Cups, the daily race and challenges keep the standard rules.' : 'Medals, best laps and ghosts are off with your own rules.';
  };
  syncs.push(showRules);

  // the phone's own settings (a touch device only): what steers, and the on-screen buttons
  const phone = group('Controls'), jet = () => settings.vehicle === 'jet', tilt = () => settings.controlMode === 'tilt';
  const control = (key) => (v) => { deps.setControls({ [key]: v }); };
  choice(phone, 'Steer with', [['touch', 'Touch'], ['tilt', 'Tilt']], () => (tilt() ? 'tilt' : 'touch'), control('controlMode'));
  const tiltGas = choice(phone, 'Lean for gas and brake', onOff, () => settings.tiltGas === true, control('tiltGas'));
  const steer = choice(phone, 'Steering', [['stick', 'Stick'], ['arrows', 'Arrows']], () => (settings.touchSteer === 'arrows' ? 'arrows' : 'stick'), control('touchSteer'));
  const gas = choice(phone, 'Gas', [['hold', 'Held'], ['auto', 'By itself']], () => (settings.touchThrottle === 'auto' ? 'auto' : 'hold'), control('touchThrottle'));
  choice(phone, 'Button size', TOUCH_SCALES.map((k) => [k, `${Math.round(100 * k)} %`]), () => settings.touchScale, control('touchScale'));
  choice(phone, 'Button sides', [[false, 'Normal'], [true, 'Swapped']], () => settings.touchSwap === true, control('touchSwap'));
  const buzz = choice(phone, 'Vibration', onOff, () => settings.haptics !== false, control('haptics'));
  const phoneNote = el('div', 'st-warn', phone);
  if (deps.homeHint) el('div', 'ms-note', phone, deps.homeHint);

  const progress = group('Progress');
  const warn = el('div', 'st-warn', progress);
  let resetBox = null, resetInput = null;
  if (deps.resetProgress) {
    const box = row(progress, 'Start over', deps.shop === false ? 'Removes medals, cups and streaks' : 'Removes credits, medals, unlocks, cups and streaks');
    btn(box, 'Reset progress', () => { resetBox.classList.toggle('hidden'); resetInput.value = ''; resetGo.disabled = true; resetInput.focus(); });
    resetBox = el('div', 'st-row set-reset hidden', progress);
    el('span', 'ms-note', resetBox, 'Type RESET to remove them all:');
    resetInput = el('input', 'st-seed', resetBox); resetInput.type = 'text'; resetInput.setAttribute('aria-label', 'Type RESET');
    const ready = () => resetInput.value.trim() === 'RESET';
    const resetGo = btn(resetBox, 'Reset', () => { if (!ready()) return; deps.resetProgress(); resetBox.classList.add('hidden'); doneNote.textContent = 'Progress reset'; refresh(); });
    resetInput.addEventListener('input', () => { resetGo.disabled = !ready(); });
    resetInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); resetGo.click(); } });
  }
  const doneNote = el('div', 'st-ok', progress);

  panel.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  function refresh() {
    if (!open) return;
    for (const f of syncs) f();
    phone.classList.toggle('hidden', !deps.isTouch());
    tiltGas.classList.toggle('hidden', !tilt() || jet());
    steer.classList.toggle('hidden', tilt() || jet());                             // a jet needs the stick's second axis
    gas.classList.toggle('hidden', jet() || (tilt() && settings.tiltGas === true));
    buzz.classList.toggle('hidden', !deps.canVibrate);
    phoneNote.textContent = deps.controlNote();
    warn.textContent = deps.notices().join(' ');
    progress.classList.toggle('hidden', !resetBox && !warn.textContent);
  }
  function close() {
    if (!open) return;
    open = false; panel.classList.add('hidden'); if (resetBox) resetBox.classList.add('hidden');
    doneNote.textContent = '';
    deps.onClose();
  }
  return {
    open() { deps.onOpen(); open = true; panel.classList.remove('hidden'); panel.scrollTop = 0; refresh(); panel.focus(); },
    close, isOpen: () => open, refresh,
    dispose() { panel.remove(); },
  };
}
