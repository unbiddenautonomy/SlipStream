// Purity scans (07 section 7.1, ground rule 6).
//  1. Generator arithmetic: the generator files use only + - * /, Math.sqrt and the exact Math members (port of the
//     plan reference run-purity.mjs, with its scanner self-checks).
//  2. Engine purity: src/engine, src/tracks and src/contracts.js never call Math.random, the wall clock, window or
//     document, and never import render/, ui/ or main.js.
//  3. No image, audio or font files: no string literal in src/ or index.html ends in such an extension. 3D model files
//     (.glb, .gltf, .obj, .fbx) are allowed.
//  4. package.json lists only three and vite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Files that produce hashed data (complete since slice 12 added the song generator). */
export const GENERATOR_FILES = [
  'src/engine/dmath.js',
  'src/engine/prng.js',
  'src/engine/spline.js',
  'src/engine/chunkLibrary.js',
  'src/engine/trackGrammar.js',
  'src/engine/trackLayout.js',
  'src/engine/turtle.js',
  'src/engine/obstacles.js',
  'src/engine/musicPattern.js',
  'src/tracks/catalog.js',
];
export const MATH_ALLOWED = new Set(['abs', 'min', 'max', 'floor', 'ceil', 'round', 'trunc', 'sign', 'sqrt', 'imul', 'PI']);
/** Identifiers that must not appear at all: non-deterministic sources, and three.js helpers that call sin, cos, acos or pow inside. */
export const FORBIDDEN = ['Date', 'performance', 'angleTo', 'applyAxisAngle', 'applyQuaternion', 'applyEuler', 'applyMatrix3', 'applyMatrix4',
  'setFromSpherical', 'setFromCylindrical', 'setFromAxisAngle', 'setFromEuler', 'Quaternion', 'Euler', 'Matrix3', 'Matrix4', 'Spherical',
  'CatmullRomCurve3', 'MathUtils', 'toLocaleString', 'Intl'];

/** Removes comments and the contents of string and template literals (messages are not arithmetic), keeping line numbers. */
export function stripCommentsAndStrings(src) {
  let out = '', i = 0; const n = src.length;
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) { if (src[i] === '\n') out += '\n'; i++; } i += 2; continue; }
    if (c === '\'' || c === '"' || c === '`') {
      const q = c; out += q; i++;
      while (i < n && src[i] !== q) { if (src[i] === '\\') i++; else if (src[i] === '\n') out += '\n'; i++; }
      out += q; i++; continue;
    }
    out += c; i++;
  }
  return out;
}

export function scan(name, src) {
  const hits = [], lines = stripCommentsAndStrings(src).split('\n');
  lines.forEach((line, k) => {
    for (const m of line.matchAll(/\bMath\s*\.\s*([A-Za-z0-9_]+)/g)) if (!MATH_ALLOWED.has(m[1])) hits.push(`${name}:${k + 1} Math.${m[1]}`);
    if (/\bMath\s*\[/.test(line)) hits.push(`${name}:${k + 1} computed Math member`);
    if (/\*\*/.test(line)) hits.push(`${name}:${k + 1} ** operator`);
    for (const w of FORBIDDEN) if (new RegExp(`\\b${w}\\b`).test(line)) hits.push(`${name}:${k + 1} ${w}`);
  });
  return hits;
}

test('purity: scanner self-check 10/10', () => {
  const self = [
    ['const a = Math.sin(x);', 1], ['const a = Math . pow(x, 2);', 1], ['const a = x ** 2;', 1], ['const a = Math["sin"](x);', 1],
    ['v.applyAxisAngle(axis, a);', 1], ['const t = Date.now();', 1], ['// Math.sin is not used here', 0], ['const s = "Math.sin(x) ** 2";', 0],
    ['/* Math.exp\n   Math.log */ const b = Math.sqrt(2) + Math.PI;', 0], ['const a = Math.hypot(x, y), b = Math.atan2(y, x);', 2],
  ];
  for (const [src, want] of self) assert.equal(scan('self', src).length, want, `scanner self-check failed on: ${src}`);
});

test('purity: generator files use only exact arithmetic', () => {
  let hits = [];
  for (const f of GENERATOR_FILES) hits = hits.concat(scan(f, fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepEqual(hits, []);
});

function listJs(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listJs(p));
    else if (/\.(js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const ENGINE_FORBIDDEN = [
  [/\bMath\s*\.\s*random\b/, 'Math.random'],
  [/\bDate\s*\.\s*now\b/, 'Date.now'],
  [/\bperformance\s*\.\s*now\b/, 'performance.now'],
  [/\bnew\s+Date\b/, 'new Date'],
  [/\bwindow\s*\.\s*[A-Za-z_$]/, 'window.'],
  [/\bdocument\s*\.\s*[A-Za-z_$]/, 'document.'],
];

/** Engine scan over source with comments and strings removed, so prose such as "landing window." never trips it. */
export function scanEngine(name, src) {
  const hits = [];
  const code = stripCommentsAndStrings(src);
  code.split('\n').forEach((line, k) => {
    for (const [re, label] of ENGINE_FORBIDDEN) if (re.test(line)) hits.push(`${name}:${k + 1} ${label}`);
  });
  // imports are checked on the raw text (the specifier is a string literal)
  for (const m of src.matchAll(/\bfrom\s*['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)|\bimport\s*['"]([^'"]+)['"]/g)) {
    const spec = m[1] || m[2] || m[3];
    if (/(^|\/)(render|ui|themes|dev)\//.test(spec) || /(^|\/)main\.js$/.test(spec)) hits.push(`${name} imports ${spec}`);
  }
  return hits;
}

test('purity: engine self-check', () => {
  assert.equal(scanEngine('s', 'const r = Math.random();').length, 1);
  assert.equal(scanEngine('s', 'const t = performance.now();').length, 1);
  assert.equal(scanEngine('s', 'window.addEventListener("x", f);').length, 1);
  assert.equal(scanEngine('s', '// the landing window. is short').length, 0);
  assert.equal(scanEngine('s', 'const w = window;').length, 0);
  assert.equal(scanEngine('s', "import { x } from '../render/debugScene.js';").length, 1);
  assert.equal(scanEngine('s', "import { x } from './prng.js';").length, 0);
  assert.equal(scanEngine('s', "import { x } from '../themes/cyberGrid.js';").length, 1);
  assert.equal(scanEngine('s', "import { x } from '../dev/artCheck.js';").length, 1);
});

test('purity: engine, tracks and contracts are free of clocks, randomness, DOM and upward imports', () => {
  const files = [...listJs(path.join(ROOT, 'src/engine')), ...listJs(path.join(ROOT, 'src/tracks')), path.join(ROOT, 'src/contracts.js')];
  let hits = [];
  for (const f of files) hits = hits.concat(scanEngine(path.relative(ROOT, f), fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});

// Stage 2 (prompt 8.2): the pure render modules use no DOM, clock or randomness (scanned like the engine), and nothing
// under src/render or src/themes calls Math.random. The list grows with the slices that add pure modules.
export const PURE_RENDER_FILES = ['src/render/quality.js', 'src/render/glow.js', 'src/render/roadProfile.js', 'src/render/obstaclePose.js', 'src/render/targeting.js', 'src/render/photoRig.js'];

test('purity: pure render modules are free of DOM, clocks and randomness; render and themes never call Math.random', () => {
  let hits = [];
  for (const f of PURE_RENDER_FILES) hits = hits.concat(scanEngine(f, fs.readFileSync(path.join(ROOT, f), 'utf8')));
  // proceduralTextures.js: the generators are pure; only toTexture and toMaps (at the end of the file) touch the DOM
  const tex = fs.readFileSync(path.join(ROOT, 'src/render/proceduralTextures.js'), 'utf8'), cut = tex.indexOf('export function toTexture');
  assert.ok(cut > 0, 'toTexture is the first DOM function');
  hits = hits.concat(scanEngine('src/render/proceduralTextures.js (generators)', tex.slice(0, cut)));
  for (const f of [...listJs(path.join(ROOT, 'src/render')), ...listJs(path.join(ROOT, 'src/themes'))]) {
    stripCommentsAndStrings(fs.readFileSync(f, 'utf8')).split('\n').forEach((line, k) => {
      if (/\bMath\s*\.\s*random\b/.test(line)) hits.push(`${path.relative(ROOT, f)}:${k + 1} Math.random`);
    });
  }
  assert.deepEqual(hits, []);
});

/** The garage's pure modules (Stage 3): they run under Node, so the unit tests and `npm run validate` can use them. */
export const GARAGE_PURE = ['src/garage/carParts.js', 'src/garage/loadouts.js', 'src/garage/garageStats.js', 'src/garage/aeroFlow.js'];

test('purity: the garage data modules are free of clocks, randomness, DOM, three.js and upward imports', () => {
  let hits = [];
  for (const f of GARAGE_PURE) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    hits = hits.concat(scanEngine(f, src));
    if (/\bfrom\s*['"]three(\/[^'"]*)?['"]/.test(src)) hits.push(`${f} imports three`);
  }
  assert.deepEqual(hits, []);
});

/** The progression modules (Stage 5): no clock (the day key and the store are handed in), no DOM, no three.js. */
export const META_PURE = ['src/meta/progression.js', 'src/meta/cups.js', 'src/meta/dailyChallenge.js', 'src/meta/shareCodec.js', 'src/meta/metaGame.js', 'src/meta/officialTracks.js', 'src/meta/qrCode.js', 'src/meta/shareQr.js'];

test('purity: the progression modules are free of clocks, randomness, DOM, three.js and upward imports', () => {
  let hits = [];
  for (const f of META_PURE) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    hits = hits.concat(scanEngine(f, src));
    if (/\bfrom\s*['"]three(\/[^'"]*)?['"]/.test(src)) hits.push(`${f} imports three`);
    if (/\blocalStorage\b|\blocation\s*\.|\bnavigator\s*\./.test(stripCommentsAndStrings(src))) hits.push(`${f} reaches the browser`);
  }
  assert.deepEqual(hits, []);
});

const ASSET_EXT = ['png', 'jpg', 'jpeg', 'webp', 'hdr', 'exr', 'mp3', 'wav', 'ogg', 'ttf', 'woff', 'woff2'];
const ASSET_RE = new RegExp(`['"\`][^'"\`\\n]*\\.(${ASSET_EXT.join('|')})['"\`]`, 'i');

test('purity: no image, audio or font files referenced from src/ or index.html', () => {
  const files = [...listJs(path.join(ROOT, 'src')), path.join(ROOT, 'index.html')];
  for (const e of fs.existsSync(path.join(ROOT, 'src')) ? fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) : []) {
    if (/\.css$/.test(e)) files.push(path.join(ROOT, 'src', e));
  }
  const hits = [];
  for (const f of files) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, k) => { if (ASSET_RE.test(line)) hits.push(`${path.relative(ROOT, f)}:${k + 1}`); });
  }
  assert.deepEqual(hits, []);
  assert.ok(ASSET_RE.test("const t = 'paint.png';"));
  assert.ok(!ASSET_RE.test("const t = 'paint.pngx';"));
  assert.ok(!ASSET_RE.test("const m = 'car.glb';"), 'model files are allowed');
});

test('purity: no media file under src/ or public/, and no data:image in any source file', () => {
  const hits = [];
  for (const dir of ['src', 'public']) {
    const root = path.join(ROOT, dir);
    if (!fs.existsSync(root)) continue;
    for (const e of fs.readdirSync(root, { recursive: true })) {
      if (new RegExp(`\\.(${ASSET_EXT.join('|')})$`, 'i').test(e)) hits.push(`${dir}/${e}`);
    }
  }
  const sources = [...listJs(path.join(ROOT, 'src')), ...listJs(path.join(ROOT, 'scripts')), path.join(ROOT, 'index.html')];
  for (const f of sources) if (/data:image/.test(fs.readFileSync(f, 'utf8')) && !f.endsWith('purity.test.mjs')) hits.push(`${path.relative(ROOT, f)} contains data:image`);
  assert.deepEqual(hits, []);
});

test('purity: package.json lists only three and vite', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const deps = [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {}), ...Object.keys(pkg.optionalDependencies || {}), ...Object.keys(pkg.peerDependencies || {})].sort();
  assert.deepEqual(deps, ['three', 'vite']);
});
