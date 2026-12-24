// src/render/roadBuilder.js — the road meshes, their materials and the deck paint (Stage 2, 6.4).
//
// createRoad({ track, prep, rings, def, assets })
//   -> { group, materials: { deck, trim }, setLook(def, assets), setObstaclePaint(defs), update(clock, tau), dispose() }
// staticPaintItems(track, rings, caps) -> item[]     pure; port of reference/roadPaint.mjs
//
// Six meshes in one Group, all frustumCulled = false: deck, trim (+ median, same material), gap caps, the tunnel glass,
// the static paint and the obstacle paint (one paint shader for both). The maps belong to the theme manager's cache:
// setLook swaps maps, emissive gains and colour uniforms and never touches a geometry, and dispose frees only what the
// road built itself.
import {
  BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, ShaderMaterial,
} from 'three';
import { FRAME_COUNT } from '../contracts.js';
import { buildRoadBuffers, buildGapCaps, buildCanopy, buildMedian, buildPaint } from './roadProfile.js';
import { GLOW, RENDER_ORDER, glowColor, glowGain, bloomGuard } from './glow.js';
import { obstaclePaint } from './obstaclePose.js';

/**
 * @param track  a TrackDef
 * @param rings  the ring table of buildRings (for the arc position of each gap lip)
 * @param caps   the result of buildGapCaps (caps.lips = [{ ring, facing }])
 * @returns items { kind, s0, s1, x, halfWidth, edge? } in metres, in this order:
 *   0 boost, 1 weapon, 2 recharge pad runs (in track.pads order) | 3 gap lips | 4 the start line | 5 railless edge bands | 6 grid boxes
 */
export function staticPaintItems(track, rings, caps) {
  const L = track.length, N = FRAME_COUNT, ds = L / N, F = track.frames, items = [];
  for (const p of track.pads) items.push({ kind: p.type === 'boost' ? 0 : p.type === 'weapon' ? 1 : 2, s0: p.tStart * L, s1: (p.tEnd < p.tStart ? p.tEnd + 1 : p.tEnd) * L, x: p.x, halfWidth: p.halfWidth });
  // the last 2.5 m before a gap and the first 2.5 m after it; halfWidth 100 means "the whole deck" (the patch is clipped by the deck)
  for (const lip of caps.lips) { const s = rings.arc[lip.ring]; items.push({ kind: 3, s0: lip.facing > 0 ? s - 2.5 : s, s1: lip.facing > 0 ? s : s + 2.5, x: 0, halfWidth: 100 }); }
  items.push({ kind: 4, s0: 0, s1: 2.4, x: 0, halfWidth: 100 });
  // one band item per maximal run of railless frames, from its first frame to the frame after its last
  for (let i = 0; i < N; i++) if (!F[i].hasRails && F[(i + N - 1) % N].hasRails) {
    let len = 0; while (len < N && !F[(i + len) % N].hasRails) len++;
    items.push({ kind: 5, edge: true, s0: i * ds, s1: (i + len) * ds, x: 0, halfWidth: 100 });
  }
  for (const g of track.grid) { const s0 = (((g.t * L - 2.6) % L) + L) % L; items.push({ kind: 6, s0, s1: s0 + 5.2, x: g.x, halfWidth: 1.5 }); }
  return items;
}

function geo(attrs, index) {
  const g = new BufferGeometry();
  for (const [name, arr, size] of attrs) g.setAttribute(name, new BufferAttribute(arr, size));
  if (index) g.setIndex(new BufferAttribute(index, 1));
  return g;
}
const paintGeometry = (paint) => geo([['position', paint.position, 3], ['aLocal', paint.local, 2], ['aSize', paint.size, 2], ['aKind', paint.kind, 1], ['aAnim', paint.anim, 2]], paint.index);

/** The deck and trim materials of a theme: its cached maps, emissive gains set by luminance, both bloom-guarded. */
function litMaterial(maps, glowHex, level) {
  const m = new MeshStandardMaterial({
    map: maps.map, normalMap: maps.normalMap, roughnessMap: maps.orm, metalnessMap: maps.orm, emissiveMap: maps.emissiveMap,
    emissive: 0xffffff, emissiveIntensity: glowGain(glowHex, level), roughness: 1, metalness: 1,
  });
  return bloomGuard(m);
}
const deckLevel = 2 * GLOW.deckLine;                  // the deck generator writes its lines at half strength
const setMaps = (m, maps) => { m.map = maps.map; m.normalMap = maps.normalMap; m.roughnessMap = maps.orm; m.metalnessMap = maps.orm; m.emissiveMap = maps.emissiveMap; };
const PAINT_COLS = ['boostPad', 'weaponPad', 'rechargePad', 'gapLip', null, 'hazardGlow'];   // null: white

/**
 * @param {{track: Object, prep: Object, rings: Object, def: Object, assets: Object}} opts
 *   prep and rings from roadProfile (the world scene keeps them for the kits that stand on the road), def a ThemeDef,
 *   assets the theme manager's assets(def.id).
 */
export function createRoad({ track, rings, def, assets }) {
  const group = new Group();
  group.name = 'road';
  const built = [];                                   // geometries and materials this road owns
  const add = (g, m, order = 0) => {
    const mesh = new Mesh(g, m);
    mesh.frustumCulled = false; mesh.renderOrder = order;
    group.add(mesh); built.push(g);
    return mesh;
  };

  const buf = buildRoadBuffers(rings), caps = buildGapCaps(rings), canopy = buildCanopy(rings), median = buildMedian(rings);
  const glowOf = (d) => ({ deck: deckLevel, rail: GLOW.rail, glass: 1.0, cap: GLOW.gapCap, lip: GLOW.padFar, ...d.roadGlow });   // the road skin's levels (roadSkins.js)
  const deck = litMaterial(assets.deck, def.deck.glow, glowOf(def).deck);
  const trim = litMaterial(assets.trim, def.trim.glow, glowOf(def).rail);
  const capMat = new MeshBasicMaterial({ color: glowColor(def.palette.gapLip, glowOf(def).cap) });
  capMat.userData.glow = true;
  const glass = glassMaterial(def, glowOf(def).glass), paintMat = paintMaterial(def);
  paintMat.uniforms.uLip.value = glowOf(def).lip;
  built.push(deck, trim, capMat, glass, paintMat);

  add(geo([['position', buf.deck.position, 3], ['normal', buf.deck.normal, 3], ['uv', buf.deck.uv, 2]], buf.deck.index), deck);
  add(geo([['position', buf.trim.position, 3], ['normal', buf.trim.normal, 3], ['uv', buf.trim.uv, 2]], buf.trim.index), trim);
  if (median.index.length) add(geo([['position', median.position, 3], ['normal', median.normal, 3], ['uv', median.uv, 2]], median.index), trim);
  if (caps.index.length) add(geo([['position', caps.position, 3]], caps.index), capMat);
  if (canopy.index.length) add(geo([['position', canopy.position, 3], ['aAcs', canopy.arcCloseS, 3]], canopy.index), glass, RENDER_ORDER.glass);
  const items = staticPaintItems(track, rings, caps), paint = buildPaint(rings, items);
  if (paint.index.length) add(paintGeometry(paint), paintMat, RENDER_ORDER.paint);

  // obstacle markings (kinds 7 to 9): rebuilt for the active obstacle set
  let obstacleMesh = null;
  function clearObstaclePaint() {
    if (!obstacleMesh) return;
    group.remove(obstacleMesh);
    obstacleMesh.geometry.dispose();
    built.splice(built.indexOf(obstacleMesh.geometry), 1);
    obstacleMesh = null;
  }

  return {
    group,
    materials: { deck, trim },
    stats: { deck: buf.deck.index.length / 3, trim: buf.trim.index.length / 3, median: median.index.length / 3, caps: caps.index.length / 3,
      canopy: canopy.index.length / 3, paint: paint.index.length / 3, paintItems: items.length, forkCaps: buf.trim.forkCaps, lips: caps.lips.length },
    /** Restyle for another theme: maps, emissive gains and colours. No geometry changes. */
    setLook(nextDef, nextAssets) {
      setMaps(deck, nextAssets.deck); deck.emissiveIntensity = glowGain(nextDef.deck.glow, glowOf(nextDef).deck); deck.needsUpdate = true;
      setMaps(trim, nextAssets.trim); trim.emissiveIntensity = glowGain(nextDef.trim.glow, glowOf(nextDef).rail); trim.needsUpdate = true;
      glowColor(nextDef.palette.gapLip, glowOf(nextDef).cap, capMat.color); paintMat.uniforms.uLip.value = glowOf(nextDef).lip;
      glowColor(nextDef.palette.rail, glowOf(nextDef).glass, glass.uniforms.uColor.value);
      PAINT_COLS.forEach((k, i) => glowColor(k ? nextDef.palette[k] : 0xffffff, 1.0, paintMat.uniforms.uCols.value[i]));
    },
    /** The deck markings of the obstacles in `defs` (the one place besides load and look where the road allocates). */
    setObstaclePaint(defs) {
      clearObstaclePaint();
      const L = track.length, F = track.frames, list = [];
      for (const d of defs) obstaclePaint(d, F[Math.round(d.t * FRAME_COUNT) % FRAME_COUNT].width, L, list);
      if (!list.length) return;
      const mesh = buildPaint(rings, list);
      if (mesh.index.length) obstacleMesh = add(paintGeometry(mesh), paintMat, RENDER_ORDER.paint);
    },
    /** clock: the render clock (paint and glass animation); tau: obstacle time (race time, or the Studio's). */
    update(clock, tau) {
      paintMat.uniforms.uTime.value = clock;
      paintMat.uniforms.uObsTime.value = tau;
      glass.uniforms.uTime.value = clock;
    },
    dispose() {
      group.removeFromParent();
      for (const o of built) o.dispose();
      built.length = 0;
      obstacleMesh = null;
    },
  };
}

/** The tunnel glass (port of the harness glassMaterial, text for text). Its ribs and closing edge are emitters. */
function glassMaterial(theme, level = 1.0) {
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, side: DoubleSide, fog: true,     // fog: true makes three refresh fogColor and fogDensity from scene.fog
    uniforms: { uColor: { value: glowColor(theme.palette.rail, level) }, uTime: { value: 0 }, fogColor: { value: new Color(theme.fog) }, fogDensity: { value: theme.fogDensity } },
    vertexShader: /* glsl */`
      attribute vec3 aAcs; varying vec3 vAcs; varying vec3 vView;
      void main() { vAcs = aAcs; vec4 mv = modelViewMatrix * vec4(position, 1.0); vView = mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uColor; uniform float uTime; uniform float fogDensity; varying vec3 vAcs; varying vec3 vView;
      float hexEdge(vec2 p) { p.x *= 1.1547; p.y += mod(floor(p.x), 2.0) * 0.5; p = abs(fract(p) - 0.5); return smoothstep(0.42, 0.5, max(p.x * 1.5 + p.y, p.y * 2.0)); }
      void main() {
        float a = abs(vAcs.x), open = 1.0 - vAcs.y;                 // the glass exists from the feet (a = 1) up to a = open
        if (a < open) discard;
        vec3 n = normalize(cross(dFdx(vView), dFdy(vView)));
        float fres = pow(max(1.0 - abs(dot(n, normalize(vView))), 0.0), 2.5);
        float rim = (1.0 - smoothstep(0.0, 0.06, a - open)) * step(0.001, open);   // bright edge where the glass is still closing
        float hexes = hexEdge(vec2(vAcs.x * 14.0, vAcs.z * 0.35));
        float rib = smoothstep(12.2, 12.5, abs(mod(vAcs.z, 25.0) - 12.5));   // a band every 25 m
        float dist = length(vView), near = 1.0 - smoothstep(40.0, 260.0, dist);
        float alpha = (0.035 + 0.16 * fres + 0.05 * hexes) * near + 0.55 * rib + rim;
        vec3 col = uColor * ((0.30 + 0.45 * fres + 0.35 * hexes) * near + 2.4 * rib + 3.0 * rim);
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.9) * exp(-fogDensity * fogDensity * dist * dist));   // glass fades into the fog instead of taking its colour
      }`,
  });
  m.userData.glow = true; return m;
}

/** Deck paint, static and obstacle (port of the harness paintMaterial, text for text). */
function paintMaterial(theme) {
  // unit luminance colours: the shader's gains are then luminances. 0 boost, 1 weapon, 2 recharge, 3 gap lip, 4 white, 5 hazard
  const cols = [theme.palette.boostPad, theme.palette.weaponPad, theme.palette.rechargePad, theme.palette.gapLip, 0xffffff, theme.palette.hazardGlow].map((c) => glowColor(c, 1.0));
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2, fog: true,
    uniforms: { uCols: { value: cols }, uTime: { value: 0 }, uObsTime: { value: 0 }, uGain: { value: GLOW.padFar }, uGainNear: { value: GLOW.padNear }, uLip: { value: GLOW.padFar }, fogColor: { value: new Color(theme.fog) }, fogDensity: { value: theme.fogDensity } },
    vertexShader: /* glsl */`
      attribute vec2 aLocal; attribute vec2 aSize; attribute float aKind; attribute vec2 aAnim;
      varying vec2 vLocal; varying vec2 vSize; varying float vKind; varying vec2 vAnim; varying float vDepth;
      void main() { vLocal = aLocal; vSize = aSize; vKind = aKind; vAnim = aAnim; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */`
      uniform vec3 uCols[6]; uniform float uTime; uniform float uObsTime; uniform float uGain; uniform float uGainNear; uniform float uLip; uniform vec3 fogColor; uniform float fogDensity;
      varying vec2 vLocal; varying vec2 vSize; varying float vKind; varying vec2 vAnim; varying float vDepth;
      const float PAINT = ${GLOW.obstaclePaint.toFixed(3)}; const float PAINT_WARN = ${GLOW.obstaclePaintWarn.toFixed(3)};
      void main() {
        float s = vLocal.x, x = vLocal.y;
        if (s < 0.0 || s > vSize.x || abs(x) > vSize.y) discard;
        int kind = int(vKind + 0.5);
        float edge = min(min(s, vSize.x - s), vSize.y - abs(x));           // metres to the nearest border of the item
        float border = 1.0 - smoothstep(0.10, 0.22, edge), m = 0.0, base = 0.10;
        float gain = mix(uGainNear, uGain, smoothstep(12.0, 70.0, vDepth)); // luminance: under the bloom threshold near the camera, above it from afar
        float level = gain, alpha = 0.92; int ci = kind;
        if (kind == 0) { float c = fract((s - abs(x) * 0.9) / 3.0 - uTime * 2.2); m = smoothstep(0.0, 0.08, c) * (1.0 - smoothstep(0.38, 0.46, c)); }           // boost: chevrons running forward
        else if (kind == 1) { vec2 g = abs(fract(vec2(s, x) / 1.6) - 0.5); m = 1.0 - smoothstep(0.30, 0.36, g.x + g.y); m *= 0.6 + 0.4 * sin(uTime * 4.0); }     // weapon: diamonds
        else if (kind == 2) { float c = fract(s / 4.0 - uTime * 0.6); m = (1.0 - smoothstep(0.10, 0.16, abs(c - 0.5))) * step(abs(x), vSize.y * 0.55); base = 0.16; } // recharge: slow bars
        else if (kind == 3) { m = step(0.5, fract((s + x) / 1.4)); base = 0.0; border = 0.0; level = min(gain, uLip); }                                                                    // gap lip: hazard stripes
        else if (kind == 4) { vec2 g = floor(vec2(s / 0.6, x / 0.6)); m = mod(g.x + g.y, 2.0); base = 0.0; border = 0.0; level = ${GLOW.startLine.toFixed(3)}; alpha = 0.85; }             // start line: checker
        else if (kind == 5) { if (vSize.y - abs(x) > 0.6) discard; m = step(0.5, fract((s + abs(x)) / 1.2)); base = 0.0; border = 0.0; ci = 3; level = min(gain, uLip); }                  // railless edge: hazard band, 0.6 m
        else if (kind == 6) { m = 0.0; base = 0.0; border = 1.0 - smoothstep(0.10, 0.16, edge); level = ${GLOW.gridBox.toFixed(3)}; ci = 4; }                                            // grid box: outline
        else {
          // obstacle markings. p is the obstacle's cycle, the same expression the engine uses.
          float p = fract(vAnim.x * uObsTime + vAnim.y), flash = 1.0 - step(0.5, fract(uObsTime * 6.0));   // lit in the first half of each 1/6 s, like POSE.flashHz in obstaclePose
          ci = 5; m = step(0.5, fract((s + x) / 1.0)); base = 0.05; level = PAINT;
          if (kind == 7) { if (p >= 0.85) level = mix(PAINT, PAINT_WARN, flash); }                              // crusher zone: flashes while the block comes down
          else if (kind == 8) { if (p < 0.5) level = gain; else if (p >= 0.88) level = mix(PAINT, PAINT_WARN, flash); }   // pulse ring span: lit while it blocks
          else { m = 1.0; base = 0.0; border = 0.0; level = ${GLOW.laserLine.toFixed(3)}; }                                      // laser line
        }
        float a = clamp(base + m + border, 0.0, 1.0);
        vec3 col = uCols[ci] * level * (0.25 + 0.75 * max(m, border));
        float f = 1.0 - exp(-fogDensity * fogDensity * vDepth * vDepth);
        gl_FragColor = vec4(mix(col, fogColor, f), a * alpha);
      }`,
  });
  m.userData.glow = true; return m;
}
