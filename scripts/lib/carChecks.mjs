// scripts/lib/carChecks.mjs — the Stage 3 `cars` validation check (Stage 3 prompt section 8.3).
//
//   carsCheck({ limits, metric }) -> { summary, metrics, lines }
//
// Every code-drawn part and every build of the catalog as geometry, at both detail levels, in Node: part faults, the envelope, tyres and
// fenders against the body over the steering and suspension range, ground clearance, the reactors' zone, triangle and
// mesh counts, a kit that builds nothing twice; then the wind tunnel's streamlines of every build. The measuring code
// is the reference's run-cars.mjs and the all-builds loop of run-lab.mjs, ported.
import { Vector3, Matrix4 } from 'three';
import { createVehicleSpec } from '../../src/contracts.js';
import { createCarKit, buildCarModel, RIG } from '../../src/garage/carAssembler.js';
import { ENV, REACTOR_ZONE, CHASSIS, WHEELS, REACTORS } from '../../src/garage/carVisuals.js';
import { allBuilds, resolveSpec } from '../../src/garage/carParts.js';
import { liveryOf, glowOf } from '../../src/garage/loadouts.js';
import { FLOW, silhouette, section, streamlines } from '../../src/garage/aeroFlow.js';

const LIVERY = { primary: 0xc9ced6, secondary: 0x1b1d21, metalness: 0.85, roughness: 0.22 };
const SUSP = [-0.22, 0.08];                                          // the engine's suspension range (Stage 1 plan 05)
const TOL = 0.005;                                                   // m: envelope tolerance
const FLOAT_EPS = 1e-6;                                              // m: float32 storage of a vertex (the reactors reach 1.8e-9 m past their zone)
const nameOf = (parts) => Object.values(parts).join(' + ');

/** Faults of one indexed part geometry: non-finite numbers, normals that are not unit, indices out of range, inside-out triangles. */
export function geometryFaults(g) {
  const p = g.attributes.position.array, n = g.attributes.normal.array, ix = g.index.array, count = g.attributes.position.count;
  const out = { nan: 0, normal: 0, index: 0, winding: 0, shading: 0, degenerate: 0 };
  for (let i = 0; i < p.length; i++) if (!Number.isFinite(p[i]) || !Number.isFinite(n[i])) out.nan++;
  for (let i = 0; i < n.length; i += 3) if (Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) > 1e-3) out.normal++;
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), f = new Vector3();
  for (let i = 0; i < ix.length; i += 3) {
    const i0 = ix[i], i1 = ix[i + 1], i2 = ix[i + 2];
    if (i0 >= count || i1 >= count || i2 >= count) { out.index++; continue; }
    a.fromArray(p, i0 * 3); b.fromArray(p, i1 * 3); c.fromArray(p, i2 * 3); f.copy(b).sub(a).cross(c.sub(a));
    if (f.length() < 1e-12) { out.degenerate++; continue; }                       // zero-area: not a fault
    const d = f.x * (n[i0 * 3] + n[i1 * 3] + n[i2 * 3]) + f.y * (n[i0 * 3 + 1] + n[i1 * 3 + 1] + n[i2 * 3 + 1]) + f.z * (n[i0 * 3 + 2] + n[i1 * 3 + 2] + n[i2 * 3 + 2]);
    if (d < 0) out.shading++;                                                       // a thin rim between two walls: reported, not a fault
    const d0 = f.x * n[i0 * 3] + f.y * n[i0 * 3 + 1] + f.z * n[i0 * 3 + 2];
    const d1 = f.x * n[i1 * 3] + f.y * n[i1 * 3 + 1] + f.z * n[i1 * 3 + 2];
    const d2 = f.x * n[i2 * 3] + f.y * n[i2 * 3 + 1] + f.z * n[i2 * 3 + 2];
    if (d0 < 0 && d1 < 0 && d2 < 0) out.winding++;                                  // wound against all three normals: inside out
  }
  return out;
}

/** Signed volume of a closed mesh (positive when its faces point outward). */
export function signedVolume(g) {
  const p = g.attributes.position.array, ix = g.index.array;
  let v = 0;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3, b = ix[i + 1] * 3, c = ix[i + 2] * 3;
    v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return v / 6;
}

/** One detail level: every build assembled and measured, then every build a second time to prove the kit builds nothing twice. */
function measureLevel(level, lines) {
  const STEER = [-RIG.steerLock, 0, RIG.steerLock];
  // how far a wheel moves against the body (m, + = up): full compression plus lean, rest, full extension plus lean, airborne droop
  const REL = [RIG.travelGain * -SUSP[0] + ENV.halfWidth * RIG.lean, 0, -(RIG.travelGain * SUSP[1] + ENV.halfWidth * RIG.lean), -RIG.droop];
  const kit = createCarKit({ quality: level }), builds = allBuilds();
  const tot = { nan: 0, normal: 0, index: 0, winding: 0, shading: 0, degenerate: 0 };
  const env = { x: 0, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
  let maxTris = 0, maxMesh = 0, worstClip = 0, worstClipAt = '', worstGround = Infinity, worstReactor = 0, reactorOut = 0, envFaults = 0, assembled = 0;
  const checked = new Set(), v = new Vector3();
  for (const parts of builds) {
    const model = buildCarModel(kit, { parts, livery: LIVERY, glow: 0x9fe8ff, role: 'player' });
    assembled++;
    model.root.updateMatrixWorld(true);
    maxTris = Math.max(maxTris, model.info.triangles); maxMesh = Math.max(maxMesh, model.info.meshes);
    const lit = [];
    model.root.traverse((o) => { if (o.isMesh && !o.material.userData.glow) lit.push(o); });
    for (const o of lit) if (!checked.has(o.geometry)) {
      checked.add(o.geometry);
      const f = geometryFaults(o.geometry);
      for (const k of Object.keys(tot)) tot[k] += f[k];
      if (f.nan || f.normal || f.index || f.winding) lines.push(`${level} ${nameOf(parts)}: part fault ${JSON.stringify(f)}`);
    }
    // envelope of the build at rest (car space)
    const e = { x: 0, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
    for (const o of lit) {
      const p = o.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
        e.x = Math.max(e.x, Math.abs(v.x)); e.y0 = Math.min(e.y0, v.y); e.y1 = Math.max(e.y1, v.y); e.z0 = Math.min(e.z0, v.z); e.z1 = Math.max(e.z1, v.z);
      }
    }
    if (e.x > ENV.halfWidth + TOL || e.y0 < ENV.road - TOL || e.y1 > ENV.top + TOL || e.z0 < ENV.nose - TOL || e.z1 > ENV.tail + TOL) {
      envFaults++; lines.push(`${level} ${nameOf(parts)}: outside the envelope ${JSON.stringify(e)}`);
    }
    env.x = Math.max(env.x, e.x); env.y0 = Math.min(env.y0, e.y0); env.y1 = Math.max(env.y1, e.y1); env.z0 = Math.min(env.z0, e.z0); env.z1 = Math.max(env.z1, e.z1);
    // ground clearance of the body at full compression with full lean
    let bodyLow = Infinity;
    model.body.traverse((o) => {
      if (!o.isMesh || o.material.userData.glow) return;
      const p = o.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); const low = v.y - Math.abs(v.x) * RIG.lean; if (low < bodyLow) bodyLow = low; }
    });
    worstGround = Math.min(worstGround, bodyLow - ENV.road - RIG.travelGain * -SUSP[0]);
    // tyre and fender against the body: every body edge near a wheel, sampled every 2 cm, in the wheel's frame
    const bodyMeshes = [];
    model.body.traverse((o) => { if (o.isMesh && !o.material.userData.glow && !model.corners.some((c) => c.arm === o)) bodyMeshes.push(o); });
    let clip = 0, clipAt = '';
    model.corners.forEach((c, wi) => {
      const g = model.wheels[wi], cx = g.position.x, cz = g.position.z, R = c.R - 0.004, hw = c.W / 2 - 0.004, fd = kit.chassis(parts.chassis).fender;
      const fR = fd ? c.R + (fd.style === 'box' ? 0.071 : 0.058) - 0.004 : 0, fHw = fd ? c.W / 2 + fd.over - 0.004 : 0;
      for (const o of bodyMeshes) {
        const p = o.geometry.attributes.position.array, ix = o.geometry.index.array, ox = o.position.x, oy = o.position.y, oz = o.position.z;
        for (let i = 0; i < ix.length; i += 3) for (let k = 0; k < 3; k++) {
          const ia = ix[i + k] * 3, ib = ix[i + (k + 1) % 3] * 3;
          const ax = p[ia] + ox - cx, az = p[ia + 2] + oz - cz, bx = p[ib] + ox - cx, bz = p[ib + 2] + oz - cz;
          if ((Math.abs(ax) > 0.45 && Math.abs(bx) > 0.45 && ax * bx > 0) || (Math.abs(az) > 0.55 && Math.abs(bz) > 0.55 && az * bz > 0)) continue;
          const ay = p[ia + 1] + oy, by = p[ib + 1] + oy, len = Math.hypot(bx - ax, by - ay, bz - az), steps = Math.max(1, Math.ceil(len / 0.02));
          for (let s = 0; s <= steps; s++) {
            const u = s / steps, x = ax + (bx - ax) * u, y = ay + (by - ay) * u, z = az + (bz - az) * u;
            for (const st of (c.rear ? [0] : STEER)) for (const rel of REL) {
              const dy = c.rest + rel, cs = Math.cos(-st), sn = Math.sin(-st);
              const lx = cs * x - sn * z, lz = sn * x + cs * z, ly = y - dy, r = Math.hypot(ly, lz);
              if (fd && Math.abs(lx) < fHw && r >= R && r < fR) {
                const ang = Math.atan2(lz, ly);
                if (ang > fd.a0 && ang < fd.a1) { const d = Math.min(fHw - Math.abs(lx), fR - r); if (d > clip) { clip = d; clipAt = `fender of wheel ${wi}, steer ${st.toFixed(2)}, offset ${rel.toFixed(3)}`; } }
              }
              if (Math.abs(lx) < hw && r < R) { const d = Math.min(hw - Math.abs(lx), R - r); if (d > clip) { clip = d; clipAt = `tyre of wheel ${wi}, steer ${st.toFixed(2)}, offset ${rel.toFixed(3)}`; } }
            }
          }
        }
      }
    });
    if (clip > worstClip) { worstClip = clip; worstClipAt = `${nameOf(parts)}, ${clipAt}`; }
    model.dispose();
  }
  // the reactors fit their zone
  for (const id of Object.keys(REACTORS)) {
    const r = kit.reactor(id), p = r.geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = Math.abs(p.getX(i)), y = Math.abs(p.getY(i)), z = p.getZ(i);
      const out = Math.max(x - REACTOR_ZONE.halfWidth, y - REACTOR_ZONE.halfHeight, REACTOR_ZONE.front - z, z - r.exit);
      worstReactor = Math.max(worstReactor, out);
      if (out > FLOAT_EPS) reactorOut++;
    }
  }
  // closed parts face outward
  let volumeFaults = 0;
  for (const id of Object.keys(CHASSIS)) if (signedVolume(kit.chassis(id).geo) <= 0) volumeFaults++;
  for (const id of Object.keys(REACTORS)) if (signedVolume(kit.reactor(id).geo) <= 0) volumeFaults++;
  for (const id of Object.keys(WHEELS)) for (const rear of [false, true]) for (const side of [-1, 1]) { if (signedVolume(kit.wheel(id, rear, side, 'dart_mk1').spin) <= 0) volumeFaults++; }
  const first = kit.stats();
  for (const parts of builds) buildCarModel(kit, { parts, livery: LIVERY, glow: 0x9fe8ff, role: 'player' }).dispose();
  const second = kit.stats();
  kit.dispose();
  if (worstClip > 0) lines.push(`${level}: deepest tyre or fender reach ${worstClip.toFixed(4)} m (${worstClipAt})`);
  return {
    assembled, faults: tot.nan + tot.normal + tot.index + tot.winding, tot, volumeFaults, envFaults, env, worstClip,
    worstGround, reactor: Math.max(0, worstReactor), reactorOut, maxTris, maxMesh, kitTris: Math.round(first.triangles),
    geometries: first.geometries, geometriesAgain: second.geometries,
  };
}

/** The wind tunnel over every build (high kit): finite points, none inside the body, the least clearance ratio. */
function measureFlow() {
  const kit = createCarKit({ quality: 'high' }), base = createVehicleSpec();
  const inv = new Matrix4(), m = new Matrix4(), v = new Vector3();
  let nonFinite = 0, inside = 0, least = Infinity, worst = '';
  for (const parts of allBuilds()) {
    const model = buildCarModel(kit, { parts, livery: liveryOf('arctic_silver'), glow: glowOf('ice') });
    model.root.updateWorldMatrix(true, true);
    inv.copy(model.root.matrixWorld).invert();
    const meshes = [];
    model.root.traverse((o) => {
      if (!o.isMesh || o.material.userData.glow) return;
      const src = o.geometry.attributes.position, p = new Float32Array(src.count * 3);
      m.multiplyMatrices(inv, o.matrixWorld);
      for (let i = 0; i < src.count; i++) { v.fromBufferAttribute(src, i).applyMatrix4(m); p[i * 3] = v.x; p[i * 3 + 1] = v.y; p[i * 3 + 2] = v.z; }
      meshes.push({ position: p, index: o.geometry.index ? o.geometry.index.array : null });
    });
    const sil = silhouette(meshes), s = streamlines(sil, resolveSpec(parts, base)), e = FLOW.exponent;
    for (let l = 0; l < s.count; l++) for (let i = 0; i < s.points; i++) {
      const k = (l * s.points + i) * 3, x = s.position[k], y = s.position[k + 1] + 0.35, z = s.position[k + 2];
      if (!Number.isFinite(x + y + z + s.load[l * s.points + i])) { nonFinite++; continue; }
      if (z <= sil.zNose || z >= sil.zTail) continue;
      const [h, a] = section(sil, z, 1);
      if (a < 1e-4 || h < 1e-4) continue;
      const q = Math.pow(Math.pow(Math.abs(x) / a, e) + Math.pow(Math.abs(y) / h, e), 1 / e);
      if (q < 1) inside++;
      if (q < least) { least = q; worst = nameOf(parts); }
    }
    model.dispose();
  }
  kit.dispose();
  return { nonFinite, inside, least, worst };
}

export function carsCheck({ limits: R, metric }) {
  const lines = [], metrics = [];
  const lv = { high: measureLevel('high', lines), low: measureLevel('low', lines) };
  const both = (f) => `${f(lv.high)}, ${f(lv.low)}`;
  const all = (pred) => pred(lv.high) && pred(lv.low);
  metrics.push(
    metric('builds assembled (high, low)', both((x) => x.assembled), all((x) => x.assembled === R.builds), R.builds, 'hard', String(R.builds)),
    metric('part faults: non-finite, normals, indices, inside-out triangles (high, low)', both((x) => x.faults), all((x) => x.faults === 0), 0, 'hard', '0'),
    metric('  not faults: rim triangles shaded across their face, zero-area triangles (high, low)', both((x) => `${x.tot.shading}/${x.tot.degenerate}`), true, '', 'report', '108/4800, 60/864'),
    metric('inside-out parts (high, low)', both((x) => x.volumeFaults), all((x) => x.volumeFaults === 0), 0, 'hard', '0'),
    metric(`builds outside ENV by more than ${TOL * 1000} mm (high, low)`, both((x) => x.envFaults), all((x) => x.envFaults === 0), 0, 'hard', '0'),
    metric('  widest half width (m, high, low)', both((x) => x.env.x.toFixed(3)), true, '', 'report', '0.903, 0.900'),
    metric('deepest tyre or fender reach into the body (m, high, low)', both((x) => x.worstClip.toFixed(4)), all((x) => x.worstClip <= R.clipMax), R.clipMax, 'hard', '0.0000, 0.0004'),
    metric('least body clearance at full compression and lean (m, high, low)', both((x) => x.worstGround.toFixed(3)), all((x) => x.worstGround >= R.groundMin), `>= ${R.groundMin}`, 'hard', '0.008'),
    metric('reactor vertices outside REACTOR_ZONE (high, low)', both((x) => x.reactorOut), all((x) => x.reactorOut === 0), 0, 'hard', '0'),
    metric('  farthest reactor reach past its zone (m, high, low)', both((x) => x.reactor.toExponential(1)), true, '', 'report', '0.0000'),
    metric('triangles of the heaviest build (high, low)', both((x) => x.maxTris), lv.high.maxTris <= R.trisHigh && lv.low.maxTris <= R.trisLow, `${R.trisHigh}, ${R.trisLow}`, 'soft', '39108, 16674'),
    metric('meshes of the build with the most (high, low)', both((x) => x.maxMesh), all((x) => x.maxMesh <= R.meshes), R.meshes, 'soft', '23'),
    metric('kit triangles after all builds (high, low)', both((x) => x.kitTris), lv.high.kitTris <= R.kitTrisHigh && lv.low.kitTris <= R.kitTrisLow, `${R.kitTrisHigh}, ${R.kitTrisLow}`, 'soft', '212020, 87316'),
    metric('kit geometries after a second pass of all builds (high, low)', both((x) => `${x.geometries} -> ${x.geometriesAgain}`), all((x) => x.geometries === x.geometriesAgain), 'equal', 'hard', '127'),
  );
  const flow = measureFlow();
  metrics.push(
    metric('streamlines of all builds: non-finite values', flow.nonFinite, flow.nonFinite === 0, 0, 'hard', '0'),
    metric('streamlines of all builds: points inside the body', flow.inside, flow.inside === 0, 0, 'hard', '0'),
    metric('least ratio of a streamline radius to the body', flow.least.toFixed(4), flow.least >= R.flowRatioMin, `>= ${R.flowRatioMin}`, 'hard', '1.0150'),
  );
  if (flow.inside || flow.nonFinite) lines.push(`streamlines: least ratio on ${flow.worst}`);
  const summary = `${R.builds} builds at two detail levels: ${lv.high.faults + lv.low.faults} part faults, ${lv.high.envFaults + lv.low.envFaults} outside the envelope, `
    + `worst reach ${Math.max(lv.high.worstClip, lv.low.worstClip).toFixed(4)} m, kit ${lv.high.geometries} geometries; streamlines ${flow.inside} inside, least ratio ${flow.least.toFixed(4)}`;
  return { summary, metrics, lines };
}
