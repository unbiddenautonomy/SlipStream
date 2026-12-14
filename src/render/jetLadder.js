// src/render/jetLadder.js — the pitch ladder of the fighter canopy (Stage 4 prompt 8.3), first person in a jet race.
//
// createPitchLadder({ camera }) -> { group, setVisible(on), setLook(def), onEvent(e), update(race, view, dt, cameraRoll), dispose() }
//
// Two camera-bound transparent quads, 0.46 m square, 1.10 m ahead of the eye, each drawn from a 512 px canvas redrawn
// at most 30 times a second and only when what it shows changed:
//   - the ladder: rungs every 10 degrees of climb angle against the track (gamma) from -40 to +40, 0.034 m per 10 degrees
//     (a compressed instrument, not a projection), sliding so that the current gamma sits at the centre mark. The quad
//     turns every frame (not at the canvas rate) by the jet's roll less the camera's: it turns the way the horizon seen
//     from the cockpit would, so in the default steady camera a barrel roll turns it a full circle.
//   - the instruments, which do not turn: the centre mark, the altitude tape (right), the speed (left), the roll state
//     under the centre mark (an arc that refills over the cooldown, VORTEX during the burst) and the boundary cue.
// A soft green-white at the visor HUD's level (GLOW.visorHud, below the bloom threshold) and no glow flag: an instrument,
// not a light. Nothing in
// update allocates (the canvas text on a redraw aside).
import { CanvasTexture, Color, DoubleSide, Group, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace } from 'three';
import { TUNING } from '../engine/tuning.js';
import { GLOW, RENDER_ORDER, glowColor } from './glow.js';

const J = TUNING.jet, DEG = Math.PI / 180;
export const LADDER = Object.freeze({
  size: 0.46, distance: 1.10, canvas: 512, redrawHz: 30,
  rungStep: 10, rungMax: 40, perStep: 0.034,      // m on the quad per 10 degrees
  tapeMax: J.HARD_UP, warn: 4, color: 0xd8f5e0, amber: 0xffb347,
});
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
const PX = LADDER.canvas / LADDER.size;            // canvas pixels per metre on the quad
const STEP_PX = LADDER.perStep * PX;               // pixels per rung

/** One camera-bound quad drawn from its own canvas. */
function canvasQuad(name) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = LADDER.canvas;
  const ctx = canvas.getContext('2d');
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace; tex.generateMipmaps = false; tex.minFilter = LinearFilter;
  const mat = new MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, side: DoubleSide });
  const geo = new PlaneGeometry(LADDER.size, LADDER.size);
  const mesh = new Mesh(geo, mat);
  mesh.name = name; mesh.position.set(0, 0, -LADDER.distance); mesh.renderOrder = RENDER_ORDER.visorHud; mesh.frustumCulled = false;
  return { canvas, ctx, tex, mat, geo, mesh };
}

export function createPitchLadder({ camera }) {
  const group = new Group();
  group.name = 'pitchLadder'; group.visible = false;
  camera.add(group);
  const rungs = canvasQuad('ladderRungs'), inst = canvasQuad('ladderInstruments');
  group.add(rungs.mesh, inst.mesh);
  const C = LADDER.canvas, H = C / 2;
  const color = new Color(), css = { hud: '#ffffff', amber: '#ffb347' };   // drawn white, tinted by the material

  let visible = false, sinceDraw = Infinity, vortex = 0;
  const sigR = new Float64Array(1).fill(NaN), sigI = new Float64Array(10).fill(NaN), nextI = new Float64Array(10);

  /** The rungs around climb angle gamma (degrees): the 0 rung long with a gap, negative rungs dashed, numbers at both ends. */
  function drawRungs(gammaDeg) {
    const { ctx } = rungs;
    ctx.clearRect(0, 0, C, C);
    ctx.save();
    ctx.beginPath(); ctx.arc(H, H, H - 4, 0, 2 * Math.PI); ctx.clip();          // the quad turns: keep the rungs inside its circle
    ctx.strokeStyle = css.hud; ctx.fillStyle = css.hud; ctx.lineWidth = 4; ctx.lineCap = 'butt';
    ctx.font = `600 26px ${FONT}`; ctx.textBaseline = 'middle';
    for (let a = -LADDER.rungMax; a <= LADDER.rungMax; a += LADDER.rungStep) {
      const y = H - ((a - gammaDeg) / LADDER.rungStep) * STEP_PX;
      if (y < 0 || y > C) continue;
      const zero = a === 0, half = zero ? 200 : 120, gap = zero ? 46 : 52;
      ctx.setLineDash(a < 0 ? [14, 10] : []);
      ctx.beginPath();
      ctx.moveTo(H - half, y); ctx.lineTo(H - gap, y); ctx.moveTo(H + gap, y); ctx.lineTo(H + half, y);
      if (!zero) { const tick = a > 0 ? 12 : -12; ctx.moveTo(H - half, y); ctx.lineTo(H - half, y + tick); ctx.moveTo(H + half, y); ctx.lineTo(H + half, y + tick); }
      ctx.stroke();
      if (!zero) { const t = String(Math.abs(a)); ctx.textAlign = 'right'; ctx.fillText(t, H - half - 10, y); ctx.textAlign = 'left'; ctx.fillText(t, H + half + 10, y); }
    }
    ctx.setLineDash([]);
    ctx.restore();
    rungs.tex.needsUpdate = true;
  }

  /** The fixed instruments. me: the player's state; p: the drawn pose; yh: the local ceiling; out: -1 left, 1 right, 2 up, -2 down, 0 in. */
  function drawInstruments(me, p, yh, out) {
    const { ctx } = inst;
    ctx.clearRect(0, 0, C, C);
    ctx.strokeStyle = css.hud; ctx.fillStyle = css.hud; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.setLineDash([]);
    // centre mark: a small W
    ctx.beginPath(); ctx.moveTo(H - 34, H); ctx.lineTo(H - 16, H); ctx.lineTo(H - 8, H + 12); ctx.lineTo(H, H); ctx.lineTo(H + 8, H + 12); ctx.lineTo(H + 16, H); ctx.lineTo(H + 34, H); ctx.stroke();
    // altitude tape (right edge): 0 to 55 m
    const tx = C - 46, ty0 = C - 70, ty1 = 70, ty = (v) => ty0 + (ty1 - ty0) * Math.max(0, Math.min(1, v / LADDER.tapeMax));
    ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(tx, ty0); ctx.lineTo(tx, ty1);
    for (let v = 0; v <= LADDER.tapeMax; v += 10) { ctx.moveTo(tx, ty(v)); ctx.lineTo(tx + 12, ty(v)); }
    ctx.stroke();
    const bar = (v, near) => { ctx.strokeStyle = near ? css.amber : css.hud; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(tx - 4, ty(v)); ctx.lineTo(tx + 26, ty(v)); ctx.stroke(); };
    bar(yh, yh - p.y < LADDER.warn); bar(J.Y_MIN, p.y - J.Y_MIN < LADDER.warn);
    ctx.fillStyle = css.hud; const cy = ty(p.y);
    ctx.beginPath(); ctx.moveTo(tx - 6, cy); ctx.lineTo(tx - 26, cy - 10); ctx.lineTo(tx - 26, cy + 10); ctx.closePath(); ctx.fill();
    ctx.font = `600 24px ${FONT}`; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'; ctx.fillText(String(Math.round(p.y)), tx - 32, cy);
    // speed (left edge)
    ctx.textAlign = 'left'; ctx.font = `700 34px ${FONT}`; ctx.fillText(String(Math.round(me.speed * 3.6)), 18, H);
    ctx.font = `600 18px ${FONT}`; ctx.fillText('KM/H', 20, H + 28);
    // roll state under the centre mark
    const ry = H + 70;
    if (vortex > 0) { ctx.textAlign = 'center'; ctx.font = `700 26px ${FONT}`; ctx.fillText('VORTEX', H, ry); }
    else {
      const ready = me.barrelCooldown <= 0, able = !me.isLimpMode && me.capacitor > J.ROLL_COST;
      const f = ready ? 1 : 1 - Math.min(1, me.barrelCooldown / J.ROLL_COOLDOWN);
      ctx.lineWidth = 5; ctx.globalAlpha = able ? 1 : 0.35;
      ctx.globalAlpha *= 0.3; ctx.beginPath(); ctx.arc(H, ry, 16, -Math.PI / 2, 1.5 * Math.PI); ctx.stroke();
      ctx.globalAlpha = able ? 1 : 0.35;
      ctx.beginPath(); ctx.arc(H, ry, 16, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * f); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    // boundary: CORRIDOR and an arrow back in
    if (p.boundary > 0) {
      ctx.globalAlpha = 0.4 + 0.6 * Math.min(1, p.boundary);
      ctx.fillStyle = css.amber; ctx.strokeStyle = css.amber; ctx.textAlign = 'center'; ctx.font = `700 30px ${FONT}`;
      ctx.fillText('CORRIDOR', H, 64);
      const ax = out === -1 ? 1 : out === 1 ? -1 : 0, ay = out === 2 ? 1 : out === -2 ? -1 : 0;   // canvas y runs down
      if (ax || ay) {
        const bx = H + ax * 60, by = H - 120, L = 34;
        ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(bx - ax * L, by - ay * L); ctx.lineTo(bx + ax * L, by + ay * L); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(bx + ax * L, by + ay * L); ctx.lineTo(bx + ax * L - ax * 16 - ay * 14, by + ay * L - ay * 16 - ax * 14);
        ctx.lineTo(bx + ax * L - ax * 16 + ay * 14, by + ay * L - ay * 16 + ax * 14); ctx.closePath(); ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    inst.tex.needsUpdate = true;
  }

  return {
    group,
    setVisible(on) { visible = !!on; group.visible = visible; sinceDraw = Infinity; sigR.fill(NaN); sigI.fill(NaN); },
    setLook() {   // the same soft green-white on every theme
      glowColor(LADDER.color, GLOW.visorHud, color);
      rungs.mat.color.copy(color); inst.mat.color.copy(color);
    },
    onEvent(e) { if (e.type === 'boost' && e.racerId === 0 && e.detail === 'vortex') vortex = J.VORTEX.time; },
    /** cameraRoll: the camera's own roll about its view (cameraRig.jetRoll), so the ladder shows the rest. */
    update(race, view, dt, cameraRoll = 0) {
      if (vortex > 0) vortex = Math.max(0, vortex - dt);
      const me = race && race.racers ? race.racers[0] : null, p = view && view.player, tk = view && view.corridor;
      if (!visible || !me || !p || !p.jet || !tk) { group.visible = false; return; }
      group.visible = true;
      rungs.mesh.rotation.z = (p.roll || 0) - cameraRoll;
      sinceDraw += dt;
      if (sinceDraw < 1 / LADDER.redrawHz) return;
      const i = Math.floor(p.t * tk.N) % tk.N, xs = tk.jet.xs[i], yh = tk.jet.yh[i];
      const out = p.x > xs ? 1 : p.x < -xs ? -1 : p.y > yh ? 2 : p.y < J.Y_MIN ? -2 : 0;
      const gammaDeg = (p.pitch || 0) / DEG;
      let drew = false;
      const g = Math.round(gammaDeg * 4) / 4;
      if (g !== sigR[0]) { sigR[0] = g; drawRungs(g); drew = true; }
      nextI[0] = Math.round(me.speed * 3.6); nextI[1] = Math.round(p.y * 2); nextI[2] = Math.round(yh); nextI[3] = vortex > 0 ? 1 : 0;
      nextI[4] = Math.round(Math.max(0, me.barrelCooldown) * 20); nextI[5] = !me.isLimpMode && me.capacitor > J.ROLL_COST ? 1 : 0;
      nextI[6] = Math.round(Math.min(1, p.boundary || 0) * 20); nextI[7] = out;
      let changed = false;
      for (let k = 0; k < 8; k++) if (nextI[k] !== sigI[k]) { changed = true; sigI[k] = nextI[k]; }
      if (changed) { drawInstruments(me, p, yh, out); drew = true; }
      if (drew) sinceDraw = 0;
    },
    dispose() {
      group.removeFromParent();
      for (const q of [rungs, inst]) { q.geo.dispose(); q.mat.dispose(); q.tex.dispose(); }
    },
  };
}
