// src/render/photoMode.js — Photo Mode (Stage 5 prompt 7.2): a freeze-frame of the race with its own camera, a small
// panel and a PNG of the canvas. The numbers (limits, rates, the pose) are photoRig.js's; this module turns them into a
// three.js camera and reads the keys, the pointer and the pad. It never touches the race, the camera rig or the race
// camera: main.js stops the simulation, renders the scene with `photo.camera` at dt 0 and gives the race back on leave.
//
//   createPhotoMode({ pipeline, canvas, parent, onLeave, onHud, input }) ->
//     { open(frame), close(), update(dtReal), active, camera, state, save(), dispose() }
//   frame = { target, up, forward, position, fov, far, bloom, trackId }   (world vectors as arrays)
//   onLeave()        P, Escape, the Leave button or pad B: main.js returns to the pause menu or the results
//   onHud(hidden)    the race HUD should be hidden (true) or shown under the panel (false)
//   input            { padId } of ui/input.js: the pad to read
//
// Keys while open (this module owns them; main.js drains its own actions as it does for the Garage):
//   A D yaw, W S pitch (arrows too) · Q in, E out · Z X roll · [ ] FOV · H hide the panel (any key or pointer brings it
//   back) · R reset the view · Enter save PNG · P or Escape leave. Pointer: left drag orbit, right or Shift drag pan,
//   wheel dolly. Touch: one finger orbits, two pan and pinch to dolly; Hide panel gives the picture the whole screen and a
//   tap brings the panel back. Pad: right stick orbit, left stick pan, triggers dolly, shoulders roll, d-pad up and down FOV, Y hide
//   the HUD, X reset, A save, B leave.
import { PerspectiveCamera, Vector3 } from 'three';
import { PHOTO, createPhotoState, photoStep, photoSet, photoPose, photoFileName } from './photoRig.js';

const HELD = {
  orbitX: [['KeyD', 'ArrowRight', 1], ['KeyA', 'ArrowLeft', -1]], orbitY: [['KeyW', 'ArrowUp', 1], ['KeyS', 'ArrowDown', -1]],
  dolly: [['KeyE', null, 1], ['KeyQ', null, -1]], roll: [['KeyX', null, 1], ['KeyZ', null, -1]], fov: [['BracketRight', null, 1], ['BracketLeft', null, -1]],
};
const DEAD = 0.18;
const TAP = 10;                              // px a finger may travel and still be a tap
const stick = (v) => (Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD));
const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };

export function createPhotoMode({ pipeline, canvas, parent, onLeave = () => {}, onHud = () => {}, input = null }) {
  const camera = new PerspectiveCamera(60, 1, 0.3, 6000);
  const held = new Set(), pointer = { dragX: 0, dragY: 0, panX: 0, panY: 0, wheel: 0, id: -1, pan: false, x: 0, y: 0 };
  const pad = { prev: [] }, fingers = new Map();              // the fingers on the picture: pointerId -> [x, y, travelled]
  let state = null, first = null, active = false, bloomAtOpen = 0, trackId = 'track', panelHidden = false, lastFov = 0;
  const tmp = new Vector3();

  // ---- the panel
  const panel = el('div', 'photo-panel hidden', parent);
  panel.dataset.ownKeys = '1';
  el('div', 'ms-title', panel, 'PHOTO MODE');
  const slider = (label, key, min, max, step, fmt) => {
    const row = el('label', 'photo-row', panel); el('span', 'st-label', row, label);
    const r = el('input', 'st-range', row); r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step);
    const v = el('span', 'photo-val', row, '');
    r.addEventListener('input', () => { photoSet(state, key, Number(r.value)); sync(); });
    if (key === 'roll') r.addEventListener('dblclick', () => { photoSet(state, 'roll', 0); sync(); });
    return { r, v, key, fmt };
  };
  const sliders = [
    slider('Roll', 'roll', PHOTO.ROLL[0], PHOTO.ROLL[1], 1, (x) => `${Math.round(x)}°`),
    slider('Field of view', 'fov', PHOTO.FOV[0], PHOTO.FOV[1], 1, (x) => `${Math.round(x)}°`),
    slider('Bloom', 'bloom', PHOTO.BLOOM[0], PHOTO.BLOOM[1], 0.05, (x) => x.toFixed(2)),
  ];
  const hudRow = el('label', 'photo-row', panel); const hudBox = el('input', '', hudRow); hudBox.type = 'checkbox'; hudRow.append(' Hide HUD');
  hudBox.addEventListener('change', () => { state.hideHud = hudBox.checked; onHud(state.hideHud); });
  const buttons = el('div', 'st-row', panel);
  const b = (text, fn) => { const x = el('button', 'st-btn small', buttons, text); x.type = 'button'; x.addEventListener('click', fn); return x; };
  b('Reset view', () => reset()); b('Save PNG', () => save()); b('Hide panel', () => showPanel(false)).classList.add('photo-hide'); b('Leave', () => onLeave());
  const status = el('div', 'ms-note', panel, '');
  el('div', 'ms-note photo-touch', panel, 'Drag to orbit · two fingers to move · pinch to zoom');
  el('div', 'ms-note photo-keys', panel, 'Drag to orbit · right drag to pan · wheel to dolly · Z X roll · [ ] FOV · H hide · Enter save · P leave');

  function sync() {
    for (const s of sliders) { s.r.value = String(state[s.key]); s.v.textContent = s.fmt(state[s.key]); }
    hudBox.checked = state.hideHud;
    pipeline.setBloomStrength(state.bloom);
  }
  function showPanel(on) { panelHidden = !on; panel.classList.toggle('hidden', !on || !active); }
  function reset() { if (!first) return; state = createPhotoState(first); state.hideHud = hudBox.checked; sync(); }

  // ---- keys and pointer (listened to only while open)
  function onKeyDown(e) {
    if (!active || e.target && e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if (panelHidden && e.code !== 'KeyH') showPanel(true);
    const c = e.code;
    if (c === 'KeyP' || c === 'Escape') { e.preventDefault(); if (!e.repeat) onLeave(); return; }
    if (c === 'Enter' || c === 'NumpadEnter') { e.preventDefault(); if (!e.repeat) save(); return; }
    if (c === 'KeyR') { if (!e.repeat) reset(); return; }
    if (c === 'KeyH') { if (!e.repeat) showPanel(panelHidden); return; }
    held.add(c);
    if (c.startsWith('Arrow') || c === 'Space') e.preventDefault();
  }
  const onKeyUp = (e) => held.delete(e.code);
  const onBlur = () => held.clear();
  const middle = () => { const [a, b] = [...fingers.values()]; return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, d: Math.hypot(a[0] - b[0], a[1] - b[1]) }; };
  function onFinger(e, phase) {
    if (phase === 'down') { fingers.set(e.pointerId, [e.clientX, e.clientY, 0]); canvas.setPointerCapture?.(e.pointerId); return; }
    const f = fingers.get(e.pointerId); if (!f) return;
    if (phase === 'up') { fingers.delete(e.pointerId); if (panelHidden && f[2] < TAP) showPanel(true); return; }
    const two = fingers.size === 2, was = two ? middle() : null, dx = e.clientX - f[0], dy = e.clientY - f[1];
    f[0] = e.clientX; f[1] = e.clientY; f[2] += Math.hypot(dx, dy);
    if (fingers.size === 1) { pointer.dragX -= dx; pointer.dragY += dy; }
    else if (two) {
      const now = middle(); pointer.panX += now.x - was.x; pointer.panY += now.y - was.y;
      if (was.d > 0 && now.d > 0) pointer.wheel += Math.log(was.d / now.d) / PHOTO.WHEEL;      // the picture grows as the fingers part
    }
  }
  function onDown(e) {
    if (!active) return;
    if (e.pointerType === 'touch') { onFinger(e, 'down'); return; }
    if (panelHidden) showPanel(true);
    pointer.id = e.pointerId; pointer.pan = e.button === 2 || e.shiftKey; pointer.x = e.clientX; pointer.y = e.clientY;
    canvas.setPointerCapture?.(e.pointerId);
  }
  function onMove(e) {
    if (!active) return;
    if (e.pointerType === 'touch') { onFinger(e, 'move'); return; }
    if (panelHidden) showPanel(true);
    if (e.pointerId !== pointer.id) return;
    const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y; pointer.x = e.clientX; pointer.y = e.clientY;
    if (pointer.pan) { pointer.panX += dx; pointer.panY += dy; } else { pointer.dragX -= dx; pointer.dragY += dy; }
  }
  const onUp = (e) => { if (e.pointerType === 'touch') onFinger(e, 'up'); if (e.pointerId === pointer.id) pointer.id = -1; };
  const onWheel = (e) => { if (!active) return; e.preventDefault(); pointer.wheel += Math.max(-240, Math.min(240, e.deltaY)); };
  const onMenu = (e) => { if (active) e.preventDefault(); };
  window.addEventListener('keydown', onKeyDown); window.addEventListener('keyup', onKeyUp); window.addEventListener('blur', onBlur);
  canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove); canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp); canvas.addEventListener('wheel', onWheel, { passive: false }); canvas.addEventListener('contextmenu', onMenu);

  const axis = (name) => HELD[name].reduce((a, [k1, k2, s]) => a + (held.has(k1) || (k2 && held.has(k2)) ? s : 0), 0);
  function readPad(inp) {
    const id = input ? input.padId : null, gp = id !== null && typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads()[id] : null;
    if (!gp) return;
    const btn = (k) => !!(gp.buttons[k] && gp.buttons[k].pressed), edge = (k) => btn(k) && !pad.prev[k];
    inp.orbitX += stick(gp.axes[2] || 0); inp.orbitY -= stick(gp.axes[3] || 0);
    inp.panX += stick(gp.axes[0] || 0) * 12; inp.panY -= stick(gp.axes[1] || 0) * 12;
    inp.dolly += (gp.buttons[7] ? gp.buttons[7].value : 0) - (gp.buttons[6] ? gp.buttons[6].value : 0);
    inp.roll += (btn(5) ? 1 : 0) - (btn(4) ? 1 : 0); inp.fov += (btn(13) ? 1 : 0) - (btn(12) ? 1 : 0);
    if (edge(3)) { state.hideHud = !state.hideHud; onHud(state.hideHud); sync(); }
    if (edge(2)) reset();
    if (edge(0)) save();
    if (edge(1)) onLeave();
    pad.prev = gp.buttons.map((x) => x.pressed);
  }

  /** Put the camera where the state says. */
  function place() {
    const p = photoPose(state);
    camera.position.set(p.position[0], p.position[1], p.position[2]);
    camera.up.set(p.up[0], p.up[1], p.up[2]);
    camera.lookAt(tmp.set(p.lookAt[0], p.lookAt[1], p.lookAt[2]));
    camera.rotateZ(p.roll);
    camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    if (state.fov !== lastFov || camera.aspect !== camera.userData.aspect) { camera.fov = state.fov; lastFov = state.fov; camera.userData.aspect = camera.aspect; camera.updateProjectionMatrix(); }
  }

  /**
   * Save the canvas as a PNG: render with the photo camera and read the canvas in the same task, so the drawing buffer is
   * still valid without preserveDrawingBuffer. The caller's render function draws the frozen scene (dt 0).
   */
  let renderFrame = null;
  function save() {
    if (!active) return;
    try {
      place();
      if (renderFrame) renderFrame();
      const now = new Date(), name = photoFileName(trackId, [now.getFullYear(), now.getMonth() + 1, now.getDate(), now.getHours(), now.getMinutes(), now.getSeconds()]);
      canvas.toBlob((blob) => {
        if (!blob) { status.textContent = 'Could not save the picture'; return; }
        const url = URL.createObjectURL(blob), a = document.createElement('a');
        a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
        status.textContent = `Saved ${name}`;
      }, 'image/png');
    } catch { status.textContent = 'Could not save the picture'; }
  }

  return {
    camera,
    get active() { return active; },
    get state() { return state; },
    /** The function that draws the frozen scene with this camera (main.js passes it once). */
    setRenderer(fn) { renderFrame = fn; },
    open(frame) {
      first = { ...frame }; trackId = frame.trackId || 'track';
      bloomAtOpen = pipeline.getBloomStrength();
      state = createPhotoState({ ...frame, bloom: frame.bloom ?? bloomAtOpen });
      camera.far = frame.far || 6000; lastFov = 0;
      held.clear(); fingers.clear(); pointer.id = -1; pointer.dragX = pointer.dragY = pointer.panX = pointer.panY = pointer.wheel = 0; pad.prev = [];
      active = true; status.textContent = ''; showPanel(true); sync(); onHud(state.hideHud); place();
    },
    close() {
      if (!active) return;
      active = false; panel.classList.add('hidden'); held.clear();
      pipeline.setBloomStrength(bloomAtOpen);
    },
    update(dtReal) {
      if (!active) return;
      const inp = { orbitX: axis('orbitX'), orbitY: axis('orbitY'), dolly: axis('dolly'), roll: axis('roll'), fov: axis('fov'),
        dragX: pointer.dragX, dragY: pointer.dragY, panX: pointer.panX, panY: pointer.panY, wheel: pointer.wheel };
      readPad(inp);
      pointer.dragX = pointer.dragY = pointer.panX = pointer.panY = pointer.wheel = 0;
      const before = state.roll + state.fov * 1e3;
      photoStep(state, inp, dtReal);
      if (state.roll + state.fov * 1e3 !== before) sync();
      place();
    },
    save,
    dispose() {
      window.removeEventListener('keydown', onKeyDown); window.removeEventListener('keyup', onKeyUp); window.removeEventListener('blur', onBlur);
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointermove', onMove); canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp); canvas.removeEventListener('wheel', onWheel); canvas.removeEventListener('contextmenu', onMenu);
      panel.remove();
    },
  };
}
