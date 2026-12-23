// src/dev/artCheck.js — the in-browser art check (Stage 2 prompt 6.16), loaded only by /?artcheck=1
//
// runArtCheck({ pipeline, scene, camera, themes, loadTrackById, setLook, stopLoop, gridRace, jetGrid, endJetGrid, garage,
//   garageView, dropGarageView, photo, photoRace, photoFrameOf, themeHooks })
//   -> Promise<{ pass, lines }>
//
// Stops the frame loop and runs four checks on the real world scene: leak (only emitters may bloom), glow budget and
// invalid pixels, memory (twenty track and look switches leave geometries, textures and programs where they were) and
// overrides (a theme's skinObstacle / buildAnchor take those parts out of the kits). Stage 3 adds the cars (part 5: the
// garage models on a grid under every look, bloom guard, glow budget, memory and programs over grid changes) and the
// garage (part 6: glow in its three views, no shader link when another build is shown, memory over two builds of the
// view, a locked card, the overlay's keys). Stage 4 adds the jets (part 7: under every look, the jet from six directions
// at both sweep angles next to a car, the canopy with the ladder at gamma 0, +30, -30 degrees and mid-roll, each hazard
// kind and a ring chain on a jet course of each theme, the corridor grid at the ceiling, the shadow at 2, 20 and 45 m;
// every view is measured for leak, glow and invalid pixels; with /?artcheck=1&artshots=1 each view is also drawn to the
// canvas and held until window.__artcheckView is set back to null, so that a script can take its picture). Stage 5 adds
// Photo Mode (part 8, prompt 11.4 items 1 to 3): a car race stepped to mid-race and frozen, 120 frames at dt 0 leave every
// transform, instance matrix and uniform finite and unchanged and the race time where it was; every control driven to
// both ends reads its limit, and leaving restores the bloom and the race camera; a saved PNG has the drawing buffer's
// size, more than one colour and the name slipstream-<track>-<date>-<time>.png. One line per check, then
// `artcheck: PASS` or `artcheck: FAIL (n)`, to the console and to a <pre id="artcheck"> over the canvas.
// The measuring is the harness's `measure` (reference web/main.js), ported.
import { WebGLRenderTarget, FloatType, Vector3, Object3D } from 'three';
import { THEME_IDS, createTrackFrame } from '../contracts.js';
import { BLOOM } from '../render/pipeline.js';
import { LUMA } from '../render/glow.js';
import { obstacleParts, MAX_PARTS, STRIDE } from '../render/obstaclePose.js';
import { planLandmarks } from '../render/anchors.js';
import { SLOTS, partsOf } from '../garage/carParts.js';
import { LIVERY_IDS, GLOW_IDS } from '../garage/loadouts.js';
import { createGarageUi } from '../garage/garageUi.js';
import { buildJetCatalog } from '../tracks/jetCourses.js';
import { jetBasis } from '../render/jetPose.js';
import { JET_EYE } from '../render/cameraRig.js';
import { TUNING } from '../engine/tuning.js';
import { PHOTO } from '../render/photoRig.js';

export const ART_CHECK = Object.freeze({
  tracks: Object.freeze(['cyber_grid-pro-04', 'arctic_overdrive-hyper-01', 'cyber_grid-pro-03']),
  samples: 12, width: 480, height: 270, studioTime: 1.3,
  glowBudget: 0.06, obstacleClear: 6, switches: 20,
  garageGlow: 0.002, garageSteps: 60,                  // Stage 3 part 6: bloom share limit in the garage's views; steps before a view is measured
  photoTrack: 'solar_ruins-pro-02', photoSteps: 960, photoFrames: 120,   // Stage 5 part 8: 8 s from the grid (the countdown included), then the freeze
});

const wrap01 = (v) => v - Math.floor(v);
const tick = () => new Promise((r) => setTimeout(r, 0));

export async function runArtCheck({ pipeline, scene, camera, themes, loadTrackById, setLook, stopLoop, gridRace, jetGrid, endJetGrid, garage, garageView, dropGarageView, photo, photoRace, photoFrameOf, themeHooks }) {
  const renderer = pipeline.renderer;
  const pre = document.createElement('pre');
  pre.id = 'artcheck';
  Object.assign(pre.style, {
    position: 'fixed', left: '12px', top: '12px', zIndex: 1000, margin: 0, padding: '10px 12px', maxWidth: '90vw',
    font: '12px/1.45 ui-monospace, Menlo, Consolas, monospace', color: '#e8f4ff', background: 'rgba(0, 0, 0, 0.8)', whiteSpace: 'pre-wrap',
  });
  document.body.appendChild(pre);
  const lines = [];
  const say = (s) => { lines.push(s); pre.textContent = lines.join('\n'); console.log(s); };

  stopLoop();
  if (!renderer.extensions.has('EXT_color_buffer_float')) { say('artcheck: SKIPPED (no float render target)'); return { pass: null, lines }; }
  say('artcheck: running…');
  await tick();

  const W = ART_CHECK.width, H = ART_CHECK.height;
  const rt = new WebGLRenderTarget(W, H, { type: FloatType });
  const px = new Float32Array(W * H * 4);
  const fr = createTrackFrame(), fe = createTrackFrame(), eye = new Vector3(), look = new Vector3();
  let failures = 0;

  /** Render without post-processing into the float target and read the linear HDR pixels (harness `measure`). */
  function measure(glowOff, target = scene.scene, cam = camera) {
    const saved = [], seen = new Set();
    if (glowOff) target.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      if (!mats.length) return;
      if (mats.some((m) => m.userData && m.userData.glow)) { saved.push([o, 'visible', o.visible]); o.visible = false; return; }
      // a material shared by two meshes is saved once: saved twice, the second entry would restore the zero (B15)
      for (const m of mats) if (m.emissiveIntensity !== undefined && !seen.has(m)) { seen.add(m); saved.push([m, 'emissiveIntensity', m.emissiveIntensity]); m.emissiveIntensity = 0; }
    });
    renderer.setRenderTarget(rt); renderer.clear(); renderer.render(target, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, W, H, px); renderer.setRenderTarget(null);
    for (let i = saved.length - 1; i >= 0; i--) { const [o, k, v] = saved[i]; o[k] = v; }
    let over = 0, nan = 0, max = 0;
    for (let i = 0; i < W * H; i++) {
      const l = LUMA[0] * px[i * 4] + LUMA[1] * px[i * 4 + 1] + LUMA[2] * px[i * 4 + 2];
      if (!Number.isFinite(l)) { nan++; continue; }
      if (l > BLOOM.threshold) over++;
      if (l > max) max = l;
    }
    return { over: over / (W * H), nan, max };
  }

  function aim(track, t, cockpit) {
    const L = track.length;
    if (cockpit) {
      track.trackToWorld(wrap01(t), 0, 1.1, eye);
      track.trackToWorld(wrap01(t + 50 / L), 0, 1.1, look);
      track.getFrameAt(wrap01(t), fe);
      camera.fov = 90;
    } else {
      const te = wrap01(t - 9 / L);
      track.getFrameAt(te, fe);
      track.trackToWorld(te, 0, 0, eye).addScaledVector(fe.normal, 2.7);
      track.getFrameAt(wrap01(t), fr);
      track.trackToWorld(wrap01(t + 14 / L), 0, 0, look).addScaledVector(fr.normal, 1.0);
      camera.fov = 72;
    }
    camera.position.copy(eye); camera.up.copy(fe.normal);
    camera.aspect = W / H; camera.clearViewOffset(); camera.updateProjectionMatrix();
    camera.lookAt(look); camera.updateMatrixWorld();
    scene.setFirstPerson?.(cockpit);
  }
  /** Lap distance in metres from the view's eye to the nearest obstacle. */
  function obstacleDistance(track, tEye) {
    let d = Infinity;
    for (const o of track.obstacles) { const a = Math.abs(wrap01(o.t - tEye + 0.5) - 0.5) * track.length; if (a < d) d = a; }
    return d;
  }
  const renderFrame = () => { scene.update(null, null, 0.016); pipeline.render(scene.scene, camera, 0.016); };

  // ---- 1 and 2: leak, glow budget, invalid pixels over 72 views
  let views = 0, leakViews = 0, leakMax = 0, nanTotal = 0, glowMax = 0, glowViews = 0, glowFail = 0, near = 0;
  for (const id of ART_CHECK.tracks) {
    loadTrackById(id);
    const track = scene.track;
    scene.setFogScale(1); scene.setStudioTime(ART_CHECK.studioTime);
    scene.update(null, null, 0);
    for (let k = 0; k < ART_CHECK.samples; k++) {
      const t = (k + 0.37) / ART_CHECK.samples;
      for (const cockpit of [false, true]) {
        aim(track, t, cockpit);
        const leak = measure(true), glow = measure(false);
        views++;
        if (leak.over > 0) { leakViews++; leakMax = Math.max(leakMax, leak.over); }
        nanTotal += leak.nan + glow.nan;
        const tEye = cockpit ? t : t - 9 / track.length;
        if (obstacleDistance(track, tEye) > ART_CHECK.obstacleClear) {
          glowViews++; glowMax = Math.max(glowMax, glow.over);
          if (glow.over > ART_CHECK.glowBudget) glowFail++;
        } else near++;
      }
      await tick();
    }
  }
  scene.setFirstPerson?.(false);
  const leakOk = leakViews === 0;
  say(`leak: ${leakOk ? 'ok' : 'FAIL'}  ${leakViews} of ${views} views have pixels above ${BLOOM.threshold} with every emitter off (largest share ${leakMax.toFixed(4)})`);
  const glowOk = glowFail === 0 && nanTotal === 0;
  say(`glow: ${glowOk ? 'ok' : 'FAIL'}  largest bloom share ${glowMax.toFixed(4)} (limit ${ART_CHECK.glowBudget}) over ${glowViews} views, ${near} near an obstacle not judged; non-finite pixels ${nanTotal}`);
  if (!leakOk) failures++;
  if (!glowOk) failures++;
  await tick();

  // ---- 3: memory over twenty switches
  aim(scene.track, 0.37 / ART_CHECK.samples, false);
  for (const id of ART_CHECK.tracks) {
    loadTrackById(id);
    for (const look of THEME_IDS) { setLook(look); aim(scene.track, 0.1, false); renderFrame(); }
    await tick();
  }
  const snap = () => { const m = renderer.info.memory; return [m.geometries, m.textures, renderer.info.programs ? renderer.info.programs.length : 0]; };
  loadTrackById(ART_CHECK.tracks[0]); aim(scene.track, 0.1, false); renderFrame();
  const before = snap();
  for (let i = 0; i < ART_CHECK.switches; i++) {
    loadTrackById(ART_CHECK.tracks[(i + 1) % ART_CHECK.tracks.length]);
    setLook(THEME_IDS[i % THEME_IDS.length]);
    aim(scene.track, 0.1, false); renderFrame();
    if (i % 4 === 3) await tick();
  }
  loadTrackById(ART_CHECK.tracks[0]); aim(scene.track, 0.1, false); renderFrame();
  const after = snap();
  const memOk = before.every((v, i) => v === after[i]);
  say(`memory: ${memOk ? 'ok' : 'FAIL'}  geometries ${before[0]} -> ${after[0]}, textures ${before[1]} -> ${after[1]}, programs ${before[2]} -> ${after[2]} after ${ART_CHECK.switches} switches`);
  if (!memOk) failures++;
  await tick();

  // ---- 4: overrides
  const counts = () => { scene.update(null, null, 0); const i = scene.info(); return [i.obstaclePartCount, i.landmarkPartCount]; };
  loadTrackById(ART_CHECK.tracks[0]); scene.setStudioTime(ART_CHECK.studioTime);
  const track = scene.track, base = counts();
  const firstObstacle = track.obstacles[0], firstAnchor = track.anchors[0];
  track.getFrameAt(firstObstacle.t, fr);
  const scratch = new Float32Array(MAX_PARTS * STRIDE);
  const wantObstacle = obstacleParts(firstObstacle, fr.width, ART_CHECK.studioTime, scratch);
  const wantAnchor = planLandmarks(track).parts.filter((p) => p.anchor === firstAnchor.id).length;
  loadTrackById(ART_CHECK.tracks[0], (h) => ({
    ...h,
    skinObstacle: (d) => (d.id === firstObstacle.id ? new Object3D() : null),
    buildAnchor: (a) => (a.id === firstAnchor.id ? new Object3D() : null),
  }));
  const patched = counts();
  loadTrackById(ART_CHECK.tracks[0]);
  const restored = counts();
  const ovOk = base[0] - patched[0] === wantObstacle && base[1] - patched[1] === wantAnchor && restored[0] === base[0] && restored[1] === base[1];
  say(`overrides: ${ovOk ? 'ok' : 'FAIL'}  obstacle parts ${base[0]} -> ${patched[0]} (expected -${wantObstacle}) -> ${restored[0]}, landmark parts ${base[1]} -> ${patched[1]} (expected -${wantAnchor}) -> ${restored[1]}`);
  if (!ovOk) failures++;

  // ---- 5: cars (Stage 3). The grid of a race that is built and never stepped, under every look.
  if (gridRace) {
    loadTrackById(ART_CHECK.tracks[0]); scene.setFogScale(1); scene.setFirstPerson?.(false);
    const pos = new Vector3(), right = new Vector3(), up = new Vector3(), back = new Vector3();
    const aimCar = () => {
      const m = scene.ships.getMatrix(0);
      if (!m) return false;
      m.extractBasis(right, up, back); pos.setFromMatrixPosition(m); up.normalize(); back.normalize();
      camera.position.copy(pos).addScaledVector(back, 7.5).addScaledVector(up, 2.2);
      look.copy(pos).addScaledVector(back, -6);
      camera.up.copy(up); camera.fov = 72;
      camera.aspect = W / H; camera.clearViewOffset(); camera.updateProjectionMatrix();
      camera.lookAt(look); camera.updateMatrixWorld();
      return true;
    };
    const drawGrid = (g) => { scene.update(g.race, g.view, 0); scene.update(g.race, g.view, 0); };
    const carFails = [];
    let carLeakMax = 0, carGlowMax = 0, carNan = 0;
    for (const id of THEME_IDS) {
      setLook(id);
      const g = gridRace(1);
      drawGrid(g);
      if (!aimCar()) { carFails.push(`${id}: no player car`); continue; }
      const off = measure(true), on = measure(false);
      carLeakMax = Math.max(carLeakMax, off.over); carGlowMax = Math.max(carGlowMax, on.over); carNan += off.nan + on.nan;
      if (off.over > 0) carFails.push(`${id}: ${off.over.toFixed(4)} above ${BLOOM.threshold} with every emitter off`);
      if (on.over > ART_CHECK.glowBudget) carFails.push(`${id}: bloom share ${on.over.toFixed(4)} (limit ${ART_CHECK.glowBudget})`);
      if (off.nan + on.nan) carFails.push(`${id}: ${off.nan + on.nan} non-finite pixels`);
      await tick();
    }
    const ids = () => (renderer.info.programs || []).map((p) => p.id).join(',');
    const pair = () => { for (const seed of [1, 2]) { const g = gridRace(seed); drawGrid(g); aimCar(); pipeline.render(scene.scene, camera, 0.016); } };
    pair(); const memA = snap(), progA = ids();
    pair(); const memB = snap(), progB = ids();
    if (!memA.every((v, i) => v === memB[i])) carFails.push(`memory: geometries ${memA[0]} -> ${memB[0]}, textures ${memA[1]} -> ${memB[1]}, programs ${memA[2]} -> ${memB[2]} over two grid pairs`);
    if (progA !== progB) carFails.push('programs: the program list changed between grid pairs');
    scene.update(null, null, 0);
    const carsOk = carFails.length === 0;
    say(`cars: ${carsOk ? 'ok' : 'FAIL'}  4 looks, emitters off largest share ${carLeakMax.toFixed(4)}, bloom share largest ${carGlowMax.toFixed(4)} (limit ${ART_CHECK.glowBudget}), non-finite ${carNan}; memory [${memA.join(', ')}] -> [${memB.join(', ')}], programs ${progA === progB ? 'unchanged' : 'CHANGED'}`);
    for (const f of carFails) say(`  cars: ${f}`);
    if (!carsOk) failures++;
    await tick();
  }

  // ---- 6: garage (Stage 3). The studio and the lab in their three views; programs, memory, a locked card, the keys.
  if (garage && garageView && dropGarageView) {
    const gFails = [], MODES = ['off', 'tunnel', 'drift'];
    const fitted = garage.getLoadout();
    // three other builds: each changes one more slot, so every one swaps the model
    const others = [1, 2, 3].map((k) => ({ ...fitted, parts: Object.fromEntries(SLOTS.map((sl, i) => [sl, i < k ? partsOf(sl).find((id) => id !== fitted.parts[sl]) : fitted.parts[sl]])) }));
    const repaint = (l) => ({ ...l, liveryId: LIVERY_IDS.find((id) => id !== l.liveryId) });
    const reglow = (l) => ({ ...l, glowId: GLOW_IDS.find((id) => id !== l.glowId) });
    const progIds = () => (renderer.info.programs || []).map((p) => p.id).join(',');
    let gTime = 0, glowMax = 0, gNan = 0;
    const visit = async () => {
      const v = garageView();
      v.ui.root.classList.remove('hidden');
      v.scene.show(fitted); v.ui.setLoadout(fitted);
      v.scene.setFrame({ x: 0, y: 0, w: W, h: H }, W, H);
      const frame = () => { v.scene.update(1 / 30, (gTime += 1 / 30)); pipeline.render(v.scene.scene, v.scene.camera, 0); };
      for (const mode of MODES) {
        v.scene.setMode(mode); v.ui.setMode(mode);
        for (let i = 0; i < ART_CHECK.garageSteps; i++) v.scene.update(1 / 30, (gTime += 1 / 30));
        pipeline.render(v.scene.scene, v.scene.camera, 0);
        const m = measure(false, v.scene.scene, v.scene.camera);
        glowMax = Math.max(glowMax, m.over); gNan += m.nan;
        if (m.over > ART_CHECK.garageGlow) gFails.push(`${mode}: bloom share ${m.over.toFixed(4)} (limit ${ART_CHECK.garageGlow})`);
        if (m.nan) gFails.push(`${mode}: ${m.nan} non-finite pixels`);
        const ids = progIds();
        const steps = [...others.map((l) => () => v.scene.show(l)), () => { v.ui.setLoadout(others[2]); v.scene.show(others[2]); },
          () => v.scene.show(repaint(others[2])), () => v.scene.show(reglow(repaint(others[2])))];
        for (const [k, step] of steps.entries()) { step(); frame(); if (progIds() !== ids) { gFails.push(`${mode}: a shader program was linked at step ${k + 1} (another build, fit, paint or glow)`); break; } }
        v.scene.show(fitted); v.ui.setLoadout(fitted); frame();
        await tick();
      }
      v.ui.root.classList.add('hidden');
      dropGarageView();
    };
    await visit();
    const memA = snap();
    await visit();
    const memB = snap();
    if (!memA.every((x, i) => x === memB[i])) gFails.push(`memory: geometries ${memA[0]} -> ${memB[0]}, textures ${memA[1]} -> ${memB[1]}, programs ${memA[2]} -> ${memB[2]} over two builds of the view`);
    // a locked card and the overlay's keys, on an overlay of its own
    const calls = { locked: 0, test: 0, back: 0, equip: 0 }, LOCKED = partsOf('chassis').find((id) => id !== fitted.parts.chassis);
    const panel = createGarageUi({
      parent: document.body, loadout: fitted, isUnlocked: (kind, id) => id !== LOCKED,
      onEquip: () => { calls.equip++; }, onAction: (name, id) => { if (name === 'locked' && id === LOCKED) calls.locked++; else if (name in calls) calls[name]++; },
    });
    panel.setTab('chassis');
    const lockedCard = panel.root.querySelector(`.g-card[data-id="${LOCKED}"]`);
    if (!lockedCard || lockedCard.getAttribute('aria-disabled') !== 'true' || !/Locked/.test(lockedCard.textContent)) gFails.push('locked: the card of the locked chassis is not marked locked');
    if (lockedCard) lockedCard.click();
    if (calls.locked !== 1 || calls.equip !== 0) gFails.push(`locked: click gave ${calls.locked} locked actions and ${calls.equip} fits (want 1 and 0)`);
    const cardsOf = () => [...panel.root.querySelectorAll('.g-list .g-card')];
    const first = cardsOf()[0];
    first.focus();
    const key = (code) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code, key: code, bubbles: true, cancelable: true }));
    key('KeyT'); key('Escape');
    if (calls.test !== 1 || calls.back !== 1) gFails.push(`keys: T gave ${calls.test} test drives and Escape ${calls.back} backs (want 1 and 1)`);
    first.focus(); key('ArrowDown');
    if (document.activeElement !== cardsOf()[1]) gFails.push('keys: ArrowDown did not move the focus to the next card');
    panel.dispose();
    const garageOk = gFails.length === 0;
    say(`garage: ${garageOk ? 'ok' : 'FAIL'}  3 views, bloom share largest ${glowMax.toFixed(4)} (limit ${ART_CHECK.garageGlow}), non-finite ${gNan}; memory [${memA.join(', ')}] -> [${memB.join(', ')}]; locked card and keys checked`);
    for (const f of gFails) say(`  garage: ${f}`);
    if (!garageOk) failures++;
    await tick();
  }

  // ---- 7: jets (Stage 4). A jet grid on a jet course of each theme, never stepped; every view measured (and held for a picture).
  if (jetGrid) {
    const hold = new URLSearchParams(location.search).has('artshots');
    const J = TUNING.jet, jFails = [], seenKinds = new Set();
    let jViews = 0, jLeakMax = 0, jGlowMax = 0, jNan = 0;
    const P = new Vector3(), F = new Vector3(), U = new Vector3(), R = new Vector3(), jf = createTrackFrame();
    const setCam = (pos, at, up, fov = 72) => {
      camera.position.copy(pos); camera.up.copy(up); camera.fov = fov;
      camera.aspect = W / H; camera.clearViewOffset(); camera.updateProjectionMatrix();
      camera.lookAt(at); camera.updateMatrixWorld();
    };
    /** Measure the view as it stands; in artshots mode draw it to the canvas and wait for the picture. */
    const judge = async (name) => {
      const off = measure(true), on = measure(false);
      jViews++; jLeakMax = Math.max(jLeakMax, off.over); jGlowMax = Math.max(jGlowMax, on.over); jNan += off.nan + on.nan;
      if (off.over > 0) jFails.push(`${name}: ${off.over.toFixed(4)} above ${BLOOM.threshold} with every emitter off`);
      if (on.over > ART_CHECK.glowBudget) jFails.push(`${name}: bloom share ${on.over.toFixed(4)} (limit ${ART_CHECK.glowBudget})`);
      if (off.nan + on.nan) jFails.push(`${name}: ${off.nan + on.nan} non-finite pixels`);
      if (hold) {
        pipeline.render(scene.scene, camera, 0.016);
        window.__artcheckView = name;
        while (window.__artcheckView) await new Promise((r) => setTimeout(r, 20));
      }
      await tick();
    };
    /** Chase view of racer 0 at its pose. */
    const aimChase = (g) => {
      jetBasis(scene.track, g.view.player, P, F, U, jf, true);
      setCam(R.copy(P).addScaledVector(F, -9).addScaledVector(jf.normal, 2.6), P.clone().addScaledVector(F, 14), jf.normal);
    };
    /** Put racer 0 at (t, x, y) with pitch and roll and draw the grid. */
    const place = (g, t, x, y, pitch = 0, roll = 0) => {
      const me = g.race.racers[0], v = g.view.player, r0 = g.view.racers[0];
      for (const o of [me, v, r0]) { o.t = t; o.x = x; o.y = y; o.pitch = pitch; o.roll = roll; }
      scene.update(g.race, g.view, 0); scene.update(g.race, g.view, 0);
    };
    const themeCourses = THEME_IDS.map((th) => buildJetCatalog().find((r) => r.id === `jet-${th}-pro-01`) || buildJetCatalog().find((r) => r.themeId === th));
    for (const [ti, recipe] of themeCourses.entries()) {
      loadTrackById(recipe.id); setLook(recipe.themeId); scene.setFogScale(1); scene.setFirstPerson?.(false);
      const g = jetGrid(1), track = scene.track, N = track.frames.length, L = track.length, jt = g.race.tk.jet;
      scene.update(g.race, g.view, 0);
      aimChase(g); await judge(`${recipe.id} grid`);
      // each hazard kind: 45 m before its plane, 10 m up, looking at the plane 14 m up
      const kinds = new Set();
      for (const h of g.race.jetElements.hazards) {
        if (kinds.has(h.kind)) continue;
        kinds.add(h.kind); seenKinds.add(h.kind);
        track.getFrameAt(((h.t - 45 / L) % 1 + 1) % 1, fe); track.getFrameAt(h.t, fr);
        setCam(eye.copy(fe.position).addScaledVector(fe.normal, 10), look.copy(fr.position).addScaledVector(fr.normal, 14), fe.normal);
        await judge(`${recipe.id} ${h.kind}`);
      }
      // a ring chain: 60 m before the first ring, at its height
      const ring = g.race.jetElements.rings[Math.min(2, g.race.jetElements.rings.length - 1)];
      if (ring) {
        track.getFrameAt(((ring.t - 60 / L) % 1 + 1) % 1, fe); track.getFrameAt(ring.t, fr);
        setCam(eye.copy(fe.position).addScaledVector(fe.binormal, ring.x).addScaledVector(fe.normal, ring.y),
          look.copy(fr.position).addScaledVector(fr.binormal, ring.x).addScaledVector(fr.normal, ring.y), fe.normal);
        await judge(`${recipe.id} rings`);
      }
      if (ti > 0) { endJetGrid(); continue; }
      // the first course only: the shadow, the ceiling grid, the canopy and ladder, the model beside a car
      let iOpen = 0; for (let i = Math.round(0.08 * N); i < N; i++) if (track.frames[i].profileType === 'open' && !track.frames[i].isGap && !jt.tube[i]) { iOpen = i; break; }
      for (const y of [2, 20, 45]) { place(g, iOpen / N, 0, y); aimChase(g); await judge(`shadow at ${y} m`); }
      place(g, iOpen / N, 0, jt.yh[iOpen] - 3); aimChase(g); await judge('ceiling grid');
      // canopy: the pilot's eye, the camera level (steady), the ladder at three climb angles and in the middle of a roll
      scene.setFirstPerson?.(true); g.view.hidePlayer = true;
      const ladderViews = [['canopy gamma 0', 0, 0], ['canopy gamma +30', 30, 0], ['canopy gamma -30', -30, 0], ['canopy mid-roll', 0, 90]];
      for (const [name, gDeg, rDeg] of ladderViews) {
        place(g, iOpen / N, 0, 18, (gDeg * Math.PI) / 180, (rDeg * Math.PI) / 180);
        g.race.racers[0].barrelTimer = rDeg ? J.ROLL_TIME / 2 : 0; g.race.racers[0].barrelCooldown = rDeg ? J.ROLL_COOLDOWN / 2 : 0;
        jetBasis(track, g.view.player, P, F, U, jf, false);                       // the camera keeps the track's up: steady
        R.crossVectors(F, U);
        eye.copy(P).addScaledVector(R, JET_EYE[0]).addScaledVector(U, JET_EYE[1]).addScaledVector(F, -JET_EYE[2]);
        setCam(eye, look.copy(eye).addScaledVector(F, 50), U, 90);
        scene.update(g.race, g.view, 0.05); scene.update(g.race, g.view, 0.05);
        await judge(name);
      }
      g.race.racers[0].barrelTimer = 0; g.race.racers[0].barrelCooldown = 0;
      scene.setFirstPerson?.(false); g.view.hidePlayer = false;
      // the jet from six directions at both sweep angles, a car beside it for scale
      const car = garage ? garage.hooks.createShipModel({ vehicleType: 'car', role: 'player', loadout: garage.getLoadout(), quality: 'HIGH', glow: 0xffffff }) : null;
      place(g, iOpen / N, 0, 30);                                         // high above the deck and its obstacles
      const m = scene.ships.getMatrix(0);
      if (car && m) {
        R.setFromMatrixColumn(m, 0).normalize();
        car.root.matrixAutoUpdate = false; car.root.matrix.copy(m); car.root.matrix.setPosition(P.setFromMatrixPosition(m).addScaledVector(R, 5)); car.root.matrixWorldNeedsUpdate = true;
        scene.scene.add(car.root);
      }
      for (const sweep of [false, true]) {
        g.race.racers[0].isOverdrive = sweep;
        for (let k = 0; k < 40; k++) scene.update(g.race, g.view, 0.05);    // the sweep settles
        const mm = scene.ships.getMatrix(0);
        if (!mm) { jFails.push('no jet model'); break; }
        const c = new Vector3().setFromMatrixPosition(mm).addScaledVector(R.setFromMatrixColumn(mm, 0).normalize(), 2.5);
        const ax = [new Vector3().setFromMatrixColumn(mm, 0).normalize(), new Vector3().setFromMatrixColumn(mm, 1).normalize(), new Vector3().setFromMatrixColumn(mm, 2).normalize()];
        const dirs = [['front', ax[2].clone().negate(), ax[1]], ['back', ax[2], ax[1]], ['left', ax[0].clone().negate(), ax[1]], ['right', ax[0], ax[1]], ['top', ax[1], ax[2].clone().negate()], ['below', ax[1].clone().negate(), ax[2].clone().negate()]];
        for (const [name, d, up] of dirs) { setCam(eye.copy(c).addScaledVector(d, 16), c, up, 45); await judge(`jet ${name}${sweep ? ', swept' : ''}`); }
      }
      g.race.racers[0].isOverdrive = false;
      if (car) { car.root.removeFromParent(); car.dispose(); }
      endJetGrid();
    }
    for (const k of ['sky_net', 'drone_curtain', 'debris_block', 'shutter']) if (!seenKinds.has(k)) jFails.push(`no ${k} on the courses looked at`);
    scene.update(null, null, 0);
    const jetsOk = jFails.length === 0;
    say(`jets: ${jetsOk ? 'ok' : 'FAIL'}  ${jViews} views on ${themeCourses.length} jet courses, emitters off largest share ${jLeakMax.toFixed(4)}, bloom share largest ${jGlowMax.toFixed(4)} (limit ${ART_CHECK.glowBudget}), non-finite ${jNan}; hazard kinds seen ${seenKinds.size} of 4`);
    for (const f of jFails) say(`  jets: ${f}`);
    if (!jetsOk) failures++;
    await tick();
  }

  // ---- 8: Photo Mode (Stage 5). A frozen race, the limits of every control, and a saved picture.
  if (photo && photoRace) {
    const pFails = [];
    loadTrackById(ART_CHECK.photoTrack); setLook(null); scene.setFogScale?.(1); scene.setFirstPerson?.(false);
    const g = photoRace(7, ART_CHECK.photoSteps), canvas = renderer.domElement;
    // the race camera of that frame: the chase view behind the player
    const pf = createTrackFrame(), t0 = g.view.player.t;
    g.view.track.getFrameAt(wrap01(t0 - 9 / g.view.track.length), pf);
    g.view.track.trackToWorld(wrap01(t0 - 9 / g.view.track.length), g.view.player.x, 0, eye).addScaledVector(pf.normal, 2.7);
    g.view.track.trackToWorld(wrap01(t0 + 14 / g.view.track.length), g.view.player.x, 0, look);
    camera.position.copy(eye); camera.up.copy(pf.normal); camera.fov = 72; camera.clearViewOffset();
    camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight); camera.updateProjectionMatrix(); camera.lookAt(look); camera.updateMatrixWorld();
    const camAt = [...camera.matrixWorld.elements, camera.fov], bloomAt = pipeline.getBloomStrength();
    photo.open(photoFrameOf(g.view, camera));
    const hooks = themeHooks && themeHooks();
    const still = () => {
      scene.update(g.race, g.view, 0);
      if (hooks) hooks.theme.update(0, { time: g.race.time, player: g.race.racers[0] });
      photo.update(0);
      pipeline.render(scene.scene, photo.camera, 0);
    };
    /** Every number that moves a picture: world matrices, instance matrices, material uniforms; with a count of non-finite ones. */
    const fingerprint = () => {
      let h = 2166136261 >>> 0, bad = 0, n = 0;
      const eat = (v) => { n++; if (!Number.isFinite(v)) { bad++; return; } const q = Math.round(v * 1e5) | 0; h = Math.imul(h ^ q, 16777619) >>> 0; };
      const eatValue = (v) => {
        if (typeof v === 'number') eat(v);
        else if (v && typeof v === 'object') {
          if (v.isVector2 || v.isVector3 || v.isVector4 || v.isColor || v.isQuaternion) for (const x of v.toArray()) eat(x);
          else if (v.isMatrix3 || v.isMatrix4) for (const x of v.elements) eat(x);
        }
      };
      const mats = new Set();
      scene.scene.updateMatrixWorld(true);
      scene.scene.traverse((o) => {
        eat(o.visible ? 1 : 0);
        for (const x of o.matrixWorld.elements) eat(x);
        if (o.isInstancedMesh) { eat(o.count); const a = o.instanceMatrix.array; for (let i = 0; i < o.count * 16; i++) eat(a[i]); }
        const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
        for (const m of ms) mats.add(m);
      });
      for (const m of mats) if (m.uniforms) for (const k of Object.keys(m.uniforms)) eatValue(m.uniforms[k].value);
      return { h, bad, n };
    };
    const time0 = g.race.time, poses0 = JSON.stringify(g.view.racers);
    still();
    const f1 = fingerprint();
    for (let k = 1; k < ART_CHECK.photoFrames; k++) still();
    const f120 = fingerprint();
    if (f1.bad || f120.bad) pFails.push(`freeze: ${f1.bad + f120.bad} non-finite numbers`);
    if (f1.h !== f120.h) pFails.push(`freeze: the scene changed between frame 1 and frame ${ART_CHECK.photoFrames}`);
    if (g.race.time !== time0 || JSON.stringify(g.view.racers) !== poses0) pFails.push('freeze: the race moved');
    if (time0 <= 0) pFails.push(`freeze: the race was not past its countdown (${time0.toFixed(2)} s)`);
    // limits: each held key for 12 s of frames (photoStep takes at most 0.1 s a frame), both ways; the sliders past both ends
    const key = (code, type) => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
    const hold = (code) => { key(code, 'keydown'); for (let k = 0; k < 120; k++) photo.update(0.1); key(code, 'keyup'); photo.update(0); };
    const lim = (label, got, want) => { if (Math.abs(got - want) > 1e-9) pFails.push(`limits: ${label} reads ${got}, expected ${want}`); };
    hold('KeyZ'); lim('roll after Z', photo.state.roll, PHOTO.ROLL[0]); hold('KeyX'); lim('roll after X', photo.state.roll, PHOTO.ROLL[1]);
    hold('BracketLeft'); lim('FOV after [', photo.state.fov, PHOTO.FOV[0]); hold('BracketRight'); lim('FOV after ]', photo.state.fov, PHOTO.FOV[1]);
    hold('KeyQ'); lim('distance after Q', photo.state.distance, PHOTO.DISTANCE[0]); hold('KeyE'); lim('distance after E', photo.state.distance, PHOTO.DISTANCE[1]);
    hold('KeyS'); lim('pitch after S', photo.state.pitch, PHOTO.PITCH[0]); hold('KeyW'); lim('pitch after W', photo.state.pitch, PHOTO.PITCH[1]);
    const ranges = [...document.querySelectorAll('.photo-panel .st-range')], vals = [...document.querySelectorAll('.photo-panel .photo-val')];
    const slide = (i, v) => { ranges[i].value = String(v); ranges[i].dispatchEvent(new Event('input')); return vals[i].textContent; };
    const ends = [slide(0, -999), slide(0, 999), slide(1, 0), slide(1, 999), slide(2, -5), slide(2, 99)];
    const wantEnds = ['-180°', '180°', '25°', '110°', '0.00', '1.50'];
    if (ends.join() !== wantEnds.join()) pFails.push(`limits: sliders read ${ends.join(' ')}, expected ${wantEnds.join(' ')}`);
    if (pipeline.getBloomStrength() !== PHOTO.BLOOM[1]) pFails.push(`limits: bloom slider at 1.5 left the pipeline at ${pipeline.getBloomStrength()}`);
    if (![...photo.camera.matrixWorld.elements, photo.camera.fov].every(Number.isFinite)) pFails.push('limits: the photo camera is not finite');
    // a picture: catch the blob and the name instead of downloading
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR' })); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyR' }));
    slide(2, bloomAt); photo.update(0);
    let blob = null, name = '';
    const make = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = (b) => { blob = b; return make.call(URL, b); };
    HTMLAnchorElement.prototype.click = function () { name = this.download; };
    try {
      photo.save();
      for (let k = 0; k < 100 && !name; k++) await new Promise((r) => setTimeout(r, 20));
    } finally { URL.createObjectURL = make; HTMLAnchorElement.prototype.click = click; }
    const nameRe = new RegExp(`^slipstream-${ART_CHECK.photoTrack.replace(/[^a-z0-9_-]/g, '')}-\\d{8}-\\d{6}\\.${PHOTO.FILE_EXT}$`);
    let colours = 0, size = '';
    if (!blob) pFails.push('png: no picture was made');
    else {
      const bmp = await createImageBitmap(blob);
      size = `${bmp.width}x${bmp.height}`;
      if (bmp.width !== canvas.width || bmp.height !== canvas.height) pFails.push(`png: ${size}, the drawing buffer is ${canvas.width}x${canvas.height}`);
      const c2 = document.createElement('canvas'); c2.width = 64; c2.height = 36;
      const cx = c2.getContext('2d'); cx.drawImage(bmp, 0, 0, 64, 36);
      const d = cx.getImageData(0, 0, 64, 36).data, seen = new Set();
      for (let i = 0; i < d.length; i += 4) seen.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
      colours = seen.size;
      if (colours < 2) pFails.push('png: the picture is one colour');
      if (blob.type !== `image/${PHOTO.FILE_EXT}`) pFails.push(`png: type ${blob.type}`);
    }
    if (!nameRe.test(name)) pFails.push(`png: name ${name || '(none)'}`);
    photo.close();
    const camNow = [...camera.matrixWorld.elements, camera.fov];
    if (pipeline.getBloomStrength() !== bloomAt) pFails.push(`leave: bloom ${pipeline.getBloomStrength()}, ${bloomAt} at opening`);
    if (camNow.some((v, i) => v !== camAt[i])) pFails.push('leave: the race camera moved');
    const photoOk = pFails.length === 0;
    say(`photo: ${photoOk ? 'ok' : 'FAIL'}  frozen ${ART_CHECK.photoFrames} frames at race time ${time0.toFixed(2)} s (${f1.n} numbers, non-finite ${f1.bad + f120.bad}), limits roll ${PHOTO.ROLL.join('/')} FOV ${PHOTO.FOV.join('/')} bloom ${PHOTO.BLOOM.join('/')} distance ${PHOTO.DISTANCE.join('/')}, picture ${size} with ${colours} colours named ${name}`);
    for (const f of pFails) say(`  photo: ${f}`);
    if (!photoOk) failures++;
    scene.update(null, null, 0);
    await tick();
  }

  rt.dispose();
  const pass = failures === 0;
  say(pass ? 'artcheck: PASS' : `artcheck: FAIL (${failures})`);
  return { pass, lines };
}
